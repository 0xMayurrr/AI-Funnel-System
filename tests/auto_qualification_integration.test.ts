import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../worker/src/app.ts'
import { evaluateLeadWithBusinessDna } from '../packages/ai-core/src/dna-qualification.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }

const coimbatoreDna = {
  business_profile: {
    business_name: 'Kovai Luxury Estates',
    industry: 'Residential Real Estate',
    location: 'Coimbatore',
    business_hours: '9am-7pm IST',
    timezone: 'Asia/Kolkata',
    brand_tone: 'Consultative',
  },
  services_and_products: {
    offerings: ['Residential Luxury Villa', 'Gated Community Plot'],
    minimum_budget: 8_000_000, // ₹80 lakh
    currency: 'INR',
    pricing_notes: 'Minimum ₹80 lakh residential budget.',
  },
  website_extraction: { website_url: '', extracted_summary: '', extraction_status: 'not_started' as const },
  documents: [],
  target_customer: {
    ideal_customer_profile: 'Families seeking luxury residential villas in Coimbatore within 3 months.',
    target_locations: ['Coimbatore'],
    disqualified_profiles: 'Commercial rentals, agricultural land',
  },
  business_rules_and_restrictions: {
    qualification_rules: ['Minimum budget ₹80 lakh', 'Purchase timeline within 3 months'],
    ai_restrictions: ['Never guarantee bank loan approval'],
    handover_triggers: ['loan guarantee'],
  },
  required_integrations: { whatsapp: false, meta_ads: false, calendar_provider: 'Internal', booking_url: 'https://example.com', crm_provider: '' },
  client_approved: true,
}

test('Auto Qualification Scenarios A-H: submission auto-qualify, PATCH re-eval, missing DNA, provider failure & isolation', async () => {
  // Create isolated Workspace 1 with Coimbatore DNA
  const ws1Res = await app.request('/api/v1/admin/workspaces', {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ name: 'AutoQual WS1', slug: `autoqual-1-${Date.now()}`, is_demo: false, package_code: 'scale' }),
  }, demoEnv)
  assert.equal(ws1Res.status, 201)
  const ws1Id = ((await ws1Res.json()) as { data: { id: string } }).data.id

  const ownerEmail = `aq1-${Date.now()}@example.com`
  await app.request(`/api/v1/admin/workspaces/${ws1Id}/create-owner`, {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ name: 'AQ Owner 1', email: ownerEmail, password: 'Password123!' }),
  }, demoEnv)
  const ws1Token = ((await (await app.request('/api/v1/auth/sign-in', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ownerEmail, password: 'Password123!' }),
  }, demoEnv)).json()) as { data: { access_token: string } }).data.access_token
  const ws1Headers = { Authorization: `Bearer ${ws1Token}`, 'Content-Type': 'application/json' }

  // Scenario E: Missing approved Business DNA -> safe non-qualified evaluation
  const noDnaLead = await app.request('/api/v1/leads', {
    method: 'POST', headers: ws1Headers,
    body: JSON.stringify({
      name: 'No DNA Lead',
      email: `nodna-${Date.now()}@example.com`,
      service: 'Residential Luxury Villa',
      budget: '₹1.2 crore',
      location: 'Coimbatore',
      timeline: '30 days',
    }),
  }, demoEnv)
  assert.equal(noDnaLead.status, 201)
  const noDnaLeadId = ((await noDnaLead.json()) as { data: { id: string; status: string } }).data.id
  const noDnaEvals = ((await (await app.request(`/api/v1/leads/${noDnaLeadId}/evaluations`, { headers: ws1Headers }, demoEnv)).json()) as { data: Array<{ qualification_status: string; dna_version: number | null }> }).data
  assert.equal(noDnaEvals.length, 1)
  assert.notEqual(noDnaEvals[0].qualification_status, 'qualified', 'Missing DNA must never mark lead qualified')

  // Save & approve Business DNA for WS1
  assert.equal((await app.request('/api/v1/business-dna', { method: 'PUT', headers: ws1Headers, body: JSON.stringify(coimbatoreDna) }, demoEnv)).status, 200)
  assert.equal((await app.request(`/api/v1/admin/business-dna/${ws1Id}/approve`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ notes: 'Approved' }) }, demoEnv)).status, 200)

  // Scenario A: Qualified Lead (automatic on creation, no manual button click)
  const qualRes = await app.request('/api/v1/leads', {
    method: 'POST', headers: ws1Headers,
    body: JSON.stringify({
      name: 'Arjun Qualified',
      email: `arjun-${Date.now()}@example.com`,
      service: 'Residential Luxury Villa',
      budget: '₹1.2 crore',
      location: 'Coimbatore',
      timeline: '30 days',
    }),
  }, demoEnv)
  assert.equal(qualRes.status, 201)
  const qualLeadId = ((await qualRes.json()) as { data: { id: string } }).data.id
  const evalA = ((await (await app.request(`/api/v1/leads/${qualLeadId}/evaluations`, { headers: ws1Headers }, demoEnv)).json()) as { data: Array<{ qualification_status: string; score: number; dna_version: number }> }).data
  assert.equal(evalA[0].qualification_status, 'qualified')
  assert.ok(evalA[0].score >= 70)
  assert.equal(evalA[0].dna_version, 1)

  // Scenario B & G: Missing info -> needs_more_info -> PATCH new info -> auto re-evaluates to qualified & preserves history
  const infoRes = await app.request('/api/v1/leads', {
    method: 'POST', headers: ws1Headers,
    body: JSON.stringify({
      name: 'Ravi Missing Info',
      email: `ravi-${Date.now()}@example.com`,
      service: 'Residential Luxury Villa',
      location: 'Coimbatore',
    }),
  }, demoEnv)
  assert.equal(infoRes.status, 201)
  const infoLeadId = ((await infoRes.json()) as { data: { id: string } }).data.id
  const evalB = ((await (await app.request(`/api/v1/leads/${infoLeadId}/evaluations`, { headers: ws1Headers }, demoEnv)).json()) as { data: Array<{ qualification_status: string; missing_information: string[] }> }).data
  assert.equal(evalB[0].qualification_status, 'needs_more_info')
  assert.ok(evalB[0].missing_information.length >= 1)

  // PATCH lead with missing budget & timeline -> automatic re-evaluation
  const patchRes = await app.request(`/api/v1/leads/${infoLeadId}`, {
    method: 'PATCH', headers: ws1Headers,
    body: JSON.stringify({ budget: '₹1.1 crore', budget_numeric: 11_000_000, timeline: '30 days', timeline_days: 30 }),
  }, demoEnv)
  assert.equal(patchRes.status, 200)
  const evalG = ((await (await app.request(`/api/v1/leads/${infoLeadId}/evaluations`, { headers: ws1Headers }, demoEnv)).json()) as { data: Array<{ qualification_status: string }> }).data
  assert.equal(evalG.length, 2, 'Previous evaluation preserved and new evaluation appended')
  assert.equal(evalG[0].qualification_status, 'qualified', 'Latest evaluation updated to qualified after PATCH')

  // Scenario C: Disqualified Lead
  const disqRes = await app.request('/api/v1/leads', {
    method: 'POST', headers: ws1Headers,
    body: JSON.stringify({
      name: 'Sam Disqualified',
      email: `sam-${Date.now()}@example.com`,
      service: 'Commercial rentals',
      budget: '₹20 lakh',
      location: 'Coimbatore',
      timeline: '30 days',
    }),
  }, demoEnv)
  assert.equal(disqRes.status, 201)
  const disqLeadId = ((await disqRes.json()) as { data: { id: string } }).data.id
  const evalC = ((await (await app.request(`/api/v1/leads/${disqLeadId}/evaluations`, { headers: ws1Headers }, demoEnv)).json()) as { data: Array<{ qualification_status: string }> }).data
  assert.equal(evalC[0].qualification_status, 'disqualified')

  // Scenario H: Workspace Isolation (default demo client cannot read WS1 evaluations)
  const crossEval = await app.request(`/api/v1/leads/${qualLeadId}/evaluations`, { headers: clientHeaders }, demoEnv)
  assert.equal(crossEval.status, 404)

  // Cleanup WS1
  await app.request(`/api/v1/admin/workspaces/${ws1Id}`, { method: 'DELETE', headers: adminHeaders }, demoEnv)
})

test('Scenario F: AI Provider Failure falls back safely to deterministic Business DNA rules', async () => {
  const failingProvider = {
    name: 'mock-failing-ai',
    model: 'gpt-4o-mini',
    async generateJson() {
      throw new Error('Simulated AI provider timeout')
    },
  } as unknown as Parameters<typeof evaluateLeadWithBusinessDna>[0]['provider']

  const res = await evaluateLeadWithBusinessDna({
    dnaResolution: { ok: true, workspaceId: 'ws-f', version: 2, dna: coimbatoreDna },
    lead: {
      leadId: 'lead-f',
      name: 'Fallback Lead',
      serviceInquiry: 'Residential Luxury Villa',
      budgetText: '₹1.2 crore',
      location: 'Coimbatore',
      timelineText: '30 days',
    },
    provider: failingProvider,
  })
  assert.equal(res.qualification_status, 'qualified')
  assert.equal(res.dna_version, 2)
  assert.equal(res.provider, 'dna-rule-engine')
})
