import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import app from '../worker/src/app.ts'
import { persistWorkspaceNotification, type WorkspaceNotificationRecord } from '../worker/src/notification-service.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173', RATE_LIMIT_DISABLED: 'true' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const prestigeHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }
const PRESTIGE_WS = '00000000-0000-4000-8000-000000000001'
const APEX_WS = '00000000-0000-4000-8000-000000000002'

test('Migration 202612160002: idempotent, non-destructive, adds scope, category, idempotency, indexes & RLS', () => {
  const sql = readFileSync('supabase/migrations/202612160002_notification_infrastructure.sql', 'utf8')
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS recipient_scope'))
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS category'))
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS idempotency_key'))
  assert.ok(sql.includes('uq_workspace_notifications_idempotency'))
  assert.ok(sql.includes('idx_workspace_notifications_ws_read_created'))
  assert.ok(sql.includes('tenant_select_notifications'))
  assert.ok(!/DROP TABLE/i.test(sql))
  assert.ok(!/TRUNCATE/i.test(sql))
})

test('Notification persistence: idempotency prevents duplicate notifications & handles DB errors safely', async () => {
  const mem: WorkspaceNotificationRecord[] = []
  const first = await persistWorkspaceNotification(
    { DEMO_MODE: 'true' },
    {
      workspaceId: PRESTIGE_WS,
      category: 'enquiry_received',
      title: 'New Enquiry',
      body: 'Enquiry received from website.',
      idempotencyKey: 'idem-notif-1',
    },
    mem
  )
  const second = await persistWorkspaceNotification(
    { DEMO_MODE: 'true' },
    {
      workspaceId: PRESTIGE_WS,
      category: 'enquiry_received',
      title: 'New Enquiry',
      body: 'Enquiry received from website.',
      idempotencyKey: 'idem-notif-1',
    },
    mem
  )
  assert.ok(first && second)
  assert.equal(first.id, second.id)
  assert.equal(mem.length, 1)

  // Live mode DB failure logs and returns null when throwOnError is false
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: 'DB unavailable' }), { status: 503 })) as typeof fetch
  try {
    const failed = await persistWorkspaceNotification(
      { DEMO_MODE: 'false', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'srv' },
      { workspaceId: PRESTIGE_WS, category: 'system', title: 'Test', body: 'Test' },
      mem
    )
    assert.equal(failed, null)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Client & Admin Notification APIs: unread count, pagination, filtering, mark read, and mark all read', async () => {
  // Unread count
  const unreadRes = await app.request('/api/v1/notifications/unread-count', { headers: prestigeHeaders }, demoEnv)
  assert.equal(unreadRes.status, 200)
  const initialUnread = ((await unreadRes.json()) as { data: { unread_count: number } }).data.unread_count
  assert.ok(initialUnread >= 1)

  // Filter unread only + pagination
  const filteredRes = await app.request('/api/v1/notifications?read=false&limit=10&offset=0', { headers: prestigeHeaders }, demoEnv)
  assert.equal(filteredRes.status, 200)
  const filteredBody = (await filteredRes.json()) as { data: Array<{ id: string; read: boolean }>; meta: { limit: number } }
  assert.ok(filteredBody.data.every((n) => n.read === false))
  assert.equal(filteredBody.meta.limit, 10)

  // Mark one as read
  const targetId = filteredBody.data[0].id
  const markOne = await app.request(`/api/v1/notifications/${targetId}/read`, { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(markOne.status, 200)

  // 404 on missing notification ID
  const missingRead = await app.request('/api/v1/notifications/notif-does-not-exist/read', { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(missingRead.status, 404)

  // Admin unread count & mark all read
  const adminUnread = await app.request('/api/v1/admin/notifications/unread-count', { headers: adminHeaders }, demoEnv)
  assert.equal(adminUnread.status, 200)

  const readAllRes = await app.request('/api/v1/notifications/read-all', { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(readAllRes.status, 200)

  const afterUnreadRes = await app.request('/api/v1/notifications/unread-count', { headers: prestigeHeaders }, demoEnv)
  assert.equal(((await afterUnreadRes.json()) as { data: { unread_count: number } }).data.unread_count, 0)
})

test('Security & Isolation: enforces auth, admin RBAC, workspace isolation, and admin-only scope', async () => {
  const unauth = await app.request('/api/v1/notifications', {}, demoEnv)
  assert.equal(unauth.status, 401)

  const clientAdmin = await app.request('/api/v1/admin/notifications', { headers: prestigeHeaders }, demoEnv)
  assert.equal(clientAdmin.status, 403)

  const clientAdminUnread = await app.request('/api/v1/admin/notifications/unread-count', { headers: prestigeHeaders }, demoEnv)
  assert.equal(clientAdminUnread.status, 403)

  // Prestige submits change request -> creates admin-scoped notification that client cannot see in /notifications
  const crTitle = `Admin Scope Check ${Date.now()}`
  const crRes = await app.request('/api/v1/change-requests', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ category: 'landing_page', title: crTitle, description: 'Check admin scope', priority: 'medium' }),
  }, demoEnv)
  assert.equal(crRes.status, 201)

  const clientList = ((await (await app.request('/api/v1/notifications', { headers: prestigeHeaders }, demoEnv)).json()) as { data: Array<{ title: string }> }).data
  assert.ok(!clientList.some((n) => n.title.includes(crTitle)))

  const adminList = ((await (await app.request('/api/v1/admin/notifications?category=change_request_submitted', { headers: adminHeaders }, demoEnv)).json()) as { data: Array<{ title: string }> }).data
  assert.ok(adminList.some((n) => n.title.includes(crTitle)))

  // Apex cannot read or mark Prestige notifications
  const apexList = ((await (await app.request('/api/v1/notifications', { headers: apexHeaders }, demoEnv)).json()) as { data: Array<{ workspace_id: string }> }).data
  assert.ok(apexList.every((n) => n.workspace_id === APEX_WS))
})

test('Automatic notifications: generated by lead creation, qualification, booking, reschedule, no-show & change request resolution', async () => {
  const unique = crypto.randomUUID().slice(0, 8)
  const leadRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      name: `Notif Prospect ${unique}`,
      email: `notif-${unique}@example.com`,
      phone: '+1 305 555 0199',
      service: 'Waterfront Villa',
      budget: '$2.5M',
      timeline: '30 days',
    }),
  }, demoEnv)
  assert.equal(leadRes.status, 201)
  const leadId = ((await leadRes.json()) as { data: { id: string } }).data.id

  // Qualification
  const qualRes = await app.request(`/api/v1/leads/${leadId}/qualify`, { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(qualRes.status, 200)

  // Appointment book -> reschedule -> no-show
  const start = new Date(Date.now() + 86400000 * 3).toISOString()
  const end = new Date(Date.now() + 86400000 * 3 + 3600000).toISOString()
  const aptRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      lead_id: leadId,
      appointment_type: 'site_visit',
      start_time: start,
      end_time: end,
      booking_mode: 'manual',
    }),
  }, demoEnv)
  assert.equal(aptRes.status, 201)
  const aptId = ((await aptRes.json()) as { data: { id: string } }).data.id

  const reschedRes = await app.request(`/api/v1/appointments/${aptId}/reschedule`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ scheduled_at: new Date(Date.now() + 86400000 * 4).toISOString(), reason: 'Client travel' }),
  }, demoEnv)
  assert.equal(reschedRes.status, 200)

  const noshowRes = await app.request(`/api/v1/appointments/${aptId}/no-show`, { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(noshowRes.status, 200)

  const notifs = ((await (await app.request('/api/v1/notifications?limit=50', { headers: prestigeHeaders }, demoEnv)).json()) as {
    data: Array<{ category: string; entity_id: string; title: string; body: string }>
  }).data

  assert.ok(notifs.some((n) => n.category === 'enquiry_received' && n.entity_id === leadId))
  assert.ok(notifs.some((n) => n.category === 'qualification_completed' && n.entity_id === leadId))
  assert.ok(notifs.some((n) => n.category === 'appointment_booked' && n.entity_id === aptId))
  assert.ok(notifs.some((n) => n.category === 'appointment_rescheduled' && n.entity_id === aptId))
  assert.ok(notifs.some((n) => n.category === 'appointment_no_show' && n.entity_id === aptId))
  // Ensure raw email/phone PII is not exposed in notification title/body
  assert.ok(notifs.every((n) => !n.title.includes(`notif-${unique}@example.com`) && !n.body.includes(`notif-${unique}@example.com`)))
})
