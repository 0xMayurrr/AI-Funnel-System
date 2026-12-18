import { Hono } from 'hono'
import { calculateAvailableSlots, getWorkspaceBookingConfig, type ActiveAppointmentWindow, type WorkspaceBookingConfig } from './booking.ts'
import {
  assertCalendarEntitlement,
  calendarAssistantRequestSchema,
  calendarEntitlementUpdateSchema,
  generateSmartSlotRecommendations,
  getCalendarEntitlement,
  loadWorkspaceAppointments,
  memoryCalendarUsageLogs,
  recordCalendarUsage,
  scoreNoShowRisk,
  smartSchedulingRequestSchema,
  upsertCalendarEntitlement,
} from './calendar-engine.ts'
import { resolveApprovedBusinessDnaSnapshot, type MemoryDnaProfileRecord, type MemoryDnaVersionRecord } from './dna-snapshot.ts'
import { getRequestId } from './logger.ts'
import { configured, supabaseRequest, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'

export type CalendarRouteDeps<TEnv extends PrivilegedEnv> = {
  localEnv: (env?: TEnv) => TEnv
  requireActor: (
    c: any,
    permission?: string,
    moduleCode?: string
  ) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  requireAdmin: (c: any) => Promise<{ userId: string; accessToken: string }>
  errorResponse: (c: any, error: unknown) => Response
  memoryBookingConfigs: Record<string, WorkspaceBookingConfig>
  memoryAppointments: Array<Record<string, any>>
  memoryLeads: Array<Record<string, any>>
  memoryQualifications: Array<Record<string, any>>
  memoryConversations: Array<Record<string, any>>
  memoryDna: Record<string, MemoryDnaProfileRecord>
  memoryDnaVersions: Record<string, MemoryDnaVersionRecord[]>
}

export function createCalendarRoutes<TEnv extends PrivilegedEnv>(deps: CalendarRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  // 1. Client: Check Workspace Entitlement (always safe to read so UI knows whether B Calendar is active)
  router.get('/b-calendar/entitlement', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      const ent = await getCalendarEntitlement(env, actor.workspaceId)
      return c.json({ data: ent })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 2. Client: Calendar Management View (Day / Week / Month + Google Calendar integration status)
  router.get('/b-calendar/view', async (c) => {
    const env = deps.localEnv(c.env)
    const mode = (c.req.query('mode') ?? 'week') as 'day' | 'week' | 'month'
    const anchorDate = c.req.query('date') ?? new Date().toISOString().slice(0, 10)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      const ent = await assertCalendarEntitlement(env, actor.workspaceId)
      const config = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs)
      const appointments = await loadWorkspaceAppointments(env, actor.accessToken, actor.workspaceId, deps.memoryAppointments)

      const start = new Date(`${anchorDate}T00:00:00.000Z`)
      const spanDays = mode === 'day' ? 1 : mode === 'month' ? 30 : 7
      const end = new Date(start.getTime() + spanDays * 86400000)

      const filtered = appointments.filter((a) => {
        const ts = a.start_time ?? a.scheduled_at
        if (!ts) return false
        const t = new Date(ts).getTime()
        return t >= start.getTime() && t < end.getTime()
      })

      await recordCalendarUsage(env, actor.workspaceId, 'calendar_view', actor.userId, { mode, date: anchorDate })

      return c.json({
        data: {
          mode,
          anchor_date: anchorDate,
          range_start: start.toISOString(),
          range_end: end.toISOString(),
          timezone: config.timezone,
          entitlement: ent,
          google_calendar: {
            enabled_in_entitlement: ent.features.google_calendar_sync,
            connected: false,
            mode: ent.features.google_calendar_sync ? 'oauth_ready' : 'disabled',
          },
          appointments: filtered,
          summary: {
            total: filtered.length,
            confirmed: filtered.filter((a) => a.status === 'confirmed').length,
            pending: filtered.filter((a) => a.status === 'pending').length,
            cancelled: filtered.filter((a) => a.status === 'cancelled').length,
          },
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 3. Client: AI Smart Scheduling
  router.post('/b-calendar/smart-scheduling', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = smartSchedulingRequestSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid smart scheduling parameters.', requestId: getRequestId(c) } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      await assertCalendarEntitlement(env, actor.workspaceId, { featureKey: 'smart_scheduling', requireAi: true })
      const fromDate = parsed.data.from_date ?? new Date().toISOString().slice(0, 10)
      const result = await generateSmartSlotRecommendations({
        env,
        accessToken: actor.accessToken,
        workspaceId: actor.workspaceId,
        leadId: parsed.data.lead_id,
        appointmentType: parsed.data.appointment_type,
        fromDate,
        daysAhead: parsed.data.days_ahead,
        memoryBookingConfigs: deps.memoryBookingConfigs,
        memoryAppointments: deps.memoryAppointments,
        memoryLeads: deps.memoryLeads,
        memoryQualifications: deps.memoryQualifications,
        memoryDna: deps.memoryDna,
        memoryDnaVersions: deps.memoryDnaVersions,
      })
      await recordCalendarUsage(env, actor.workspaceId, 'smart_scheduling', actor.userId, { lead_id: parsed.data.lead_id ?? null })
      return c.json({ data: result })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 4. Client: AI Calendar Assistant (Natural Language Q&A over live workspace schedule)
  router.post('/b-calendar/assistant', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = calendarAssistantRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid question for the Calendar Assistant.', requestId: getRequestId(c) } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      await assertCalendarEntitlement(env, actor.workspaceId, { featureKey: 'ai_assistant', requireAi: true })

      const targetDate = parsed.data.date ?? new Date().toISOString().slice(0, 10)
      const appointments = await loadWorkspaceAppointments(env, actor.accessToken, actor.workspaceId, deps.memoryAppointments)
      const config = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs)
      const dayApts = appointments.filter((a) => String(a.start_time ?? a.scheduled_at ?? '').startsWith(targetDate))
      const pendingApts = appointments.filter((a) => a.status === 'pending')
      const q = parsed.data.question.toLowerCase()

      let answer = `On ${targetDate} (${config.timezone}), you have ${dayApts.length} appointment(s) scheduled and ${pendingApts.length} total pending confirmation(s).`
      const highlights: string[] = []

      if (q.includes('pending') || q.includes('confirm')) {
        answer = `There are ${pendingApts.length} appointment(s) awaiting confirmation.`
        for (const a of pendingApts.slice(0, 5)) {
          highlights.push(`${a.title ?? 'Appointment'} at ${a.start_time ?? a.scheduled_at} (${a.booking_reference ?? a.id.slice(0, 8)})`)
        }
      } else if (q.includes('free') || q.includes('slot') || q.includes('avail')) {
        const activeWindows: ActiveAppointmentWindow[] = appointments
          .filter((a) => ['pending', 'confirmed', 'rescheduled'].includes(a.status) && (a.start_time || a.scheduled_at))
          .map((a) => {
            const start = String(a.start_time ?? a.scheduled_at)
            const end = a.end_time ? String(a.end_time) : new Date(new Date(start).getTime() + 30 * 60000).toISOString()
            return { id: a.id, start_time: start, end_time: end, status: a.status }
          })
        const slots = calculateAvailableSlots({ config, startDate: targetDate, days: 1, existingAppointments: activeWindows })
        answer = `Found ${slots.length} open slot(s) on ${targetDate} (${config.timezone}).`
        for (const s of slots.slice(0, 5)) {
          highlights.push(`${s.start_time_utc} – ${s.end_time_utc}`)
        }
      } else if (q.includes('no-show') || q.includes('risk')) {
        const risky = appointments
          .filter((a) => ['pending', 'confirmed', 'rescheduled'].includes(a.status))
          .map((a) => ({ a, risk: scoreNoShowRisk(a) }))
          .filter((x) => x.risk.risk_level !== 'low')
        answer = `Identified ${risky.length} upcoming appointment(s) with medium/high no-show risk.`
        for (const r of risky.slice(0, 5)) {
          highlights.push(`${r.a.title ?? 'Appointment'} (${r.risk.risk_level.toUpperCase()}): ${r.risk.recommended_action}`)
        }
      } else {
        for (const a of dayApts.slice(0, 5)) {
          highlights.push(`${a.status.toUpperCase()} · ${a.title ?? 'Appointment'} at ${a.start_time ?? a.scheduled_at}`)
        }
      }

      await recordCalendarUsage(env, actor.workspaceId, 'ai_assistant', actor.userId, { question: parsed.data.question.slice(0, 80) })
      return c.json({
        data: {
          answer,
          date: targetDate,
          timezone: config.timezone,
          highlights,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 5. Client: Appointment Intelligence (Lead + DNA + Qualification + Conversation + Next Action)
  router.get('/b-calendar/appointments/:id/intelligence', async (c) => {
    const env = deps.localEnv(c.env)
    const aptId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      await assertCalendarEntitlement(env, actor.workspaceId, { featureKey: 'appointment_intelligence' })

      const appointments = await loadWorkspaceAppointments(env, actor.accessToken, actor.workspaceId, deps.memoryAppointments)
      const apt = appointments.find((a) => a.id === aptId)
      if (!apt) return c.json({ error: { code: 'NOT_FOUND', message: 'Appointment not found.' } }, 404)

      let lead: Record<string, unknown> | null = null
      let qualification: Record<string, unknown> | null = null
      let conversationMessages: Array<Record<string, unknown>> = []

      if (!configured(env)) {
        lead = deps.memoryLeads.find((l) => l.id === apt.lead_id && l.workspace_id === actor.workspaceId) ?? null
        qualification = deps.memoryQualifications.find((q) => q.lead_id === apt.lead_id && q.workspace_id === actor.workspaceId) ?? null
        const conv = deps.memoryConversations.find((cv) => cv.lead_id === apt.lead_id && cv.workspace_id === actor.workspaceId)
        if (conv && Array.isArray(conv.messages)) conversationMessages = conv.messages.slice(-5)
      } else {
        const lRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=id,name,email_normalized,phone,source,status,communication_preferences,created_at&id=eq.${encodeURIComponent(apt.lead_id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=1`
        ).catch(() => [])
        lead = lRows[0] ?? null
        const qRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/qualification_results?select=*&lead_id=eq.${encodeURIComponent(apt.lead_id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&order=evaluated_at.desc&limit=1`
        ).catch(() => [])
        qualification = qRows[0] ?? null
        const cRows = await supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/conversations?select=id&lead_id=eq.${encodeURIComponent(apt.lead_id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=1`
        ).catch(() => [])
        if (cRows[0]?.id) {
          conversationMessages = await supabaseRequest<Array<Record<string, unknown>>>(
            env,
            actor.accessToken,
            `/rest/v1/conversation_messages?select=id,sender,body,created_at&conversation_id=eq.${encodeURIComponent(cRows[0].id)}&order=created_at.desc&limit=5`
          ).catch(() => [])
        }
      }

      const dna = await resolveApprovedBusinessDnaSnapshot({
        env,
        accessToken: actor.accessToken,
        workspaceId: actor.workspaceId,
        memoryBusinessDna: deps.memoryDna,
        memoryBusinessDnaVersions: deps.memoryDnaVersions,
      }).catch(() => ({ ok: false as const, version: null, status: 'missing' }))

      const risk = scoreNoShowRisk(apt, typeof qualification?.score === 'number' ? qualification.score : null)
      const nextAction =
        apt.status === 'pending'
          ? 'Confirm appointment with prospect and send agenda.'
          : risk.risk_level === 'high'
            ? risk.recommended_action
            : 'Prepare consultation brief using Business DNA & qualification notes.'

      await recordCalendarUsage(env, actor.workspaceId, 'appointment_intelligence', actor.userId, { appointment_id: aptId })
      return c.json({
        data: {
          appointment: apt,
          lead,
          qualification,
          business_dna: { approved: dna.ok, version: dna.version ?? null },
          recent_messages: conversationMessages,
          no_show_risk: risk,
          recommended_next_action: nextAction,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 6. Client: AI No-Show Intelligence
  router.get('/b-calendar/no-show-intelligence', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      await assertCalendarEntitlement(env, actor.workspaceId, { featureKey: 'no_show_intelligence', requireAi: true })

      const appointments = await loadWorkspaceAppointments(env, actor.accessToken, actor.workspaceId, deps.memoryAppointments)
      const upcoming = appointments.filter((a) => ['pending', 'confirmed', 'rescheduled'].includes(a.status))
      const assessed = upcoming.map((apt) => ({
        appointment_id: apt.id,
        lead_id: apt.lead_id,
        title: apt.title ?? 'Appointment',
        start_time: apt.start_time ?? apt.scheduled_at,
        status: apt.status,
        ...scoreNoShowRisk(apt),
      }))
      assessed.sort((a, b) => b.risk_score - a.risk_score)
      await recordCalendarUsage(env, actor.workspaceId, 'no_show_intelligence', actor.userId, { assessed_count: assessed.length })
      return c.json({
        data: {
          high_risk_count: assessed.filter((a) => a.risk_level === 'high').length,
          medium_risk_count: assessed.filter((a) => a.risk_level === 'medium').length,
          assessments: assessed,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 7. Client: AI Daily Briefing
  router.get('/b-calendar/daily-briefing', async (c) => {
    const env = deps.localEnv(c.env)
    const date = c.req.query('date') ?? new Date().toISOString().slice(0, 10)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      await assertCalendarEntitlement(env, actor.workspaceId, { featureKey: 'daily_briefing', requireAi: true })

      const appointments = await loadWorkspaceAppointments(env, actor.accessToken, actor.workspaceId, deps.memoryAppointments)
      const dayApts = appointments.filter((a) => String(a.start_time ?? a.scheduled_at ?? '').startsWith(date))
      const pendingConfirmations = dayApts.filter((a) => a.status === 'pending')
      const confirmed = dayApts.filter((a) => a.status === 'confirmed')
      const highRisk = dayApts.filter((a) => scoreNoShowRisk(a).risk_level === 'high')

      const recommendedActions: string[] = []
      if (pendingConfirmations.length > 0) {
        recommendedActions.push(`Follow up on ${pendingConfirmations.length} pending confirmation(s) for ${date}.`)
      }
      if (highRisk.length > 0) {
        recommendedActions.push(`Send preventive check-in to ${highRisk.length} high no-show risk appointment(s).`)
      }
      if (dayApts.length === 0) {
        recommendedActions.push('No appointments scheduled today — share available smart slots with qualified leads.')
      }

      const summary = `${date}: ${dayApts.length} total appointment(s) (${confirmed.length} confirmed, ${pendingConfirmations.length} pending confirmation, ${highRisk.length} high no-show risk).`

      if (configured(env)) {
        await supabaseServiceRequest(env, '/rest/v1/calendar_briefings', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            briefing_date: date,
            summary,
            metrics: { total: dayApts.length, confirmed: confirmed.length, pending: pendingConfirmations.length, high_risk: highRisk.length },
            recommended_actions: recommendedActions,
          }),
        }).catch(() => {})
      }

      await recordCalendarUsage(env, actor.workspaceId, 'daily_briefing', actor.userId, { date })
      return c.json({
        data: {
          date,
          summary,
          metrics: {
            total_appointments: dayApts.length,
            confirmed: confirmed.length,
            pending_confirmations: pendingConfirmations.length,
            high_no_show_risk: highRisk.length,
          },
          appointments: dayApts,
          recommended_actions: recommendedActions,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 8. Client: Calendar Optimisation
  router.get('/b-calendar/optimisation', async (c) => {
    const env = deps.localEnv(c.env)
    const date = c.req.query('date') ?? new Date().toISOString().slice(0, 10)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      await assertCalendarEntitlement(env, actor.workspaceId, { featureKey: 'calendar_optimisation' })

      const config = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs)
      const appointments = await loadWorkspaceAppointments(env, actor.accessToken, actor.workspaceId, deps.memoryAppointments)
      const activeWindows: ActiveAppointmentWindow[] = appointments
        .filter((a) => ['pending', 'confirmed', 'rescheduled'].includes(a.status) && (a.start_time || a.scheduled_at))
        .map((a) => {
          const start = String(a.start_time ?? a.scheduled_at)
          const end = a.end_time ? String(a.end_time) : new Date(new Date(start).getTime() + 30 * 60000).toISOString()
          return { id: a.id, start_time: start, end_time: end, status: a.status }
        })

      const dayActive = activeWindows.filter((w) => w.start_time.startsWith(date))
      const openSlots = calculateAvailableSlots({ config, startDate: date, days: 1, existingAppointments: activeWindows })
      const totalCapacity = dayActive.length + openSlots.length
      const utilisationPct = totalCapacity > 0 ? Math.round((dayActive.length / totalCapacity) * 100) : 0

      // Detect overlapping or tight-buffer conflicts
      const sorted = [...dayActive].sort((a, b) => a.start_time.localeCompare(b.start_time))
      const conflicts: Array<{ first_id: string; second_id: string; reason: string }> = []
      for (let i = 1; i < sorted.length; i++) {
        const prevEnd = new Date(sorted[i - 1].end_time ?? sorted[i - 1].start_time).getTime()
        const currStart = new Date(sorted[i].start_time).getTime()
        if (currStart < prevEnd) {
          conflicts.push({ first_id: sorted[i - 1].id, second_id: sorted[i].id, reason: 'Overlapping appointment window' })
        }
      }

      const recommendations: string[] = []
      if (utilisationPct < 40 && openSlots.length > 0) {
        recommendations.push(`Calendar utilisation on ${date} is ${utilisationPct}% with ${openSlots.length} open slots — offer prime slots to qualified leads.`)
      }
      if (conflicts.length > 0) {
        recommendations.push(`Resolve ${conflicts.length} scheduling conflict(s) detected on ${date}.`)
      }
      if (recommendations.length === 0) {
        recommendations.push(`Calendar utilisation is healthy (${utilisationPct}%) with zero conflicts.`)
      }

      await recordCalendarUsage(env, actor.workspaceId, 'calendar_optimisation', actor.userId, { date, utilisationPct })
      return c.json({
        data: {
          date,
          timezone: config.timezone,
          booked_count: dayActive.length,
          open_slots_count: openSlots.length,
          utilisation_percent: utilisationPct,
          conflicts,
          empty_slots_sample: openSlots.slice(0, 6),
          recommendations,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // =========================================================================
  // ADMIN PORTAL — CENTRAL FEATURE ENTITLEMENT & USAGE CONTROL
  // =========================================================================

  router.get('/admin/b-calendar/entitlements', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        return c.json({
          data: {
            entitlements: Object.values(deps.memoryBookingConfigs),
            usage_logs: memoryCalendarUsageLogs.slice(0, 50),
          },
        })
      }
      const rows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        '/rest/v1/calendar_entitlements?select=*&order=updated_at.desc'
      )
      const usage = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        '/rest/v1/calendar_usage_logs?select=*&order=created_at.desc&limit=50'
      ).catch(() => [])
      return c.json({ data: { entitlements: rows, usage_logs: usage } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/admin/b-calendar/entitlements/:workspaceId', async (c) => {
    const env = deps.localEnv(c.env)
    const wsId = c.req.param('workspaceId')
    try {
      await deps.requireAdmin(c)
      const ent = await getCalendarEntitlement(env, wsId)
      const usageCount = !configured(env)
        ? memoryCalendarUsageLogs.filter((u) => u.workspace_id === wsId).length
        : (
            await supabaseServiceRequest<Array<{ id: string }>>(
              env,
              `/rest/v1/calendar_usage_logs?select=id&workspace_id=eq.${encodeURIComponent(wsId)}&limit=100`
            ).catch(() => [])
          ).length
      return c.json({ data: { entitlement: ent, recent_usage_count: usageCount } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.put('/admin/b-calendar/entitlements/:workspaceId', async (c) => {
    const env = deps.localEnv(c.env)
    const wsId = c.req.param('workspaceId')
    const parsed = calendarEntitlementUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid Buildicy Calendar entitlement payload.', details: parsed.error.flatten(), requestId: getRequestId(c) } },
        422
      )
    }
    try {
      const actor = await deps.requireAdmin(c)
      const updated = await upsertCalendarEntitlement(env, wsId, actor.userId, parsed.data)
      return c.json({ data: updated })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  return router
}
