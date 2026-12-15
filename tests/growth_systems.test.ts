import assert from 'node:assert/strict'
import test from 'node:test'
import app from '../worker/src/app.ts'
import { hasPackageFeature, getPackageEntitlements } from '../packages/platform/src/packages.ts'
import { analyzeBusinessDna } from '../packages/platform/src/business-dna.ts'
import { inferTimezoneFromLocation } from '../packages/ai-agents/src/agents/business-analysis.ts'
import { planGrowthGraphExecution, executeGrowthGraph, DEFAULT_GROWTH_ENGINE_CONFIG } from '../packages/ai-core/src/growth-engine.ts'

test('package entitlements enforce Starter, Growth, and Scale rules accurately', () => {
  // AI No-show Recovery is included in ALL packages
  assert.equal(hasPackageFeature('starter', 'ai_noshow_recovery'), true)
  assert.equal(hasPackageFeature('growth', 'ai_noshow_recovery'), true)
  assert.equal(hasPackageFeature('scale', 'ai_noshow_recovery'), true)

  // AI Voice Receptionist & WhatsApp AI are included in Growth and Scale only
  assert.equal(hasPackageFeature('starter', 'ai_voice_receptionist'), false)
  assert.equal(hasPackageFeature('starter', 'whatsapp_ai_conversations'), false)
  assert.equal(hasPackageFeature('growth', 'ai_voice_receptionist'), true)
  assert.equal(hasPackageFeature('growth', 'whatsapp_ai_conversations'), true)
  assert.equal(hasPackageFeature('scale', 'whatsapp_ai_conversations'), true)

  // AI Lead Reactivation, Conversation Insights, Conversion Optimisation are exclusive to Scale
  assert.equal(hasPackageFeature('starter', 'ai_lead_reactivation'), false)
  assert.equal(hasPackageFeature('growth', 'ai_lead_reactivation'), false)
  assert.equal(hasPackageFeature('growth', 'ai_conversation_insights'), false)
  assert.equal(hasPackageFeature('growth', 'ai_conversion_optimisation'), false)
  assert.equal(hasPackageFeature('scale', 'ai_lead_reactivation'), true)
  assert.equal(hasPackageFeature('scale', 'ai_conversation_insights'), true)
  assert.equal(hasPackageFeature('scale', 'ai_conversion_optimisation'), true)

  const scaleEnt = getPackageEntitlements('scale')
  assert.equal(scaleEnt.code, 'scale')
  assert.equal(scaleEnt.limits.funnels, -1)
})

test('Business DNA analyzer detects missing booking link and conflicting budget thresholds', () => {
  const analysis = analyzeBusinessDna({
    business_profile: {
      business_name: 'Test Realty',
      industry: 'Real Estate',
      location: 'Miami',
      business_hours: '9-5',
      timezone: 'America/New_York',
      brand_tone: 'Professional',
    },
    services_and_products: {
      offerings: ['Villas'],
      minimum_budget: 1500000,
      currency: 'USD',
      pricing_notes: '',
    },
    website_extraction: {
      website_url: 'https://test.example.com',
      extracted_summary: '',
      extraction_status: 'not_started',
    },
    documents: [],
    target_customer: {
      ideal_customer_profile: 'Buyers',
      target_locations: ['Miami'],
      disqualified_profiles: 'Anyone under $500k',
    },
    business_rules_and_restrictions: {
      qualification_rules: ['Disqualify under $2M'],
      ai_restrictions: [],
      handover_triggers: [],
    },
    required_integrations: {
      whatsapp: true,
      meta_ads: false,
      calendar_provider: 'Calendly',
      booking_url: '',
      crm_provider: 'HubSpot',
    },
    client_approved: false,
  })

  assert.ok(analysis.conflicts.some(c => c.id === 'missing-booking-url'))
  assert.ok(analysis.conflicts.some(c => c.id === 'budget-threshold-conflict'))
  assert.ok(analysis.completeness_score < 100)
})

test('LangGraph Growth Engine plans deterministic multi-step execution trace', () => {
  const result = planGrowthGraphExecution({
    workspaceId: 'ws-1',
    leadId: 'lead-1',
    packageCode: 'scale',
    model: 'gpt-4o',
    channel: 'whatsapp',
    inputMessage: 'Interested in $3.5M villa, cash ready.',
    knowledgeHits: ['Buyer Qualification Rules'],
    score: 92,
  }, { ...DEFAULT_GROWTH_ENGINE_CONFIG, model: 'gpt-4o' })

  assert.equal(result.classification, 'qualified')
  assert.equal(result.nextNode, 'schedule_booking')
  assert.equal(result.trace.length, 4)
})

test('LangGraph Growth Engine executes real StateGraph across routing branches', async () => {
  const booked = await executeGrowthGraph({
    workspaceId: 'ws-1',
    leadId: 'lead-1',
    packageCode: 'scale',
    model: 'gpt-4o',
    channel: 'whatsapp',
    inputMessage: 'Interested in $3.5M villa, cash ready.',
    knowledgeHits: ['Buyer Qualification Rules'],
    score: 92,
  }, { ...DEFAULT_GROWTH_ENGINE_CONFIG, model: 'gpt-4o' })

  assert.equal(booked.classification, 'qualified')
  assert.equal(booked.nextNode, 'schedule_booking')
  assert.deepEqual(booked.trace.map(t => t.node), [
    'intake_normalize',
    'knowledge_retrieval',
    'ai_qualify_and_score',
    'route_decision',
    'schedule_booking',
  ])

  const singlePass = await executeGrowthGraph({
    workspaceId: 'ws-1',
    leadId: 'lead-2',
    packageCode: 'growth',
    model: 'gpt-4o-mini',
    channel: 'web',
    inputMessage: 'Need more details first.',
    knowledgeHits: ['FAQ'],
    score: 55,
  }, { ...DEFAULT_GROWTH_ENGINE_CONFIG, orchestration_mode: 'single_pass' })

  assert.equal(singlePass.classification, 'review')
  assert.equal(singlePass.nextNode, 'human_handover')
  assert.deepEqual(singlePass.trace.map(t => t.node), [
    'intake_normalize',
    'ai_qualify_and_score',
    'route_decision',
    'human_handover',
  ])
})

test('API: Business DNA, 3-package gating, and admin approval work end to end', async () => {
  const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token' }
  const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token' }

  // Check Scale entitlements initially active on demo workspace
  const entRes = await app.request('/api/v1/workspace/entitlements', { headers: clientHeaders })
  assert.equal(entRes.status, 200)
  const entBody = await entRes.json() as { data: { code: string; features: Record<string, boolean> } }
  assert.equal(entBody.data.code, 'scale')
  assert.equal(entBody.data.features.ai_lead_reactivation, true)

  // Scale endpoint succeeds on Scale
  const insightsOk = await app.request('/api/v1/growth/insights', { headers: clientHeaders })
  assert.equal(insightsOk.status, 200)

  // Switch workspace to Starter via Admin endpoint
  const pkgPatch = await app.request('/api/v1/admin/workspaces/00000000-0000-4000-8000-000000000001/package', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...adminHeaders },
    body: JSON.stringify({ code: 'starter' }),
  })
  assert.equal(pkgPatch.status, 200)

  // Scale-only endpoints must reject Starter with 403
  const insightsBlocked = await app.request('/api/v1/growth/insights', { headers: clientHeaders })
  assert.equal(insightsBlocked.status, 403)
  const reactivateBlocked = await app.request('/api/v1/growth/reactivation', { method: 'POST', headers: clientHeaders })
  assert.equal(reactivateBlocked.status, 403)

  // Restore Scale for demo workspace
  await app.request('/api/v1/admin/workspaces/00000000-0000-4000-8000-000000000001/package', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...adminHeaders },
    body: JSON.stringify({ code: 'scale' }),
  })
})

test('Business DNA: website scrape-and-fill validates URL, invokes Scrapfly/AI agent, and never auto-approves', async () => {
  const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }

  const badUrlRes = await app.request('/api/v1/business-dna/scrape-and-fill', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ website_url: 'http://127.0.0.1:8787' }),
  })
  assert.equal(badUrlRes.status, 422)

  const jsUrlRes = await app.request('/api/v1/business-dna/scrape-and-fill', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ website_url: 'javascript:alert(1)' }),
  })
  assert.equal(jsUrlRes.status, 422)

  // Bare domain without https:// scheme is normalized automatically
  const okRes = await app.request('/api/v1/business-dna/scrape-and-fill', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      website_url: 'example.com',
      current_dna: {
        business_rules_and_restrictions: {
          qualification_rules: ['Human-authored rule: require verified budget'],
          ai_restrictions: ['Human-authored restriction: never promise ROI'],
          handover_triggers: ['Ask for human broker'],
        },
      },
    }),
  })
  assert.equal(okRes.status, 200)
  const payload = (await okRes.json()) as {
    data: {
      scraped: { url: string; scrapfly_installed: boolean }
      suggested_dna: {
        business_profile: { business_name: string }
        services_and_products: { offerings: string[] }
        website_extraction: { website_url: string; extraction_status: string; extracted_summary: string }
        business_rules_and_restrictions: { qualification_rules: string[]; ai_restrictions: string[]; handover_triggers: string[] }
        client_approved: boolean
      }
      field_provenance: { ai_filled: string[]; human_only: string[]; missing_for_human: string[] }
      agent_execution: { agentName: string; orchestrationEngine: string }
    }
  }
  assert.equal(payload.data.scraped.url, 'https://example.com')
  assert.equal(payload.data.scraped.scrapfly_installed, true)
  assert.equal(payload.data.suggested_dna.website_extraction.website_url, 'https://example.com')
  assert.equal(payload.data.suggested_dna.website_extraction.extraction_status, 'extracted')
  assert.ok(payload.data.suggested_dna.website_extraction.extracted_summary.length > 0)
  assert.ok(payload.data.suggested_dna.services_and_products.offerings.length > 0)
  assert.deepEqual(payload.data.suggested_dna.business_rules_and_restrictions.qualification_rules, ['Human-authored rule: require verified budget'])
  assert.deepEqual(payload.data.suggested_dna.business_rules_and_restrictions.ai_restrictions, ['Human-authored restriction: never promise ROI'])
  assert.ok(payload.data.field_provenance.ai_filled.includes('website_extraction.extracted_summary'))
  assert.ok(payload.data.field_provenance.human_only.includes('business_rules_and_restrictions.ai_restrictions'))
  assert.equal(payload.data.suggested_dna.client_approved, false)
  assert.equal(payload.data.agent_execution.agentName, 'business-analysis')
  assert.equal(payload.data.agent_execution.orchestrationEngine, 'langgraph')

  const indiaGeo = inferTimezoneFromLocation('Coimbatore, Tamil Nadu, India')
  assert.equal(indiaGeo?.timezone, 'Asia/Kolkata')
  assert.equal(indiaGeo?.tzLabel, 'IST')
})
