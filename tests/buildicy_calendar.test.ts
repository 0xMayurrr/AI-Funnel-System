import assert from 'node:assert/strict'
import test from 'node:test'
import app from '../worker/src/app.ts'

const DEMO_ENV = { DEMO_MODE: 'true' }
const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001'
const CLIENT_HEADERS = {
  authorization: 'Bearer buildicy-session-client-token',
  'content-type': 'application/json',
}
const ADMIN_HEADERS = {
  authorization: 'Bearer buildicy-session-admin-token',
  'content-type': 'application/json',
}

test('B Calendar: Backend enforces premium entitlement while preserving standard booking', async () => {
  // 1. Default state: B Calendar disabled -> 403 on all B Calendar endpoints
  const entRes = await app.request('/api/v1/b-calendar/entitlement', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(entRes.status, 200)
  const entJson = (await entRes.json()) as { data: { enabled: boolean } }
  assert.equal(entJson.data.enabled, false)

  const blockedView = await app.request('/api/v1/b-calendar/view?mode=week', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(blockedView.status, 403)
  const blockedBody = (await blockedView.json()) as { error: { code: string } }
  assert.equal(blockedBody.error.code, 'CALENDAR_ENTITLEMENT_REQUIRED')

  // Standard booking config & availability remain 100% accessible without B Calendar
  const bookingCfg = await app.request('/api/v1/booking/config', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(bookingCfg.status, 200)
  const aptsRes = await app.request('/api/v1/appointments', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(aptsRes.status, 200)
  const aptsBefore = ((await aptsRes.json()) as { data: Array<{ id: string }> }).data
  assert.ok(aptsBefore.length >= 1)

  // 2. Client cannot self-enable B Calendar (403)
  const clientTryAdmin = await app.request(
    `/api/v1/admin/b-calendar/entitlements/${WORKSPACE_ID}`,
    {
      method: 'PUT',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({ enabled: true, plan_tier: 'pro', ai_enabled: true }),
    },
    DEMO_ENV
  )
  assert.equal(clientTryAdmin.status, 403)

  // 3. Admin activates B Calendar with AI enabled
  const activateRes = await app.request(
    `/api/v1/admin/b-calendar/entitlements/${WORKSPACE_ID}`,
    {
      method: 'PUT',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ enabled: true, plan_tier: 'pro', ai_enabled: true }),
    },
    DEMO_ENV
  )
  assert.equal(activateRes.status, 200)

  // 4. All 7 B Calendar features succeed
  const today = new Date().toISOString().slice(0, 10)
  const viewRes = await app.request(`/api/v1/b-calendar/view?mode=month&date=${today}`, { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(viewRes.status, 200)

  const smartRes = await app.request(
    '/api/v1/b-calendar/smart-scheduling',
    { method: 'POST', headers: CLIENT_HEADERS, body: JSON.stringify({ from_date: today, days_ahead: 5 }) },
    DEMO_ENV
  )
  assert.equal(smartRes.status, 200)

  const assistantRes = await app.request(
    '/api/v1/b-calendar/assistant',
    { method: 'POST', headers: CLIENT_HEADERS, body: JSON.stringify({ question: 'Show pending confirmations', date: today }) },
    DEMO_ENV
  )
  assert.equal(assistantRes.status, 200)

  const intelRes = await app.request(
    `/api/v1/b-calendar/appointments/${aptsBefore[0].id}/intelligence`,
    { headers: CLIENT_HEADERS },
    DEMO_ENV
  )
  assert.equal(intelRes.status, 200)

  const noShowRes = await app.request('/api/v1/b-calendar/no-show-intelligence', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(noShowRes.status, 200)

  const briefingRes = await app.request(`/api/v1/b-calendar/daily-briefing?date=${today}`, { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(briefingRes.status, 200)

  const optRes = await app.request(`/api/v1/b-calendar/optimisation?date=${today}`, { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(optRes.status, 200)

  // 5. Granular AI toggle: disable AI while keeping B Calendar enabled
  await app.request(
    `/api/v1/admin/b-calendar/entitlements/${WORKSPACE_ID}`,
    {
      method: 'PUT',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ enabled: true, plan_tier: 'pro', ai_enabled: false }),
    },
    DEMO_ENV
  )
  const aiBlocked = await app.request(
    '/api/v1/b-calendar/assistant',
    { method: 'POST', headers: CLIENT_HEADERS, body: JSON.stringify({ question: 'Any free slots?' }) },
    DEMO_ENV
  )
  assert.equal(aiBlocked.status, 403)
  const nonAiStillWorks = await app.request(`/api/v1/b-calendar/optimisation?date=${today}`, { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(nonAiStillWorks.status, 200)

  // 6. Revoking B Calendar does NOT delete existing appointments
  await app.request(
    `/api/v1/admin/b-calendar/entitlements/${WORKSPACE_ID}`,
    {
      method: 'PUT',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ enabled: false, plan_tier: 'none', ai_enabled: false }),
    },
    DEMO_ENV
  )
  const aptsAfterRevoke = await app.request('/api/v1/appointments', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(aptsAfterRevoke.status, 200)
  const aptsAfterList = ((await aptsAfterRevoke.json()) as { data: Array<{ id: string }> }).data
  assert.equal(aptsAfterList.length, aptsBefore.length)
})
