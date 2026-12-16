import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import app from '../worker/src/app.ts'
import { evaluateLeadWithBusinessDna, parseBudgetAmount, parseTimelineDays } from '../packages/ai-core/src/dna-qualification.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }

test('Phase 2 Budget & Timeline Parsers: supports INR lakh/crore, USD/EUR/GBP, and relative timelines', () => {
  assert.equal(parseBudgetAmount('₹80 lakh'), 8_000_000)
  assert.equal(parseBudgetAmount('₹1.2 crore'), 12_000_000)
  assert.equal(parseBudgetAmount('40 lac'), 4_000_000)
  assert.equal(parseBudgetAmount('$1.5M'), 1_500_000)
  assert.equal(parseBudgetAmount('$500k'), 500_000)
  assert.equal(parseTimelineDays('30 days'), 30)
  assert.equal(parseTimelineDays('Within 3 months'), 90)
  assert.equal(parseTimelineDays('12 months'), 360)
  assert.equal(parseTimelineDays('ASAP'), 14)
})

test('Phase 2 Unit Engine: industry-agnostic qualification (Coimbatore Real Estate vs Dental Clinic)', async () => {
  // 1. Coimbatore Real Estate DNA
  const realEstateDna = {
    business_profile: {
      business_name: 'Kovai Prime Homes',
      industry: 'Residential Real Estate',
      location: 'Coimbatore',
      business_hours: '9am-7pm IST',
      timezone: 'Asia/Kolkata',
      brand_tone: 'Consultative',
    },
    services_and_products: {
      offerings: ['Residential Property & Luxury Villas', 'Gated Community Plots'],
      minimum_budget: 8_000_000, // ₹80 lakh
      currency: 'INR',
      pricing_notes: 'Minimum ₹80 lakh residential budget.',
    },
    website_extraction: { website_url: '', extracted_summary: '', extraction_status: 'not_started' as const },
    documents: [],
    target_customer: {
      ideal_customer_profile: 'Families seeking residential property in Coimbatore within 3 months.',
      target_locations: ['Coimbatore'],
      disqualified_profiles: 'Commercial rentals, agricultural land',
    },
    business_rules_and_restrictions: {
      qualification_rules: ['Minimum budget ₹80 lakh', 'Purchase timeline within 3 months', 'Requirement: Residential property'],
      ai_restrictions: ['Never guarantee bank loan approval'],
      handover_triggers: [],
    },
    required_integrations: { whatsapp: true, meta_ads: false, calendar_provider: 'Google Calendar', booking_url: 'https://cal.com/kovai', crm_provider: 'HubSpot' },
    client_approved: true,
  }

  // Lead A: ₹1.2 crore, Coimbatore, 30 days -> Qualified
  const evalA = await evaluateLeadWithBusinessDna({
    dnaResolution: { ok: true, workspaceId: 'ws-re', version: 1, dna: realEstateDna },
    lead: {
      leadId: 'lead-a',
      name: 'Arjun',
      email: 'arjun@example.com',
      serviceInquiry: 'Looking for residential property in Coimbatore',
      budgetText: '₹1.2 crore',
      location: 'Coimbatore',
      timelineText: '30 days',
      financingStatus: 'Pre-approved home loan',
    },
  })
  assert.equal(evalA.qualification_status, 'qualified')
  assert.ok(evalA.score >= 75, `Expected high score, got ${evalA.score}`)
  assert.equal(evalA.dna_version, 1)

  // Lead B: ₹40 lakh, Coimbatore, 12 months -> Disqualified
  const evalB = await evaluateLeadWithBusinessDna({
    dnaResolution: { ok: true, workspaceId: 'ws-re', version: 1, dna: realEstateDna },
    lead: {
      leadId: 'lead-b',
      name: 'Vikram',
      email: 'vikram@example.com',
      serviceInquiry: 'Residential property inquiry',
      budgetText: '₹40 lakh',
      location: 'Coimbatore',
      timelineText: '12 months',
    },
  })
  assert.equal(evalB.qualification_status, 'disqualified')
  assert.ok(evalB.score <= 40)

  // 2. Dental Clinic DNA (completely different industry & currency)
  const dentalDna = {
    ...realEstateDna,
    business_profile: { ...realEstateDna.business_profile, business_name: 'Austin Smile Studio', industry: 'Cosmetic Dentistry', location: 'Austin, TX' },
    services_and_products: { offerings: ['Porcelain Veneers', 'Invisalign Clear Aligners'], minimum_budget: 2500, currency: 'USD', pricing_notes: 'Cosmetic packages start at $2,500.' },
    target_customer: { ideal_customer_profile: 'Adults seeking veneers or Invisalign in Austin.', target_locations: ['Austin'], disqualified_profiles: 'Medicaid emergency extractions' },
    business_rules_and_restrictions: { qualification_rules: ['Minimum budget $2,500'], ai_restrictions: ['Never diagnose medical conditions'], handover_triggers: [] },
  }

  const dentalQualified = await evaluateLeadWithBusinessDna({
    dnaResolution: { ok: true, workspaceId: 'ws-dental', version: 2, dna: dentalDna },
    lead: {
      leadId: 'lead-d1',
      name: 'Sarah',
      email: 'sarah@example.com',
      serviceInquiry: 'Interested in Porcelain Veneers consultation in Austin',
      budgetText: '$4,500',
      location: 'Austin',
      timelineText: '2 weeks',
    },
  })
  assert.equal(dentalQualified.qualification_status, 'qualified')
  assert.equal(dentalQualified.dna_version, 2)

  // Incomplete lead -> needs_more_info
  const dentalIncomplete = await evaluateLeadWithBusinessDna({
    dnaResolution: { ok: true, workspaceId: 'ws-dental', version: 2, dna: dentalDna },
    lead: {
      leadId: 'lead-d2',
      name: 'Unknown Prospect',
      serviceInquiry: 'Veneers info',
    },
  })
  assert.equal(dentalIncomplete.qualification_status, 'needs_more_info')
  assert.ok(dentalIncomplete.missing_information.includes('budget'))
  assert.ok(dentalIncomplete.missing_information.includes('timeline'))
})

test('Phase 2 API E2E: missing/unapproved DNA -> human review, approval versioning, persistence, re-evaluation, and isolation', async () => {
  // 1. Create fresh workspace (no Business DNA yet) + owner
  const ts = Date.now()
  const wsRes = await app.request('/api/v1/admin/workspaces', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name: `Coimbatore Realty ${ts}`, slug: `kovai-${ts}`, is_demo: false, package_code: 'scale' }),
  }, demoEnv)
  assert.equal(wsRes.status, 201)
  const ws = (await wsRes.json() as { data: { id: string } }).data

  const ownerEmail = `owner-${ts}@kovai.test`
  const ownerPass = 'Phase2Pass123!'
  await app.request(`/api/v1/admin/workspaces/${ws.id}/create-owner`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name: 'Kovai Owner', email: ownerEmail, password: ownerPass }),
  }, demoEnv)

  const loginRes = await app.request('/api/v1/auth/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ownerEmail, password: ownerPass }),
  }, demoEnv)
  const ownerToken = (await loginRes.json() as { data: { access_token: string } }).data.access_token
  const ownerHeaders = { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' }

  // 2. Create Lead A (₹1.2 crore, Coimbatore, 30 days) before DNA exists -> auto-evaluated as needs_human_review
  const leadRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      name: 'Lead A Kovai',
      email: 'leada@kovai.test',
      service: 'Residential property villa in Coimbatore',
      budget: '₹1.2 crore',
      location: 'Coimbatore',
      timeline: '30 days',
    }),
  }, demoEnv)
  assert.equal(leadRes.status, 201)
  const leadA = (await leadRes.json() as { data: { id: string } }).data

  // Verify automatic evaluation was already persisted on lead creation
  const autoHist = await app.request(`/api/v1/leads/${leadA.id}/evaluations`, { headers: ownerHeaders }, demoEnv)
  assert.equal(autoHist.status, 200)
  const autoRows = (await autoHist.json() as { data: Array<{ qualification_status: string; dna_version: number | null }> }).data
  assert.equal(autoRows.length, 1)
  assert.equal(autoRows[0].qualification_status, 'needs_human_review')
  assert.equal(autoRows[0].dna_version, null)

  // 3. Owner submits Business DNA (pending approval) -> still needs_human_review
  const dnaPayload = {
    business_profile: {
      business_name: 'Kovai Prime Homes',
      industry: 'Residential Real Estate',
      location: 'Coimbatore',
      business_hours: '9am-7pm',
      timezone: 'Asia/Kolkata',
      brand_tone: 'Warm',
    },
    services_and_products: {
      offerings: ['Residential Property & Luxury Villas'],
      minimum_budget: 8_000_000,
      currency: 'INR',
      pricing_notes: 'Min ₹80 lakh',
    },
    website_extraction: { website_url: '', extracted_summary: '', extraction_status: 'not_started' },
    documents: [],
    target_customer: {
      ideal_customer_profile: 'Home buyers in Coimbatore with ₹80L+ budget.',
      target_locations: ['Coimbatore'],
      disqualified_profiles: 'Commercial rentals',
    },
    business_rules_and_restrictions: {
      qualification_rules: ['Minimum budget ₹80 lakh', 'Within 3 months'],
      ai_restrictions: ['No loan guarantees'],
      handover_triggers: [],
    },
    required_integrations: { whatsapp: true, meta_ads: false, calendar_provider: 'Calendly', booking_url: 'https://cal.com/kovai', crm_provider: 'HubSpot' },
    client_approved: true,
  }
  const putDna = await app.request('/api/v1/business-dna', {
    method: 'PUT',
    headers: ownerHeaders,
    body: JSON.stringify(dnaPayload),
  }, demoEnv)
  assert.equal(putDna.status, 200)

  const pendingQual = await app.request(`/api/v1/leads/${leadA.id}/qualify`, {
    method: 'POST',
    headers: ownerHeaders,
  }, demoEnv)
  assert.equal(pendingQual.status, 200)
  assert.equal((await pendingQual.json() as { data: { qualification_status: string } }).data.qualification_status, 'needs_human_review')

  // 4. Admin approves Business DNA -> v1 created; Lead A now qualifies with DNA v1!
  const approveV1 = await app.request(`/api/v1/admin/business-dna/${ws.id}/approve`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ notes: 'Approved v1' }),
  }, demoEnv)
  assert.equal(approveV1.status, 200)

  const qualV1 = await app.request(`/api/v1/leads/${leadA.id}/qualify`, {
    method: 'POST',
    headers: ownerHeaders,
  }, demoEnv)
  assert.equal(qualV1.status, 200)
  const evalV1 = (await qualV1.json() as { data: { qualification_status: string; score: number; dna_version: number } }).data
  assert.equal(evalV1.qualification_status, 'qualified')
  assert.equal(evalV1.dna_version, 1)
  assert.ok(evalV1.score >= 75)

  // 5. Re-evaluation after Business DNA v2 raises minimum budget above ₹1.2 crore (e.g. ₹1.5 crore)
  const v2Payload = {
    ...dnaPayload,
    services_and_products: { ...dnaPayload.services_and_products, minimum_budget: 15_000_000 },
  }
  await app.request('/api/v1/business-dna', { method: 'PUT', headers: ownerHeaders, body: JSON.stringify(v2Payload) }, demoEnv)
  await app.request(`/api/v1/admin/business-dna/${ws.id}/approve`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ notes: 'Approved v2' }) }, demoEnv)

  const qualV2 = await app.request(`/api/v1/leads/${leadA.id}/qualify`, {
    method: 'POST',
    headers: ownerHeaders,
  }, demoEnv)
  assert.equal(qualV2.status, 200)
  const evalV2 = (await qualV2.json() as { data: { qualification_status: string; dna_version: number } }).data
  assert.equal(evalV2.qualification_status, 'disqualified')
  assert.equal(evalV2.dna_version, 2)

  // 6. Verify evaluation history preserved (4 evaluations: missing DNA, pending DNA, v1 qualified, v2 disqualified)
  const historyRes = await app.request(`/api/v1/leads/${leadA.id}/evaluations`, { headers: ownerHeaders }, demoEnv)
  assert.equal(historyRes.status, 200)
  const history = (await historyRes.json() as { data: Array<{ dna_version: number | null; qualification_status: string }> }).data
  assert.equal(history.length, 4)
  assert.equal(history[0].dna_version, 2)
  assert.equal(history[1].dna_version, 1)

  // 7. Cross-workspace isolation: Prestige & Apex cannot read Kovai's lead evaluations
  const crossPrestige = await app.request(`/api/v1/leads/${leadA.id}/evaluations`, { headers: clientHeaders }, demoEnv)
  assert.equal(crossPrestige.status, 404)
  const crossApex = await app.request(`/api/v1/leads/${leadA.id}/evaluations`, { headers: apexHeaders }, demoEnv)
  assert.equal(crossApex.status, 404)

  // Cleanup
  await app.request(`/api/v1/admin/workspaces/${ws.id}`, { method: 'DELETE', headers: adminHeaders }, demoEnv)
})

test('Phase 2 Migration: 202612150002_phase2_dna_qualification_history.sql adds non-destructive columns & indexes', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612150002_phase2_dna_qualification_history.sql'), 'utf8')
  assert.ok(sql.includes('approved_version'))
  assert.ok(sql.includes('dna_version'))
  assert.ok(sql.includes('qualification_status'))
  assert.ok(sql.includes('score_breakdown'))
  assert.ok(sql.includes('missing_information'))
})
