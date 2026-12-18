import { z } from 'zod'
import {
  calculateAvailableSlots,
  getWorkspaceBookingConfig,
  type ActiveAppointmentWindow,
  type WorkspaceBookingConfig,
} from './booking.ts'
import { resolveApprovedBusinessDnaSnapshot, type MemoryDnaProfileRecord, type MemoryDnaVersionRecord } from './dna-snapshot.ts'
import { logEvent } from './logger.ts'
import { configured, supabaseRequest, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'

export const CALENDAR_FEATURE_KEYS = [
  'smart_scheduling',
  'ai_assistant',
  'appointment_intelligence',
  'no_show_intelligence',
  'daily_briefing',
  'calendar_optimisation',
  'google_calendar_sync',
] as const

export type CalendarFeatureKey = (typeof CALENDAR_FEATURE_KEYS)[number]

export type CalendarFeatureFlags = Record<CalendarFeatureKey, boolean>

export const DEFAULT_CALENDAR_FEATURES: CalendarFeatureFlags = {
  smart_scheduling: true,
  ai_assistant: true,
  appointment_intelligence: true,
  no_show_intelligence: true,
  daily_briefing: true,
  calendar_optimisation: true,
  google_calendar_sync: false,
}

export type CalendarEntitlementRecord = {
  workspace_id: string
  enabled: boolean
  plan_tier: 'none' | 'pro' | 'enterprise'
  ai_enabled: boolean
  features: CalendarFeatureFlags
  activated_at: string | null
  revoked_at: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

export type CalendarUsageLogRecord = {
  id: string
  workspace_id: string
  feature_key: string
  actor_user_id: string | null
  metadata: Record<string, unknown>
  created_at: string
}

export const calendarEntitlementUpdateSchema = z.object({
  enabled: z.boolean(),
  plan_tier: z.enum(['none', 'pro', 'enterprise']).default('pro'),
  ai_enabled: z.boolean().default(true),
  features: z
    .object({
      smart_scheduling: z.boolean().optional(),
      ai_assistant: z.boolean().optional(),
      appointment_intelligence: z.boolean().optional(),
      no_show_intelligence: z.boolean().optional(),
      daily_briefing: z.boolean().optional(),
      calendar_optimisation: z.boolean().optional(),
      google_calendar_sync: z.boolean().optional(),
    })
    .optional(),
})

export const smartSchedulingRequestSchema = z.object({
  lead_id: z.string().min(1).max(160).optional(),
  appointment_type: z.string().trim().min(1).max(40).default('consultation'),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days_ahead: z.number().int().min(1).max(14).default(5),
})

export const calendarAssistantRequestSchema = z.object({
  question: z.string().trim().min(2).max(1000),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

export const memoryCalendarEntitlements: Record<string, CalendarEntitlementRecord> = {}
export const memoryCalendarUsageLogs: CalendarUsageLogRecord[] = []

function normalizeEntitlement(workspaceId: string, row?: Partial<CalendarEntitlementRecord> | null): CalendarEntitlementRecord {
  const now = new Date().toISOString()
  return {
    workspace_id: workspaceId,
    enabled: Boolean(row?.enabled ?? false),
    plan_tier: (row?.plan_tier as CalendarEntitlementRecord['plan_tier']) ?? 'none',
    ai_enabled: Boolean(row?.ai_enabled ?? false),
    features: {
      ...DEFAULT_CALENDAR_FEATURES,
      ...(row?.features && typeof row.features === 'object' ? row.features : {}),
    },
    activated_at: row?.activated_at ?? null,
    revoked_at: row?.revoked_at ?? null,
    updated_by: row?.updated_by ?? null,
    created_at: row?.created_at ?? now,
    updated_at: row?.updated_at ?? now,
  }
}

export async function getCalendarEntitlement(
  env: PrivilegedEnv,
  workspaceId: string
): Promise<CalendarEntitlementRecord> {
  if (!configured(env)) {
    return normalizeEntitlement(workspaceId, memoryCalendarEntitlements[workspaceId])
  }
  const rows = await supabaseServiceRequest<CalendarEntitlementRecord[]>(
    env,
    `/rest/v1/calendar_entitlements?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`
  ).catch(() => [])
  return normalizeEntitlement(workspaceId, rows[0])
}

export async function upsertCalendarEntitlement(
  env: PrivilegedEnv,
  workspaceId: string,
  actorUserId: string,
  input: z.infer<typeof calendarEntitlementUpdateSchema>
): Promise<CalendarEntitlementRecord> {
  const current = await getCalendarEntitlement(env, workspaceId)
  const now = new Date().toISOString()
  const nextFeatures: CalendarFeatureFlags = {
    ...current.features,
    ...(input.features ?? {}),
  }
  const next: CalendarEntitlementRecord = {
    workspace_id: workspaceId,
    enabled: input.enabled,
    plan_tier: input.enabled ? (input.plan_tier === 'none' ? 'pro' : input.plan_tier) : 'none',
    ai_enabled: input.enabled ? input.ai_enabled : false,
    features: nextFeatures,
    activated_at: input.enabled ? current.activated_at ?? now : current.activated_at,
    revoked_at: !input.enabled && current.enabled ? now : input.enabled ? null : current.revoked_at,
    updated_by: actorUserId,
    created_at: current.created_at,
    updated_at: now,
  }

  if (!configured(env)) {
    memoryCalendarEntitlements[workspaceId] = next
    return next
  }

  const rows = await supabaseServiceRequest<CalendarEntitlementRecord[]>(env, '/rest/v1/calendar_entitlements', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      workspace_id: workspaceId,
      enabled: next.enabled,
      plan_tier: next.plan_tier,
      ai_enabled: next.ai_enabled,
      features: next.features,
      activated_at: next.activated_at,
      revoked_at: next.revoked_at,
      updated_by: actorUserId,
      updated_at: now,
    }),
  })
  return normalizeEntitlement(workspaceId, rows[0] ?? next)
}

export async function assertCalendarEntitlement(
  env: PrivilegedEnv,
  workspaceId: string,
  options?: { featureKey?: CalendarFeatureKey; requireAi?: boolean }
): Promise<CalendarEntitlementRecord> {
  const ent = await getCalendarEntitlement(env, workspaceId)
  if (!ent.enabled) {
    throw Object.assign(
      new Error('Buildicy Calendar (B Calendar) is a premium add-on and is not enabled for this workspace.'),
      { status: 403, code: 'CALENDAR_ENTITLEMENT_REQUIRED' }
    )
  }
  if (options?.featureKey && !ent.features[options.featureKey]) {
    throw Object.assign(
      new Error(`Buildicy Calendar feature "${options.featureKey}" is disabled for this workspace.`),
      { status: 403, code: 'CALENDAR_FEATURE_DISABLED' }
    )
  }
  if (options?.requireAi && !ent.ai_enabled) {
    throw Object.assign(
      new Error('Buildicy Calendar AI capabilities are disabled for this workspace.'),
      { status: 403, code: 'CALENDAR_AI_DISABLED' }
    )
  }
  return ent
}

export async function recordCalendarUsage(
  env: PrivilegedEnv,
  workspaceId: string,
  featureKey: string,
  actorUserId: string | null,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const now = new Date().toISOString()
  if (!configured(env)) {
    memoryCalendarUsageLogs.unshift({
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      feature_key: featureKey,
      actor_user_id: actorUserId,
      metadata,
      created_at: now,
    })
    return
  }
  await supabaseServiceRequest(env, '/rest/v1/calendar_usage_logs', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      workspace_id: workspaceId,
      feature_key: featureKey,
      actor_user_id: actorUserId,
      metadata,
    }),
  }).catch((err) => {
    logEvent('warn', 'calendar_usage_log_failed', { workspaceId, featureKey, error: err })
  })
}

export type CalendarAppointmentRow = {
  id: string
  workspace_id: string
  lead_id: string
  title?: string | null
  booking_reference?: string | null
  appointment_type?: string | null
  start_time?: string | null
  end_time?: string | null
  scheduled_at?: string | null
  timezone?: string | null
  status: string
  confirmation_status?: string | null
  attendance_status?: string | null
  location?: string | null
}

export async function loadWorkspaceAppointments(
  env: PrivilegedEnv,
  accessToken: string,
  workspaceId: string,
  memoryAppointments: Array<Record<string, any>>
): Promise<CalendarAppointmentRow[]> {
  if (!configured(env)) {
    return memoryAppointments
      .filter((a) => a.workspace_id === workspaceId)
      .map((a) => ({
        id: String(a.id),
        workspace_id: String(a.workspace_id),
        lead_id: String(a.lead_id),
        title: a.title ?? a.appointment_type ?? 'Appointment',
        booking_reference: a.booking_reference ?? null,
        appointment_type: a.appointment_type ?? 'consultation',
        start_time: a.start_time ?? a.scheduled_at ?? null,
        end_time: a.end_time ?? null,
        scheduled_at: a.scheduled_at ?? a.start_time ?? null,
        timezone: a.timezone ?? 'UTC',
        status: String(a.status ?? 'pending'),
        confirmation_status: a.confirmation_status ?? 'pending',
        attendance_status: a.attendance_status ?? 'unknown',
        location: a.location ?? null,
      }))
  }
  return await supabaseRequest<CalendarAppointmentRow[]>(
    env,
    accessToken,
    `/rest/v1/appointments?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&order=created_at.asc`
  )
}

export function scoreNoShowRisk(apt: CalendarAppointmentRow, qualScore?: number | null): {
  risk_level: 'high' | 'medium' | 'low'
  risk_score: number
  reasons: string[]
  recommended_action: string
} {
  let score = 15
  const reasons: string[] = []
  const status = apt.status.toLowerCase()
  const conf = (apt.confirmation_status ?? '').toLowerCase()

  if (status === 'pending' || conf === 'pending') {
    score += 35
    reasons.push('Appointment is still unconfirmed')
  }
  if (typeof qualScore === 'number' && qualScore < 55) {
    score += 20
    reasons.push(`Moderate/low qualification score (${qualScore}/100)`)
  }
  const startIso = apt.start_time ?? apt.scheduled_at
  if (startIso) {
    const hoursAway = (new Date(startIso).getTime() - Date.now()) / 3600000
    if (hoursAway > 72) {
      score += 15
      reasons.push('Booked more than 72 hours ahead without recent touchpoint')
    } else if (hoursAway > 0 && hoursAway <= 24 && (status === 'pending' || conf === 'pending')) {
      score += 20
      reasons.push('Within 24 hours and still unconfirmed')
    }
  }
  if (status === 'rescheduled') {
    score += 15
    reasons.push('Previously rescheduled')
  }

  const clamped = Math.min(100, Math.max(0, score))
  const risk_level = clamped >= 60 ? 'high' : clamped >= 35 ? 'medium' : 'low'
  const recommended_action =
    risk_level === 'high'
      ? 'Send immediate confirmation reminder via WhatsApp/Email and verify intent.'
      : risk_level === 'medium'
        ? 'Queue a T-24h confirmation check-in and share agenda.'
        : 'Standard reminder schedule is sufficient.'

  return { risk_level, risk_score: clamped, reasons: reasons.length ? reasons : ['Confirmed and engaged'], recommended_action }
}

export async function generateSmartSlotRecommendations(params: {
  env: PrivilegedEnv
  accessToken: string
  workspaceId: string
  leadId?: string
  appointmentType: string
  fromDate: string
  daysAhead: number
  memoryBookingConfigs: Record<string, WorkspaceBookingConfig>
  memoryAppointments: Array<Record<string, any>>
  memoryLeads: Array<Record<string, any>>
  memoryQualifications: Array<Record<string, any>>
  memoryDna: Record<string, MemoryDnaProfileRecord>
  memoryDnaVersions: Record<string, MemoryDnaVersionRecord[]>
}) {
  const { env, accessToken, workspaceId, appointmentType, fromDate, daysAhead } = params
  const config = await getWorkspaceBookingConfig(env, accessToken, workspaceId, params.memoryBookingConfigs)
  const appointments = await loadWorkspaceAppointments(env, accessToken, workspaceId, params.memoryAppointments)
  const activeWindows: ActiveAppointmentWindow[] = appointments
    .filter((a) => ['pending', 'confirmed', 'rescheduled'].includes(a.status) && (a.start_time || a.scheduled_at))
    .map((a) => {
      const start = String(a.start_time ?? a.scheduled_at)
      const end = a.end_time ? String(a.end_time) : new Date(new Date(start).getTime() + 30 * 60000).toISOString()
      return { id: a.id, start_time: start, end_time: end, status: a.status }
    })

  let leadPriority = 60
  let leadName: string | null = null
  if (params.leadId) {
    if (!configured(env)) {
      const l = params.memoryLeads.find((x) => x.id === params.leadId && x.workspace_id === workspaceId)
      if (l) leadName = String(l.name ?? '')
      const q = params.memoryQualifications.find((x) => x.lead_id === params.leadId && x.workspace_id === workspaceId)
      if (q && typeof q.score === 'number') leadPriority = q.score
    } else {
      const qRows = await supabaseRequest<Array<{ score: number }>>(
        env,
        accessToken,
        `/rest/v1/qualification_results?select=score&lead_id=eq.${encodeURIComponent(params.leadId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}&order=evaluated_at.desc&limit=1`
      ).catch(() => [])
      if (qRows[0]?.score !== undefined) leadPriority = Number(qRows[0].score)
    }
  }

  const dna = await resolveApprovedBusinessDnaSnapshot({
    env,
    accessToken,
    workspaceId,
    memoryBusinessDna: params.memoryDna,
    memoryBusinessDnaVersions: params.memoryDnaVersions,
  }).catch(() => ({ ok: false as const, version: null }))

  const recommendations: Array<{
    start_time: string
    end_time: string
    timezone: string
    score: number
    rationale: string
  }> = []

  const base = new Date(`${fromDate}T00:00:00.000Z`)
  for (let d = 0; d < daysAhead && recommendations.length < 8; d++) {
    const dayStr = new Date(base.getTime() + d * 86400000).toISOString().slice(0, 10)
    const slots = calculateAvailableSlots({
      config,
      startDate: dayStr,
      days: 1,
      existingAppointments: activeWindows,
    })
    for (const slot of slots.slice(0, 3)) {
      const hourUtc = new Date(slot.start_time_utc).getUTCHours()
      const morningBonus = hourUtc >= 9 && hourUtc <= 13 ? 12 : 4
      const soonBonus = Math.max(0, 15 - d * 3)
      const totalScore = Math.min(100, Math.round(leadPriority * 0.65 + morningBonus + soonBonus))
      recommendations.push({
        start_time: slot.start_time_utc,
        end_time: slot.end_time_utc,
        timezone: config.timezone,
        score: totalScore,
        rationale: `${leadPriority >= 75 ? 'High-priority qualified lead' : 'Available window'} · ${d === 0 ? 'earliest same-day option' : `day +${d} optimal slot`}${dna.ok ? ` · DNA v${dna.version} aligned` : ''}`,
      })
    }
  }

  recommendations.sort((a, b) => b.score - a.score)
  return {
    appointment_type: appointmentType,
    lead_id: params.leadId ?? null,
    lead_name: leadName,
    lead_score: leadPriority,
    timezone: config.timezone,
    recommended_slots: recommendations.slice(0, 5),
  }
}
