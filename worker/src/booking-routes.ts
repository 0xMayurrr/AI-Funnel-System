import { Hono } from 'hono'
import { z } from 'zod'
import {
  bookingConfigPutSchema,
  bookingSettingsSchema,
  calculateAvailableSlots,
  DEFAULT_BOOKING_SETTINGS,
  getWorkspaceBookingConfig,
  listAppointmentHistory,
  normalizeAppointmentStatus,
  recordAppointmentHistory,
  validateAppointmentTransition,
  type ActiveAppointmentWindow,
  type AppointmentHistoryRecord,
  type WorkspaceBookingConfig,
} from './booking.ts'
import { getRequestId } from './logger.ts'
import {
  cancelEntityScheduledActions,
  scheduleAppointmentReminders,
  type ReminderConfig,
  type ScheduledActionRecord,
} from './scheduler.ts'
import { getWorkspaceReminderConfig } from './scheduler-routes.ts'
import { configured, query, supabaseRequest, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'

export type BookingRouteDeps<TEnv extends PrivilegedEnv> = {
  localEnv: (env?: TEnv) => TEnv
  requireActor: (
    c: any,
    permission?: string,
    moduleCode?: string
  ) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  requireAdmin: (c: any) => Promise<{ userId: string; accessToken: string }>
  errorResponse: (c: any, error: unknown) => Response
  memoryBookingConfigs: Record<string, WorkspaceBookingConfig>
  memoryReminderConfigs: Record<string, ReminderConfig>
  memoryAppointments: Array<Record<string, any>>
  memoryAppointmentHistory: AppointmentHistoryRecord[]
  memoryScheduledActions: ScheduledActionRecord[]
  recordNotification: (
    env: TEnv,
    workspaceId: string,
    type: string,
    title: string,
    body: string,
    options?: {
      recipientScope?: 'workspace' | 'admin' | 'all'
      entityType?: string | null
      entityId?: string | null
      idempotencyKey?: string | null
      requestId?: string
    }
  ) => Promise<void>
}

export function createBookingRoutes<TEnv extends PrivilegedEnv>(deps: BookingRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  // --------------------------------------------------------------------------
  // 1. Workspace Booking Configuration
  // --------------------------------------------------------------------------
  router.get('/booking/config', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      const config = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs)
      return c.json({ data: config })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.put('/booking/config', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = bookingConfigPutSchema.safeParse(body)
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid booking configuration.',
            fields: parsed.error.flatten().fieldErrors,
            requestId: getRequestId(c),
          },
        },
        422
      )
    }

    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.manage', 'ai_funnel')
      const existing = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs)
      const targetUrl = parsed.data.booking_url ?? parsed.data.url ?? existing.booking_url
      const mergedSettings = bookingSettingsSchema.parse({
        ...existing.booking_settings,
        ...(parsed.data.booking_settings ?? {}),
      })
      const nextTimezone = parsed.data.timezone ?? existing.timezone
      const nextActive = parsed.data.active ?? existing.active

      if (!configured(env)) {
        const updated: WorkspaceBookingConfig = {
          ...existing,
          workspace_id: actor.workspaceId,
          booking_url: targetUrl,
          timezone: nextTimezone,
          active: nextActive,
          booking_settings: mergedSettings,
        }
        deps.memoryBookingConfigs[actor.workspaceId] = updated
        return c.json({ data: updated })
      }

      // Ensure booking_configs row exists via save_booking_link if needed, then patch timezone & booking_settings
      if (parsed.data.url || parsed.data.booking_url || !existing.id) {
        await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/save_booking_link', {
          method: 'POST',
          body: JSON.stringify({ selected_workspace: actor.workspaceId, target_url: targetUrl }),
        })
      }

      const rows = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/booking_configs?workspace_id=eq.${encodeURIComponent(actor.workspaceId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            booking_url: targetUrl,
            timezone: nextTimezone,
            active: nextActive,
            booking_settings: mergedSettings,
          }),
        }
      )

      return c.json({
        data: rows[0] ?? {
          workspace_id: actor.workspaceId,
          booking_url: targetUrl,
          timezone: nextTimezone,
          active: nextActive,
          booking_settings: mergedSettings,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // --------------------------------------------------------------------------
  // 2. Availability Engine
  // --------------------------------------------------------------------------
  router.get('/booking/availability', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      const config = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs)
      const dateParam = c.req.query('date')
      const daysParam = Math.max(1, Math.min(31, Number(c.req.query('days') ?? 7) || 7))
      const requestedType = c.req.query('appointment_type')
      const typeCfg = requestedType
        ? config.booking_settings.appointment_types.find((t) => t.code === requestedType)
        : undefined
      const durationParam = Number(c.req.query('duration_minutes'))
      const durationMinutes =
        Number.isFinite(durationParam) && durationParam >= 5
          ? Math.min(480, durationParam)
          : typeCfg?.duration_minutes ?? config.booking_settings.appointment_duration_minutes

      const requestedTz = c.req.query('timezone')
      const effectiveConfig: WorkspaceBookingConfig = requestedTz
        ? { ...config, timezone: requestedTz }
        : config

      let activeAppointments: ActiveAppointmentWindow[] = []
      if (configured(env)) {
        const nowIso = new Date().toISOString()
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?select=id,start_time,end_time,status&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&status=in.(pending,confirmed,reminded,rescheduled)&end_time=gte.${encodeURIComponent(nowIso)}&order=start_time.asc&limit=500`
        )
        activeAppointments = rows.map((r) => ({
          id: String(r.id),
          start_time: String(r.start_time),
          end_time: r.end_time ? String(r.end_time) : null,
          status: String(r.status),
        }))
      } else {
        activeAppointments = deps.memoryAppointments
          .filter((a) => a.workspace_id === actor.workspaceId)
          .map((a) => ({
            id: String(a.id),
            start_time: String(a.start_time ?? a.scheduled_at),
            end_time: a.end_time ? String(a.end_time) : null,
            status: String(a.status ?? 'pending'),
          }))
      }

      const slots = calculateAvailableSlots({
        config: effectiveConfig,
        existingAppointments: activeAppointments,
        startDate: dateParam,
        days: daysParam,
        durationMinutes,
      })

      return c.json({
        data: slots,
        meta: {
          timezone: effectiveConfig.timezone,
          duration_minutes: durationMinutes,
          buffer_minutes: effectiveConfig.booking_settings.buffer_minutes,
          max_bookings_per_slot: effectiveConfig.booking_settings.max_bookings_per_slot,
          total_slots: slots.length,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // --------------------------------------------------------------------------
  // 3. Client Appointment Listing, Details, Patch & History
  // --------------------------------------------------------------------------
  router.get('/appointments', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      const leadId = c.req.query('lead_id')
      const status = c.req.query('status')
      const dateFrom = c.req.query('date_from')
      const dateTo = c.req.query('date_to')
      const search = c.req.query('search')?.trim().toLowerCase()
      const sortOrder = c.req.query('sort_order') === 'desc' ? 'desc' : 'asc'
      const limit = Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 50) || 50))
      const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0)

      if (configured(env)) {
        const filters: Record<string, string | number> = {
          select: '*',
          workspace_id: `eq.${actor.workspaceId}`,
          order: `start_time.${sortOrder}`,
          limit,
          offset,
        }
        if (leadId) filters.lead_id = `eq.${leadId}`
        if (status) filters.status = `eq.${status.toLowerCase()}`
        const extra: string[] = []
        if (dateFrom) extra.push(`start_time=gte.${encodeURIComponent(dateFrom)}`)
        if (dateTo) extra.push(`start_time=lte.${encodeURIComponent(dateTo)}`)
        if (search) {
          const esc = encodeURIComponent(`*${search}*`)
          extra.push(`or=(title.ilike.${esc},booking_reference.ilike.${esc},notes.ilike.${esc})`)
        }
        const qs = extra.length ? `${query(filters)}&${extra.join('&')}` : query(filters)
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/appointments?${qs}`)
        return c.json({ data: rows, meta: { limit, offset, count: rows.length } })
      }

      let filtered = deps.memoryAppointments.filter((a) => a.workspace_id === actor.workspaceId)
      if (leadId) filtered = filtered.filter((a) => a.lead_id === leadId)
      if (status) {
        const norm = normalizeAppointmentStatus(status)
        filtered = filtered.filter((a) => normalizeAppointmentStatus(a.status) === norm)
      }
      if (dateFrom) {
        const fromMs = new Date(dateFrom).getTime()
        if (!Number.isNaN(fromMs)) filtered = filtered.filter((a) => new Date(a.start_time ?? a.scheduled_at).getTime() >= fromMs)
      }
      if (dateTo) {
        const toMs = new Date(dateTo).getTime()
        if (!Number.isNaN(toMs)) filtered = filtered.filter((a) => new Date(a.start_time ?? a.scheduled_at).getTime() <= toMs)
      }
      if (search) {
        filtered = filtered.filter((a) =>
          [a.title, a.lead_name, a.booking_reference, a.notes]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(search))
        )
      }
      filtered.sort((a, b) => {
        const diff = new Date(a.start_time ?? a.scheduled_at).getTime() - new Date(b.start_time ?? b.scheduled_at).getTime()
        return sortOrder === 'desc' ? -diff : diff
      })
      const paged = filtered.slice(offset, offset + limit)
      return c.json({ data: paged, meta: { limit, offset, total: filtered.length } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/appointments/:id', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=1`
        )
        if (!rows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
        return c.json({ data: rows[0] })
      }
      const apt = deps.memoryAppointments.find((a) => a.id === id && a.workspace_id === actor.workspaceId)
      if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      return c.json({ data: apt })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.patch('/appointments/:id', async (c) => {
    const parsed = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(2000).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        location: z.string().max(500).nullable().optional(),
        meeting_link: z.string().url().max(1000).nullable().optional(),
        appointment_type: z.enum(['site_visit', 'consultation', 'virtual_meeting']).optional(),
      })
      .safeParse(await c.req.json().catch(() => null))

    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid appointment update fields.', fields: parsed.error.flatten().fieldErrors, requestId: getRequestId(c) } },
        422
      )
    }

    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const now = new Date().toISOString()

      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ ...parsed.data, updated_at: now, updated_by: actor.userId }),
          }
        )
        if (!rows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
        await recordAppointmentHistory(
          env,
          {
            workspaceId: actor.workspaceId,
            appointmentId: id,
            eventType: 'updated',
            previousStatus: String(rows[0].status ?? ''),
            newStatus: String(rows[0].status ?? ''),
            actorType: actor.isPlatformAdmin ? 'admin' : 'user',
            actorId: actor.userId,
            reason: 'Appointment details updated',
            metadata: parsed.data,
          },
          deps.memoryAppointmentHistory
        )
        return c.json({ data: rows[0] })
      }

      const apt = deps.memoryAppointments.find((a) => a.id === id && a.workspace_id === actor.workspaceId)
      if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      Object.assign(apt, parsed.data, { updated_at: now })
      await recordAppointmentHistory(
        env,
        {
          workspaceId: actor.workspaceId,
          appointmentId: id,
          eventType: 'updated',
          previousStatus: normalizeAppointmentStatus(apt.status),
          newStatus: normalizeAppointmentStatus(apt.status),
          actorType: actor.isPlatformAdmin ? 'admin' : 'user',
          actorId: actor.userId,
          reason: 'Appointment details updated',
          metadata: parsed.data,
        },
        deps.memoryAppointmentHistory
      )
      return c.json({ data: apt })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/appointments/:id/history', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      const history = await listAppointmentHistory(env, actor.accessToken, actor.workspaceId, id, deps.memoryAppointmentHistory)
      return c.json({ data: history })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // --------------------------------------------------------------------------
  // 4. Admin Portal Appointment Endpoints (Authorized, Audited, Workspace-Scoped)
  // --------------------------------------------------------------------------
  router.get('/admin/appointments', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      await deps.requireAdmin(c)
      const workspaceId = c.req.query('workspace_id')
      const status = c.req.query('status')
      const dateFrom = c.req.query('date_from')
      const dateTo = c.req.query('date_to')
      const limit = Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 50) || 50))
      const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0)

      if (configured(env)) {
        const filters: Record<string, string | number> = {
          select: '*',
          order: 'start_time.desc',
          limit,
          offset,
        }
        if (workspaceId) filters.workspace_id = `eq.${workspaceId}`
        if (status) filters.status = `eq.${status.toLowerCase()}`
        const extra: string[] = []
        if (dateFrom) extra.push(`start_time=gte.${encodeURIComponent(dateFrom)}`)
        if (dateTo) extra.push(`start_time=lte.${encodeURIComponent(dateTo)}`)
        const qs = extra.length ? `${query(filters)}&${extra.join('&')}` : query(filters)
        const rows = await supabaseServiceRequest<Array<Record<string, unknown>>>(env, `/rest/v1/appointments?${qs}`)
        return c.json({ data: rows, meta: { limit, offset } })
      }

      let filtered = [...deps.memoryAppointments]
      if (workspaceId) filtered = filtered.filter((a) => a.workspace_id === workspaceId)
      if (status) {
        const norm = normalizeAppointmentStatus(status)
        filtered = filtered.filter((a) => normalizeAppointmentStatus(a.status) === norm)
      }
      if (dateFrom) {
        const fromMs = new Date(dateFrom).getTime()
        if (!Number.isNaN(fromMs)) filtered = filtered.filter((a) => new Date(a.start_time ?? a.scheduled_at).getTime() >= fromMs)
      }
      if (dateTo) {
        const toMs = new Date(dateTo).getTime()
        if (!Number.isNaN(toMs)) filtered = filtered.filter((a) => new Date(a.start_time ?? a.scheduled_at).getTime() <= toMs)
      }
      filtered.sort((a, b) => new Date(b.start_time ?? b.scheduled_at).getTime() - new Date(a.start_time ?? a.scheduled_at).getTime())
      return c.json({ data: filtered.slice(offset, offset + limit), meta: { limit, offset, total: filtered.length } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/admin/appointments/:id/history', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      await deps.requireAdmin(c)
      const workspaceId = c.req.query('workspace_id')
      if (configured(env)) {
        const aptRows = await supabaseServiceRequest<Array<{ workspace_id: string }>>(
          env,
          `/rest/v1/appointments?select=workspace_id&id=eq.${encodeURIComponent(id)}&limit=1`
        )
        if (!aptRows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
        const history = await listAppointmentHistory(env, null, aptRows[0].workspace_id, id, deps.memoryAppointmentHistory, true)
        return c.json({ data: history })
      }
      const apt = deps.memoryAppointments.find((a) => a.id === id && (!workspaceId || a.workspace_id === workspaceId))
      if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      const history = await listAppointmentHistory(env, null, String(apt.workspace_id), id, deps.memoryAppointmentHistory, true)
      return c.json({ data: history })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/admin/workspaces/:id/booking-config', async (c) => {
    const env = deps.localEnv(c.env)
    const workspaceId = c.req.param('id')
    try {
      await deps.requireAdmin(c)
      if (!configured(env)) {
        return c.json({
          data: deps.memoryBookingConfigs[workspaceId] ?? {
            workspace_id: workspaceId,
            provider: 'external_link',
            booking_url: 'https://cal.com/buildicy/consultation',
            active: true,
            timezone: 'UTC',
            booking_settings: DEFAULT_BOOKING_SETTINGS,
          },
        })
      }
      const rows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        `/rest/v1/booking_configs?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`
      )
      return c.json({ data: rows[0] ?? null })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/admin/appointments/:id/override', async (c) => {
    const parsed = z
      .object({
        status: z.enum(['pending', 'confirmed', 'rescheduled', 'cancelled', 'completed', 'visited', 'no_show']),
        reason: z.string().trim().min(3, 'Administrative override requires a reason.').max(500),
      })
      .safeParse(await c.req.json().catch(() => null))

    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Provide a valid status and reason.', fields: parsed.error.flatten().fieldErrors, requestId: getRequestId(c) } },
        422
      )
    }

    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const admin = await deps.requireAdmin(c)
      const now = new Date().toISOString()

      if (configured(env)) {
        const existingRows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(id)}&limit=1`
        )
        const existing = existingRows[0]
        if (!existing) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)

        const wsId = String(existing.workspace_id)
        const prevStatus = String(existing.status ?? 'pending')
        validateAppointmentTransition(prevStatus, parsed.data.status, { isAdminOverride: true, reason: parsed.data.reason })

        const patch: Record<string, unknown> = {
          status: parsed.data.status,
          updated_at: now,
          updated_by: admin.userId,
        }
        if (parsed.data.status === 'cancelled') {
          patch.cancellation_reason = parsed.data.reason
          patch.cancelled_at = now
        } else if (parsed.data.status === 'visited' || parsed.data.status === 'completed') {
          patch.attendance_outcome = 'attended'
          patch.attended_at = now
        } else if (parsed.data.status === 'no_show') {
          patch.attendance_outcome = 'no_show'
          patch.no_show_at = now
        } else if (parsed.data.status === 'confirmed') {
          patch.confirmed_at = now
          patch.confirmed_by = admin.userId
        }

        const updatedRows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
          env,
          `/rest/v1/appointments?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
          { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) }
        )

        if (['cancelled', 'visited', 'completed', 'no_show'].includes(parsed.data.status)) {
          await cancelEntityScheduledActions(env, wsId, 'appointment', id, `Admin override: ${parsed.data.reason}`, deps.memoryScheduledActions)
        } else if (parsed.data.status === 'confirmed') {
          const reminderCfg = await getWorkspaceReminderConfig(env, '', wsId, deps.memoryReminderConfigs)
          await scheduleAppointmentReminders(
            env,
            {
              appointmentId: id,
              workspaceId: wsId,
              leadId: String(existing.lead_id ?? ''),
              startTimeUtc: String(existing.start_time ?? now),
              timezone: String(existing.timezone ?? 'UTC'),
              status: 'CONFIRMED',
              config: reminderCfg,
            },
            deps.memoryScheduledActions
          )
        }

        await recordAppointmentHistory(
          env,
          {
            workspaceId: wsId,
            appointmentId: id,
            eventType: 'admin_override',
            previousStatus: prevStatus,
            newStatus: parsed.data.status,
            actorType: 'admin',
            actorId: admin.userId,
            reason: parsed.data.reason,
          },
          deps.memoryAppointmentHistory
        )

        return c.json({ data: updatedRows[0] })
      }

      const apt = deps.memoryAppointments.find((a) => a.id === id)
      if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      const prevStatus = normalizeAppointmentStatus(apt.status)
      validateAppointmentTransition(prevStatus, parsed.data.status, { isAdminOverride: true, reason: parsed.data.reason })
      apt.status = parsed.data.status.toUpperCase()
      apt.updated_at = now
      await recordAppointmentHistory(
        env,
        {
          workspaceId: String(apt.workspace_id),
          appointmentId: id,
          eventType: 'admin_override',
          previousStatus: prevStatus,
          newStatus: parsed.data.status,
          actorType: 'admin',
          actorId: admin.userId,
          reason: parsed.data.reason,
        },
        deps.memoryAppointmentHistory
      )
      return c.json({ data: apt })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  return router
}
