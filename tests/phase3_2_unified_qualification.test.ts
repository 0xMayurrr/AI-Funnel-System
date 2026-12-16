import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../worker/src/app.ts'
import { runLeadPipelineGraph, type AgentContext } from '../packages/ai-agents/src/index.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }

async function createWorkspaceWithOwner(name: string, email: string) {
  const slug = `p32-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const createWs = await app.request('/api/v1/admin/workspaces', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name, slug, is_demo: false, package_code: 'scale' }),
  }, demoEnv)
  assert.equal(createWs.status, 201)
  const ws = (await createWs.json() as { data: { id: string } }).data

  const createOwner = await app.request(`/api/v1/admin/workspaces/${ws.id}/create-owner`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ email, name: `${name} Owner`, password: 'StrongPassword#32' }),
  }, demoEnv)
  assert.equal(createOwner.status, 201)

  const loginRes = await app.request('/api/v1/auth/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'StrongPassword#32' }),
  }, demoEnv)
  assert.equal(loginRes.status, 200)
  const token = (await loginRes.json() as { data: { access_token: string } }).data.access_token
  return { ws, ownerHeaders: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
}

function realEstateDna(minBudget: number, businessName = 'Kovai Prime Homes') {
  return {
    business_profile: {
      business_name: businessName,
      industry: 'Residential Real Estate',
      location: 'Coimbatore',
      business_hours: '9am-7pm',
      timezone: 'Asia/Kolkata',
      brand_tone: 'Consultative',
    },
    services_and_products: {
      offerings: ['Residential Property & Luxury Villas'],
      minimum_budget: minBudget,
      currency: 'INR',
      pricing_notes: `Minimum budget ₹${minBudget}`,
    },
    website_extraction: { website_url: 'https://kovaiprime.example.com', extracted_summary: 'Coimbatore villas', extraction_status: 'verified' as const },
    documents: [],
    target_customer: {
      ideal_customer_profile: 'Families buying residential villas in Coimbatore.',
      target_locations: ['Coimbatore'],
      disqualified_profiles: 'Commercial rentals',
    },
    business_rules_and_restrictions: {
      qualification_rules: [`Minimum budget ₹${minBudget}`, 'Within 3 months'],
      ai_restrictions: ['Never invent prices'],
      handover_triggers: ['speak to human'],
    },
    required_integrations: { whatsapp: true, meta_ads: false, calendar_provider: 'Calendly', booking_url: 'https://cal.com/kovai', crm_provider: 'HubSpot' },
    client_approved: true,
  }
}

test('Phase 3.2 — A & B: LangGraph pipeline matches direct Phase 2 API across 6 scoring dimensions & INR parsing', async () => {
  const { ws, ownerHeaders } = await createWorkspaceWithOwner('Kovai Realty P32', `p32-a-${Date.now()}@example.com`)

  await app.request('/api/v1/business-dna', {
    method: 'PUT',
    headers: ownerHeaders,
    body: JSON.stringify(realEstateDna(8_000_000)),
  }, demoEnv)
  await app.request(`/api/v1/admin/business-dna/${ws.id}/approve`, { method: 'POST', headers: adminHeaders, body: '{}' }, demoEnv)

  // Create qualified lead with INR crore budget + Coimbatore + 30 days
  const leadRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      name: 'Karthik Buyer',
      email: 'karthik@example.com',
      phone: '+919876543210',
      service: 'Residential Property & Luxury Villas in Coimbatore',
      budget: '₹1.2 crore',
      location: 'Coimbatore',
      timeline: 'Within 30 days',
      financing_status: 'pre-approved',
    }),
  }, demoEnv)
  assert.equal(leadRes.status, 201)
  const lead = (await leadRes.json() as { data: { id: string } }).data

  // 1. Direct Phase 2 API qualification
  const directRes = await app.request(`/api/v1/leads/${lead.id}/qualify`, {
    method: 'POST',
    headers: ownerHeaders,
  }, demoEnv)
  assert.equal(directRes.status, 200)
  const direct = (await directRes.json() as {
    data: {
      qualification_status: string
      score: number
      score_breakdown: Record<string, number>
      dna_version: number
      missing_information: string[]
    }
  }).data

  // 2. LangGraph pipeline execution for same lead
  const pipeRes = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ pipelineType: 'lead', leadId: lead.id }),
  }, demoEnv)
  assert.equal(pipeRes.status, 201)
  const pipe = (await pipeRes.json() as {
    data: {
      qualificationStatus: string
      qualificationScore: number
      scoreBreakdown: Record<string, number>
      dnaVersion: number
      missingInformation: string[]
      evaluationId?: string
      scoring?: { score: number; score_breakdown: Record<string, number>; qualification_status: string }
    }
  }).data

  assert.equal(pipe.qualificationStatus, direct.qualification_status)
  assert.equal(pipe.qualificationStatus, 'qualified')
  assert.equal(pipe.qualificationScore, direct.score)
  assert.deepEqual(pipe.scoreBreakdown, direct.score_breakdown)
  assert.equal(pipe.dnaVersion, direct.dna_version)
  assert.equal(pipe.dnaVersion, 1)
  assert.deepEqual(pipe.missingInformation, direct.missing_information)
  assert.ok(pipe.evaluationId)

  // Verify 6-dimension sum === total score
  const dimSum =
    pipe.scoreBreakdown.budget_fit +
    pipe.scoreBreakdown.service_fit +
    pipe.scoreBreakdown.location_fit +
    pipe.scoreBreakdown.timeline_fit +
    pipe.scoreBreakdown.intent_signals +
    pipe.scoreBreakdown.completeness
  assert.equal(pipe.qualificationScore, dimSum)
  assert.equal(pipe.scoring?.score, pipe.qualificationScore)
  assert.deepEqual(pipe.scoring?.score_breakdown, pipe.scoreBreakdown)

  // Disqualified profile & below-minimum INR budget in LangGraph unit call
  const ctx: AgentContext = {
    workspaceId: ws.id,
    actorUserId: 'owner-1',
    model: 'gpt-4o-mini',
    businessDna: realEstateDna(8_000_000),
    dnaApproved: true,
    dnaVersion: 1,
    dnaWorkspaceId: ws.id,
    dnaStatus: 'approved',
  }
  const lowBudgetPipe = await runLeadPipelineGraph(ctx, {
    leadName: 'Low Budget',
    serviceInquiry: 'Residential Property in Coimbatore',
    budgetText: '₹40 lakh',
    location: 'Coimbatore',
    timelineDays: 30,
  })
  assert.equal(lowBudgetPipe.qualificationStatus, 'disqualified')
  assert.equal(lowBudgetPipe.qualification?.classification, 'unqualified')
  assert.ok((lowBudgetPipe.qualificationScore ?? 100) <= 40)

  const disqProfilePipe = await runLeadPipelineGraph(ctx, {
    leadName: 'Commercial Renter',
    serviceInquiry: 'Looking for Commercial rentals in Coimbatore',
    budgetText: '₹1.5 crore',
    location: 'Coimbatore',
    timelineDays: 14,
  })
  assert.equal(disqProfilePipe.qualificationStatus, 'disqualified')

  const missingInfoPipe = await runLeadPipelineGraph(ctx, {
    leadName: 'Incomplete Lead',
    serviceInquiry: 'Interested in villas',
  })
  assert.equal(missingInfoPipe.qualificationStatus, 'needs_more_info')
  assert.equal(missingInfoPipe.qualification?.classification, 'review')
  assert.ok(missingInfoPipe.missingInformation?.includes('budget'))
})

test('Phase 3.2 — C & D: DNA versioning, append-only persistence, and idempotent retry protection', async () => {
  const { ws, ownerHeaders } = await createWorkspaceWithOwner('Versioned Realty', `p32-c-${Date.now()}@example.com`)

  await app.request('/api/v1/business-dna', {
    method: 'PUT',
    headers: ownerHeaders,
    body: JSON.stringify(realEstateDna(8_000_000, 'Realty v1')),
  }, demoEnv)
  await app.request(`/api/v1/admin/business-dna/${ws.id}/approve`, { method: 'POST', headers: adminHeaders, body: '{}' }, demoEnv)

  const leadRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      name: 'Priya Buyer',
      email: 'priya@example.com',
      service: 'Residential Property & Luxury Villas in Coimbatore',
      budget: '₹1.0 crore',
      location: 'Coimbatore',
      timeline: '30 days',
    }),
  }, demoEnv)
  const lead = (await leadRes.json() as { data: { id: string } }).data

  // Run pipeline with idempotency key under v1 -> retry with same key must NOT duplicate
  const retryKey = `retry-${Date.now()}`
  const p1 = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ pipelineType: 'lead', leadId: lead.id, idempotencyKey: retryKey }),
  }, demoEnv)
  assert.equal(p1.status, 201)
  const d1 = (await p1.json() as { data: { evaluationId: string; dnaVersion: number; qualificationStatus: string } }).data
  assert.equal(d1.dnaVersion, 1)
  assert.equal(d1.qualificationStatus, 'qualified')

  const p1Retry = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ pipelineType: 'lead', leadId: lead.id, idempotencyKey: retryKey }),
  }, demoEnv)
  assert.equal(p1Retry.status, 201)
  const d1Retry = (await p1Retry.json() as { data: { evaluationId: string } }).data
  assert.equal(d1Retry.evaluationId, d1.evaluationId, 'Idempotent retry must return the same evaluationId')

  // Submit pending v2 (raises min budget to ₹2 crore) -> pipeline must STILL use v1!
  await app.request('/api/v1/business-dna', {
    method: 'PUT',
    headers: ownerHeaders,
    body: JSON.stringify(realEstateDna(20_000_000, 'Realty v2 PENDING')),
  }, demoEnv)
  const pPending = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ pipelineType: 'lead', leadId: lead.id }),
  }, demoEnv)
  assert.equal(pPending.status, 201)
  const dPending = (await pPending.json() as { data: { dnaVersion: number; qualificationStatus: string } }).data
  assert.equal(dPending.dnaVersion, 1)
  assert.equal(dPending.qualificationStatus, 'qualified')

  // Approve v2 -> pipeline now uses v2 and disqualifies ₹1.0 crore lead; history preserves v1 + v2!
  await app.request(`/api/v1/admin/business-dna/${ws.id}/approve`, { method: 'POST', headers: adminHeaders, body: '{}' }, demoEnv)
  const p2 = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ pipelineType: 'lead', leadId: lead.id }),
  }, demoEnv)
  assert.equal(p2.status, 201)
  const d2 = (await p2.json() as { data: { dnaVersion: number; qualificationStatus: string; evaluationId: string } }).data
  assert.equal(d2.dnaVersion, 2)
  assert.equal(d2.qualificationStatus, 'disqualified')
  assert.notEqual(d2.evaluationId, d1.evaluationId)

  const histRes = await app.request(`/api/v1/leads/${lead.id}/evaluations`, { headers: ownerHeaders }, demoEnv)
  assert.equal(histRes.status, 200)
  const hist = (await histRes.json() as { data: Array<{ id: string; dna_version: number; qualification_status: string }> }).data
  assert.ok(hist.some(h => h.id === d1.evaluationId && h.dna_version === 1 && h.qualification_status === 'qualified'))
  assert.ok(hist.some(h => h.id === d2.evaluationId && h.dna_version === 2 && h.qualification_status === 'disqualified'))
})

test('Phase 3.2 — E: Cross-workspace isolation for pipeline qualification & evaluation history', async () => {
  const wsA = await createWorkspaceWithOwner('Iso Workspace A', `p32-ia-${Date.now()}@example.com`)
  const wsB = await createWorkspaceWithOwner('Iso Workspace B', `p32-ib-${Date.now()}@example.com`)

  await app.request('/api/v1/business-dna', { method: 'PUT', headers: wsA.ownerHeaders, body: JSON.stringify(realEstateDna(8_000_000, 'Alpha')) }, demoEnv)
  await app.request(`/api/v1/admin/business-dna/${wsA.ws.id}/approve`, { method: 'POST', headers: adminHeaders, body: '{}' }, demoEnv)

  await app.request('/api/v1/business-dna', { method: 'PUT', headers: wsB.ownerHeaders, body: JSON.stringify(realEstateDna(1_000_000, 'Beta')) }, demoEnv)
  await app.request(`/api/v1/admin/business-dna/${wsB.ws.id}/approve`, { method: 'POST', headers: adminHeaders, body: '{}' }, demoEnv)

  const leadBRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: wsB.ownerHeaders,
    body: JSON.stringify({ name: 'Beta Lead', email: 'beta@example.com', service: 'Villas in Coimbatore', budget: '₹50 lakh' }),
  }, demoEnv)
  const leadB = (await leadBRes.json() as { data: { id: string } }).data

  // Workspace A cannot run pipeline against Workspace B's leadId
  const crossPipe = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: wsA.ownerHeaders,
    body: JSON.stringify({ pipelineType: 'lead', leadId: leadB.id }),
  }, demoEnv)
  assert.equal(crossPipe.status, 404)

  // Workspace A cannot read Workspace B's qualification history
  const crossHist = await app.request(`/api/v1/leads/${leadB.id}/evaluations`, {
    headers: wsA.ownerHeaders,
  }, demoEnv)
  assert.equal(crossHist.status, 404)
})
