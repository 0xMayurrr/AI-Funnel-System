import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import app from '../worker/src/app.ts'

const demoEnv = { DEMO_MODE: 'true' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }

test('Migrations: ordered, non-destructive, and 20261210 repairs appointments, followup_sequences, is_demo, and indexes', () => {
  const migrationsDir = join(process.cwd(), 'supabase', 'migrations')
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
  assert.ok(files.includes('20261210_schema_repair_and_unification.sql'))
  assert.ok(files.includes('20261211_platform_agents_automations_bookings.sql'))
  assert.ok(
    files.indexOf('20261210_schema_repair_and_unification.sql') > files.indexOf('20261208_security_rls_and_schema_fixes.sql') &&
    files.indexOf('20261211_platform_agents_automations_bookings.sql') > files.indexOf('20261210_schema_repair_and_unification.sql')
  )

  const sql = readFileSync(join(migrationsDir, '20261210_schema_repair_and_unification.sql'), 'utf8')
  const normalized = sql.toLowerCase()

  // Must never contain destructive table/data commands
  assert.equal(/\bdrop\s+table\b/.test(normalized), false)
  assert.equal(/\btruncate\b/.test(normalized), false)
  assert.equal(/\bdelete\s+from\b/.test(normalized), false)

  // Required repairs
  assert.match(normalized, /alter\s+table\s+public\.workspaces\s+add\s+column\s+if\s+not\s+exists\s+is_demo\s+boolean/)
  assert.match(normalized, /alter\s+column\s+booking_request_id\s+drop\s+not\s+null/)
  assert.match(normalized, /alter\s+column\s+starts_at\s+drop\s+not\s+null/)
  assert.match(normalized, /alter\s+column\s+confirmation_source\s+drop\s+not\s+null/)
  assert.match(normalized, /create\s+or\s+replace\s+function\s+public\.create_appointment_safe/)
  assert.match(normalized, /alter\s+table\s+public\.followup_sequences[\s\S]*add\s+column\s+if\s+not\s+exists\s+trigger_event/)
  assert.match(normalized, /add\s+column\s+if\s+not\s+exists\s+created_at/)
  assert.match(normalized, /drop\s+index\s+if\s+exists\s+public\.idx_leads_email/)
})

test('Appointments: Mode B manual request stays PENDING and Mode A connected_calendar becomes CONFIRMED', async () => {
  const manualStart = new Date(Date.now() + 86400000 * 9).toISOString()
  const manualEnd = new Date(Date.now() + 86400000 * 9 + 3600000).toISOString()

  const manualRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      lead_id: 'lead-re-1',
      agent_id: 'agent-2',
      appointment_type: 'consultation',
      title: 'Manual Callback Slot',
      booking_mode: 'manual',
      booking_source: 'client_portal',
      start_time: manualStart,
      end_time: manualEnd,
      timezone: 'America/New_York',
      location: 'Phone / Client Office',
    }),
  }, demoEnv)
  assert.equal(manualRes.status, 201)
  const manualApt = (await manualRes.json() as { data: { status: string; calendar_event_id?: string } }).data
  assert.equal(manualApt.status, 'PENDING')
  assert.equal(manualApt.calendar_event_id, undefined)

  // Overlapping slot for same agent must still be rejected with 409
  const conflictRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      lead_id: 'lead-re-2',
      agent_id: 'agent-2',
      appointment_type: 'consultation',
      booking_mode: 'manual',
      start_time: manualStart,
      end_time: manualEnd,
    }),
  }, demoEnv)
  assert.equal(conflictRes.status, 409)

  // Mode A: connected_calendar with external_calendar_event_id
  const calStart = new Date(Date.now() + 86400000 * 11).toISOString()
  const calEnd = new Date(Date.now() + 86400000 * 11 + 3600000).toISOString()
  const calRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      lead_id: 'lead-re-2',
      agent_id: 'agent-2',
      appointment_type: 'site_visit',
      booking_mode: 'connected_calendar',
      external_calendar_event_id: 'gcal-evt-12345',
      external_calendar_provider: 'google_calendar',
      start_time: calStart,
      end_time: calEnd,
    }),
  }, demoEnv)
  assert.equal(calRes.status, 201)
  const calApt = (await calRes.json() as { data: { status: string; calendar_event_id?: string } }).data
  assert.equal(calApt.status, 'CONFIRMED')
  assert.equal(calApt.calendar_event_id, 'gcal-evt-12345')
})

test('Demo isolation & preservation: all 3 demo workspaces carry is_demo=true and tenant spoofing is blocked', async () => {
  const wsRes = await app.request('/api/v1/admin/workspaces', { headers: adminHeaders }, demoEnv)
  assert.equal(wsRes.status, 200)
  const workspaces = (await wsRes.json() as { data: Array<{ slug: string; is_demo?: boolean }> }).data
  for (const slug of ['prestige-realty', 'apex-advisory', 'vanguard-edu']) {
    const found = workspaces.find((w) => w.slug === slug)
    assert.ok(found, `Expected demo workspace ${slug} to be preserved`)
    assert.equal(found?.is_demo, true)
  }

  // Client cannot create an appointment in another workspace
  const spoofRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: { ...clientHeaders, 'X-Workspace-Id': '00000000-0000-4000-8000-000000000002' },
    body: JSON.stringify({
      lead_id: 'lead-re-1',
      start_time: new Date(Date.now() + 86400000 * 12).toISOString(),
      end_time: new Date(Date.now() + 86400000 * 12 + 3600000).toISOString(),
    }),
  }, demoEnv)
  assert.equal(spoofRes.status, 403)
})
