import { Hono } from 'hono'
import { z } from 'zod'
import {
  getWorkspaceBookingConfig,
  normalizeAppointmentStatus,
  recordAppointmentHistory,
  validateAppointmentTransition,
  type AppointmentHistoryRecord,
  type WorkspaceBookingConfig,
} from './booking.ts'
import { getRequestId } from './logger.ts'
import {
  cancelEntityScheduledActions,
  DEFAULT_REMINDER_CONFIG,
  listScheduledActions,
  reminderConfigSchema,
  retryScheduledAction,
  scheduleAppointmentReminders,
  scheduledActionStates,
  scheduledActionTypes,
  type ReminderConfig,
  type ScheduledActionRecord,
} from './scheduler.ts'
import { configured, supabaseRequest, type PrivilegedEnv } from './supabase.ts'

export type SchedulerRouteDeps<TEnv extends PrivilegedEnv> = {
  localEnv: (env?: TEnv) => TEnv
  requireActor: (
    c: any,
    permission?: string,
    moduleCode?: string
  ) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  requireAdmin: (c: any) => Promise<{ userId: string; accessToken: string }>
  errorResponse: (c: any, error: unknown) => Response
  memoryScheduledActions: ScheduledActionRecord[]
  memoryReminderConfigs: Record<string, ReminderConfig>
  memoryBookingConfigs?: Record<string, WorkspaceBookingConfig>
  memoryAppointmentHistory?: AppointmentHistoryRecord[]
  memoryAppointments: Array<Record<string, any>>
  memoryLeads: Array<Record<string, any>>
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

export async function getWorkspaceReminderConfig<TEnv extends PrivilegedEnv>(
  env: TEnv,
  accessToken: string,
  workspaceId: string,
  memoryReminderConfigs: Record<string, ReminderConfig>
): Promise<ReminderConfig> {
  if (!configured(env)) {
    return memoryReminderConfigs[workspaceId] ?? DEFAULT_REMINDER_CONFIG
  }
  const rows = await supabaseRequest<Array<{ reminder_config?: Partial<ReminderConfig> | null }>>(
    env,
    accessToken,
    `/rest/v1/booking_configs?select=reminder_config&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`
  ).catch(() => [])
  return { ...DEFAULT_REMINDER_CONFIG, ...(rows[0]?.reminder_config ?? {}) }
}

export function createSchedulerRoutes<TEnv extends PrivilegedEnv>(deps: SchedulerRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  // Workspace Reminder Timing Configuration
  router.get('/booking/reminder-settings', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      const config = await getWorkspaceReminderConfig(env, actor.accessToken, actor.workspaceId, deps.memoryReminderConfigs)
      return c.json({ data: config })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.put('/booking/reminder-settings', async (c) => {
    const parsed = reminderConfigSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid reminder settings.', fields: parsed.error.flatten().fieldErrors, requestId: getRequestId(c) } },
        422
      )
    }
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.manage', 'ai_funnel')
      if (!configured(env)) {
        deps.memoryReminderConfigs[actor.workspaceId] = parsed.data
        return c.json({ data: parsed.data })
      }
      const existing = await supabaseRequest<Array<{ id: string }>>(
        env,
        actor.accessToken,
        `/rest/v1/booking_configs?select=id&workspace_id=eq.${actor.workspaceId}&limit=1`
      )
      if (existing[0]) {
        await supabaseRequest(
          env,
          actor.accessToken,
          `/rest/v1/booking_configs?id=eq.${existing[0].id}&workspace_id=eq.${actor.workspaceId}`,
          { method: 'PATCH', body: JSON.stringify({ reminder_config: parsed.data }) }
        )
      } else {
        await supabaseRequest(env, actor.accessToken, '/rest/v1/booking_configs', {
          method: 'POST',
          body: JSON.stringify({ workspace_id: actor.workspaceId, reminder_config: parsed.data }),
        })
      }
      return c.json({ data: parsed.data })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Client Portal: Workspace-Scoped Upcoming & Past Appointment Reminders
  router.get('/appointments/reminders', async (c) => {
    const q = z
      .object({
        state: z.enum(scheduledActionStates).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .safeParse(c.req.query())
    if (!q.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid reminder query.', requestId: getRequestId(c) } }, 422)
    }
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      const rows = await listScheduledActions(
        env,
        {
          workspaceId: actor.workspaceId,
          actionType: 'appointment_reminder',
          entityType: 'appointment',
          state: q.data.state,
          limit: q.data.limit,
          offset: q.data.offset,
        },
        deps.memoryScheduledActions
      )
      return c.json({ data: rows, meta: { count: rows.length, limit: q.data.limit, offset: q.data.offset } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/appointments/:id/reminders', async (c) => {
    const env = deps.localEnv(c.env)
    const appointmentId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.read', 'ai_funnel')
      const rows = await listScheduledActions(
        env,
        {
          workspaceId: actor.workspaceId,
          actionType: 'appointment_reminder',
          entityType: 'appointment',
          entityId: appointmentId,
          limit: 50,
        },
        deps.memoryScheduledActions
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Confirm Pending Appointment & Schedule Reminders
  router.post('/appointments/:id/confirm', async (c) => {
    const env = deps.localEnv(c.env)
    const appointmentId = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const config = await getWorkspaceReminderConfig(env, actor.accessToken, actor.workspaceId, deps.memoryReminderConfigs)

      if (configured(env)) {
        const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(appointmentId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!existingRows[0]) {
          return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.', requestId: getRequestId(c) } }, 404)
        }
        const prevStatus = String(existingRows[0].status ?? 'pending')
        if (prevStatus === 'confirmed') {
          return c.json({ data: { appointment: existingRows[0], reminders_scheduled: 0, idempotent: true } })
        }
        validateAppointmentTransition(prevStatus, 'confirmed')
        const nowIso = new Date().toISOString()

        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?id=eq.${encodeURIComponent(appointmentId)}&workspace_id=eq.${actor.workspaceId}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              status: 'confirmed',
              confirmed_at: nowIso,
              confirmed_by: actor.userId,
              updated_at: nowIso,
              updated_by: actor.userId,
            }),
          }
        )
        const apt = rows[0] ?? existingRows[0]
        const startTimeUtc = String(apt.start_time ?? apt.scheduled_at ?? '')
        const tz = String(apt.timezone ?? 'UTC')
        const rem = await scheduleAppointmentReminders(
          env,
          {
            appointmentId,
            workspaceId: actor.workspaceId,
            leadId: String(apt.lead_id ?? ''),
            startTimeUtc,
            timezone: tz,
            status: 'CONFIRMED',
            config,
          },
          deps.memoryScheduledActions
        )
        await recordAppointmentHistory(
          env,
          {
            workspaceId: actor.workspaceId,
            appointmentId,
            eventType: 'confirmed',
            previousStatus: prevStatus,
            newStatus: 'confirmed',
            actorType: actor.isPlatformAdmin ? 'admin' : 'user',
            actorId: actor.userId,
            reason: 'Appointment confirmed',
          },
          deps.memoryAppointmentHistory ?? []
        )
        await deps.recordNotification(
          env,
          actor.workspaceId,
          'appointment_confirmed',
          'Appointment Confirmed',
          `Confirmed for ${startTimeUtc} (${tz}).`,
          { recipientScope: 'workspace', entityType: 'appointment', entityId: appointmentId, idempotencyKey: `apt-conf:${appointmentId}`, requestId: getRequestId(c) }
        )
        return c.json({ data: { appointment: apt, reminders_scheduled: rem.scheduled.length } })
      }

      const apt = deps.memoryAppointments.find((a) => a.id === appointmentId && a.workspace_id === actor.workspaceId)
      if (!apt) {
        return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.', requestId: getRequestId(c) } }, 404)
      }
      const prevStatus = normalizeAppointmentStatus(apt.status)
      if (prevStatus === 'confirmed') {
        return c.json({ data: { appointment: apt, reminders_scheduled: 0, idempotent: true } })
      }
      validateAppointmentTransition(prevStatus, 'confirmed')
      apt.status = 'CONFIRMED'
      apt.confirmed_at = new Date().toISOString()
      await recordAppointmentHistory(
        env,
        {
          workspaceId: actor.workspaceId,
          appointmentId: apt.id,
          eventType: 'confirmed',
          previousStatus: prevStatus,
          newStatus: 'confirmed',
          actorType: actor.isPlatformAdmin ? 'admin' : 'user',
          actorId: actor.userId,
          reason: 'Appointment confirmed',
        },
        deps.memoryAppointmentHistory ?? []
      )
      const rem = await scheduleAppointmentReminders(
        env,
        {
          appointmentId: apt.id,
          workspaceId: actor.workspaceId,
          leadId: apt.lead_id,
          leadName: apt.lead_name,
          startTimeUtc: apt.scheduled_at,
          timezone: apt.timezone ?? 'UTC',
          status: 'CONFIRMED',
          config,
        },
        deps.memoryScheduledActions
      )
      await deps.recordNotification(
        env,
        actor.workspaceId,
        'appointment_confirmed',
        `Appointment Confirmed: ${apt.lead_name}`,
        `Confirmed for ${apt.scheduled_at}.`,
        { recipientScope: 'workspace', entityType: 'appointment', entityId: apt.id, idempotencyKey: `apt-conf:${apt.id}`, requestId: getRequestId(c) }
      )
      return c.json({ data: { appointment: apt, reminders_scheduled: rem.scheduled.length } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Cancel Appointment & Cancel All Pending Reminders
  router.post('/appointments/:id/cancel', async (c) => {
    const env = deps.localEnv(c.env)
    const appointmentId = c.req.param('id')
    const body = (await c.req.json().catch(() => ({}))) as { reason?: string }
    const reason = body.reason?.trim() || 'Appointment cancelled'
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')

      const bookingCfg = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, deps.memoryBookingConfigs ?? {})

      if (configured(env)) {
        const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(appointmentId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
        )
        if (!existingRows[0]) {
          return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.', requestId: getRequestId(c) } }, 404)
        }
        const prevStatus = String(existingRows[0].status ?? 'pending')
        if (prevStatus === 'cancelled') {
          return c.json({ data: { appointment: existingRows[0], reminders_cancelled: 0, idempotent: true } })
        }
        validateAppointmentTransition(prevStatus, 'cancelled')
        if (!actor.isPlatformAdmin && !bookingCfg.booking_settings.allow_cancellation) {
          return c.json({ error: { code: 'CANCELLATION_DISABLED', message: 'Appointment cancellations are disabled by workspace booking settings.', requestId: getRequestId(c) } }, 422)
        }
        const startMs = new Date(String(existingRows[0].start_time ?? '')).getTime()
        if (!actor.isPlatformAdmin && !Number.isNaN(startMs) && startMs - Date.now() < bookingCfg.booking_settings.cancellation_cutoff_minutes * 60_000 && startMs > Date.now()) {
          return c.json({ error: { code: 'CANCELLATION_CUTOFF_PASSED', message: `Cancellations must be made at least ${bookingCfg.booking_settings.cancellation_cutoff_minutes} minutes before the appointment.`, requestId: getRequestId(c) } }, 422)
        }
        const nowIso = new Date().toISOString()

        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?id=eq.${encodeURIComponent(appointmentId)}&workspace_id=eq.${actor.workspaceId}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              status: 'cancelled',
              cancellation_reason: reason,
              cancelled_at: nowIso,
              updated_at: nowIso,
              updated_by: actor.userId,
            }),
          }
        )
        const cancelledCount = await cancelEntityScheduledActions(
          env,
          actor.workspaceId,
          'appointment',
          appointmentId,
          reason,
          deps.memoryScheduledActions
        )
        await recordAppointmentHistory(
          env,
          {
            workspaceId: actor.workspaceId,
            appointmentId,
            eventType: 'cancelled',
            previousStatus: prevStatus,
            newStatus: 'cancelled',
            actorType: actor.isPlatformAdmin ? 'admin' : 'user',
            actorId: actor.userId,
            reason,
          },
          deps.memoryAppointmentHistory ?? []
        )
        await deps.recordNotification(
          env,
          actor.workspaceId,
          'appointment_cancelled',
          'Appointment Cancelled',
          reason,
          { recipientScope: 'workspace', entityType: 'appointment', entityId: appointmentId, idempotencyKey: `apt-cancel:${appointmentId}`, requestId: getRequestId(c) }
        )
        return c.json({ data: { appointment: rows[0] ?? existingRows[0], reminders_cancelled: cancelledCount } })
      }

      const apt = deps.memoryAppointments.find((a) => a.id === appointmentId && a.workspace_id === actor.workspaceId)
      if (!apt) {
        return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.', requestId: getRequestId(c) } }, 404)
      }
      const prevStatus = normalizeAppointmentStatus(apt.status)
      if (prevStatus === 'cancelled') {
        return c.json({ data: { appointment: apt, reminders_cancelled: 0, idempotent: true } })
      }
      validateAppointmentTransition(prevStatus, 'cancelled')
      if (!actor.isPlatformAdmin && !bookingCfg.booking_settings.allow_cancellation) {
        return c.json({ error: { code: 'CANCELLATION_DISABLED', message: 'Appointment cancellations are disabled by workspace booking settings.', requestId: getRequestId(c) } }, 422)
      }
      apt.status = 'CANCELLED'
      apt.cancellation_reason = reason
      apt.cancelled_at = new Date().toISOString()
      await recordAppointmentHistory(
        env,
        {
          workspaceId: actor.workspaceId,
          appointmentId,
          eventType: 'cancelled',
          previousStatus: prevStatus,
          newStatus: 'cancelled',
          actorType: actor.isPlatformAdmin ? 'admin' : 'user',
          actorId: actor.userId,
          reason,
        },
        deps.memoryAppointmentHistory ?? []
      )
      const cancelledCount = await cancelEntityScheduledActions(
        env,
        actor.workspaceId,
        'appointment',
        appointmentId,
        reason,
        deps.memoryScheduledActions
      )
      await deps.recordNotification(
        env,
        actor.workspaceId,
        'appointment_cancelled',
        `Appointment Cancelled: ${apt.lead_name}`,
        reason,
        { recipientScope: 'workspace', entityType: 'appointment', entityId: apt.id, idempotencyKey: `apt-cancel:${apt.id}`, requestId: getRequestId(c) }
      )
      return c.json({ data: { appointment: apt, reminders_cancelled: cancelledCount } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // Admin Portal: Scheduled Jobs Visibility & Authorized Manual Retry
  router.get('/admin/scheduled-jobs', async (c) => {
    const q = z
      .object({
        workspace_id: z.string().optional(),
        state: z.enum(scheduledActionStates).optional(),
        action_type: z.enum(scheduledActionTypes).optional(),
        entity_type: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .safeParse(c.req.query())
    if (!q.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid job filter parameters.', requestId: getRequestId(c) } }, 422)
    }
    const env = deps.localEnv(c.env)
    try {
      await deps.requireAdmin(c)
      const rows = await listScheduledActions(
        env,
        {
          workspaceId: q.data.workspace_id,
          state: q.data.state,
          actionType: q.data.action_type,
          entityType: q.data.entity_type,
          limit: q.data.limit,
          offset: q.data.offset,
        },
        deps.memoryScheduledActions
      )
      return c.json({
        data: rows,
        meta: { count: rows.length, limit: q.data.limit, offset: q.data.offset, has_more: rows.length === q.data.limit },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/admin/scheduled-jobs/:id/retry', async (c) => {
    const env = deps.localEnv(c.env)
    const jobId = c.req.param('id')
    try {
      await deps.requireAdmin(c)
      const retried = await retryScheduledAction(env, jobId, deps.memoryScheduledActions)
      if (!retried) {
        return c.json({ error: { code: 'JOB_NOT_FOUND', message: 'Retryable job not found.', requestId: getRequestId(c) } }, 404)
      }
      return c.json({ data: { success: true, job: retried } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  return router
}
