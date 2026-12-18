import { Hono } from 'hono'
import { z } from 'zod'
import {
  canonicalLeadStages,
  leadArchiveSchema,
  leadDuplicateResolveSchema,
  leadLifecycleUpdateSchema,
  leadUpdateSchema,
  LIFECYCLE_TO_STAGE,
  stageToLegacyStatus,
  type CanonicalLeadStage,
} from '../../packages/contracts/src/index.ts'
import { assertLeadStageTransition, detectLeadLeakage } from '../../packages/workflow-core/src/index.ts'
import { getRequestId, logEvent } from './logger.ts'
import { configured, query, supabaseRequest, type SupabaseEnv } from './supabase.ts'

export type LeadRouteDeps<TEnv extends SupabaseEnv> = {
  localEnv: (env?: TEnv) => TEnv
  requireActor: (
    c: any,
    permission?: string,
    moduleCode?: string
  ) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  errorResponse: (c: any, error: unknown) => Response
  mapLead: (row: Record<string, unknown>) => Record<string, any>
  memoryLeads: Array<Record<string, any>>
  onLeadUpdated?: (params: {
    env: TEnv
    workspaceId: string
    lead: Record<string, any>
    updatedFields: string[]
    accessToken?: string
  }) => Promise<void>
}

export function createLeadRoutes<TEnv extends SupabaseEnv>(deps: LeadRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  // Enhanced Lead Listing: pagination, sorting, filtering & search
  router.get('/leads', async (c) => {
    const queryInput = z
      .object({
        q: z.string().max(160).optional(),
        status: z.enum(['new', 'qualified', 'unqualified', 'contacted', 'booked']).optional(),
        stage: z.enum(canonicalLeadStages).optional(),
        qualification_status: z
          .enum(['pending', 'qualified', 'disqualified', 'needs_more_info', 'needs_human_review'])
          .optional(),
        include_archived: z.enum(['true', 'false']).default('false'),
        sort_by: z.enum(['created_at', 'updated_at', 'last_activity_at', 'recovery_score', 'name']).default('created_at'),
        sort_dir: z.enum(['asc', 'desc']).default('desc'),
        limit: z.coerce.number().int().min(1).max(100).default(25),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .safeParse(c.req.query())
    if (!queryInput.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid lead filters.', requestId: getRequestId(c) } }, 422)
    }

    const env = deps.localEnv(c.env)
    const f = queryInput.data
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      if (configured(env)) {
        const filters: Record<string, string | number | undefined> = {
          select:
            'id,workspace_id,name,email_normalized,phone_normalized,phone,whatsapp_number,company,status,stage,qualification_status,assigned_agent_id,booking_status,preferred_channel,currency,requirements,closure_reason,archived_at,is_duplicate,duplicate_of_id,source,external_source_id,created_at,updated_at,last_activity_at,communication_preferences',
          workspace_id: `eq.${actor.workspaceId}`,
          order: `${f.sort_by}.${f.sort_dir}`,
          limit: f.limit,
          offset: f.offset,
          status: f.status ? `eq.${f.status}` : undefined,
          stage: f.stage ? `eq.${f.stage}` : undefined,
          qualification_status: f.qualification_status ? `eq.${f.qualification_status}` : undefined,
          archived_at: f.include_archived === 'true' ? undefined : 'is.null',
        }
        if (f.q) {
          const safeQ = f.q.replace(/[,()*]/g, ' ').trim()
          if (safeQ) {
            filters.or = `(name.ilike.*${safeQ}*,email_normalized.ilike.*${safeQ}*,company.ilike.*${safeQ}*,phone_normalized.ilike.*${safeQ}*)`
          }
        }
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?${query(filters)}`
        )
        return c.json({
          data: rows.map(deps.mapLead),
          meta: {
            count: rows.length,
            offset: f.offset,
            limit: f.limit,
            has_more: rows.length === f.limit,
          },
        })
      }

      const search = f.q?.toLowerCase().trim()
      const filtered = deps.memoryLeads.filter((lead) => {
        if (lead.workspace_id !== actor.workspaceId) return false
        if (f.include_archived !== 'true' && (lead.archived_at || lead.stage === 'ARCHIVED')) return false
        if (f.status && lead.status !== f.status) return false
        if (f.stage && (lead.stage ?? 'NEW') !== f.stage) return false
        if (f.qualification_status && (lead.qualification_status ?? 'pending') !== f.qualification_status) return false
        if (search) {
          const hay = `${lead.name ?? ''} ${lead.email ?? ''} ${lead.company ?? ''} ${lead.phone ?? ''}`.toLowerCase()
          if (!hay.includes(search)) return false
        }
        return true
      })

      const sorted = [...filtered].sort((a, b) => {
        const av = a[f.sort_by] ?? ''
        const bv = b[f.sort_by] ?? ''
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av).localeCompare(String(bv))
        return f.sort_dir === 'asc' ? cmp : -cmp
      })

      const page = sorted.slice(f.offset, f.offset + f.limit)
      return c.json({
        data: page,
        meta: {
          total: filtered.length,
          count: page.length,
          offset: f.offset,
          limit: f.limit,
          has_more: f.offset + page.length < filtered.length,
          persistence: 'local-demo-memory',
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Update Lead Contact, Business, Requirements & Opt-out Fields
  router.patch('/leads/:id', async (c) => {
    const parsed = leadUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid lead update payload.', fields: parsed.error.flatten().fieldErrors, requestId: getRequestId(c) } },
        422
      )
    }

    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const now = new Date().toISOString()
      const data = parsed.data

      if (configured(env)) {
        const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=id,communication_preferences&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!existingRows[0]) {
          return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
        }
        const prevPrefs = (existingRows[0].communication_preferences ?? {}) as Record<string, unknown>
        const nextPrefs = {
          ...prevPrefs,
          ...(data.service !== undefined ? { service: data.service } : {}),
          ...(data.budget !== undefined ? { budget: data.budget } : {}),
          ...(data.budget_numeric !== undefined ? { budget_numeric: data.budget_numeric } : {}),
          ...(data.location !== undefined ? { location: data.location } : {}),
          ...(data.timeline !== undefined ? { timeline: data.timeline } : {}),
          ...(data.timeline_days !== undefined ? { timeline_days: data.timeline_days } : {}),
          ...(data.financing_status !== undefined ? { financing_status: data.financing_status } : {}),
          ...(data.opt_out !== undefined ? { opted_out: data.opt_out } : {}),
        }

        const patchBody: Record<string, unknown> = {
          updated_at: now,
          last_activity_at: now,
          communication_preferences: nextPrefs,
        }
        if (data.name !== undefined) patchBody.name = data.name
        if (data.email !== undefined) patchBody.email_normalized = data.email.toLowerCase()
        if (data.phone !== undefined) {
          patchBody.phone = data.phone
          patchBody.phone_normalized = data.phone
        }
        if (data.whatsapp_number !== undefined) patchBody.whatsapp_number = data.whatsapp_number
        if (data.company !== undefined) patchBody.company = data.company
        if (data.requirements !== undefined) patchBody.requirements = data.requirements
        if (data.currency !== undefined) patchBody.currency = data.currency
        if (data.preferred_channel !== undefined) patchBody.preferred_channel = data.preferred_channel
        if (data.opt_out !== undefined) patchBody.opt_out = data.opt_out
        if (data.next_action_due_at !== undefined) patchBody.next_action_due_at = data.next_action_due_at
        if (data.budget !== undefined) patchBody.budget_range = data.budget
        if (data.budget_numeric !== undefined) patchBody.budget_numeric = data.budget_numeric
        if (data.location !== undefined) patchBody.location_preference = data.location
        if (data.timeline !== undefined) patchBody.purchase_timeline = data.timeline
        if (data.timeline_days !== undefined) patchBody.timeline_days = data.timeline_days
        if (data.financing_status !== undefined) patchBody.financing_status = data.financing_status

        const updatedRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify(patchBody),
          }
        )

        await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            lead_id: leadId,
            activity_type: data.opt_out === true ? 'lead.opt_out_recorded' : 'lead.updated',
            details: { updated_fields: Object.keys(data) },
            actor_type: actor.isPlatformAdmin ? 'admin' : 'user',
            actor_id: actor.userId,
          }),
        })

        const mapped = deps.mapLead(updatedRows[0] ?? existingRows[0])
        const qualFields = ['service', 'budget', 'budget_numeric', 'location', 'timeline', 'timeline_days', 'financing_status', 'requirements', 'notes']
        if (deps.onLeadUpdated && Object.keys(data).some((k) => qualFields.includes(k))) {
          await deps.onLeadUpdated({
            env,
            workspaceId: actor.workspaceId,
            lead: mapped,
            updatedFields: Object.keys(data),
            accessToken: actor.accessToken,
          })
        }
        return c.json({ data: mapped })
      }

      const lead = deps.memoryLeads.find((l) => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) {
        return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
      }
      Object.assign(lead, {
        ...data,
        ...(data.email ? { email: data.email.toLowerCase() } : {}),
        updated_at: now,
        last_activity_at: now,
      })
      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: data.opt_out === true ? 'OPT_OUT_RECORDED' : 'LEAD_UPDATED',
        details: `Updated fields: ${Object.keys(data).join(', ')}`,
        created_at: now,
        actor: actor.userId,
      })
      const qualFields = ['service', 'budget', 'budget_numeric', 'location', 'timeline', 'timeline_days', 'financing_status', 'requirements', 'notes']
      if (deps.onLeadUpdated && Object.keys(data).some((k) => qualFields.includes(k))) {
        await deps.onLeadUpdated({
          env,
          workspaceId: actor.workspaceId,
          lead,
          updatedFields: Object.keys(data),
          accessToken: actor.accessToken,
        })
      }
      return c.json({ data: lead })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Validated Lifecycle State Transition (supports canonical stage, lifecycle_state, and authorized admin override)
  router.post('/leads/:id/lifecycle', async (c) => {
    const parsed = leadLifecycleUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success || (!parsed.data.stage && !parsed.data.lifecycle_state)) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Provide a valid stage or lifecycle_state.', requestId: getRequestId(c) } },
        422
      )
    }

    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    const targetStage: CanonicalLeadStage =
      parsed.data.stage ?? LIFECYCLE_TO_STAGE[parsed.data.lifecycle_state!]
    const wantsOverride = parsed.data.override === true

    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      if (wantsOverride && !actor.isPlatformAdmin && actor.role !== 'workspace_owner') {
        return c.json(
          { error: { code: 'PERMISSION_DENIED', message: 'Only workspace owners or platform admins can override lifecycle transitions.', requestId: getRequestId(c) } },
          403
        )
      }
      if (wantsOverride && (!parsed.data.reason || parsed.data.reason.trim().length < 5)) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Administrative lifecycle override requires a reason of at least 5 characters.', requestId: getRequestId(c) } },
          422
        )
      }

      const now = new Date().toISOString()
      const nextStatus = stageToLegacyStatus(targetStage)

      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=id,workspace_id,status,stage,stage_history&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!rows[0]) {
          return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
        }
        const currentStage = (rows[0].stage as CanonicalLeadStage) || 'NEW'
        if (!wantsOverride) {
          try {
            assertLeadStageTransition(currentStage, targetStage)
          } catch (err) {
            return c.json(
              {
                error: {
                  code: 'INVALID_STAGE_TRANSITION',
                  message: err instanceof Error ? err.message : 'Invalid lead lifecycle transition.',
                  requestId: getRequestId(c),
                },
              },
              409
            )
          }
        }

        const prevHistory = Array.isArray(rows[0].stage_history) ? rows[0].stage_history : []
        const nextHistory = [
          ...prevHistory,
          {
            from: currentStage,
            to: targetStage,
            at: now,
            actor_id: actor.userId,
            override: wantsOverride,
            reason: parsed.data.reason ?? 'Lifecycle transition',
          },
        ]

        const updatedRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              stage: targetStage,
              stage_entered_at: now,
              stage_history: nextHistory,
              status: nextStatus,
              last_activity_at: now,
              updated_at: now,
              ...(targetStage === 'ARCHIVED' ? { archived_at: now, closure_reason: parsed.data.reason ?? null } : {}),
            }),
          }
        )

        await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            lead_id: leadId,
            activity_type: wantsOverride ? 'lead.lifecycle_overridden' : 'lead.status_changed',
            details: {
              from_stage: currentStage,
              to_stage: targetStage,
              lifecycle_state: parsed.data.lifecycle_state ?? null,
              status: nextStatus,
              override: wantsOverride,
              reason: parsed.data.reason ?? null,
            },
            actor_type: actor.isPlatformAdmin ? 'admin' : 'user',
            actor_id: actor.userId,
          }),
        })

        return c.json({ data: deps.mapLead(updatedRows[0] ?? rows[0]) })
      }

      const lead = deps.memoryLeads.find((l) => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) {
        return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
      }
      const currentStage = (lead.stage ?? 'NEW') as CanonicalLeadStage
      if (!wantsOverride) {
        try {
          assertLeadStageTransition(currentStage, targetStage)
        } catch (err) {
          return c.json(
            {
              error: {
                code: 'INVALID_STAGE_TRANSITION',
                message: err instanceof Error ? err.message : 'Invalid lead lifecycle transition.',
                requestId: getRequestId(c),
              },
            },
            409
          )
        }
      }

      lead.stage_history = lead.stage_history ?? []
      lead.stage_history.push({
        from: currentStage,
        to: targetStage,
        at: now,
        actor_id: actor.userId,
        override: wantsOverride,
        reason: parsed.data.reason ?? 'Lifecycle transition',
      })
      lead.stage = targetStage
      lead.stage_entered_at = now
      lead.status = nextStatus
      lead.last_activity_at = now
      lead.updated_at = now
      if (targetStage === 'ARCHIVED') {
        lead.archived_at = now
        lead.closure_reason = parsed.data.reason ?? null
      }
      lead.leakage_status = detectLeadLeakage({
        stage: targetStage,
        secondsToFirstResponse: 45,
        hoursInCurrentStage: 0,
        appointmentStatus: targetStage === 'NO_SHOW' ? 'no_show' : targetStage === 'APPOINTMENT_BOOKED' ? 'booked' : 'none',
        hasRecovered: ['RECOVERY_FOLLOW_UP', 'RESCHEDULED', 'APPOINTMENT_BOOKED'].includes(targetStage),
      })
      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: wantsOverride ? 'LIFECYCLE_OVERRIDDEN' : 'STATUS_CHANGED',
        details: `${currentStage} -> ${targetStage}${parsed.data.reason ? ` (${parsed.data.reason})` : ''}`,
        created_at: now,
        actor: actor.userId,
      })

      return c.json({ data: lead })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Archive Lead
  router.post('/leads/:id/archive', async (c) => {
    const parsed = leadArchiveSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid archive reason.', requestId: getRequestId(c) } }, 422)
    }
    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const now = new Date().toISOString()

      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=id,stage&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!rows[0]) {
          return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
        }
        const updatedRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              stage: 'ARCHIVED',
              stage_entered_at: now,
              archived_at: now,
              closure_reason: parsed.data.reason,
              last_activity_at: now,
              updated_at: now,
            }),
          }
        )
        await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            lead_id: leadId,
            activity_type: 'lead.archived',
            details: { previous_stage: rows[0].stage ?? 'NEW', reason: parsed.data.reason },
            actor_type: actor.isPlatformAdmin ? 'admin' : 'user',
            actor_id: actor.userId,
          }),
        })
        return c.json({ data: deps.mapLead(updatedRows[0] ?? rows[0]) })
      }

      const lead = deps.memoryLeads.find((l) => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) {
        return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
      }
      const prevStage = lead.stage ?? 'NEW'
      lead.stage = 'ARCHIVED'
      lead.archived_at = now
      lead.closure_reason = parsed.data.reason
      lead.last_activity_at = now
      lead.updated_at = now
      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: 'LEAD_ARCHIVED',
        details: `Archived from ${prevStage}. Reason: ${parsed.data.reason}`,
        created_at: now,
        actor: actor.userId,
      })
      return c.json({ data: lead })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Retrieve Authoritative Append-Only Activity History
  router.get('/leads/:id/activities', async (c) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .safeParse(c.req.query())
    if (!q.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid pagination parameters.', requestId: getRequestId(c) } }, 422)
    }

    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      if (configured(env)) {
        const leadRows = await supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=id&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!leadRows[0]) {
          return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
        }
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/lead_activities?select=id,workspace_id,lead_id,activity_type,details,actor_type,actor_id,created_by,created_at&workspace_id=eq.${actor.workspaceId}&lead_id=eq.${encodeURIComponent(leadId)}&order=created_at.desc&limit=${q.data.limit}&offset=${q.data.offset}`
        )
        return c.json({ data: rows, meta: { count: rows.length, limit: q.data.limit, offset: q.data.offset } })
      }

      const lead = deps.memoryLeads.find((l) => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) {
        return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
      }
      const logs = Array.isArray(lead.activity_logs) ? lead.activity_logs : []
      const page = logs.slice(q.data.offset, q.data.offset + q.data.limit)
      return c.json({ data: page, meta: { total: logs.length, count: page.length, limit: q.data.limit, offset: q.data.offset } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Safe Workspace-Scoped Duplicate Resolution
  router.post('/leads/:id/resolve-duplicate', async (c) => {
    const parsed = leadDuplicateResolveSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid duplicate resolution action.', requestId: getRequestId(c) } }, 422)
    }
    const env = deps.localEnv(c.env)
    const leadId = c.req.param('id')
    const { action, canonical_lead_id, reason } = parsed.data

    if ((action === 'link' || action === 'merge') && (!canonical_lead_id || canonical_lead_id === leadId)) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Provide a distinct canonical_lead_id in the same workspace.', requestId: getRequestId(c) } },
        422
      )
    }

    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const now = new Date().toISOString()

      if (configured(env)) {
        const leadRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=*&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!leadRows[0]) {
          return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
        }

        if (action === 'dismiss') {
          const updated = await supabaseRequest<Array<Record<string, unknown>>>(
            env,
            actor.accessToken,
            `/rest/v1/leads?id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}`,
            {
              method: 'PATCH',
              headers: { Prefer: 'return=representation' },
              body: JSON.stringify({ is_duplicate: false, duplicate_of_id: null, updated_at: now }),
            }
          )
          await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              workspace_id: actor.workspaceId,
              lead_id: leadId,
              activity_type: 'lead.duplicate_dismissed',
              details: { reason: reason ?? 'Confirmed distinct enquiry' },
              actor_type: actor.isPlatformAdmin ? 'admin' : 'user',
              actor_id: actor.userId,
            }),
          })
          return c.json({ data: { action: 'dismiss', lead: deps.mapLead(updated[0] ?? leadRows[0]) } })
        }

        // Verify canonical_lead_id belongs to the SAME workspace (cross-tenant protection)
        const canonicalRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=*&id=eq.${encodeURIComponent(canonical_lead_id!)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!canonicalRows[0]) {
          return c.json({ error: { code: 'CANONICAL_LEAD_NOT_FOUND', message: 'Canonical lead not found in this workspace.', requestId: getRequestId(c) } }, 404)
        }

        const updated = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              is_duplicate: true,
              duplicate_of_id: canonical_lead_id,
              ...(action === 'merge' ? { stage: 'ARCHIVED', archived_at: now, closure_reason: reason ?? `Merged into ${canonical_lead_id}` } : {}),
              updated_at: now,
            }),
          }
        )

        await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            lead_id: canonical_lead_id,
            activity_type: action === 'merge' ? 'lead.duplicate_merged' : 'lead.duplicate_linked',
            details: { duplicate_lead_id: leadId, reason: reason ?? null },
            actor_type: actor.isPlatformAdmin ? 'admin' : 'user',
            actor_id: actor.userId,
          }),
        })

        return c.json({ data: { action, canonical_lead_id, lead: deps.mapLead(updated[0] ?? leadRows[0]) } })
      }

      const lead = deps.memoryLeads.find((l) => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) {
        return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.', requestId: getRequestId(c) } }, 404)
      }
      if (action === 'dismiss') {
        lead.is_duplicate = false
        lead.duplicate_of_id = null
        lead.updated_at = now
        return c.json({ data: { action: 'dismiss', lead } })
      }
      const canonical = deps.memoryLeads.find((l) => l.id === canonical_lead_id && l.workspace_id === actor.workspaceId)
      if (!canonical) {
        return c.json({ error: { code: 'CANONICAL_LEAD_NOT_FOUND', message: 'Canonical lead not found in this workspace.', requestId: getRequestId(c) } }, 404)
      }
      lead.is_duplicate = true
      lead.duplicate_of_id = canonical.id
      lead.updated_at = now
      if (action === 'merge') {
        lead.stage = 'ARCHIVED'
        lead.archived_at = now
        lead.closure_reason = reason ?? `Merged into ${canonical.id}`
      }
      canonical.activity_logs = canonical.activity_logs ?? []
      canonical.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: action === 'merge' ? 'DUPLICATE_MERGED' : 'DUPLICATE_LINKED',
        details: `${action === 'merge' ? 'Merged' : 'Linked'} duplicate lead ${lead.id}`,
        created_at: now,
        actor: actor.userId,
      })
      return c.json({ data: { action, canonical_lead_id: canonical.id, lead } })
    } catch (error) {
      logEvent('error', 'lead_duplicate_resolution_failed', { requestId: getRequestId(c), leadId, error })
      return deps.errorResponse(c, error)
    }
  })

  return router
}
