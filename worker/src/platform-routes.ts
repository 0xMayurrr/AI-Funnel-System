import { Hono } from 'hono'
import { z } from 'zod'
import {
  campaignCreateSchema,
  followUpTaskCreateSchema,
  followUpTaskOutcomeSchema,
  visitorEventSchema,
} from '../../packages/contracts/src/index.ts'
import {
  AgentPolicyError,
  executeAgent,
  getAgentRegistry,
  runLeadPipelineGraph,
  runOnboardingPipelineGraph,
  runRecoveryPipelineGraph,
  type AgentExecutionRecord,
  type AgentName,
  type LeadPipelineInput,
  type OnboardingPipelineInput,
  type RecoveryPipelineInput,
} from '../../packages/ai-agents/src/index.ts'
import type { AIProviderEnv, ThinkingEffort } from '../../packages/ai-core/src/index.ts'
import {
  AUTOMATION_REGISTRY,
  evaluateAutomationPolicy,
} from '../../packages/automations/src/index.ts'
import { maybeCreateAIProvider } from './ai-provider.ts'
import { resolveApprovedBusinessDnaSnapshot, type MemoryDnaVersionRecord } from './dna-snapshot.ts'
import { persistQualificationEvaluation, type MemoryQualificationRecord } from './qualification-store.ts'
import { getRequestId, logEvent } from './logger.ts'
import { configured, supabaseRequest, supabaseServiceRequest, type SupabaseEnv } from './supabase.ts'

export type PlatformRouteDeps<TEnv extends SupabaseEnv> = {
  localEnv: (env?: TEnv) => TEnv & AIProviderEnv
  requireActor: (c: any, permission?: string, moduleCode?: string) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  requireAdmin: (c: any) => Promise<{ userId: string; accessToken: string }>
  errorResponse: (c: any, error: unknown) => Response
  demoWorkspace: string
  memoryLeads: Array<Record<string, any>>
  memoryConversations: Array<Record<string, any>>
  memoryAppointments: Array<Record<string, any>>
  memoryBusinessDna: Record<string, any>
  memoryBusinessDnaVersions: Record<string, MemoryDnaVersionRecord[]>
  memoryKnowledgeDocs: Array<{ workspace_id: string; title: string; content: string; approved: boolean }>
  memoryQualificationEvaluations: MemoryQualificationRecord[]
  recordNotification?: (env: TEnv, workspaceId: string, type: string, title: string, body: string) => Promise<void>
}

export type CampaignItem = {
  id: string
  workspace_id: string
  name: string
  objective: string
  direction: 'inbound' | 'outbound'
  channel: string
  funnel_id?: string
  message_template: string
  ai_instructions: string
  client_approved: boolean
  approved_at?: string | null
  status: 'draft' | 'active' | 'paused' | 'stopped'
  created_at: string
}

export type FollowUpTaskItem = {
  id: string
  workspace_id: string
  lead_id: string
  appointment_id?: string
  assigned_agent_id?: string
  task_type: 'handover' | 'manual_booking_confirm' | 'callback' | 'follow_up'
  title: string
  description: string
  priority: 'low' | 'medium' | 'high' | 'urgent'
  due_at?: string
  status: 'open' | 'in_progress' | 'completed' | 'cancelled'
  outcome?: string
  outcome_notes?: string
  created_at: string
}

export type VisitorSessionItem = {
  id: string
  workspace_id: string
  session_key: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  landing_url?: string
  consent_granted: boolean
  linked_lead_id?: string | null
  events: Array<{ event_type: string; page_url?: string; created_at: string }>
  created_at: string
}

export function createPlatformRoutes<TEnv extends SupabaseEnv>(deps: PlatformRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  const memoryAgentExecutions: AgentExecutionRecord[] = []
  const memoryCampaigns: CampaignItem[] = [
    {
      id: 'camp-inbound-wa',
      workspace_id: deps.demoWorkspace,
      name: 'WhatsApp VIP Inbound Concierge',
      objective: 'Qualify inbound property enquiries within 60 seconds',
      direction: 'inbound',
      channel: 'whatsapp',
      message_template: 'Welcome! Share your target budget and timeline so we can assist.',
      ai_instructions: 'Qualify strictly using approved Business DNA.',
      client_approved: true,
      approved_at: new Date(Date.now() - 86400000 * 5).toISOString(),
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 5).toISOString(),
    },
    {
      id: 'camp-outbound-reactivation',
      workspace_id: deps.demoWorkspace,
      name: 'Q4 Inactive High-Intent Reactivation',
      objective: 'Re-engage dormant qualified leads from the last 60 days',
      direction: 'outbound',
      channel: 'whatsapp',
      message_template: 'Hi {{name}}, we have an update matching your earlier enquiry. Would you like to review available slots?',
      ai_instructions: 'Stop immediately on opt-out or reply.',
      client_approved: false,
      status: 'draft',
      created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
    },
  ]
  const memoryTasks: FollowUpTaskItem[] = [
    {
      id: 'task-demo-1',
      workspace_id: deps.demoWorkspace,
      lead_id: 'lead-re-3',
      appointment_id: 'apt-3',
      assigned_agent_id: 'agent-3',
      task_type: 'callback',
      title: 'Follow up with David Sterling after Friday no-show',
      description: 'AI sent WhatsApp reschedule prompt; confirm Saturday morning availability.',
      priority: 'high',
      due_at: new Date(Date.now() + 3600000 * 4).toISOString(),
      status: 'open',
      created_at: new Date(Date.now() - 3600000 * 3).toISOString(),
    },
  ]
  const memoryVisitorSessions: VisitorSessionItem[] = []
  const memorySuppressions: Array<{ workspace_id: string; channel: string; contact_identifier: string; reason: string; suppressed_at: string }> = []

  // ----------------------------------------------------------------------------
  // 1. Independent AI Agents Engine Registry, Execution & Observability
  // ----------------------------------------------------------------------------
  router.get('/ai-agents/registry', async (c) => {
    try {
      await deps.requireActor(c, 'workspace.read')
      return c.json({ data: getAgentRegistry() })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.get('/ai-agents/executions', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/ai_agent_executions?select=*&workspace_id=eq.${actor.workspaceId}&order=created_at.desc&limit=50`
        )
        return c.json({ data: rows })
      }
      return c.json({ data: memoryAgentExecutions.filter(e => e.workspaceId === actor.workspaceId) })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  async function buildActorAgentContext(
    env: TEnv & AIProviderEnv,
    actor: { userId: string; workspaceId: string; accessToken: string },
    model?: string,
    thinkingEffort?: ThinkingEffort,
    requestId?: string
  ) {
    let knowledgeSnippets = deps.memoryKnowledgeDocs
      .filter(d => d.workspace_id === actor.workspaceId && d.approved)
      .map(d => ({ title: d.title, content: d.content }))

    if (configured(env)) {
      knowledgeSnippets = await supabaseRequest<Array<{ title: string; content: string }>>(
        env,
        actor.accessToken,
        `/rest/v1/knowledge_documents?select=title,content&workspace_id=eq.${actor.workspaceId}&approved=eq.true&limit=20`
      ).catch((err) => {
        logEvent('warn', 'knowledge_snippets_fetch_failed', {
          requestId,
          workspaceId: actor.workspaceId,
          error: err,
        })
        return []
      })
    }

    const dnaResolution = await resolveApprovedBusinessDnaSnapshot({
      env,
      accessToken: actor.accessToken,
      workspaceId: actor.workspaceId,
      memoryBusinessDna: deps.memoryBusinessDna,
      memoryBusinessDnaVersions: deps.memoryBusinessDnaVersions,
    })

    const provider = maybeCreateAIProvider(env)
    return {
      workspaceId: actor.workspaceId,
      actorUserId: actor.userId,
      model: model || 'gpt-4o-mini',
      provider,
      businessDna: dnaResolution.ok ? dnaResolution.dna : undefined,
      dnaApproved: dnaResolution.ok,
      dnaVersion: dnaResolution.ok ? dnaResolution.version : null,
      dnaWorkspaceId: actor.workspaceId,
      dnaStatus: dnaResolution.ok ? 'approved' : dnaResolution.status,
      knowledgeSnippets,
      thinkingEffort,
    }
  }

  router.post('/ai-agents/pipeline/run', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.manage')
      const body = await c.req.json().catch(() => ({})) as Partial<LeadPipelineInput> &
        Partial<OnboardingPipelineInput> &
        Partial<RecoveryPipelineInput> & {
          pipelineType?: 'lead' | 'onboarding' | 'recovery'
          model?: string
          thinkingEffort?: ThinkingEffort
          workspaceId?: string
          workspace_id?: string
          idempotencyKey?: string
        }
      const requestedWorkspaceId = body.workspaceId ?? body.workspace_id
      if (requestedWorkspaceId && requestedWorkspaceId !== actor.workspaceId) {
        throw new AgentPolicyError(
          'Cross-workspace execution context override is forbidden.',
          'DNA_WORKSPACE_MISMATCH',
          403
        )
      }
      const ctx = await buildActorAgentContext(env, actor, body.model, body.thinkingEffort, getRequestId(c))

      if (body.pipelineType === 'onboarding') {
        const result = await runOnboardingPipelineGraph(ctx, {
          businessName: body.businessName || 'Workspace Business',
          industry: body.industry,
          websiteUrl: body.websiteUrl,
          websiteText: body.websiteText,
          documentTexts: body.documentTexts,
          funnelObjective: body.funnelObjective,
          funnelDirection: body.funnelDirection,
          funnelChannel: body.funnelChannel,
        })
        return c.json({ data: result }, 201)
      }

      if (body.pipelineType === 'recovery') {
        const result = await runRecoveryPipelineGraph(ctx, {
          leadId: body.leadId,
          leadName: body.leadName || 'Prospect',
          appointmentTitle: body.appointmentTitle,
          missedAt: body.missedAt || new Date().toISOString(),
          verifiedNoShow: Boolean(body.verifiedNoShow),
          optedOut: body.optedOut,
          attemptNumber: body.attemptNumber,
          channel: body.channel === 'email' ? 'email' : 'whatsapp',
        })
        return c.json({ data: result }, 201)
      }

      let resolvedLeadRecord: Record<string, any> | undefined
      if (body.leadId) {
        if (!configured(env)) {
          resolvedLeadRecord = deps.memoryLeads.find(l => l.id === body.leadId && l.workspace_id === actor.workspaceId)
          if (!resolvedLeadRecord) {
            return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found in this workspace.' } }, 404)
          }
        } else {
          const rows = await supabaseRequest<Array<Record<string, any>>>(
            env,
            actor.accessToken,
            `/rest/v1/leads?select=id,name,email_normalized,phone_normalized,company,source,status,communication_preferences&id=eq.${encodeURIComponent(body.leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
          )
          if (!rows[0]) {
            return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found in this workspace.' } }, 404)
          }
          resolvedLeadRecord = rows[0]
        }
      }

      const prefs = (resolvedLeadRecord?.communication_preferences ?? {}) as Record<string, unknown>
      const result = await runLeadPipelineGraph(ctx, {
        leadId: body.leadId,
        conversationId: body.conversationId,
        leadName: body.leadName || String(resolvedLeadRecord?.name ?? 'Prospect'),
        email: body.email ?? (typeof resolvedLeadRecord?.email === 'string' ? resolvedLeadRecord.email : typeof resolvedLeadRecord?.email_normalized === 'string' ? resolvedLeadRecord.email_normalized : undefined),
        phone: body.phone ?? (typeof resolvedLeadRecord?.phone === 'string' ? resolvedLeadRecord.phone : typeof resolvedLeadRecord?.phone_normalized === 'string' ? resolvedLeadRecord.phone_normalized : undefined),
        serviceInquiry: body.serviceInquiry ?? String(resolvedLeadRecord?.service ?? prefs.service ?? resolvedLeadRecord?.company ?? ''),
        budgetText: body.budgetText ?? (typeof resolvedLeadRecord?.budget === 'string' ? resolvedLeadRecord.budget : typeof prefs.budget === 'string' ? prefs.budget : undefined),
        budgetNumeric: body.budgetNumeric ?? (typeof resolvedLeadRecord?.budget_numeric === 'number' && resolvedLeadRecord.budget_numeric > 0 ? resolvedLeadRecord.budget_numeric : typeof prefs.budget_numeric === 'number' ? prefs.budget_numeric : undefined),
        minimumBudget: body.minimumBudget,
        location: body.location ?? (typeof resolvedLeadRecord?.location === 'string' ? resolvedLeadRecord.location : typeof prefs.location === 'string' ? prefs.location : undefined),
        timelineText: body.timelineText ?? (typeof resolvedLeadRecord?.timeline === 'string' ? resolvedLeadRecord.timeline : typeof prefs.timeline === 'string' ? prefs.timeline : undefined),
        timelineDays: body.timelineDays ?? (typeof resolvedLeadRecord?.timeline_days === 'number' && resolvedLeadRecord.timeline_days > 0 ? resolvedLeadRecord.timeline_days : typeof prefs.timeline_days === 'number' ? prefs.timeline_days : undefined),
        financingStatus: body.financingStatus ?? (typeof resolvedLeadRecord?.financing_status === 'string' ? resolvedLeadRecord.financing_status : typeof prefs.financing_status === 'string' ? prefs.financing_status : undefined),
        answers: body.answers,
        latestMessage: body.latestMessage,
        channel: body.channel === 'email' || body.channel === 'whatsapp' || body.channel === 'web_form' || body.channel === 'web_chat' || body.channel === 'instagram' || body.channel === 'messenger'
          ? body.channel
          : 'whatsapp',
        bookingMode: body.bookingMode,
        availableSlots: body.availableSlots,
        requestedSlot: body.requestedSlot,
        timezone: body.timezone,
        optedOut: body.optedOut,
        hasConfirmedAppointment: body.hasConfirmedAppointment,
        autoBookThreshold: body.autoBookThreshold,
        messagesExchanged: body.messagesExchanged,
        hoursSinceLastActivity: body.hoursSinceLastActivity,
        rules: body.rules,
      })

      if (body.leadId && result.dnaEvaluation) {
        const stored = await persistQualificationEvaluation({
          env,
          accessToken: actor.accessToken,
          workspaceId: actor.workspaceId,
          leadId: body.leadId,
          evaluation: result.dnaEvaluation,
          dnaApproved: ctx.dnaApproved,
          idempotencyKey: body.idempotencyKey,
          memoryQualificationEvaluations: deps.memoryQualificationEvaluations,
          memoryLeads: deps.memoryLeads,
        })
        result.evaluationId = stored.id
      }

      return c.json({ data: result }, 201)
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/ai-agents/:agentName/run', async (c) => {
    const env = deps.localEnv(c.env)
    const agentName = c.req.param('agentName') as AgentName
    const validAgents = getAgentRegistry().map(a => a.name)
    if (!validAgents.includes(agentName)) {
      return c.json({ error: { code: 'UNKNOWN_AGENT', message: `Unknown agent: ${agentName}` } }, 404)
    }

    try {
      const actor = await deps.requireActor(c, 'leads.manage')
      const body = await c.req.json().catch(() => ({})) as { input?: Record<string, unknown>; leadId?: string; conversationId?: string; model?: string; thinkingEffort?: ThinkingEffort; workspaceId?: string; workspace_id?: string }
      const requestedWorkspaceId = body.workspaceId ?? body.workspace_id
      if (requestedWorkspaceId && requestedWorkspaceId !== actor.workspaceId) {
        throw new AgentPolicyError(
          'Cross-workspace execution context override is forbidden.',
          'DNA_WORKSPACE_MISMATCH',
          403
        )
      }
      const ctx = await buildActorAgentContext(env, actor, body.model, body.thinkingEffort, getRequestId(c))

      const execution = await executeAgent(
        agentName,
        ctx,
        (body.input ?? {}) as any,
        { leadId: body.leadId, conversationId: body.conversationId }
      )

      if (configured(env)) {
        await supabaseRequest(env, actor.accessToken, '/rest/v1/ai_agent_executions', {
          method: 'POST',
          body: JSON.stringify({
            workspace_id: execution.workspaceId,
            agent_name: execution.agentName,
            agent_version: execution.agentVersion,
            prompt_version: execution.promptVersion,
            model: execution.model,
            lead_id: execution.leadId ?? null,
            conversation_id: execution.conversationId ?? null,
            input_summary: body.input ?? {},
            output_payload: execution.output,
            confidence: execution.confidence,
            input_tokens: execution.inputTokens,
            output_tokens: execution.outputTokens,
            latency_ms: execution.latencyMs,
            validation_status: execution.validationStatus,
          }),
        }).catch((err) => {
          logEvent('warn', 'agent_execution_log_failed', {
            requestId: getRequestId(c),
            workspaceId: execution.workspaceId,
            agentName: execution.agentName,
            error: err,
          })
        })
      } else {
        memoryAgentExecutions.unshift(execution)
      }

      return c.json({ data: execution }, 201)
    } catch (error) { return deps.errorResponse(c, error) }
  })

  // ----------------------------------------------------------------------------
  // 2. Automation Registry & Opt-Out Suppression
  // ----------------------------------------------------------------------------
  router.get('/automations/registry', async (c) => {
    try {
      await deps.requireActor(c, 'workflows.read')
      return c.json({ data: AUTOMATION_REGISTRY })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/automations/policy-check', async (c) => {
    try {
      await deps.requireActor(c, 'workflows.read')
      const body = await c.req.json().catch(() => ({}))
      const decision = evaluateAutomationPolicy(body)
      return c.json({ data: decision })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/automations/opt-out', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = z.object({
      channel: z.enum(['email', 'whatsapp', 'instagram', 'messenger', 'all']).default('all'),
      contact_identifier: z.string().min(2).max(200),
      reason: z.string().max(300).default('user_opted_out'),
    }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid opt-out payload.' } }, 422)

    try {
      const actor = await deps.requireActor(c, 'leads.manage')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/suppression_list?on_conflict=workspace_id,channel,contact_identifier', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            channel: parsed.data.channel,
            contact_identifier: parsed.data.contact_identifier.toLowerCase(),
            reason: parsed.data.reason,
          }),
        })
        return c.json({ data: rows[0] }, 201)
      }
      const record = {
        workspace_id: actor.workspaceId,
        channel: parsed.data.channel,
        contact_identifier: parsed.data.contact_identifier.toLowerCase(),
        reason: parsed.data.reason,
        suppressed_at: new Date().toISOString(),
      }
      memorySuppressions.push(record)
      return c.json({ data: record }, 201)
    } catch (error) { return deps.errorResponse(c, error) }
  })

  // ----------------------------------------------------------------------------
  // 3. Inbound & Outbound Campaigns (Mandatory Approval for Outbound)
  // ----------------------------------------------------------------------------
  router.get('/campaigns', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workflows.read', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/campaigns?select=*&workspace_id=eq.${actor.workspaceId}&order=created_at.desc`)
        return c.json({ data: rows })
      }
      return c.json({ data: memoryCampaigns.filter(cm => cm.workspace_id === actor.workspaceId) })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/campaigns', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = campaignCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid campaign configuration.' } }, 422)

    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/campaigns', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            ...parsed.data,
            status: 'draft',
          }),
        })
        return c.json({ data: rows[0] }, 201)
      }
      const item: CampaignItem = {
        id: `camp-${crypto.randomUUID().slice(0, 8)}`,
        workspace_id: actor.workspaceId,
        name: parsed.data.name,
        objective: parsed.data.objective,
        direction: parsed.data.direction,
        channel: parsed.data.channel,
        funnel_id: parsed.data.funnel_id,
        message_template: parsed.data.message_template,
        ai_instructions: parsed.data.ai_instructions,
        client_approved: parsed.data.client_approved,
        status: 'draft',
        created_at: new Date().toISOString(),
      }
      memoryCampaigns.unshift(item)
      return c.json({ data: item }, 201)
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/campaigns/:id/approve', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      const now = new Date().toISOString()
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/campaigns?id=eq.${id}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ client_approved: true, approved_at: now, approved_by: actor.userId, status: 'active', updated_at: now }),
        })
        if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Campaign not found.' } }, 404)
        return c.json({ data: rows[0] })
      }
      const camp = memoryCampaigns.find(cm => cm.id === id && cm.workspace_id === actor.workspaceId)
      if (!camp) return c.json({ error: { code: 'NOT_FOUND', message: 'Campaign not found.' } }, 404)
      camp.client_approved = true
      camp.approved_at = now
      camp.status = 'active'
      return c.json({ data: camp })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/campaigns/:id/status', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    const parsed = z.object({ status: z.enum(['active', 'paused', 'stopped']) }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Choose active, paused, or stopped.' } }, 422)

    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      if (configured(env)) {
        const existing = await supabaseRequest<Array<{ direction: string; client_approved: boolean }>>(env, actor.accessToken, `/rest/v1/campaigns?select=direction,client_approved&id=eq.${id}&workspace_id=eq.${actor.workspaceId}&limit=1`)
        if (!existing[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Campaign not found.' } }, 404)
        if (existing[0].direction === 'outbound' && parsed.data.status === 'active' && !existing[0].client_approved) {
          return c.json({ error: { code: 'APPROVAL_REQUIRED', message: 'Outbound campaigns require client approval before activation.' } }, 409)
        }
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/campaigns?id=eq.${id}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ status: parsed.data.status, updated_at: new Date().toISOString() }),
        })
        return c.json({ data: rows[0] })
      }
      const camp = memoryCampaigns.find(cm => cm.id === id && cm.workspace_id === actor.workspaceId)
      if (!camp) return c.json({ error: { code: 'NOT_FOUND', message: 'Campaign not found.' } }, 404)
      if (camp.direction === 'outbound' && parsed.data.status === 'active' && !camp.client_approved) {
        return c.json({ error: { code: 'APPROVAL_REQUIRED', message: 'Outbound campaigns require client approval before activation.' } }, 409)
      }
      camp.status = parsed.data.status
      return c.json({ data: camp })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/campaigns/:id/dispatch', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workflows.manage', 'ai_funnel')
      const camp = memoryCampaigns.find(cm => cm.id === id && cm.workspace_id === actor.workspaceId)
      if (!configured(env)) {
        if (!camp) return c.json({ error: { code: 'NOT_FOUND', message: 'Campaign not found.' } }, 404)
        if (camp.direction === 'outbound' && !camp.client_approved) {
          return c.json({ error: { code: 'APPROVAL_REQUIRED', message: 'Outbound campaigns require explicit client approval before dispatching.' } }, 409)
        }
        const eligibleLeads = deps.memoryLeads.filter(l => {
          if (l.workspace_id !== actor.workspaceId) return false
          const isSuppressed = memorySuppressions.some(s => s.workspace_id === actor.workspaceId && (s.contact_identifier === l.email?.toLowerCase() || s.contact_identifier === l.phone))
          const policy = evaluateAutomationPolicy({
            channel: camp.channel === 'email' ? 'email' : 'whatsapp',
            hasConsent: Boolean(l.consent),
            optedOut: isSuppressed,
            isDemoWorkspace: true,
          })
          return policy.allowed
        })
        return c.json({
          data: {
            campaign_id: camp.id,
            delivery_mode: 'simulated',
            dispatched_count: eligibleLeads.length,
            lead_ids: eligibleLeads.map(l => l.id),
          },
        })
      }
      const campRows = await supabaseRequest<Array<{ id: string; direction: string; channel: string; client_approved: boolean }>>(env, actor.accessToken, `/rest/v1/campaigns?select=id,direction,channel,client_approved&id=eq.${id}&workspace_id=eq.${actor.workspaceId}&limit=1`)
      if (!campRows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Campaign not found.' } }, 404)
      if (campRows[0].direction === 'outbound' && !campRows[0].client_approved) {
        return c.json({ error: { code: 'APPROVAL_REQUIRED', message: 'Outbound campaigns require explicit client approval before dispatching.' } }, 409)
      }
      const leads = await supabaseRequest<Array<{ id: string; communication_preferences?: Record<string, unknown> }>>(env, actor.accessToken, `/rest/v1/leads?select=id,communication_preferences&workspace_id=eq.${actor.workspaceId}&limit=50`)
      const eligible = leads.filter(l => {
        const prefs = l.communication_preferences ?? {}
        return evaluateAutomationPolicy({ channel: campRows[0].channel === 'email' ? 'email' : 'whatsapp', hasConsent: true, optedOut: prefs.opted_out === true }).allowed
      })
      return c.json({ data: { campaign_id: id, delivery_mode: 'queued', dispatched_count: eligible.length, lead_ids: eligible.map(l => l.id) } })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  // ----------------------------------------------------------------------------
  // 4. Anonymous Website Visitor Tracking & Consented Linkage
  // ----------------------------------------------------------------------------
  router.post('/public/visitor-events', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = visitorEventSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid visitor event payload.' } }, 422)

    if (configured(env)) {
      try {
        const wsRows = await supabaseServiceRequest<Array<{ id: string }>>(env, `/rest/v1/workspaces?select=id&slug=eq.${encodeURIComponent(parsed.data.workspace_slug)}&status=eq.active&limit=1`)
        const wsId = wsRows[0]?.id
        if (!wsId) return c.json({ error: { code: 'WORKSPACE_NOT_FOUND', message: 'Workspace not found.' } }, 404)
        const sessions = await supabaseServiceRequest<Array<{ id: string }>>(env, '/rest/v1/visitor_sessions?on_conflict=workspace_id,session_key', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify({
            workspace_id: wsId,
            session_key: parsed.data.session_key,
            utm_source: parsed.data.utm_source ?? null,
            utm_medium: parsed.data.utm_medium ?? null,
            utm_campaign: parsed.data.utm_campaign ?? null,
            referrer_url: parsed.data.referrer_url ?? null,
            landing_url: parsed.data.page_url ?? null,
            consent_granted: parsed.data.consent_granted,
          }),
        })
        const sessionId = sessions[0]?.id
        if (sessionId) {
          await supabaseServiceRequest(env, '/rest/v1/visitor_events', {
            method: 'POST',
            body: JSON.stringify({
              workspace_id: wsId,
              session_id: sessionId,
              event_type: parsed.data.event_type,
              page_url: parsed.data.page_url ?? null,
              event_metadata: parsed.data.metadata,
            }),
          })
        }
        return c.json({ data: { recorded: true, anonymous: true, session_id: sessionId } }, 201)
      } catch (error) { return deps.errorResponse(c, error) }
    }

    let session = memoryVisitorSessions.find(s => s.session_key === parsed.data.session_key)
    if (!session) {
      session = {
        id: `vs-${crypto.randomUUID().slice(0, 8)}`,
        workspace_id: deps.demoWorkspace,
        session_key: parsed.data.session_key,
        utm_source: parsed.data.utm_source,
        utm_medium: parsed.data.utm_medium,
        utm_campaign: parsed.data.utm_campaign,
        landing_url: parsed.data.page_url,
        consent_granted: parsed.data.consent_granted,
        linked_lead_id: null,
        events: [],
        created_at: new Date().toISOString(),
      }
      memoryVisitorSessions.unshift(session)
    }
    session.events.push({ event_type: parsed.data.event_type, page_url: parsed.data.page_url, created_at: new Date().toISOString() })
    return c.json({ data: { recorded: true, anonymous: !session.linked_lead_id, session_id: session.id } }, 201)
  })

  router.get('/visitor-sessions', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/visitor_sessions?select=*&workspace_id=eq.${actor.workspaceId}&order=created_at.desc&limit=50`)
        return c.json({ data: rows })
      }
      return c.json({ data: memoryVisitorSessions.filter(s => s.workspace_id === actor.workspaceId) })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  // ----------------------------------------------------------------------------
  // 5. Follow-up Tasks & Human Handover (with AI Pause & Resume)
  // ----------------------------------------------------------------------------
  router.get('/tasks', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/follow_up_tasks?select=*&workspace_id=eq.${actor.workspaceId}&order=created_at.desc&limit=100`)
        return c.json({ data: rows })
      }
      return c.json({ data: memoryTasks.filter(t => t.workspace_id === actor.workspaceId) })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/tasks', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = followUpTaskCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid follow-up task payload.' } }, 422)

    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/follow_up_tasks', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ workspace_id: actor.workspaceId, ...parsed.data }),
        })
        return c.json({ data: rows[0] }, 201)
      }
      const task: FollowUpTaskItem = {
        id: `task-${crypto.randomUUID().slice(0, 8)}`,
        workspace_id: actor.workspaceId,
        ...parsed.data,
        status: 'open',
        created_at: new Date().toISOString(),
      }
      memoryTasks.unshift(task)
      return c.json({ data: task }, 201)
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.patch('/tasks/:id', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    const parsed = followUpTaskOutcomeSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid task outcome payload.' } }, 422)

    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const completedAt = parsed.data.status === 'completed' ? new Date().toISOString() : undefined
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/follow_up_tasks?id=eq.${id}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ ...parsed.data, completed_at: completedAt ?? null }),
        })
        if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Task not found.' } }, 404)
        await deps.recordNotification?.(env, actor.workspaceId, 'task_updated', `Task ${parsed.data.status}: ${String(rows[0].title ?? 'Follow-up Task')}`, parsed.data.outcome_notes || `Task marked as ${parsed.data.status}.`)
        return c.json({ data: rows[0] })
      }
      const task = memoryTasks.find(t => t.id === id && t.workspace_id === actor.workspaceId)
      if (!task) return c.json({ error: { code: 'NOT_FOUND', message: 'Task not found.' } }, 404)
      task.status = parsed.data.status
      task.outcome = parsed.data.outcome
      task.outcome_notes = parsed.data.outcome_notes
      await deps.recordNotification?.(env, actor.workspaceId, 'task_updated', `Task ${task.status}: ${task.title}`, task.outcome_notes || `Task marked as ${task.status}.`)
      return c.json({ data: task })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/leads/:id/conversation/handover', async (c) => {
    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    const parsed = z.object({
      reason: z.string().min(3).max(500).default('Human advisor requested'),
      assigned_agent_id: z.string().optional(),
    }).safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid handover reason.' } }, 422)

    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const now = new Date().toISOString()
      if (configured(env)) {
        await supabaseRequest(env, actor.accessToken, `/rest/v1/conversations?lead_id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'waiting_human', handoff_reason: parsed.data.reason, updated_at: now }),
        })
        const taskRows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/follow_up_tasks', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            lead_id: leadId,
            assigned_agent_id: parsed.data.assigned_agent_id ?? null,
            task_type: 'handover',
            title: 'Human Conversation Handover',
            description: parsed.data.reason,
            priority: 'high',
          }),
        })
        await deps.recordNotification?.(env, actor.workspaceId, 'handover', 'Human Handover Requested', parsed.data.reason)
        return c.json({ data: { status: 'waiting_human', ai_paused: true, task: taskRows[0] ?? null } })
      }

      const conv = deps.memoryConversations.find(cv => cv.lead_id === leadId && cv.workspace_id === actor.workspaceId)
      if (conv) {
        conv.status = 'waiting_human'
        conv.handoff_reason = parsed.data.reason
        conv.updated_at = now
      }
      const task: FollowUpTaskItem = {
        id: `task-${crypto.randomUUID().slice(0, 8)}`,
        workspace_id: actor.workspaceId,
        lead_id: leadId,
        assigned_agent_id: parsed.data.assigned_agent_id,
        task_type: 'handover',
        title: 'Human Conversation Handover',
        description: parsed.data.reason,
        priority: 'high',
        status: 'open',
        created_at: now,
      }
      memoryTasks.unshift(task)
      await deps.recordNotification?.(env, actor.workspaceId, 'handover', 'Human Handover Requested', parsed.data.reason)
      return c.json({ data: { status: 'waiting_human', ai_paused: true, task } })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/leads/:id/conversation/resume-ai', async (c) => {
    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const now = new Date().toISOString()
      if (configured(env)) {
        await supabaseRequest(env, actor.accessToken, `/rest/v1/conversations?lead_id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'open', updated_at: now }),
        })
        return c.json({ data: { status: 'open', ai_paused: false } })
      }
      const conv = deps.memoryConversations.find(cv => cv.lead_id === leadId && cv.workspace_id === actor.workspaceId)
      if (conv) {
        conv.status = 'open'
        conv.updated_at = now
      }
      return c.json({ data: { status: 'open', ai_paused: false } })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  // ----------------------------------------------------------------------------
  // 6. Appointment Confirmation & Cancellation (Mode B / Mode A)
  // ----------------------------------------------------------------------------
  router.post('/appointments/:id/confirm', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/appointments?id=eq.${id}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ status: 'confirmed', confirmation_source: 'human_operator' }),
        })
        if (!rows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
        return c.json({ data: rows[0] })
      }
      const apt = deps.memoryAppointments.find(a => a.id === id && a.workspace_id === actor.workspaceId)
      if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      apt.status = 'CONFIRMED'
      return c.json({ data: apt })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  router.post('/appointments/:id/cancel', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    const body = await c.req.json().catch(() => ({})) as { reason?: string }
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/appointments?id=eq.${id}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ status: 'cancelled', cancellation_reason: body.reason ?? 'Cancelled by operator', cancelled_at: new Date().toISOString() }),
        })
        if (!rows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
        return c.json({ data: rows[0] })
      }
      const apt = deps.memoryAppointments.find(a => a.id === id && a.workspace_id === actor.workspaceId)
      if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      apt.status = 'CANCELLED'
      return c.json({ data: apt })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  // ----------------------------------------------------------------------------
  // 7. Data-Grounded Conversion Intelligence (Persisted Funnel Diagnostics)
  // ----------------------------------------------------------------------------
  router.get('/analytics/conversion-intelligence', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      let leadsList: Array<{ status: string; stage?: string; source?: string }> = []
      let aptsList: Array<{ status: string }> = []
      if (configured(env)) {
        const [lRows, aRows] = await Promise.all([
          supabaseRequest<Array<{ status: string; stage?: string; source?: string }>>(env, actor.accessToken, `/rest/v1/leads?select=status,stage,source&workspace_id=eq.${actor.workspaceId}`),
          supabaseRequest<Array<{ status: string }>>(env, actor.accessToken, `/rest/v1/appointments?select=status&workspace_id=eq.${actor.workspaceId}`),
        ])
        leadsList = lRows
        aptsList = aRows
      } else {
        leadsList = deps.memoryLeads
          .filter(l => l.workspace_id === actor.workspaceId)
          .map(l => ({ status: String(l.status ?? 'new'), stage: l.stage ? String(l.stage) : undefined, source: l.source ? String(l.source) : undefined }))
        aptsList = deps.memoryAppointments
          .filter(a => a.workspace_id === actor.workspaceId)
          .map(a => ({ status: String(a.status ?? 'PENDING') }))
      }

      const total = leadsList.length
      const qualified = leadsList.filter(l => l.status === 'qualified' || l.status === 'booked' || l.stage === 'QUALIFIED' || l.stage === 'APPOINTMENT_BOOKED').length
      const booked = aptsList.length
      const noShows = aptsList.filter(a => a.status.toUpperCase() === 'NO_SHOW').length
      const attended = aptsList.filter(a => ['COMPLETED', 'VISITED'].includes(a.status.toUpperCase())).length

      const findings: Array<{ problem: string; evidence: string; likely_cause: string; impact: string; recommendation: string }> = []
      if (qualified > booked) {
        findings.push({
          problem: 'Qualified leads not converting to bookings',
          evidence: `${qualified} qualified leads vs ${booked} appointments created`,
          likely_cause: 'Prospects may be dropping off before slot selection or awaiting manual confirmation',
          impact: `${qualified - booked} qualified opportunities without scheduled appointments`,
          recommendation: 'Enable automated slot offers or assign pending booking follow-up tasks within 15 minutes.',
        })
      }
      if (noShows > 0) {
        findings.push({
          problem: 'Missed appointments impacting show-up rate',
          evidence: `${noShows} of ${booked} appointments marked NO_SHOW`,
          likely_cause: 'Insufficient pre-appointment reminders or unconfirmed manual slots',
          impact: `${Math.round((noShows / Math.max(1, booked)) * 100)}% appointment leakage`,
          recommendation: 'Activate AI No-Show Recovery and T-2h reminders.',
        })
      }

      return c.json({
        data: {
          funnel_counts: { enquiries_received: total, qualified, booked, attended, no_shows: noShows },
          findings,
        },
      })
    } catch (error) { return deps.errorResponse(c, error) }
  })

  return router
}
