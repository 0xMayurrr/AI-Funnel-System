import { z } from 'zod'
import { resolveApprovedBusinessDnaSnapshot, type MemoryDnaProfileRecord, type MemoryDnaVersionRecord } from './dna-snapshot.ts'
import { logEvent } from './logger.ts'
import { type MemoryQualificationRecord } from './qualification-store.ts'
import { isValidIanaTimezone } from './scheduler.ts'
import { configured, supabaseRequest, supabaseServiceRequest, SupabaseHttpError, type PrivilegedEnv } from './supabase.ts'

const hhmmRegex = /^([01]\d|2[0-3]):[0-5]\d$/
const yyyyMmDdRegex = /^\d{4}-\d{2}-\d{2}$/

export const dayHoursSchema = z
  .object({
    enabled: z.boolean().default(true),
    start: z.string().regex(hhmmRegex, 'Use HH:MM 24-hour format').default('09:00'),
    end: z.string().regex(hhmmRegex, 'Use HH:MM 24-hour format').default('17:00'),
  })
  .refine((v) => !v.enabled || v.end > v.start, 'Closing time must be after opening time')

export const breakPeriodSchema = z
  .object({
    start: z.string().regex(hhmmRegex, 'Use HH:MM 24-hour format'),
    end: z.string().regex(hhmmRegex, 'Use HH:MM 24-hour format'),
    label: z.string().max(80).optional(),
  })
  .refine((v) => v.end > v.start, 'Break end must be after break start')

export const appointmentTypeConfigSchema = z.object({
  code: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(80),
  duration_minutes: z.number().int().min(5).max(480),
})

export const bookingSettingsSchema = z.object({
  available_days: z.array(z.number().int().min(0).max(6)).min(0).max(7).default([1, 2, 3, 4, 5]),
  opening_hours: z
    .record(z.enum(['0', '1', '2', '3', '4', '5', '6']), dayHoursSchema)
    .default({
      '0': { enabled: false, start: '09:00', end: '17:00' },
      '1': { enabled: true, start: '09:00', end: '17:00' },
      '2': { enabled: true, start: '09:00', end: '17:00' },
      '3': { enabled: true, start: '09:00', end: '17:00' },
      '4': { enabled: true, start: '09:00', end: '17:00' },
      '5': { enabled: true, start: '09:00', end: '17:00' },
      '6': { enabled: false, start: '09:00', end: '17:00' },
    }),
  appointment_duration_minutes: z.number().int().min(5).max(480).default(30),
  buffer_minutes: z.number().int().min(0).max(180).default(10),
  min_advance_minutes: z.number().int().min(0).max(10080).default(60),
  max_advance_days: z.number().int().min(1).max(365).default(60),
  break_periods: z.array(breakPeriodSchema).max(10).default([]),
  blocked_dates: z.array(z.string().regex(yyyyMmDdRegex, 'Use YYYY-MM-DD date format')).max(365).default([]),
  require_confirmation: z.boolean().default(true),
  allow_cancellation: z.boolean().default(true),
  cancellation_cutoff_minutes: z.number().int().min(0).max(10080).default(120),
  allow_rescheduling: z.boolean().default(true),
  reschedule_cutoff_minutes: z.number().int().min(0).max(10080).default(120),
  max_bookings_per_slot: z.number().int().min(1).max(50).default(1),
  appointment_types: z
    .array(appointmentTypeConfigSchema)
    .min(1)
    .max(20)
    .default([
      { code: 'consultation', label: 'Consultation', duration_minutes: 30 },
      { code: 'site_visit', label: 'Site Visit', duration_minutes: 60 },
      { code: 'virtual_meeting', label: 'Virtual Meeting', duration_minutes: 30 },
    ]),
})

export type BookingSettings = z.infer<typeof bookingSettingsSchema>

export const DEFAULT_BOOKING_SETTINGS: BookingSettings = bookingSettingsSchema.parse({})

export type WorkspaceBookingConfig = {
  id?: string
  workspace_id: string
  provider?: string
  booking_url: string
  active: boolean
  timezone: string
  booking_settings: BookingSettings
}

export const bookingConfigPutSchema = z.object({
  url: z
    .string()
    .url()
    .max(2048)
    .refine((value) => new URL(value).protocol === 'https:', 'Booking link must use HTTPS.')
    .optional(),
  booking_url: z
    .string()
    .url()
    .max(2048)
    .refine((value) => new URL(value).protocol === 'https:', 'Booking link must use HTTPS.')
    .optional(),
  timezone: z
    .string()
    .refine((tz) => isValidIanaTimezone(tz), 'Invalid IANA timezone identifier.')
    .optional(),
  active: z.boolean().optional(),
  booking_settings: bookingSettingsSchema.partial().optional(),
})

export type AppointmentHistoryEventType =
  | 'created'
  | 'updated'
  | 'confirmed'
  | 'rescheduled'
  | 'cancelled'
  | 'attended'
  | 'no_show'
  | 'admin_override'

export type AppointmentHistoryRecord = {
  id: string
  workspace_id: string
  appointment_id: string
  event_type: AppointmentHistoryEventType
  previous_status?: string | null
  new_status?: string | null
  actor_type: 'user' | 'admin' | 'system' | 'ai_agent'
  actor_id?: string | null
  reason?: string | null
  metadata: Record<string, unknown>
  created_at: string
}

export function normalizeAppointmentStatus(status: string | undefined | null): string {
  const s = String(status ?? 'pending').toLowerCase()
  if (s === 'scheduled') return 'pending'
  return s
}

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  pending: ['confirmed', 'rescheduled', 'cancelled', 'completed', 'visited', 'no_show'],
  confirmed: ['rescheduled', 'cancelled', 'completed', 'visited', 'no_show', 'reminded'],
  reminded: ['confirmed', 'rescheduled', 'cancelled', 'completed', 'visited', 'no_show'],
  rescheduled: ['confirmed', 'rescheduled', 'cancelled', 'completed', 'visited', 'no_show'],
  completed: [],
  visited: [],
  no_show: ['rescheduled'],
  cancelled: [],
}

export function validateAppointmentTransition(
  currentStatus: string,
  targetStatus: string,
  options?: { isAdminOverride?: boolean; reason?: string }
): void {
  const from = normalizeAppointmentStatus(currentStatus)
  const to = normalizeAppointmentStatus(targetStatus)
  if (from === to) return

  if (options?.isAdminOverride) {
    if (!options.reason || options.reason.trim().length < 3) {
      throw new SupabaseHttpError('Administrative override requires a reason.', 422, 'OVERRIDE_REASON_REQUIRED')
    }
    return
  }

  const allowed = ALLOWED_TRANSITIONS[from] ?? []
  if (!allowed.includes(to)) {
    throw new SupabaseHttpError(
      `Invalid appointment status transition from '${from}' to '${to}'.`,
      422,
      'INVALID_STATUS_TRANSITION'
    )
  }
}

export async function getWorkspaceBookingConfig<TEnv extends PrivilegedEnv>(
  env: TEnv,
  accessToken: string,
  workspaceId: string,
  memoryBookingConfigs: Record<string, WorkspaceBookingConfig>
): Promise<WorkspaceBookingConfig> {
  if (!configured(env)) {
    return (
      memoryBookingConfigs[workspaceId] ?? {
        workspace_id: workspaceId,
        provider: 'external_link',
        booking_url: 'https://cal.com/buildicy/consultation',
        active: true,
        timezone: 'UTC',
        booking_settings: DEFAULT_BOOKING_SETTINGS,
      }
    )
  }

  const rows = await supabaseRequest<
    Array<{
      id?: string
      provider?: string
      booking_url?: string
      active?: boolean
      timezone?: string
      booking_settings?: Partial<BookingSettings> | null
    }>
  >(
    env,
    accessToken,
    `/rest/v1/booking_configs?select=id,provider,booking_url,active,timezone,booking_settings&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`
  ).catch(() => [])

  const row = rows[0]
  const parsedSettings = bookingSettingsSchema.safeParse(row?.booking_settings ?? {})
  return {
    id: row?.id,
    workspace_id: workspaceId,
    provider: row?.provider ?? 'external_link',
    booking_url: row?.booking_url ?? 'https://cal.com/buildicy/consultation',
    active: row?.active ?? true,
    timezone: row?.timezone && isValidIanaTimezone(row.timezone) ? row.timezone : 'UTC',
    booking_settings: parsedSettings.success ? parsedSettings.data : DEFAULT_BOOKING_SETTINGS,
  }
}

// ----------------------------------------------------------------------------
// Timezone & DST-Safe Calendar Math (Zero external dependencies)
// ----------------------------------------------------------------------------

function getTzParts(utcMs: number, timezone: string) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = fmt.formatToParts(new Date(utcMs))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const hour = get('hour') === 24 ? 0 : get('hour')
  const minute = get('minute')
  const second = get('second')
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  return { year, month, day, hour, minute, second, weekday, dateStr, timeStr }
}

/**
 * Converts a wall-clock YYYY-MM-DD + HH:MM in an IANA timezone to a UTC epoch ms.
 * Handles DST transitions by refining the offset twice.
 */
export function localDateTimeToUtcMs(dateStr: string, timeStr: string, timezone: string): number {
  const [y, m, d] = dateStr.split('-').map(Number)
  const [hh, mm] = timeStr.split(':').map(Number)
  const naiveUtc = Date.UTC(y, m - 1, d, hh, mm, 0, 0)

  // First pass offset estimation
  const p1 = getTzParts(naiveUtc, timezone)
  const asUtc1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, 0, 0)
  const guess1 = naiveUtc - (asUtc1 - naiveUtc)

  // Second pass handles DST boundary jumps
  const p2 = getTzParts(guess1, timezone)
  const asUtc2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, 0, 0)
  return guess1 - (asUtc2 - naiveUtc)
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export type ActiveAppointmentWindow = {
  id: string
  start_time: string
  end_time?: string | null
  status: string
}

export type AvailableSlot = {
  start_time_utc: string
  end_time_utc: string
  local_date: string
  local_start: string
  local_end: string
  timezone: string
  remaining_capacity: number
}

const ACTIVE_OCCUPYING_STATUSES = new Set(['pending', 'confirmed', 'reminded', 'rescheduled'])

export function calculateAvailableSlots(params: {
  config: WorkspaceBookingConfig
  existingAppointments: ActiveAppointmentWindow[]
  startDate?: string
  days?: number
  durationMinutes?: number
  nowMs?: number
}): AvailableSlot[] {
  const tz = isValidIanaTimezone(params.config.timezone) ? params.config.timezone : 'UTC'
  const settings = params.config.booking_settings
  const nowMs = params.nowMs ?? Date.now()
  const duration = Math.max(5, Math.min(480, params.durationMinutes ?? settings.appointment_duration_minutes))
  const bufferMs = settings.buffer_minutes * 60_000
  const minStartMs = nowMs + settings.min_advance_minutes * 60_000
  const maxStartMs = nowMs + settings.max_advance_days * 24 * 60 * 60_000
  const daysCount = Math.max(1, Math.min(31, params.days ?? 7))

  const todayLocal = getTzParts(nowMs, tz).dateStr
  const baseDate = params.startDate && yyyyMmDdRegex.test(params.startDate) ? params.startDate : todayLocal

  const activeWindows = params.existingAppointments
    .filter((a) => ACTIVE_OCCUPYING_STATUSES.has(normalizeAppointmentStatus(a.status)))
    .map((a) => {
      const s = new Date(a.start_time).getTime()
      const e = a.end_time ? new Date(a.end_time).getTime() : s + settings.appointment_duration_minutes * 60_000
      return { startMs: s - bufferMs, endMs: e + bufferMs }
    })
    .filter((w) => !Number.isNaN(w.startMs) && !Number.isNaN(w.endMs))

  const blockedSet = new Set(settings.blocked_dates)
  const availableDaySet = new Set(settings.available_days)
  const slots: AvailableSlot[] = []

  for (let d = 0; d < daysCount; d++) {
    const dateStr = addDaysToDateStr(baseDate, d)
    if (blockedSet.has(dateStr)) continue

    const middayUtc = localDateTimeToUtcMs(dateStr, '12:00', tz)
    const weekday = getTzParts(middayUtc, tz).weekday
    if (!availableDaySet.has(weekday)) continue

    const dayConfig = settings.opening_hours[String(weekday) as keyof typeof settings.opening_hours]
    if (!dayConfig || !dayConfig.enabled) continue

    const dayOpenUtc = localDateTimeToUtcMs(dateStr, dayConfig.start, tz)
    const dayCloseUtc = localDateTimeToUtcMs(dateStr, dayConfig.end, tz)
    if (dayCloseUtc <= dayOpenUtc) continue

    const stepMs = (duration + settings.buffer_minutes) * 60_000
    const durationMs = duration * 60_000

    for (let slotStart = dayOpenUtc; slotStart + durationMs <= dayCloseUtc; slotStart += stepMs) {
      const slotEnd = slotStart + durationMs
      if (slotStart < minStartMs || slotStart > maxStartMs) continue

      const localStartParts = getTzParts(slotStart, tz)
      const localEndParts = getTzParts(slotEnd, tz)
      const localStartMin = localStartParts.hour * 60 + localStartParts.minute
      const localEndMin = localEndParts.hour * 60 + localEndParts.minute

      // Skip if overlapping any configured break period
      const hitsBreak = settings.break_periods.some((bp) => {
        const bpStart = timeToMinutes(bp.start)
        const bpEnd = timeToMinutes(bp.end)
        return localStartMin < bpEnd && localEndMin > bpStart
      })
      if (hitsBreak) continue

      // Count overlapping active bookings (buffer already padded on activeWindows)
      let overlapCount = 0
      for (const w of activeWindows) {
        if (w.startMs < slotEnd && w.endMs > slotStart) {
          overlapCount++
        }
      }

      const remaining = settings.max_bookings_per_slot - overlapCount
      if (remaining <= 0) continue

      slots.push({
        start_time_utc: new Date(slotStart).toISOString(),
        end_time_utc: new Date(slotEnd).toISOString(),
        local_date: localStartParts.dateStr,
        local_start: localStartParts.timeStr,
        local_end: localEndParts.timeStr,
        timezone: tz,
        remaining_capacity: remaining,
      })
    }
  }

  return slots
}

export function validateBookingRequestAgainstConfig(params: {
  config: WorkspaceBookingConfig
  startTimeIso: string
  endTimeIso: string
  existingAppointments: ActiveAppointmentWindow[]
  excludeAppointmentId?: string
  nowMs?: number
  bypassAdvanceLimits?: boolean
}): void {
  const tz = isValidIanaTimezone(params.config.timezone) ? params.config.timezone : 'UTC'
  const settings = params.config.booking_settings
  const nowMs = params.nowMs ?? Date.now()

  const startMs = new Date(params.startTimeIso).getTime()
  const endMs = new Date(params.endTimeIso).getTime()
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    throw new SupabaseHttpError('Appointment end_time must be after start_time.', 422, 'INVALID_TIME_RANGE')
  }

  if (!params.bypassAdvanceLimits) {
    if (startMs < nowMs + settings.min_advance_minutes * 60_000) {
      throw new SupabaseHttpError(
        `Appointments must be booked at least ${settings.min_advance_minutes} minutes in advance.`,
        422,
        'MIN_ADVANCE_VIOLATION'
      )
    }
    if (startMs > nowMs + settings.max_advance_days * 24 * 60 * 60_000) {
      throw new SupabaseHttpError(
        `Appointments cannot be booked more than ${settings.max_advance_days} days in advance.`,
        422,
        'MAX_ADVANCE_VIOLATION'
      )
    }

    const localStart = getTzParts(startMs, tz)
    const localEnd = getTzParts(endMs, tz)

    if (settings.blocked_dates.includes(localStart.dateStr)) {
      throw new SupabaseHttpError(`Bookings are blocked on ${localStart.dateStr}.`, 422, 'DATE_BLOCKED')
    }

    if (!settings.available_days.includes(localStart.weekday)) {
      throw new SupabaseHttpError('Business is closed on the selected day.', 422, 'OUTSIDE_OPERATING_DAYS')
    }

    const dayHours = settings.opening_hours[String(localStart.weekday) as keyof typeof settings.opening_hours]
    if (!dayHours || !dayHours.enabled) {
      throw new SupabaseHttpError('Business hours are disabled for the selected day.', 422, 'OUTSIDE_OPERATING_HOURS')
    }

    const startMin = localStart.hour * 60 + localStart.minute
    const endMin = localEnd.hour * 60 + localEnd.minute
    if (
      localStart.dateStr !== localEnd.dateStr ||
      startMin < timeToMinutes(dayHours.start) ||
      endMin > timeToMinutes(dayHours.end)
    ) {
      throw new SupabaseHttpError(
        `Appointment must fall within business hours (${dayHours.start}–${dayHours.end} ${tz}).`,
        422,
        'OUTSIDE_OPERATING_HOURS'
      )
    }

    const hitsBreak = settings.break_periods.some(
      (bp) => startMin < timeToMinutes(bp.end) && endMin > timeToMinutes(bp.start)
    )
    if (hitsBreak) {
      throw new SupabaseHttpError('Selected time overlaps a configured break period.', 422, 'BREAK_PERIOD_CONFLICT')
    }
  }

  const bufferMs = settings.buffer_minutes * 60_000
  const overlapping = params.existingAppointments.filter((a) => {
    if (params.excludeAppointmentId && a.id === params.excludeAppointmentId) return false
    if (!ACTIVE_OCCUPYING_STATUSES.has(normalizeAppointmentStatus(a.status))) return false
    const aStart = new Date(a.start_time).getTime() - bufferMs
    const aEnd = (a.end_time ? new Date(a.end_time).getTime() : new Date(a.start_time).getTime() + settings.appointment_duration_minutes * 60_000) + bufferMs
    return aStart < endMs && aEnd > startMs
  })

  if (overlapping.length >= settings.max_bookings_per_slot) {
    throw new SupabaseHttpError(
      'Selected time slot is unavailable or conflicts with an existing appointment.',
      409,
      'APPOINTMENT_CONFLICT'
    )
  }
}

export async function recordAppointmentHistory<TEnv extends PrivilegedEnv>(
  env: TEnv,
  entry: {
    workspaceId: string
    appointmentId: string
    eventType: AppointmentHistoryEventType
    previousStatus?: string | null
    newStatus?: string | null
    actorType?: 'user' | 'admin' | 'system' | 'ai_agent'
    actorId?: string | null
    reason?: string | null
    metadata?: Record<string, unknown>
  },
  memoryHistory: AppointmentHistoryRecord[]
): Promise<AppointmentHistoryRecord> {
  const now = new Date().toISOString()
  if (!configured(env)) {
    const rec: AppointmentHistoryRecord = {
      id: `ah-${crypto.randomUUID()}`,
      workspace_id: entry.workspaceId,
      appointment_id: entry.appointmentId,
      event_type: entry.eventType,
      previous_status: entry.previousStatus ?? null,
      new_status: entry.newStatus ?? null,
      actor_type: entry.actorType ?? 'user',
      actor_id: entry.actorId ?? null,
      reason: entry.reason ?? null,
      metadata: entry.metadata ?? {},
      created_at: now,
    }
    memoryHistory.unshift(rec)
    return rec
  }

  const rows = await supabaseServiceRequest<AppointmentHistoryRecord[]>(env, '/rest/v1/appointment_history', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      workspace_id: entry.workspaceId,
      appointment_id: entry.appointmentId,
      event_type: entry.eventType,
      previous_status: entry.previousStatus ?? null,
      new_status: entry.newStatus ?? null,
      actor_type: entry.actorType ?? 'user',
      actor_id: entry.actorId ?? null,
      reason: entry.reason ?? null,
      metadata: entry.metadata ?? {},
    }),
  })
  return rows[0]
}

export async function listAppointmentHistory<TEnv extends PrivilegedEnv>(
  env: TEnv,
  accessToken: string | null,
  workspaceId: string,
  appointmentId: string,
  memoryHistory: AppointmentHistoryRecord[],
  useServiceRole = false
): Promise<AppointmentHistoryRecord[]> {
  if (!configured(env)) {
    return memoryHistory
      .filter((h) => h.workspace_id === workspaceId && h.appointment_id === appointmentId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
  }

  const path = `/rest/v1/appointment_history?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&appointment_id=eq.${encodeURIComponent(appointmentId)}&order=created_at.desc&limit=100`
  if (useServiceRole || !accessToken) {
    return await supabaseServiceRequest<AppointmentHistoryRecord[]>(env, path)
  }
  return await supabaseRequest<AppointmentHistoryRecord[]>(env, accessToken, path)
}

export type BookingEligibilityResult = {
  eligible: boolean
  overridden: boolean
  qualificationStatus: string | null
  dnaVersion: number | null
  evaluationId: string | null
  overrideReason?: string
}

async function auditRejectedBookingAttempt<TEnv extends PrivilegedEnv>(
  env: TEnv,
  params: {
    workspaceId: string
    leadId: string
    code: string
    reason: string
    qualificationStatus: string | null
    dnaVersion: number | null
    requestId?: string
    memoryLeads: Array<Record<string, any>>
  }
) {
  logEvent('warn', 'booking_eligibility_rejected', {
    requestId: params.requestId,
    workspaceId: params.workspaceId,
    leadId: params.leadId,
    code: params.code,
    qualificationStatus: params.qualificationStatus,
    dnaVersion: params.dnaVersion,
  })

  if (!configured(env)) {
    const lead = params.memoryLeads.find((l) => l.id === params.leadId && l.workspace_id === params.workspaceId)
    if (lead) {
      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: 'BOOKING_ELIGIBILITY_REJECTED',
        details: `${params.code}: ${params.reason}`,
        created_at: new Date().toISOString(),
        actor: 'Buildicy Booking Guard',
      })
    }
    return
  }

  await supabaseServiceRequest(env, '/rest/v1/lead_activities', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      workspace_id: params.workspaceId,
      lead_id: params.leadId,
      activity_type: 'booking_rejected',
      details: {
        code: params.code,
        reason: params.reason,
        qualification_status: params.qualificationStatus,
        dna_version: params.dnaVersion,
        request_id: params.requestId ?? null,
      },
    }),
  }).catch((err) => {
    logEvent('warn', 'booking_rejection_audit_failed', { workspaceId: params.workspaceId, leadId: params.leadId, error: err })
  })
}

/**
 * Authoritative server-side qualification-to-booking guard.
 * Reads the persisted qualification evaluation and approved Business DNA version;
 * never trusts frontend or AI agent claims.
 */
export async function verifyLeadBookingEligibility<TEnv extends PrivilegedEnv>(params: {
  env: TEnv
  accessToken?: string
  workspaceId: string
  leadId: string
  isPlatformAdmin: boolean
  adminOverride?: boolean
  overrideReason?: string
  requestId?: string
  memoryBusinessDna: Record<string, MemoryDnaProfileRecord>
  memoryBusinessDnaVersions: Record<string, MemoryDnaVersionRecord[]>
  memoryQualificationEvaluations: MemoryQualificationRecord[]
  memoryLeads: Array<Record<string, any>>
}): Promise<BookingEligibilityResult> {
  const { env, accessToken, workspaceId, leadId, isPlatformAdmin, adminOverride, overrideReason, requestId } = params

  if (adminOverride) {
    if (!isPlatformAdmin) {
      throw new SupabaseHttpError('Platform administrator access is required for booking eligibility override.', 403, 'PLATFORM_ADMIN_REQUIRED')
    }
    if (!overrideReason || overrideReason.trim().length < 3) {
      throw new SupabaseHttpError('Administrative booking override requires a reason.', 422, 'OVERRIDE_REASON_REQUIRED')
    }
    return {
      eligible: true,
      overridden: true,
      qualificationStatus: 'admin_override',
      dnaVersion: null,
      evaluationId: null,
      overrideReason: overrideReason.trim(),
    }
  }

  const dnaResolution = await resolveApprovedBusinessDnaSnapshot({
    env,
    accessToken,
    workspaceId,
    memoryBusinessDna: params.memoryBusinessDna,
    memoryBusinessDnaVersions: params.memoryBusinessDnaVersions,
  })

  if (!dnaResolution.ok) {
    const msg = dnaResolution.message || 'Approved Business DNA is required before booking appointments.'
    await auditRejectedBookingAttempt(env, {
      workspaceId,
      leadId,
      code: 'BUSINESS_DNA_NOT_APPROVED',
      reason: msg,
      qualificationStatus: null,
      dnaVersion: dnaResolution.version,
      requestId,
      memoryLeads: params.memoryLeads,
    })
    throw new SupabaseHttpError(msg, 422, 'BUSINESS_DNA_NOT_APPROVED')
  }

  let latestEval: {
    id?: string
    workspace_id?: string
    lead_id?: string
    qualification_status?: string
    classification?: string
    dna_version?: number | null
  } | null = null

  if (!configured(env)) {
    const matches = params.memoryQualificationEvaluations
      .filter((e) => e.workspace_id === workspaceId && e.lead_id === leadId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    latestEval = matches[0] ?? null
  } else {
    const evalRows = await supabaseRequest<
      Array<{
        id: string
        workspace_id: string
        lead_id: string
        qualification_status?: string
        classification?: string
        dna_version?: number | null
      }>
    >(
      env,
      accessToken || '',
      `/rest/v1/qualification_results?select=id,workspace_id,lead_id,qualification_status,classification,dna_version&workspace_id=eq.${encodeURIComponent(workspaceId)}&lead_id=eq.${encodeURIComponent(leadId)}&order=created_at.desc&limit=1`
    )
    latestEval = evalRows[0] ?? null
  }

  if (!latestEval || latestEval.workspace_id !== workspaceId || latestEval.lead_id !== leadId) {
    const msg = 'Lead must complete Business DNA qualification before booking an appointment.'
    await auditRejectedBookingAttempt(env, {
      workspaceId,
      leadId,
      code: 'QUALIFICATION_REQUIRED',
      reason: msg,
      qualificationStatus: null,
      dnaVersion: dnaResolution.version,
      requestId,
      memoryLeads: params.memoryLeads,
    })
    throw new SupabaseHttpError(msg, 422, 'QUALIFICATION_REQUIRED')
  }

  if (
    dnaResolution.version != null &&
    latestEval.dna_version != null &&
    Number(latestEval.dna_version) < Number(dnaResolution.version)
  ) {
    const msg = `Lead qualification (DNA v${latestEval.dna_version}) is stale against approved Business DNA v${dnaResolution.version}. Re-qualify before booking.`
    await auditRejectedBookingAttempt(env, {
      workspaceId,
      leadId,
      code: 'QUALIFICATION_STALE',
      reason: msg,
      qualificationStatus: latestEval.qualification_status ?? null,
      dnaVersion: latestEval.dna_version,
      requestId,
      memoryLeads: params.memoryLeads,
    })
    throw new SupabaseHttpError(msg, 422, 'QUALIFICATION_STALE')
  }

  const qStatus = String(latestEval.qualification_status ?? (latestEval.classification === 'qualified' ? 'qualified' : latestEval.classification === 'unqualified' ? 'disqualified' : 'needs_human_review'))

  if (qStatus === 'qualified') {
    return {
      eligible: true,
      overridden: false,
      qualificationStatus: qStatus,
      dnaVersion: latestEval.dna_version ?? dnaResolution.version ?? null,
      evaluationId: latestEval.id ? String(latestEval.id) : null,
    }
  }

  const rejectMap: Record<string, { code: string; message: string }> = {
    disqualified: {
      code: 'LEAD_DISQUALIFIED',
      message: 'Disqualified leads are blocked from automated appointment booking.',
    },
    needs_more_info: {
      code: 'QUALIFICATION_NEEDS_MORE_INFO',
      message: 'Lead requires additional qualification information before booking.',
    },
    needs_human_review: {
      code: 'QUALIFICATION_HUMAN_REVIEW_REQUIRED',
      message: 'Lead requires human review before an appointment can be booked.',
    },
  }
  const rejection = rejectMap[qStatus] ?? {
    code: 'QUALIFICATION_NOT_ELIGIBLE',
    message: `Lead qualification status '${qStatus}' is not eligible for booking.`,
  }

  await auditRejectedBookingAttempt(env, {
    workspaceId,
    leadId,
    code: rejection.code,
    reason: rejection.message,
    qualificationStatus: qStatus,
    dnaVersion: latestEval.dna_version ?? dnaResolution.version ?? null,
    requestId,
    memoryLeads: params.memoryLeads,
  })
  throw new SupabaseHttpError(rejection.message, 422, rejection.code)
}
