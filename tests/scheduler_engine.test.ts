import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import app from '../worker/src/app.ts'
import cloudflareWorker from '../worker/src/cloudflare.ts'
import { dispatchDueActions } from '../worker/src/dispatch.ts'
import {
  computeAppointmentReminderJobs,
  formatInTimezone,
  isValidIanaTimezone,
  scheduleAction,
  type ScheduledActionRecord,
} from '../worker/src/scheduler.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173', RATE_LIMIT_DISABLED: 'true' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const prestigeHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }
const PRESTIGE_WS = '00000000-0000-4000-8000-000000000001'

test('Migration 202612160003: idempotent, non-destructive, nullable execution_id, lease recovery & SKIP LOCKED', () => {
  const sql = readFileSync('supabase/migrations/202612160003_reminder_scheduling_engine.sql', 'utf8')
  assert.ok(sql.includes('ALTER COLUMN execution_id DROP NOT NULL'))
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS locked_until'))
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS claimed_by'))
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS reminder_config'))
  assert.ok(sql.includes('FOR UPDATE SKIP LOCKED'))
  assert.ok(sql.includes("auth.role() <> 'service_role'"))
  assert.ok(!/DROP TABLE/i.test(sql))
  assert.ok(!/TRUNCATE/i.test(sql))
})

test('Timezone & DST handling: validates IANA zones, handles DST transitions, past & close-to-start appointments', () => {
  assert.equal(isValidIanaTimezone('America/New_York'), true)
  assert.equal(isValidIanaTimezone('Asia/Kolkata'), true)
  assert.equal(isValidIanaTimezone('Invalid/Zone_Name'), false)

  // DST spring-forward day in America/New_York (2026-03-08)
  const dstUtc = '2026-03-08T15:00:00.000Z'
  const label = formatInTimezone(dstUtc, 'America/New_York')
  assert.ok(label.includes('EDT') || label.includes('GMT-4'))

  // Invalid timezone throws 422
  assert.throws(
    () =>
      computeAppointmentReminderJobs({
        appointmentId: 'apt-tz',
        workspaceId: PRESTIGE_WS,
        leadId: 'lead-1',
        startTimeUtc: '2026-12-20T15:00:00.000Z',
        timezone: 'Mars/Olympus',
        status: 'CONFIRMED',
      }),
    (err: any) => err.status === 422 && err.code === 'INVALID_TIMEZONE'
  )

  // Past appointment schedules 0 reminders
  const nowMs = Date.parse('2026-12-20T15:00:00.000Z')
  const pastJobs = computeAppointmentReminderJobs({
    appointmentId: 'apt-past',
    workspaceId: PRESTIGE_WS,
    leadId: 'lead-1',
    startTimeUtc: '2026-12-20T14:00:00.000Z',
    timezone: 'UTC',
    status: 'CONFIRMED',
    nowMs,
  })
  assert.equal(pastJobs.length, 0)

  // Close-to-start appointment (2h away): skips 24h reminder, keeps confirmation + 1h final reminder
  const closeJobs = computeAppointmentReminderJobs({
    appointmentId: 'apt-close',
    workspaceId: PRESTIGE_WS,
    leadId: 'lead-1',
    startTimeUtc: '2026-12-20T17:00:00.000Z',
    timezone: 'America/New_York',
    status: 'CONFIRMED',
    config: { send_confirmation: true, reminder_offsets_minutes: [1440, 60] },
    nowMs,
  })
  assert.deepEqual(
    closeJobs.map((j) => j.kind),
    ['confirmation', 'final_reminder']
  )

  // Unconfirmed appointment skips upcoming/final reminders unless send_on_unconfirmed=true
  const unconfirmedJobs = computeAppointmentReminderJobs({
    appointmentId: 'apt-unconf',
    workspaceId: PRESTIGE_WS,
    leadId: 'lead-1',
    startTimeUtc: '2026-12-22T15:00:00.000Z',
    timezone: 'UTC',
    status: 'PENDING',
    config: { send_confirmation: true, reminder_offsets_minutes: [1440, 60], send_on_unconfirmed: false },
    nowMs,
  })
  assert.equal(unconfirmedJobs.length, 0)
})

test('Scheduler idempotency: scheduleAction deduplicates by workspace_id + idempotency_key', async () => {
  const store: ScheduledActionRecord[] = []
  const j1 = await scheduleAction(
    { DEMO_MODE: 'true' },
    {
      workspaceId: PRESTIGE_WS,
      actionType: 'in_app_notification',
      entityType: 'appointment',
      entityId: 'apt-1',
      runAt: new Date(Date.now() + 60000).toISOString(),
      idempotencyKey: 'idem-sched-1',
      payload: { title: 'Test', body: 'Body' },
    },
    store
  )
  const j2 = await scheduleAction(
    { DEMO_MODE: 'true' },
    {
      workspaceId: PRESTIGE_WS,
      actionType: 'in_app_notification',
      entityType: 'appointment',
      entityId: 'apt-1',
      runAt: new Date(Date.now() + 60000).toISOString(),
      idempotencyKey: 'idem-sched-1',
      payload: { title: 'Test', body: 'Body' },
    },
    store
  )
  assert.equal(j1.id, j2.id)
  assert.equal(store.length, 1)
})

test('Appointment reminder lifecycle API: settings, create, confirm, reschedule, cancel, attended & isolation', async () => {
  // Configure workspace reminder offsets
  const cfgRes = await app.request('/api/v1/booking/reminder-settings', {
    method: 'PUT',
    headers: prestigeHeaders,
    body: JSON.stringify({
      send_confirmation: true,
      reminder_offsets_minutes: [1440, 60],
      send_on_unconfirmed: false,
      default_channel: 'in_app',
    }),
  }, demoEnv)
  assert.equal(cfgRes.status, 200)

  // Invalid timezone rejected
  const start = new Date(Date.now() + 86400000 * 5).toISOString()
  const end = new Date(Date.now() + 86400000 * 5 + 3600000).toISOString()
  const badTz = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      lead_id: 'lead-re-1',
      appointment_type: 'site_visit',
      start_time: start,
      end_time: end,
      timezone: 'Invalid/Timezone',
      booking_mode: 'manual',
    }),
  }, demoEnv)
  assert.equal(badTz.status, 422)

  // Create manual (PENDING) appointment -> 0 reminders scheduled until confirmed
  const createRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      lead_id: 'lead-re-1',
      appointment_type: 'site_visit',
      start_time: start,
      end_time: end,
      timezone: 'America/New_York',
      booking_mode: 'manual',
    }),
  }, demoEnv)
  assert.equal(createRes.status, 201)
  const aptId = ((await createRes.json()) as { data: { id: string } }).data.id

  const beforeConfirm = ((await (await app.request(`/api/v1/appointments/${aptId}/reminders`, { headers: prestigeHeaders }, demoEnv)).json()) as { data: Array<{ state: string }> }).data
  assert.equal(beforeConfirm.length, 0)

  // Confirm -> schedules confirmation + 24h + 1h reminders (3 jobs)
  const confirmRes = await app.request(`/api/v1/appointments/${aptId}/confirm`, { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(confirmRes.status, 200)
  assert.equal(((await confirmRes.json()) as { data: { reminders_scheduled: number } }).data.reminders_scheduled, 3)

  // Reschedule -> cancels 3 old reminders and creates 3 new reminders
  const newStart = new Date(Date.now() + 86400000 * 7).toISOString()
  const reschedRes = await app.request(`/api/v1/appointments/${aptId}/reschedule`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ scheduled_at: newStart, reason: 'Client requested later date' }),
  }, demoEnv)
  assert.equal(reschedRes.status, 200)

  const afterResched = ((await (await app.request(`/api/v1/appointments/${aptId}/reminders`, { headers: prestigeHeaders }, demoEnv)).json()) as { data: Array<{ state: string }> }).data
  assert.equal(afterResched.filter((r) => r.state === 'cancelled').length, 3)
  assert.equal(afterResched.filter((r) => r.state === 'pending').length, 3)

  // Cancel -> cancels all remaining pending reminders
  const cancelRes = await app.request(`/api/v1/appointments/${aptId}/cancel`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ reason: 'Buyer postponed' }),
  }, demoEnv)
  assert.equal(cancelRes.status, 200)
  assert.equal(((await cancelRes.json()) as { data: { reminders_cancelled: number } }).data.reminders_cancelled, 3)

  // Cross-workspace isolation: Apex cannot see Prestige's reminders
  const apexReminders = ((await (await app.request(`/api/v1/appointments/${aptId}/reminders`, { headers: apexHeaders }, demoEnv)).json()) as { data: unknown[] }).data
  assert.equal(apexReminders.length, 0)

  // Admin job visibility & authorization
  const clientAdminJobs = await app.request('/api/v1/admin/scheduled-jobs', { headers: prestigeHeaders }, demoEnv)
  assert.equal(clientAdminJobs.status, 403)

  const adminJobsRes = await app.request(`/api/v1/admin/scheduled-jobs?workspace_id=${PRESTIGE_WS}&state=cancelled`, { headers: adminHeaders }, demoEnv)
  assert.equal(adminJobsRes.status, 200)
  const cancelledJobs = ((await adminJobsRes.json()) as { data: Array<{ id: string }> }).data
  assert.ok(cancelledJobs.length >= 3)

  // Admin manual retry resets cancelled job back to pending
  const retryRes = await app.request(`/api/v1/admin/scheduled-jobs/${cancelledJobs[0].id}/retry`, { method: 'POST', headers: adminHeaders }, demoEnv)
  assert.equal(retryRes.status, 200)
  assert.equal(((await retryRes.json()) as { data: { job: { state: string } } }).data.job.state, 'pending')
})

test('Dispatcher: atomic claim, retryable vs permanent failures, max attempts, missing creds & Cloudflare scheduled()', async () => {
  const patchedPayloads: Array<{ url: string; body: Record<string, unknown> }> = []
  let claimCallCount = 0
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/rest/v1/rpc/claim_due_actions')) {
      claimCallCount += 1
      if (claimCallCount === 1) {
        return new Response(
          JSON.stringify([
            {
              id: 'job-inapp-ok',
              workspace_id: PRESTIGE_WS,
              execution_id: null,
              action_type: 'in_app_notification',
              entity_type: 'appointment',
              entity_id: 'apt-1',
              attempts: 1,
              max_attempts: 5,
              idempotency_key: 'idem-inapp-1',
              payload: { title: 'Reminder', body: 'Starts in 1h', category: 'appointment_reminder' },
            },
            {
              id: 'job-missing-creds',
              workspace_id: PRESTIGE_WS,
              execution_id: null,
              action_type: 'email_dispatch',
              entity_type: 'lead',
              entity_id: 'lead-1',
              attempts: 1,
              max_attempts: 5,
              idempotency_key: 'idem-email-1',
              payload: { lead_id: 'lead-1', body: 'Hello' },
            },
            {
              id: 'job-unknown-type',
              workspace_id: PRESTIGE_WS,
              execution_id: null,
              action_type: 'arbitrary_eval',
              attempts: 1,
              max_attempts: 5,
              idempotency_key: 'idem-bad-1',
              payload: {},
            },
          ]),
          { status: 200 }
        )
      }
      // Second invocation simulates transient 503 on Resend + max attempts exhausted
      return new Response(
        JSON.stringify([
          {
            id: 'job-transient-retry',
            workspace_id: PRESTIGE_WS,
            execution_id: null,
            action_type: 'email_dispatch',
            attempts: 1,
            max_attempts: 3,
            idempotency_key: 'idem-trans-1',
            payload: { lead_id: 'lead-1', body: 'Retry me' },
          },
          {
            id: 'job-max-exhausted',
            workspace_id: PRESTIGE_WS,
            execution_id: null,
            action_type: 'email_dispatch',
            attempts: 3,
            max_attempts: 3,
            idempotency_key: 'idem-max-1',
            payload: { lead_id: 'lead-1', body: 'Exhausted' },
          },
        ]),
        { status: 200 }
      )
    }

    if (url.includes('/rest/v1/leads')) {
      return new Response(
        JSON.stringify([{ id: 'lead-1', name: 'Buyer', email_normalized: 'buyer@example.com', company: 'Co', opt_out: false, communication_preferences: {} }]),
        { status: 200 }
      )
    }

    if (url.includes('api.resend.com/emails')) {
      return new Response(JSON.stringify({ message: 'Resend 503 temporary outage' }), { status: 503 })
    }

    if (url.includes('/rest/v1/scheduled_actions') && init?.method === 'PATCH') {
      patchedPayloads.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(null, { status: 204 })
    }

    return new Response(JSON.stringify([]), { status: 200 })
  }) as typeof fetch

  try {
    // Run 1: in_app succeeds, missing Resend creds fails permanently, unknown action type fails permanently
    const res1 = await dispatchDueActions({
      DEMO_MODE: 'false',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    })
    assert.equal(res1.claimed, 3)
    assert.equal(res1.completed, 1)
    assert.equal(res1.failed, 2)

    const okPatch = patchedPayloads.find((p) => p.url.includes('job-inapp-ok'))
    assert.equal(okPatch?.body.state, 'succeeded')
    assert.equal(okPatch?.body.locked_until, null)

    const missingCredsPatch = patchedPayloads.find((p) => p.url.includes('job-missing-creds'))
    assert.equal(missingCredsPatch?.body.state, 'failed')

    const unknownPatch = patchedPayloads.find((p) => p.url.includes('job-unknown-type'))
    assert.equal(unknownPatch?.body.state, 'failed')

    // Run 2 via Cloudflare scheduled() handler: transient 503 schedules retry, max_attempts=3/3 marks failed
    const waitPromises: Promise<unknown>[] = []
    cloudflareWorker.scheduled(
      { cron: '*/1 * * * *', scheduledTime: Date.now() },
      {
        DEMO_MODE: 'false',
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'anon',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role',
        RESEND_API_KEY: 're_test_key',
        RESEND_FROM_EMAIL: 'noreply@buildicy.com',
      } as any,
      { waitUntil: (p) => waitPromises.push(p) }
    )
    assert.equal(waitPromises.length, 1)
    await Promise.all(waitPromises)

    const retryPatch = patchedPayloads.find((p) => p.url.includes('job-transient-retry'))
    assert.equal(retryPatch?.body.state, 'retry')
    assert.ok(retryPatch?.body.next_retry_at)

    const maxPatch = patchedPayloads.find((p) => p.url.includes('job-max-exhausted'))
    assert.equal(maxPatch?.body.state, 'failed')
  } finally {
    globalThis.fetch = originalFetch
  }
})
