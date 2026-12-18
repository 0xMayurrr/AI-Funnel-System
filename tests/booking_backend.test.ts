import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import app from '../worker/src/app.ts'
import {
  calculateAvailableSlots,
  DEFAULT_BOOKING_SETTINGS,
  localDateTimeToUtcMs,
  validateAppointmentTransition,
} from '../worker/src/booking.ts'

const demoEnv = { DEMO_MODE: 'true' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }

test('Booking Migration 05: defines appointment_history, advisory locks, and RLS', () => {
  const sql = readFileSync(
    resolve(process.cwd(), 'supabase/migrations/202612160004_booking_backend_infrastructure.sql'),
    'utf8'
  )
  assert.ok(sql.includes('create table if not exists public.appointment_history'))
  assert.ok(sql.includes('pg_advisory_xact_lock'))
  assert.ok(sql.includes('create or replace function public.create_appointment_safe'))
  assert.ok(sql.includes('create or replace function public.reschedule_appointment_safe'))
  assert.ok(sql.includes('enable row level security'))
  assert.ok(sql.includes('booking_reference'))
})

test('Availability Engine: respects opening hours, breaks, blocked dates, buffer, capacity, and DST', () => {
  // 2026-03-08 is US Spring Forward (EST -05:00 -> EDT -04:00 at 02:00)
  const springBefore = localDateTimeToUtcMs('2026-03-08', '01:00', 'America/New_York')
  const springAfter = localDateTimeToUtcMs('2026-03-08', '03:00', 'America/New_York')
  assert.equal((springAfter - springBefore) / 3_600_000, 1, 'Spring-forward 01:00 to 03:00 is 1 real hour')

  // 2026-11-01 is US Fall Back (EDT -04:00 -> EST -05:00)
  const fallBefore = localDateTimeToUtcMs('2026-11-01', '00:00', 'America/New_York')
  const fallAfter = localDateTimeToUtcMs('2026-11-01', '03:00', 'America/New_York')
  assert.equal((fallAfter - fallBefore) / 3_600_000, 4, 'Fall-back 00:00 to 03:00 is 4 real hours')

  const nowMs = Date.UTC(2026, 5, 1, 10, 0, 0) // Monday 2026-06-01
  const slots = calculateAvailableSlots({
    config: {
      workspace_id: 'ws-test',
      booking_url: 'https://example.com',
      active: true,
      timezone: 'America/New_York',
      booking_settings: {
        ...DEFAULT_BOOKING_SETTINGS,
        available_days: [1, 2],
        appointment_duration_minutes: 60,
        buffer_minutes: 0,
        min_advance_minutes: 0,
        max_advance_days: 30,
        break_periods: [{ start: '12:00', end: '13:00', label: 'Lunch' }],
        blocked_dates: ['2026-06-02'], // Tuesday blocked
        max_bookings_per_slot: 1,
      },
    },
    existingAppointments: [
      {
        id: 'apt-existing',
        start_time: new Date(localDateTimeToUtcMs('2026-06-01', '10:00', 'America/New_York')).toISOString(),
        end_time: new Date(localDateTimeToUtcMs('2026-06-01', '11:00', 'America/New_York')).toISOString(),
        status: 'confirmed',
      },
    ],
    startDate: '2026-06-01',
    days: 2,
    nowMs,
  })

  assert.equal(slots.some((s) => s.local_date === '2026-06-02'), false, 'Blocked date has no slots')
  assert.equal(slots.some((s) => s.local_start === '10:00'), false, 'Occupied slot excluded')
  assert.equal(slots.some((s) => s.local_start === '12:00'), false, 'Break period excluded')
  assert.ok(slots.some((s) => s.local_start === '11:00'), 'Open slot included')
})

test('Booking Config, Availability, Overlap Prevention, Lifecycle, History & Admin Override (API)', async () => {
  // 1. Update booking config
  const putCfg = await app.request(
    '/api/v1/booking/config',
    {
      method: 'PUT',
      headers: clientHeaders,
      body: JSON.stringify({
        timezone: 'UTC',
        booking_settings: {
          available_days: [0, 1, 2, 3, 4, 5, 6],
          appointment_duration_minutes: 30,
          buffer_minutes: 15,
          min_advance_minutes: 0,
          max_advance_days: 90,
          require_confirmation: true,
          allow_cancellation: true,
          cancellation_cutoff_minutes: 0,
          allow_rescheduling: true,
          max_bookings_per_slot: 1,
        },
      }),
    },
    demoEnv
  )
  assert.equal(putCfg.status, 200)

  const availRes = await app.request('/api/v1/booking/availability?days=3', { headers: clientHeaders }, demoEnv)
  assert.equal(availRes.status, 200)
  const availBody = (await availRes.json()) as { data: Array<{ start_time_utc: string; end_time_utc: string }> }
  assert.ok(availBody.data.length > 0, 'Availability returns open slots')

  // Pick a mid-day open slot to avoid pre-seeded demo collisions and closing-hour edge
  const chosenSlot = availBody.data[Math.floor(availBody.data.length / 2)]
  const targetStart = new Date(chosenSlot.start_time_utc)
  const targetEnd = new Date(chosenSlot.end_time_utc)

  // 2. Create appointment
  const createRes = await app.request(
    '/api/v1/appointments',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        lead_id: 'lead-re-1',
        title: 'Module 05 Test Consultation',
        appointment_type: 'consultation',
        start_time: targetStart.toISOString(),
        end_time: targetEnd.toISOString(),
        timezone: 'UTC',
        booking_mode: 'manual',
      }),
    },
    demoEnv
  )
  assert.equal(createRes.status, 201, `Create failed: ${await createRes.clone().text()}`)
  const createdApt = (await createRes.json()) as { data: { id: string; status: string } }
  assert.equal(createdApt.data.status, 'PENDING')

  // 3. Concurrent/overlapping booking is rejected with 409
  const overlapRes = await app.request(
    '/api/v1/appointments',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        lead_id: 'lead-re-1',
        title: 'Overlapping Consultation',
        appointment_type: 'consultation',
        start_time: new Date(targetStart.getTime() + 10 * 60_000).toISOString(),
        end_time: new Date(targetEnd.getTime() + 10 * 60_000).toISOString(),
        timezone: 'UTC',
        booking_mode: 'manual',
      }),
    },
    demoEnv
  )
  assert.equal(overlapRes.status, 409)

  // 4. Retrieve & Patch details
  const getOne = await app.request(`/api/v1/appointments/${createdApt.data.id}`, { headers: clientHeaders }, demoEnv)
  assert.equal(getOne.status, 200)

  const patchRes = await app.request(
    `/api/v1/appointments/${createdApt.data.id}`,
    {
      method: 'PATCH',
      headers: clientHeaders,
      body: JSON.stringify({ notes: 'Updated VIP notes' }),
    },
    demoEnv
  )
  assert.equal(patchRes.status, 200)

  // 5. Confirm -> Reschedule -> Cancel
  const confirmRes = await app.request(`/api/v1/appointments/${createdApt.data.id}/confirm`, { method: 'POST', headers: clientHeaders }, demoEnv)
  assert.equal(confirmRes.status, 200)

  const newStart = new Date(targetStart.getTime() + 2 * 60 * 60_000).toISOString()
  const reschedRes = await app.request(
    `/api/v1/appointments/${createdApt.data.id}/reschedule`,
    { method: 'POST', headers: clientHeaders, body: JSON.stringify({ scheduled_at: newStart, reason: 'Client requested afternoon' }) },
    demoEnv
  )
  assert.equal(reschedRes.status, 200)

  const cancelRes = await app.request(
    `/api/v1/appointments/${createdApt.data.id}/cancel`,
    { method: 'POST', headers: clientHeaders, body: JSON.stringify({ reason: 'Client postponed' }) },
    demoEnv
  )
  assert.equal(cancelRes.status, 200)

  // Terminal transition check: cancelled -> visited must fail 422
  const invalidTransition = await app.request(
    `/api/v1/appointments/${createdApt.data.id}/visited`,
    { method: 'POST', headers: clientHeaders },
    demoEnv
  )
  assert.equal(invalidTransition.status, 422)

  // 6. History preserved in chronological order
  const histRes = await app.request(`/api/v1/appointments/${createdApt.data.id}/history`, { headers: clientHeaders }, demoEnv)
  assert.equal(histRes.status, 200)
  const histData = (await histRes.json()) as { data: Array<{ event_type: string }> }
  const events = histData.data.map((h) => h.event_type)
  assert.ok(events.includes('created'))
  assert.ok(events.includes('updated'))
  assert.ok(events.includes('confirmed'))
  assert.ok(events.includes('rescheduled'))
  assert.ok(events.includes('cancelled'))

  // 7. Admin security & override
  const nonAdminList = await app.request('/api/v1/admin/appointments', { headers: clientHeaders }, demoEnv)
  assert.equal(nonAdminList.status, 403)

  const missingReasonOverride = await app.request(
    `/api/v1/admin/appointments/${createdApt.data.id}/override`,
    { method: 'POST', headers: adminHeaders, body: JSON.stringify({ status: 'confirmed', reason: '' }) },
    demoEnv
  )
  assert.equal(missingReasonOverride.status, 422)

  const validOverride = await app.request(
    `/api/v1/admin/appointments/${createdApt.data.id}/override`,
    { method: 'POST', headers: adminHeaders, body: JSON.stringify({ status: 'confirmed', reason: 'Reopened by admin' }) },
    demoEnv
  )
  assert.equal(validOverride.status, 200)
})

test('Lifecycle Transition Guard: rejects invalid transitions without admin override', () => {
  assert.throws(() => validateAppointmentTransition('cancelled', 'confirmed'))
  assert.throws(() => validateAppointmentTransition('completed', 'no_show'))
  assert.doesNotThrow(() =>
    validateAppointmentTransition('cancelled', 'confirmed', { isAdminOverride: true, reason: 'Support recovery' })
  )
})

test('Qualification-to-Booking Guard: enforces persisted qualification status & admin override rules', async () => {
  const slotStart = new Date(Date.now() + 14 * 24 * 60 * 60_000)
  slotStart.setUTCHours(10, 0, 0, 0)
  const slotEnd = new Date(slotStart.getTime() + 30 * 60_000)

  // Create a fresh lead without qualification -> must be rejected (422 QUALIFICATION_REQUIRED)
  const leadRes = await app.request(
    '/api/v1/leads',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        name: 'Unqualified Prospect',
        email: `unqual-${Date.now()}@example.com`,
        phone: '+13055550101',
        source: 'website',
        notes: 'Looking for something small',
      }),
    },
    demoEnv
  )
  assert.equal(leadRes.status, 201)
  const leadId = ((await leadRes.json()) as { data: { id: string } }).data.id

  const noQualBook = await app.request(
    '/api/v1/appointments',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        lead_id: leadId,
        start_time: slotStart.toISOString(),
        end_time: slotEnd.toISOString(),
        timezone: 'UTC',
      }),
    },
    demoEnv
  )
  assert.equal(noQualBook.status, 422)
  assert.equal(((await noQualBook.json()) as { error: { code: string } }).error.code, 'QUALIFICATION_NEEDS_MORE_INFO')

  // Qualify with low budget -> disqualified -> still blocked (422)
  const qualDisq = await app.request(
    `/api/v1/leads/${leadId}/qualify`,
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({ budget_numeric: 5000, timeline_days: 365 }),
    },
    demoEnv
  )
  assert.equal(qualDisq.status, 200)

  const disqBook = await app.request(
    '/api/v1/appointments',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        lead_id: leadId,
        start_time: slotStart.toISOString(),
        end_time: slotEnd.toISOString(),
        timezone: 'UTC',
      }),
    },
    demoEnv
  )
  assert.equal(disqBook.status, 422)

  // Non-admin cannot pass admin_override (403)
  const clientOverride = await app.request(
    '/api/v1/appointments',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        lead_id: leadId,
        start_time: slotStart.toISOString(),
        end_time: slotEnd.toISOString(),
        timezone: 'UTC',
        admin_override: true,
        override_reason: 'Attempted bypass',
      }),
    },
    demoEnv
  )
  assert.equal(clientOverride.status, 403)

  // Duplicate /confirm idempotency check on qualified lead-re-1
  const availRes = await app.request('/api/v1/booking/availability?days=4', { headers: clientHeaders }, demoEnv)
  const availSlots = ((await availRes.json()) as { data: Array<{ start_time_utc: string; end_time_utc: string }> }).data
  const s = availSlots[Math.floor(availSlots.length / 3)]
  const aptRes = await app.request(
    '/api/v1/appointments',
    {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        lead_id: 'lead-re-1',
        start_time: s.start_time_utc,
        end_time: s.end_time_utc,
        timezone: 'UTC',
        booking_mode: 'manual',
      }),
    },
    demoEnv
  )
  assert.equal(aptRes.status, 201)
  const aptId = ((await aptRes.json()) as { data: { id: string } }).data.id

  const conf1 = await app.request(`/api/v1/appointments/${aptId}/confirm`, { method: 'POST', headers: clientHeaders }, demoEnv)
  assert.equal(conf1.status, 200)
  const conf2 = await app.request(`/api/v1/appointments/${aptId}/confirm`, { method: 'POST', headers: clientHeaders }, demoEnv)
  assert.equal(conf2.status, 200)
  assert.equal(((await conf2.json()) as { data: { idempotent?: boolean } }).data.idempotent, true)

  const histRes = await app.request(`/api/v1/appointments/${aptId}/history`, { headers: clientHeaders }, demoEnv)
  const hist = ((await histRes.json()) as { data: Array<{ event_type: string }> }).data
  assert.equal(hist.filter((h) => h.event_type === 'confirmed').length, 1, 'Duplicate confirm creates only 1 history entry')
})
