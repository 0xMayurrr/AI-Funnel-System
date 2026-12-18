import { z } from 'zod'
import { logEvent } from './logger.ts'
import { configured, query, supabaseServiceRequest, SupabaseHttpError, type PrivilegedEnv } from './supabase.ts'

export const scheduledActionStates = [
  'pending',
  'running',
  'succeeded',
  'retry',
  'failed',
  'cancelled',
] as const
export type ScheduledActionState = (typeof scheduledActionStates)[number]

export const scheduledActionTypes = [
  'followup_step',
  'appointment_reminder',
  'in_app_notification',
  'email_dispatch',
  'whatsapp_dispatch',
] as const
export type ScheduledActionType = (typeof scheduledActionTypes)[number]

export const reminderConfigSchema = z.object({
  send_confirmation: z.boolean().default(true),
  reminder_offsets_minutes: z
    .array(z.number().int().min(5).max(43200))
    .min(0)
    .max(6)
    .default([1440, 60]),
  send_on_unconfirmed: z.boolean().default(false),
  default_channel: z.enum(['in_app', 'email', 'whatsapp']).default('in_app'),
})
export type ReminderConfig = z.infer<typeof reminderConfigSchema>

export const DEFAULT_REMINDER_CONFIG: ReminderConfig = {
  send_confirmation: true,
  reminder_offsets_minutes: [1440, 60],
  send_on_unconfirmed: false,
  default_channel: 'in_app',
}

export type ScheduledActionRecord = {
  id: string
  workspace_id: string
  execution_id?: string | null
  action_type: ScheduledActionType
  entity_type?: string | null
  entity_id?: string | null
  run_at: string
  state: ScheduledActionState
  attempts: number
  max_attempts: number
  next_retry_at?: string | null
  last_executed_at?: string | null
  last_error?: string | null
  locked_until?: string | null
  claimed_by?: string | null
  idempotency_key: string
  payload: Record<string, unknown>
  created_at: string
  updated_at: string
}

export function isValidIanaTimezone(timezone: string): boolean {
  if (!timezone || typeof timezone !== 'string') return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

export function formatInTimezone(utcIso: string, timezone: string): string {
  const tz = isValidIanaTimezone(timezone) ? timezone : 'UTC'
  const date = new Date(utcIso)
  if (Number.isNaN(date.getTime())) return utcIso
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(date)
}

export type ComputedReminderJob = {
  kind: 'confirmation' | 'upcoming_reminder' | 'final_reminder'
  offsetMinutes: number
  runAt: string
  idempotencyKey: string
  payload: Record<string, unknown>
}

export function computeAppointmentReminderJobs(params: {
  appointmentId: string
  workspaceId: string
  leadId: string
  leadName?: string
  startTimeUtc: string
  timezone: string
  status: string
  config?: Partial<ReminderConfig>
  nowMs?: number
}): ComputedReminderJob[] {
  const tz = params.timezone || 'UTC'
  if (!isValidIanaTimezone(tz)) {
    throw new SupabaseHttpError(`Invalid IANA timezone identifier: ${tz}`, 422, 'INVALID_TIMEZONE')
  }

  const startMs = new Date(params.startTimeUtc).getTime()
  if (Number.isNaN(startMs)) {
    throw new SupabaseHttpError('Invalid appointment start_time.', 422, 'INVALID_DATETIME')
  }

  const nowMs = params.nowMs ?? Date.now()
  if (startMs <= nowMs) {
    // Appointment is already in the past: do not schedule future reminders
    return []
  }

  const cfg: ReminderConfig = {
    ...DEFAULT_REMINDER_CONFIG,
    ...params.config,
  }
  const normalizedStatus = params.status.toUpperCase()
  const isConfirmed = normalizedStatus === 'CONFIRMED' || normalizedStatus === 'RESCHEDULED'
  const localLabel = formatInTimezone(params.startTimeUtc, tz)
  const jobs: ComputedReminderJob[] = []

  if (cfg.send_confirmation && isConfirmed) {
    jobs.push({
      kind: 'confirmation',
      offsetMinutes: 0,
      runAt: new Date(nowMs).toISOString(),
      idempotencyKey: `apt-rem:${params.appointmentId}:confirmation:${params.startTimeUtc}`,
      payload: {
        reminder_kind: 'confirmation',
        appointment_id: params.appointmentId,
        lead_id: params.leadId,
        lead_name: params.leadName ?? 'Prospect',
        appointment_start_utc: params.startTimeUtc,
        appointment_timezone: tz,
        local_time_label: localLabel,
        channel: cfg.default_channel,
      },
    })
  }

  if (!isConfirmed && !cfg.send_on_unconfirmed) {
    return jobs
  }

  const sortedOffsets = [...new Set(cfg.reminder_offsets_minutes)].sort((a, b) => b - a)
  const smallestOffset = sortedOffsets[sortedOffsets.length - 1]

  for (const offsetMinutes of sortedOffsets) {
    const runAtMs = startMs - offsetMinutes * 60_000
    if (runAtMs <= nowMs) {
      // Reminder window already passed (e.g., appointment booked 30m before start); skip past schedule
      continue
    }
    const kind: ComputedReminderJob['kind'] =
      offsetMinutes <= 120 && offsetMinutes === smallestOffset ? 'final_reminder' : 'upcoming_reminder'

    jobs.push({
      kind,
      offsetMinutes,
      runAt: new Date(runAtMs).toISOString(),
      idempotencyKey: `apt-rem:${params.appointmentId}:${kind}:${offsetMinutes}:${params.startTimeUtc}`,
      payload: {
        reminder_kind: kind,
        offset_minutes: offsetMinutes,
        appointment_id: params.appointmentId,
        lead_id: params.leadId,
        lead_name: params.leadName ?? 'Prospect',
        appointment_start_utc: params.startTimeUtc,
        appointment_timezone: tz,
        local_time_label: localLabel,
        channel: cfg.default_channel,
      },
    })
  }

  return jobs
}

export async function scheduleAction(
  env: PrivilegedEnv,
  input: {
    workspaceId: string
    executionId?: string | null
    actionType: ScheduledActionType
    entityType?: string | null
    entityId?: string | null
    runAt: string
    maxAttempts?: number
    idempotencyKey: string
    payload: Record<string, unknown>
  },
  demoStore?: ScheduledActionRecord[]
): Promise<ScheduledActionRecord> {
  const now = new Date().toISOString()
  const maxAttempts = Math.max(1, Math.min(20, input.maxAttempts ?? 5))

  if (configured(env) && env.SUPABASE_SERVICE_ROLE_KEY) {
    const existing = await supabaseServiceRequest<ScheduledActionRecord[]>(
      env,
      `/rest/v1/scheduled_actions?select=*&workspace_id=eq.${encodeURIComponent(input.workspaceId)}&idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&limit=1`
    )
    if (existing[0]) return existing[0]

    const rows = await supabaseServiceRequest<ScheduledActionRecord[]>(
      env,
      '/rest/v1/scheduled_actions',
      {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          workspace_id: input.workspaceId,
          execution_id: input.executionId ?? null,
          action_type: input.actionType,
          entity_type: input.entityType ?? null,
          entity_id: input.entityId ?? null,
          run_at: input.runAt,
          state: 'pending',
          attempts: 0,
          max_attempts: maxAttempts,
          idempotency_key: input.idempotencyKey,
          payload: input.payload,
          updated_at: now,
        }),
      }
    )
    return rows[0]
  }

  const store = demoStore ?? []
  const existing = store.find(
    (item) => item.workspace_id === input.workspaceId && item.idempotency_key === input.idempotencyKey
  )
  if (existing) return existing

  const created: ScheduledActionRecord = {
    id: `job-${crypto.randomUUID().slice(0, 8)}`,
    workspace_id: input.workspaceId,
    execution_id: input.executionId ?? null,
    action_type: input.actionType,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    run_at: input.runAt,
    state: 'pending',
    attempts: 0,
    max_attempts: maxAttempts,
    next_retry_at: null,
    last_executed_at: null,
    last_error: null,
    locked_until: null,
    claimed_by: null,
    idempotency_key: input.idempotencyKey,
    payload: input.payload,
    created_at: now,
    updated_at: now,
  }
  store.unshift(created)
  return created
}

export async function cancelEntityScheduledActions(
  env: PrivilegedEnv,
  workspaceId: string,
  entityType: string,
  entityId: string,
  reason: string,
  demoStore?: ScheduledActionRecord[]
): Promise<number> {
  const now = new Date().toISOString()

  if (configured(env) && env.SUPABASE_SERVICE_ROLE_KEY) {
    const rows = await supabaseServiceRequest<Array<{ id: string }>>(
      env,
      `/rest/v1/scheduled_actions?workspace_id=eq.${encodeURIComponent(workspaceId)}&entity_type=eq.${encodeURIComponent(entityType)}&entity_id=eq.${encodeURIComponent(entityId)}&state=in.(pending,retry)`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          state: 'cancelled',
          last_error: reason,
          locked_until: null,
          updated_at: now,
        }),
      }
    )
    return rows.length
  }

  const store = demoStore ?? []
  let cancelled = 0
  for (const job of store) {
    if (
      job.workspace_id === workspaceId &&
      job.entity_type === entityType &&
      job.entity_id === entityId &&
      (job.state === 'pending' || job.state === 'retry')
    ) {
      job.state = 'cancelled'
      job.last_error = reason
      job.locked_until = null
      job.updated_at = now
      cancelled += 1
    }
  }
  return cancelled
}

export async function scheduleAppointmentReminders(
  env: PrivilegedEnv,
  params: {
    appointmentId: string
    workspaceId: string
    leadId: string
    leadName?: string
    startTimeUtc: string
    timezone: string
    status: string
    config?: Partial<ReminderConfig>
    cancelExistingFirst?: boolean
    cancelReason?: string
    nowMs?: number
  },
  demoStore?: ScheduledActionRecord[]
): Promise<{ cancelled: number; scheduled: ScheduledActionRecord[] }> {
  let cancelled = 0
  if (params.cancelExistingFirst) {
    cancelled = await cancelEntityScheduledActions(
      env,
      params.workspaceId,
      'appointment',
      params.appointmentId,
      params.cancelReason ?? 'Appointment schedule updated',
      demoStore
    )
  }

  const computed = computeAppointmentReminderJobs(params)
  const scheduled: ScheduledActionRecord[] = []
  for (const job of computed) {
    try {
      const record = await scheduleAction(
        env,
        {
          workspaceId: params.workspaceId,
          actionType: 'appointment_reminder',
          entityType: 'appointment',
          entityId: params.appointmentId,
          runAt: job.runAt,
          maxAttempts: 4,
          idempotencyKey: job.idempotencyKey,
          payload: job.payload,
        },
        demoStore
      )
      scheduled.push(record)
    } catch (err) {
      logEvent('error', 'appointment_reminder_schedule_failed', {
        workspaceId: params.workspaceId,
        appointmentId: params.appointmentId,
        idempotencyKey: job.idempotencyKey,
        error: err,
      })
      throw err
    }
  }

  return { cancelled, scheduled }
}

export async function listScheduledActions(
  env: PrivilegedEnv,
  filters: {
    workspaceId?: string
    state?: ScheduledActionState
    actionType?: ScheduledActionType
    entityType?: string
    entityId?: string
    limit?: number
    offset?: number
  },
  demoStore?: ScheduledActionRecord[]
): Promise<ScheduledActionRecord[]> {
  const limit = Math.max(1, Math.min(100, filters.limit ?? 50))
  const offset = Math.max(0, filters.offset ?? 0)

  if (configured(env) && env.SUPABASE_SERVICE_ROLE_KEY) {
    const qs = query({
      select: '*',
      workspace_id: filters.workspaceId ? `eq.${filters.workspaceId}` : undefined,
      state: filters.state ? `eq.${filters.state}` : undefined,
      action_type: filters.actionType ? `eq.${filters.actionType}` : undefined,
      entity_type: filters.entityType ? `eq.${filters.entityType}` : undefined,
      entity_id: filters.entityId ? `eq.${filters.entityId}` : undefined,
      order: 'run_at.desc',
      limit,
      offset,
    })
    return supabaseServiceRequest<ScheduledActionRecord[]>(env, `/rest/v1/scheduled_actions?${qs}`)
  }

  const store = demoStore ?? []
  return store
    .filter((item) => {
      if (filters.workspaceId && item.workspace_id !== filters.workspaceId) return false
      if (filters.state && item.state !== filters.state) return false
      if (filters.actionType && item.action_type !== filters.actionType) return false
      if (filters.entityType && item.entity_type !== filters.entityType) return false
      if (filters.entityId && item.entity_id !== filters.entityId) return false
      return true
    })
    .slice(offset, offset + limit)
}

export async function retryScheduledAction(
  env: PrivilegedEnv,
  actionId: string,
  demoStore?: ScheduledActionRecord[]
): Promise<ScheduledActionRecord | null> {
  const now = new Date().toISOString()

  if (configured(env) && env.SUPABASE_SERVICE_ROLE_KEY) {
    const rows = await supabaseServiceRequest<ScheduledActionRecord[]>(
      env,
      `/rest/v1/scheduled_actions?id=eq.${encodeURIComponent(actionId)}&state=in.(failed,cancelled,retry)`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          state: 'pending',
          run_at: now,
          next_retry_at: null,
          locked_until: null,
          updated_at: now,
        }),
      }
    )
    return rows[0] ?? null
  }

  const store = demoStore ?? []
  const job = store.find(
    (item) => item.id === actionId && (item.state === 'failed' || item.state === 'cancelled' || item.state === 'retry')
  )
  if (!job) return null
  job.state = 'pending'
  job.run_at = now
  job.next_retry_at = null
  job.locked_until = null
  job.updated_at = now
  return job
}
