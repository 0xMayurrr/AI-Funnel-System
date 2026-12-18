import { Hono } from 'hono'
import { z } from 'zod'
import { getRequestId, logEvent } from './logger.ts'
import { configured, supabaseRequest, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'
import {
  agentIntegrationRequestSchema,
  agentIntegrationResponseSchema,
  assertWorkflowExecutionTransition,
  executeWorkflowExecution,
  ingestWorkflowEvent,
  memoryWorkflowDeadLetters,
  memoryWorkflowDefinitions,
  memoryWorkflowDefinitionVersions,
  memoryWorkflowEvents,
  memoryWorkflowExecutionsV2,
  memoryWorkflowSteps,
  workflowDefinitionCreateSchema,
  workflowEventIngestSchema,
  type WorkflowDefinitionRecord,
  type WorkflowExecutionRecord,
  type WorkflowExecutionState,
  type WorkflowStepExecutionRecord,
} from './workflow-engine.ts'

export type WorkflowRouteDeps = {
  localEnv: (env?: any) => PrivilegedEnv
  requireActor: (c: any, permission?: string, requiredModule?: 'ai_funnel' | 'lead_concierge' | 'growth_engine') => Promise<{ userId: string; workspaceId: string; accessToken: string; role: string }>
  requireAdmin: (c: any) => Promise<{ userId: string; accessToken: string; role?: string }>
  errorResponse: (c: any, error: unknown) => Response
  retrieveApprovedDna?: (env: PrivilegedEnv, workspaceId: string) => Promise<{ version?: number | null; status?: string | null }>
}

export function createWorkflowRoutes(deps: WorkflowRouteDeps) {
  const router = new Hono()

  // 1. List Workflow Executions (Workspace-scoped)
  router.get('/workflows/executions', async (c) => {
    const env = deps.localEnv(c.env)
    const state = c.req.query('state')
    const eventType = c.req.query('event_type')
    const limit = Math.max(1, Math.min(100, Number(c.req.query('limit') ?? 50)))
    try {
      const actor = await deps.requireActor(c, 'workflows.read', 'ai_funnel')
      if (!configured(env)) {
        let rows = memoryWorkflowExecutionsV2.filter((e) => e.workspace_id === actor.workspaceId)
        if (state) rows = rows.filter((e) => e.state === state)
        if (eventType) rows = rows.filter((e) => e.event_type === eventType)
        return c.json({ data: rows.slice(0, limit) })
      }
      const filters = [
        `workspace_id=eq.${encodeURIComponent(actor.workspaceId)}`,
        ...(state ? [`state=eq.${encodeURIComponent(state)}`] : []),
        ...(eventType ? [`event_type=eq.${encodeURIComponent(eventType)}`] : []),
      ].join('&')
      const rows = await supabaseRequest<WorkflowExecutionRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/workflow_executions?select=*&${filters}&order=created_at.desc&limit=${limit}`
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 2. Inspect Single Workflow Execution + Step History (Workspace-scoped)
  router.get('/workflows/executions/:id', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workflows.read', 'ai_funnel')
      if (!configured(env)) {
        const exec = memoryWorkflowExecutionsV2.find((e) => e.id === id && e.workspace_id === actor.workspaceId)
        if (!exec) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
        const steps = memoryWorkflowSteps
          .filter((s) => s.execution_id === id && s.workspace_id === actor.workspaceId)
          .sort((a, b) => a.step_index - b.step_index)
        return c.json({ data: { execution: exec, steps } })
      }
      const rows = await supabaseRequest<WorkflowExecutionRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/workflow_executions?select=*&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=1`
      )
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
      const steps = await supabaseRequest<WorkflowStepExecutionRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/workflow_step_executions?select=*&execution_id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&order=step_index.asc`
      )
      return c.json({ data: { execution: rows[0], steps } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 3. Ingest Internal Business Event (Authenticated workspace actor)
  router.post('/workflows/events', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = workflowEventIngestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid workflow event payload.', details: parsed.error.flatten() } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      const result = await ingestWorkflowEvent(env, {
        ...parsed.data,
        workspace_id: actor.workspaceId,
        correlation_id: parsed.data.correlation_id ?? getRequestId(c),
      })
      return c.json({ data: result }, result.deduplicated ? 200 : 201)
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 4. Approve a Waiting Workflow Execution (Client/Workspace manager)
  router.post('/workflows/executions/:id/approve', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      const nowIso = new Date().toISOString()
      if (!configured(env)) {
        const exec = memoryWorkflowExecutionsV2.find((e) => e.id === id && e.workspace_id === actor.workspaceId)
        if (!exec) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
        assertWorkflowExecutionTransition(exec.state, 'queued')
        exec.approval_status = 'approved'
        exec.approved_by = actor.userId
        exec.approved_at = nowIso
        exec.state = 'queued'
        exec.updated_at = nowIso
        for (const s of memoryWorkflowSteps) {
          if (s.execution_id === exec.id && s.status === 'waiting_for_approval') {
            s.status = 'pending'
            s.updated_at = nowIso
          }
        }
        const updated = await executeWorkflowExecution(env, exec)
        return c.json({ data: updated })
      }
      const rows = await supabaseRequest<WorkflowExecutionRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/workflow_executions?select=*&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=1`
      )
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
      assertWorkflowExecutionTransition(rows[0].state, 'queued')
      const patched = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            approval_status: 'approved',
            approved_by: actor.userId,
            approved_at: nowIso,
            state: 'queued',
            updated_at: nowIso,
          }),
        }
      )
      await supabaseServiceRequest(
        env,
        `/rest/v1/workflow_step_executions?execution_id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&status=eq.waiting_for_approval`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status: 'pending', updated_at: nowIso }),
        }
      )
      const updated = await executeWorkflowExecution(env, patched[0] ?? rows[0])
      return c.json({ data: updated })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 5. Cancel Eligible Workflow Execution (Workspace-scoped)
  router.post('/workflows/executions/:id/cancel', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      const nowIso = new Date().toISOString()
      if (!configured(env)) {
        const exec = memoryWorkflowExecutionsV2.find((e) => e.id === id && e.workspace_id === actor.workspaceId)
        if (!exec) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
        assertWorkflowExecutionTransition(exec.state, 'cancelled')
        exec.state = 'cancelled'
        exec.locked_until = null
        exec.updated_at = nowIso
        return c.json({ data: exec })
      }
      const rows = await supabaseRequest<WorkflowExecutionRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/workflow_executions?select=*&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=1`
      )
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
      assertWorkflowExecutionTransition(rows[0].state, 'cancelled')
      const patched = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ state: 'cancelled', locked_until: null, updated_at: nowIso }),
        }
      )
      return c.json({ data: patched[0] })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 6. AI Agent Team Integration Boundary Contract Endpoint
  router.post('/workflows/agent-boundary/validate', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = agentIntegrationRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid AI Agent integration request.', details: parsed.error.flatten() } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      if (parsed.data.workspace_id !== actor.workspaceId) {
        return c.json({ error: { code: 'FORBIDDEN', message: 'Cross-workspace agent invocation blocked.' } }, 403)
      }
      if (deps.retrieveApprovedDna && parsed.data.approved_dna_version) {
        const dna = await deps.retrieveApprovedDna(env, actor.workspaceId)
        if (!dna.version || dna.version !== parsed.data.approved_dna_version) {
          return c.json({ error: { code: 'DNA_VERSION_MISMATCH', message: 'Approved Business DNA version does not match active workspace snapshot.' } }, 409)
        }
      }
      const responsePayload = agentIntegrationResponseSchema.parse({
        accepted: true,
        invocation_id: `inv-${crypto.randomUUID().slice(0, 12)}`,
        agent_key: parsed.data.agent_key,
        status: 'queued',
        output_ref: {
          workflow_execution_id: parsed.data.workflow_execution_id,
          correlation_id: parsed.data.correlation_id,
          approved_dna_version: parsed.data.approved_dna_version ?? null,
        },
      })
      return c.json({ data: responsePayload })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // =========================================================================
  // ADMIN MONITORING & GOVERNANCE ENDPOINTS
  // =========================================================================

  // 7. Admin: List Workflow Definitions + Versions
  router.get('/admin/workflows/definitions', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        return c.json({ data: memoryWorkflowDefinitions })
      }
      const rows = await supabaseServiceRequest<WorkflowDefinitionRecord[]>(
        env,
        '/rest/v1/workflow_definitions?select=*&order=created_at.desc'
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 8. Admin: Create or Publish New Version of Workflow Definition (Immutable Versions)
  router.post('/admin/workflows/definitions', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = workflowDefinitionCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid workflow definition.', details: parsed.error.flatten() } }, 422)
    }
    try {
      await deps.requireAdmin(c)
      const nowIso = new Date().toISOString()
      const workspaceId = c.req.query('workspace_id') || null
      if (!configured(env)) {
        const existing = memoryWorkflowDefinitions.find(
          (d) => d.key === parsed.data.key && d.workspace_id === workspaceId
        )
        if (existing) {
          const nextVersion = existing.active_version + 1
          existing.active_version = nextVersion
          existing.name = parsed.data.name
          existing.description = parsed.data.description
          existing.enabled = parsed.data.enabled
          existing.requires_approval = parsed.data.requires_approval
          existing.steps = parsed.data.steps
          existing.retry_policy = parsed.data.retry_policy
          existing.timeout_policy = parsed.data.timeout_policy
          existing.updated_at = nowIso
          memoryWorkflowDefinitionVersions.push({
            id: crypto.randomUUID(),
            definition_id: existing.id,
            workspace_id: workspaceId,
            version: nextVersion,
            trigger_event: parsed.data.trigger_event,
            steps: parsed.data.steps,
            execution_config: {},
            retry_policy: parsed.data.retry_policy,
            timeout_policy: parsed.data.timeout_policy,
            approval_required: parsed.data.requires_approval,
            is_published: true,
            created_at: nowIso,
          })
          return c.json({ data: existing }, 201)
        }
        const created: WorkflowDefinitionRecord = {
          id: crypto.randomUUID(),
          workspace_id: workspaceId,
          key: parsed.data.key,
          name: parsed.data.name,
          description: parsed.data.description,
          trigger_event: parsed.data.trigger_event,
          active_version: 1,
          enabled: parsed.data.enabled,
          requires_approval: parsed.data.requires_approval,
          steps: parsed.data.steps,
          retry_policy: parsed.data.retry_policy,
          timeout_policy: parsed.data.timeout_policy,
          created_at: nowIso,
          updated_at: nowIso,
        }
        memoryWorkflowDefinitions.unshift(created)
        memoryWorkflowDefinitionVersions.push({
          id: crypto.randomUUID(),
          definition_id: created.id,
          workspace_id: workspaceId,
          version: 1,
          trigger_event: created.trigger_event,
          steps: created.steps,
          execution_config: {},
          retry_policy: created.retry_policy,
          timeout_policy: created.timeout_policy,
          approval_required: created.requires_approval,
          is_published: true,
          created_at: nowIso,
        })
        return c.json({ data: created }, 201)
      }

      const existingFilter = workspaceId
        ? `key=eq.${encodeURIComponent(parsed.data.key)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`
        : `key=eq.${encodeURIComponent(parsed.data.key)}&workspace_id=is.null`
      const existing = await supabaseServiceRequest<Array<{ id: string; active_version: number }>>(
        env,
        `/rest/v1/workflow_definitions?select=id,active_version&${existingFilter}&limit=1`
      )
      if (existing[0]) {
        const nextVersion = existing[0].active_version + 1
        const updated = await supabaseServiceRequest<WorkflowDefinitionRecord[]>(
          env,
          `/rest/v1/workflow_definitions?id=eq.${encodeURIComponent(existing[0].id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              name: parsed.data.name,
              description: parsed.data.description,
              trigger_event: parsed.data.trigger_event,
              active_version: nextVersion,
              enabled: parsed.data.enabled,
              requires_approval: parsed.data.requires_approval,
              updated_at: nowIso,
            }),
          }
        )
        await supabaseServiceRequest(env, '/rest/v1/workflow_definition_versions', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            definition_id: existing[0].id,
            workspace_id: workspaceId,
            version: nextVersion,
            trigger_event: parsed.data.trigger_event,
            steps: parsed.data.steps,
            retry_policy: parsed.data.retry_policy,
            timeout_policy: parsed.data.timeout_policy,
            approval_required: parsed.data.requires_approval,
            is_published: true,
          }),
        })
        return c.json({ data: updated[0] }, 201)
      }

      const inserted = await supabaseServiceRequest<WorkflowDefinitionRecord[]>(env, '/rest/v1/workflow_definitions', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          workspace_id: workspaceId,
          key: parsed.data.key,
          name: parsed.data.name,
          description: parsed.data.description,
          trigger_event: parsed.data.trigger_event,
          active_version: 1,
          enabled: parsed.data.enabled,
          requires_approval: parsed.data.requires_approval,
        }),
      })
      const def = inserted[0]
      await supabaseServiceRequest(env, '/rest/v1/workflow_definition_versions', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          definition_id: def.id,
          workspace_id: workspaceId,
          version: 1,
          trigger_event: parsed.data.trigger_event,
          steps: parsed.data.steps,
          retry_policy: parsed.data.retry_policy,
          timeout_policy: parsed.data.timeout_policy,
          approval_required: parsed.data.requires_approval,
          is_published: true,
        }),
      })
      return c.json({ data: def }, 201)
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 9. Admin: Enable / Disable Workflow Definition
  router.patch('/admin/workflows/definitions/:id/toggle', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    const parsed = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'enabled boolean is required.' } }, 422)
    try {
      await deps.requireAdmin(c)
      const nowIso = new Date().toISOString()
      if (!configured(env)) {
        const def = memoryWorkflowDefinitions.find((d) => d.id === id)
        if (!def) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow definition not found.' } }, 404)
        def.enabled = parsed.data.enabled
        def.updated_at = nowIso
        return c.json({ data: def })
      }
      const patched = await supabaseServiceRequest<WorkflowDefinitionRecord[]>(
        env,
        `/rest/v1/workflow_definitions?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ enabled: parsed.data.enabled, updated_at: nowIso }),
        }
      )
      if (!patched[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow definition not found.' } }, 404)
      return c.json({ data: patched[0] })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 10. Admin: List All Workflow Executions Across Workspaces
  router.get('/admin/workflows/executions', async (c) => {
    const env = deps.localEnv(c.env)
    const state = c.req.query('state')
    const workspaceId = c.req.query('workspace_id')
    const eventType = c.req.query('event_type')
    const limit = Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 50)))
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        let rows = [...memoryWorkflowExecutionsV2]
        if (state && state !== 'all') rows = rows.filter((e) => e.state === state)
        if (workspaceId) rows = rows.filter((e) => e.workspace_id === workspaceId)
        if (eventType) rows = rows.filter((e) => e.event_type === eventType)
        return c.json({ data: rows.slice(0, limit), dead_letters: memoryWorkflowDeadLetters.slice(0, 25) })
      }
      const filters = [
        ...(state && state !== 'all' ? [`state=eq.${encodeURIComponent(state)}`] : []),
        ...(workspaceId ? [`workspace_id=eq.${encodeURIComponent(workspaceId)}`] : []),
        ...(eventType ? [`event_type=eq.${encodeURIComponent(eventType)}`] : []),
      ]
      const q = filters.length ? `&${filters.join('&')}` : ''
      const rows = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?select=*${q}&order=created_at.desc&limit=${limit}`
      )
      const deadLetters = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        '/rest/v1/workflow_dead_letters?select=*&order=created_at.desc&limit=25'
      ).catch(() => [])
      return c.json({ data: rows, dead_letters: deadLetters })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 11. Admin: Inspect Execution + Steps
  router.get('/admin/workflows/executions/:id', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        const exec = memoryWorkflowExecutionsV2.find((e) => e.id === id)
        if (!exec) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
        const steps = memoryWorkflowSteps.filter((s) => s.execution_id === id).sort((a, b) => a.step_index - b.step_index)
        return c.json({ data: { execution: exec, steps } })
      }
      const rows = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?select=*&id=eq.${encodeURIComponent(id)}&limit=1`
      )
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
      const steps = await supabaseServiceRequest<WorkflowStepExecutionRecord[]>(
        env,
        `/rest/v1/workflow_step_executions?select=*&execution_id=eq.${encodeURIComponent(id)}&order=step_index.asc`
      )
      return c.json({ data: { execution: rows[0], steps } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 12. Admin: Retry Eligible Failed / Timed-Out Execution
  router.post('/admin/workflows/executions/:id/retry', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireAdmin(c)
      const nowIso = new Date().toISOString()
      if (!configured(env)) {
        const exec = memoryWorkflowExecutionsV2.find((e) => e.id === id)
        if (!exec) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
        assertWorkflowExecutionTransition(exec.state, 'queued')
        exec.state = 'queued'
        exec.next_retry_at = nowIso
        exec.error_code = null
        exec.last_error = null
        exec.updated_at = nowIso
        const updated = await executeWorkflowExecution(env, exec)
        logEvent('info', 'admin_workflow_execution_retried', { executionId: id, actorId: actor.userId, state: updated.state })
        return c.json({ data: updated })
      }
      const rows = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?select=*&id=eq.${encodeURIComponent(id)}&limit=1`
      )
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
      assertWorkflowExecutionTransition(rows[0].state as WorkflowExecutionState, 'queued')
      const patched = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            state: 'queued',
            next_retry_at: nowIso,
            error_code: null,
            last_error: null,
            locked_until: null,
            updated_at: nowIso,
          }),
        }
      )
      const updated = await executeWorkflowExecution(env, patched[0] ?? rows[0])
      logEvent('info', 'admin_workflow_execution_retried', { executionId: id, actorId: actor.userId, state: updated.state })
      return c.json({ data: updated })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 13. Admin: Cancel Eligible Workflow Execution
  router.post('/admin/workflows/executions/:id/cancel', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireAdmin(c)
      const nowIso = new Date().toISOString()
      if (!configured(env)) {
        const exec = memoryWorkflowExecutionsV2.find((e) => e.id === id)
        if (!exec) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
        assertWorkflowExecutionTransition(exec.state, 'cancelled')
        exec.state = 'cancelled'
        exec.locked_until = null
        exec.updated_at = nowIso
        logEvent('info', 'admin_workflow_execution_cancelled', { executionId: id, actorId: actor.userId })
        return c.json({ data: exec })
      }
      const rows = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?select=*&id=eq.${encodeURIComponent(id)}&limit=1`
      )
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Workflow execution not found.' } }, 404)
      assertWorkflowExecutionTransition(rows[0].state as WorkflowExecutionState, 'cancelled')
      const patched = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
        env,
        `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ state: 'cancelled', locked_until: null, updated_at: nowIso }),
        }
      )
      logEvent('info', 'admin_workflow_execution_cancelled', { executionId: id, actorId: actor.userId })
      return c.json({ data: patched[0] })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 14. Admin: List Recent Workflow Events
  router.get('/admin/workflows/events', async (c) => {
    const env = deps.localEnv(c.env)
    const limit = Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 50)))
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        return c.json({ data: memoryWorkflowEvents.slice(0, limit) })
      }
      const rows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        `/rest/v1/workflow_events?select=*&order=created_at.desc&limit=${limit}`
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 15. Live AI Journey Summary (Client Workspace-Scoped)
  router.get('/ai-journey/live', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workflows.read', 'ai_funnel')
      const wsId = actor.workspaceId
      if (!configured(env)) {
        const execs = memoryWorkflowExecutionsV2.filter((e) => e.workspace_id === wsId).slice(0, 25)
        return c.json({
          data: {
            workspace_id: wsId,
            workflow_executions: execs,
            agent_executions: [],
            summary: {
              active_workflows: execs.filter((e) => ['pending', 'queued', 'running', 'retrying', 'waiting_for_approval'].includes(e.state)).length,
              completed_workflows: execs.filter((e) => e.state === 'completed' || e.state === 'succeeded').length,
              failed_workflows: execs.filter((e) => e.state === 'failed' || e.state === 'timed_out').length,
              agent_runs: 0,
            },
          },
        })
      }
      const [wfRows, agentRows] = await Promise.all([
        supabaseRequest<WorkflowExecutionRecord[]>(
          env,
          actor.accessToken,
          `/rest/v1/workflow_executions?select=*&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=25`
        ).catch(() => [] as WorkflowExecutionRecord[]),
        supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/agent_executions?select=id,agent_name,model,prompt_version,execution_mode,validation_status,confidence,latency_ms,created_at&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=25`
        ).catch(() => [] as Array<Record<string, unknown>>),
      ])
      return c.json({
        data: {
          workspace_id: wsId,
          workflow_executions: wfRows,
          agent_executions: agentRows,
          summary: {
            active_workflows: wfRows.filter((e) => ['pending', 'queued', 'running', 'retrying', 'waiting_for_approval'].includes(e.state)).length,
            completed_workflows: wfRows.filter((e) => e.state === 'completed' || e.state === 'succeeded').length,
            failed_workflows: wfRows.filter((e) => e.state === 'failed' || e.state === 'timed_out').length,
            agent_runs: agentRows.length,
          },
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 16. Admin: Live AI Journey Summary for Any Selected Workspace
  router.get('/admin/workspaces/:id/ai-journey', async (c) => {
    const env = deps.localEnv(c.env)
    const wsId = c.req.param('id')
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        const execs = memoryWorkflowExecutionsV2.filter((e) => e.workspace_id === wsId).slice(0, 25)
        return c.json({
          data: {
            workspace_id: wsId,
            workflow_executions: execs,
            agent_executions: [],
            leads: [],
            appointments: [],
            campaigns: [],
            funnels: [],
            tasks: [],
            summary: {
              active_workflows: execs.filter((e) => ['pending', 'queued', 'running', 'retrying', 'waiting_for_approval'].includes(e.state)).length,
              completed_workflows: execs.filter((e) => e.state === 'completed' || e.state === 'succeeded').length,
              failed_workflows: execs.filter((e) => e.state === 'failed' || e.state === 'timed_out').length,
              agent_runs: 0,
            },
          },
        })
      }
      const [wfRows, agentRows, leadRows, aptRows, campRows, funnelRows, taskRows] = await Promise.all([
        supabaseServiceRequest<WorkflowExecutionRecord[]>(
          env,
          `/rest/v1/workflow_executions?select=*&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=25`
        ).catch(() => [] as WorkflowExecutionRecord[]),
        supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/agent_executions?select=id,agent_name,model,prompt_version,execution_mode,validation_status,confidence,latency_ms,created_at&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=25`
        ).catch(() => [] as Array<Record<string, unknown>>),
        supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/leads?select=id,name,status,source,created_at&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=100`
        ).catch(() => [] as Array<Record<string, unknown>>),
        supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/appointments?select=id,lead_id,status,start_time,scheduled_at&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=100`
        ).catch(() => [] as Array<Record<string, unknown>>),
        supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/campaigns?select=id,name,direction,channel,status&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=50`
        ).catch(() => [] as Array<Record<string, unknown>>),
        supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/funnels?select=id,name,status&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=50`
        ).catch(() => [] as Array<Record<string, unknown>>),
        supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/follow_up_tasks?select=id,lead_id,title,status&workspace_id=eq.${encodeURIComponent(wsId)}&order=created_at.desc&limit=50`
        ).catch(() => [] as Array<Record<string, unknown>>),
      ])
      return c.json({
        data: {
          workspace_id: wsId,
          workflow_executions: wfRows,
          agent_executions: agentRows,
          leads: leadRows,
          appointments: aptRows,
          campaigns: campRows,
          funnels: funnelRows,
          tasks: taskRows,
          summary: {
            active_workflows: wfRows.filter((e) => ['pending', 'queued', 'running', 'retrying', 'waiting_for_approval'].includes(e.state)).length,
            completed_workflows: wfRows.filter((e) => e.state === 'completed' || e.state === 'succeeded').length,
            failed_workflows: wfRows.filter((e) => e.state === 'failed' || e.state === 'timed_out').length,
            agent_runs: agentRows.length,
          },
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  return router
}
