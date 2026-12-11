import assert from 'node:assert/strict'
import test from 'node:test'
import app from '../worker/src/app.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const prestigeHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }

const PRESTIGE_WS = '00000000-0000-4000-8000-000000000001'
const APEX_WS = '00000000-0000-4000-8000-000000000002'

test('Security: unauthenticated requests to protected routes return 401', async () => {
  const endpoints = ['/leads', '/appointments', '/business-dna', '/change-requests', '/admin/workspaces', '/agency/client-health']
  for (const path of endpoints) {
    const res = await app.request(`/api/v1${path}`, {}, demoEnv)
    assert.equal(res.status, 401, `Expected 401 for unauthenticated ${path}, got ${res.status}`)
  }
})

test('Security: client role cannot access admin or agency endpoints (403)', async () => {
  const adminPaths = ['/admin/workspaces', '/admin/overview', '/admin/change-requests', '/admin/business-dna', '/agency/client-health', '/agency/failed-jobs', '/agency/webhook-logs']
  for (const path of adminPaths) {
    const res = await app.request(`/api/v1${path}`, { headers: prestigeHeaders }, demoEnv)
    assert.equal(res.status, 403, `Expected 403 for client calling ${path}, got ${res.status}`)
  }
})

test('Security: live mode rejects hardcoded demo tokens and unsigned webhooks', async () => {
  const liveEnv = {
    DEMO_MODE: 'false',
    APP_ORIGIN: 'http://localhost:5173',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    META_WHATSAPP_APP_SECRET: 'super-secret-key'
  }
  const meRes = await app.request('/api/v1/auth/me', { headers: adminHeaders }, liveEnv)
  assert.equal(meRes.status, 401)

  const whRes = await app.request('/api/v1/webhooks/whatsapp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=deadbeef' },
    body: JSON.stringify({ entry: [] })
  }, liveEnv)
  assert.equal(whRes.status, 401)
})

test('Multi-tenant isolation: client cannot read or spoof another workspace', async () => {
  // Prestige client attempting to spoof Apex workspace ID must fail with 403
  const spoofRes = await app.request('/api/v1/leads', {
    headers: { ...prestigeHeaders, 'X-Workspace-Id': APEX_WS }
  }, demoEnv)
  assert.equal(spoofRes.status, 403)

  // Apex client gets only Apex leads (none of Prestige's seeded leads)
  const apexLeadsRes = await app.request('/api/v1/leads', { headers: apexHeaders }, demoEnv)
  assert.equal(apexLeadsRes.status, 200)
  const apexLeads = (await apexLeadsRes.json() as { data: Array<{ workspace_id: string }> }).data
  assert.ok(apexLeads.every(l => l.workspace_id === APEX_WS))

  // Apex Business DNA is isolated from Prestige Business DNA
  const apexDnaRes = await app.request('/api/v1/business-dna', { headers: apexHeaders }, demoEnv)
  assert.equal(apexDnaRes.status, 200)
  const apexDna = (await apexDnaRes.json() as { data: { dna: { business_profile: { business_name: string } } } }).data
  assert.equal(apexDna.dna.business_profile.business_name, 'Apex B2B Advisory')
})

test('E2E Scenario: Prestige Luxury Realty complete DFY lifecycle', async () => {
  // 1. Verify Prestige Business DNA is configured and approved
  const dnaRes = await app.request('/api/v1/business-dna', { headers: prestigeHeaders }, demoEnv)
  assert.equal(dnaRes.status, 200)
  const dnaData = (await dnaRes.json() as { data: { status: string; dna: { business_profile: { business_name: string } } } }).data
  assert.equal(dnaData.dna.business_profile.business_name, 'Prestige Luxury Realty')
  assert.equal(dnaData.status, 'approved')

  // 2. Admin creates and publishes a Prestige enquiry funnel
  const slug = `prestige-e2e-${crypto.randomUUID().slice(0, 8)}`
  const createFunnelRes = await app.request(`/api/v1/admin/workspaces/${PRESTIGE_WS}/funnels`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      name: 'Prestige E2E Waterfront Funnel',
      slug,
      headline: 'Private Waterfront Estates',
      description: 'Submit your criteria for a private tour.',
      publishImmediately: true,
      fields: [
        { key: 'name', label: 'Name', type: 'text', required: true, position: 0 },
        { key: 'email', label: 'Email', type: 'email', required: true, position: 1 },
        { key: 'service', label: 'Criteria', type: 'textarea', required: true, position: 2 },
        { key: 'consent', label: 'Consent', type: 'checkbox', required: true, position: 3 }
      ]
    })
  }, demoEnv)
  assert.equal(createFunnelRes.status, 201)

  // 3. Public prospect submits an enquiry
  const leadEmail = `${slug}@buyer.example.com`
  const subRes = await app.request(`/api/v1/public/funnels/${slug}/submissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      answers: {
        name: 'Victoria Sterling',
        email: leadEmail,
        company: 'Sterling Capital',
        service: 'Looking for a $4.5M waterfront villa in Miami, cash buyer ready in 30 days.',
        consent: true
      },
      consent: true
    })
  }, demoEnv)
  assert.equal(subRes.status, 201)

  // 4. Verify lead appears in Prestige Client Dashboard
  const leadsRes = await app.request(`/api/v1/leads?q=${encodeURIComponent(leadEmail)}`, { headers: prestigeHeaders }, demoEnv)
  assert.equal(leadsRes.status, 200)
  const leads = (await leadsRes.json() as { data: Array<{ id: string; email: string }> }).data
  assert.equal(leads.length, 1)
  const leadId = leads[0].id

  // 5. Qualify the lead
  const qualRes = await app.request(`/api/v1/leads/${leadId}/qualify`, { method: 'POST', headers: prestigeHeaders }, demoEnv)
  assert.equal(qualRes.status, 200)
  const qual = (await qualRes.json() as { data: { classification: string; score: number } }).data
  assert.equal(qual.classification, 'qualified')
  assert.ok(qual.score >= 70)

  // 6. Test conversation message + AI reply draft
  const msgRes = await app.request(`/api/v1/leads/${leadId}/conversation/messages`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ sender_type: 'lead', content: 'Can we view the property this Friday?', review_state: 'approved' })
  }, demoEnv)
  assert.equal(msgRes.status, 201)

  const aiReplyRes = await app.request(`/api/v1/leads/${leadId}/conversation/ai-reply`, {
    method: 'POST',
    headers: prestigeHeaders
  }, demoEnv)
  assert.equal(aiReplyRes.status, 201)

  // 7. Book an appointment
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
      location: 'Biscayne Bay Estate',
      notes: 'VIP Cash Buyer Tour'
    })
  }, demoEnv)
  assert.equal(aptRes.status, 201)

  // 8. Client submits change request -> Admin processes -> Client sees updated status
  const crTitle = `Update hero copy ${slug}`
  const crCreateRes = await app.request('/api/v1/change-requests', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      category: 'landing_page',
      title: crTitle,
      description: 'Please highlight our new waterfront portfolio video.',
      priority: 'high'
    })
  }, demoEnv)
  assert.equal(crCreateRes.status, 201)
  const crId = (await crCreateRes.json() as { data: { id: string } }).data.id

  const adminCrList = await app.request('/api/v1/admin/change-requests', { headers: adminHeaders }, demoEnv)
  assert.equal(adminCrList.status, 200)

  const adminCrPatch = await app.request(`/api/v1/admin/change-requests/${crId}`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'completed', admin_notes: 'Portfolio video added and published.' })
  }, demoEnv)
  assert.equal(adminCrPatch.status, 200)

  const clientCrList = await app.request('/api/v1/change-requests', { headers: prestigeHeaders }, demoEnv)
  assert.equal(clientCrList.status, 200)
  const updatedCr = (await clientCrList.json() as { data: Array<{ id: string; status: string }> }).data.find(c => c.id === crId)
  assert.equal(updatedCr?.status, 'completed')
})
