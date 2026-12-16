import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../worker/src/app.ts'
import {
  executeAgent,
  getAgentRegistry,
  runLeadPipelineGraph,
  runOnboardingPipelineGraph,
  runRecoveryPipelineGraph,
  assertAgentPolicy,
  type AgentContext,
} from '../packages/ai-agents/src/index.ts'
import { generateValidated, type AIProvider, type GenerateRequest } from '../packages/ai-core/src/index.ts'
import { z } from 'zod'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }

const realEstateDna = {
  business_profile: {
    business_name: 'Kovai Prime Homes',
    industry: 'Luxury Real Estate',
    location: 'Coimbatore',
    business_hours: '9am-7pm IST',
    timezone: 'Asia/Kolkata',
    brand_tone: 'Consultative',
  },
  services_and_products: {
    offerings: ['Waterfront Villas', 'Luxury Penthouses'],
    minimum_budget: 1_000_000,
    currency: 'USD',
    pricing_notes: 'Minimum $1M purchase budget.',
  },
  website_extraction: { website_url: 'https://kovaiprime.example.com', extracted_summary: 'Coimbatore luxury homes', extraction_status: 'verified' as const },
  documents: [],
  target_customer: {
    ideal_customer_profile: 'HNWI buyers seeking luxury villas.',
    target_locations: ['Coimbatore', 'Miami'],
    disqualified_profiles: 'Student rentals under $2,000/mo',
  },
  business_rules_and_restrictions: {
    qualification_rules: ['Minimum budget $1,000,000', 'Timeline within 90 days'],
    ai_restrictions: ['Never guarantee mortgage rates'],
    handover_triggers: ['Buyer requests human advisor'],
  },
  required_integrations: { whatsapp: true, meta_ads: false, calendar_provider: 'Calendly', booking_url: 'https://cal.com/kovai', crm_provider: 'HubSpot' },
  client_approved: true,
}

const baseCtx: AgentContext = {
  workspaceId: 'ws-audit-1',
  actorUserId: 'user-audit-1',
  model: 'gpt-4o-mini',
  businessDna: realEstateDna,
  dnaApproved: true,
  dnaVersion: 1,
  dnaWorkspaceId: 'ws-audit-1',
  knowledgeSnippets: [{ title: 'Policy', content: 'Minimum $1M budget; no student rentals.' }],
}

test('Phase 3 Audit — Registry inventory: 8 agents registered (AI Receptionist not separate)', () => {
  const names = getAgentRegistry().map(a => a.name)
  assert.equal(names.length, 8)
  assert.ok(names.includes('business-analysis'))
  assert.ok(names.includes('funnel-strategy'))
  assert.ok(names.includes('lead-qualification'))
  assert.ok(names.includes('lead-scoring'))
  assert.ok(names.includes('conversation-assistant'))
  assert.ok(names.includes('follow-up-strategy'))
  assert.ok(names.includes('booking-assistant'))
  assert.ok(names.includes('no-show-recovery'))
  assert.equal((names as string[]).includes('ai-receptionist'), false)
})

test('Phase 3 Audit — Individual execution of all 8 registered agents (deterministic mode)', async () => {
  const analysis = await executeAgent('business-analysis', baseCtx, {
    businessName: 'Kovai Prime Homes',
    industry: 'Real Estate',
    websiteText: 'Luxury Waterfront Villas in Coimbatore starting at $1.5M. Open Mon-Sat.',
  })
  assert.equal(analysis.output.requires_client_approval, true)
  assert.ok(analysis.output.offerings.length >= 1)

  const funnel = await executeAgent('funnel-strategy', baseCtx, {
    objective: 'Qualify luxury villa buyers',
    direction: 'inbound',
    channel: 'whatsapp',
  })
  assert.ok(funnel.output.qualification_questions.length >= 1)

  const qual = await executeAgent('lead-qualification', baseCtx, {
    leadName: 'Marcus',
    serviceInquiry: 'Looking for $2M waterfront villa in 30 days',
    budgetNumeric: 2_000_000,
    timelineDays: 30,
    rules: { minimum_budget: 1_000_000, required_fields: [], disqualifiers: ['student rental'], minimum_confidence: 0.65 },
  })
  assert.equal(qual.output.classification, 'qualified')

  const score = await executeAgent('lead-scoring', baseCtx, {
    leadName: 'Marcus',
    serviceInquiry: 'Waterfront Villas in Coimbatore',
    budgetNumeric: 2_000_000,
    minimumBudget: 1_000_000,
    location: 'Coimbatore',
    timelineDays: 30,
    messagesExchanged: 3,
  })
  assert.ok(score.output.score >= 75 && score.output.score <= 100)

  const convo = await executeAgent('conversation-assistant', baseCtx, {
    leadName: 'Marcus',
    latestMessage: 'I want to book a private villa viewing this Friday',
  })
  assert.equal(convo.output.booking_intent, true)

  const followUp = await executeAgent('follow-up-strategy', baseCtx, {
    leadName: 'Marcus',
    stage: 'QUALIFIED',
    hoursSinceLastReply: 4,
    channel: 'whatsapp',
    optedOut: false,
    hasConfirmedAppointment: false,
    attemptsSoFar: 0,
  })
  assert.equal(followUp.output.should_send, true)

  const bookingManual = await executeAgent('booking-assistant', baseCtx, {
    leadName: 'Marcus',
    bookingMode: 'manual',
    requestedSlot: 'Friday 3pm',
    timezone: 'Asia/Kolkata',
  })
  assert.equal(bookingManual.output.action, 'create_pending_request')
  assert.equal(bookingManual.output.booking_status_to_set, 'pending')

  const recovery = await executeAgent('no-show-recovery', baseCtx, {
    leadName: 'Marcus',
    missedAt: new Date().toISOString(),
    verifiedNoShow: true,
    optedOut: false,
    attemptNumber: 1,
  })
  assert.equal(recovery.output.eligible, true)
  assert.equal(recovery.output.recovery_status, 'scheduled')
})

test('Phase 3 Audit — Schema validation & mocked provider success / malformed output / failure handling', async () => {
  // 1. Controlled valid mocked provider
  const validProvider: AIProvider = {
    code: 'mock-valid',
    capabilities: () => ({ structuredOutput: true, toolCalling: false }),
    async generate<T>(req: GenerateRequest<T>) {
      return {
        output: {
          qualification_status: 'qualified',
          score: 90,
          score_breakdown: {
            budget_fit: 25,
            service_fit: 18,
            location_fit: 15,
            timeline_fit: 15,
            intent_signals: 9,
            completeness: 8,
          },
          confidence: 0.93,
          reasons: ['Mocked LLM verified $2M budget'],
          missing_information: [],
          reasoning_summary: 'Mocked LLM verified $2M budget against approved Business DNA.',
        } as unknown as T,
        provider: 'mock-valid',
        model: req.model,
        inputTokens: 120,
        outputTokens: 45,
        latencyMs: 12,
      }
    },
  }
  const validated = await executeAgent('lead-qualification', { ...baseCtx, provider: validProvider }, {
    leadName: 'Mock Lead',
    serviceInquiry: 'Villa $2M',
    budgetNumeric: 2_000_000,
    timelineDays: 30,
  })
  assert.equal(validated.validationStatus, 'validated')
  assert.equal(validated.inputTokens, 120)

  // 2. Malformed LLM output rejected by generateValidated
  const malformedProvider: AIProvider = {
    code: 'mock-malformed',
    capabilities: () => ({ structuredOutput: true, toolCalling: false }),
    async generate<T>(req: GenerateRequest<T>) {
      return {
        output: { wrong_field: 'not_valid' } as unknown as T,
        provider: 'mock-malformed',
        model: req.model,
        latencyMs: 5,
      }
    },
  }
  await assert.rejects(
    () =>
      generateValidated(malformedProvider, {
        model: 'gpt-4o-mini',
        systemPrompt: 'test',
        input: {},
        outputSchema: z.object({ classification: z.enum(['qualified', 'unqualified', 'review']) }),
        timeoutMs: 1000,
        maxRetries: 0,
      }),
    /Invalid input|expected/
  )

  // 3. Failing provider triggers safe deterministic fallback in agent
  const failingProvider: AIProvider = {
    code: 'mock-fail',
    capabilities: () => ({ structuredOutput: true, toolCalling: false }),
    async generate() {
      throw new Error('429 Rate Limit Exceeded')
    },
  }
  const fallbackRes = await executeAgent('conversation-assistant', { ...baseCtx, provider: failingProvider }, {
    leadName: 'Fallback User',
    latestMessage: 'What is the pricing?',
  })
  assert.equal(fallbackRes.validationStatus, 'fallback')
  assert.ok(fallbackRes.output.reply_text.includes('Kovai Prime Homes'))
})

test('Phase 3 Audit — Orchestration Scenarios A-D & Guardrails (qualified, disqualified, missing info, handover)', async () => {
  // Scenario A: Qualified lead -> booking_assistant
  const scenA = await runLeadPipelineGraph(baseCtx, {
    leadName: 'Arjun',
    serviceInquiry: 'Waterfront Villa $2M within 30 days',
    budgetNumeric: 2_000_000,
    minimumBudget: 1_000_000,
    timelineDays: 30,
    bookingMode: 'manual',
    requestedSlot: 'Saturday 11am',
  })
  assert.equal(scenA.qualification?.classification, 'qualified')
  assert.equal(scenA.nextStep, 'booking')
  assert.equal(scenA.booking?.action, 'create_pending_request')

  // Scenario B: Disqualified lead -> follow_up_strategy (no booking)
  const scenB = await runLeadPipelineGraph(baseCtx, {
    leadName: 'LowBudget',
    serviceInquiry: 'Looking for $200k condo',
    budgetNumeric: 200_000,
    minimumBudget: 1_000_000,
    timelineDays: 30,
  })
  assert.equal(scenB.qualification?.classification, 'unqualified')
  assert.equal(scenB.booking, undefined)

  // Scenario C: Missing info -> review
  const scenC = await runLeadPipelineGraph(baseCtx, {
    leadName: 'Incomplete',
    serviceInquiry: 'Tell me more',
    minimumBudget: 1_000_000,
  })
  assert.equal(scenC.qualification?.classification, 'review')
  assert.ok(scenC.qualification?.missing_information.includes('budget'))

  // Scenario D: Human handover -> stops before booking/follow-up
  const scenD = await runLeadPipelineGraph(baseCtx, {
    leadName: 'Handover',
    serviceInquiry: 'Villa $2M',
    budgetNumeric: 2_000_000,
    minimumBudget: 1_000_000,
    timelineDays: 30,
    latestMessage: 'I want to speak to a human advisor immediately',
  })
  assert.equal(scenD.nextStep, 'human_handover')
  assert.equal(scenD.conversation?.requires_human, true)
  assert.equal(scenD.booking, undefined)

  // Onboarding & Recovery pipelines
  const onb = await runOnboardingPipelineGraph(baseCtx, { businessName: 'Kovai Prime Homes' })
  assert.equal(onb.requiresClientApproval, true)
  const rec = await runRecoveryPipelineGraph(baseCtx, { leadName: 'Arjun', missedAt: new Date().toISOString(), verifiedNoShow: true })
  assert.equal(rec.noShowRecovery?.recovery_status, 'scheduled')

  // Pending DNA blocked by policy guard
  assert.throws(
    () => assertAgentPolicy('lead-qualification', { ...baseCtx, dnaApproved: false }),
    /requires approved Business DNA/
  )
})

test('Phase 3 Audit — API Execution Persistence & Workspace Isolation', async () => {
  // Single agent execution persists to /ai-agents/executions
  const runRes = await app.request('/api/v1/ai-agents/lead-scoring/run', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      leadId: 'lead-re-1',
      input: { budgetNumeric: 3500000, minimumBudget: 1000000, timelineDays: 30 },
    }),
  }, demoEnv)
  assert.equal(runRes.status, 201)
  const exec = (await runRes.json() as { data: { id: string; workspaceId: string } }).data

  const listPrestige = await app.request('/api/v1/ai-agents/executions', { headers: clientHeaders }, demoEnv)
  assert.equal(listPrestige.status, 200)
  const prestigeExecs = (await listPrestige.json() as { data: Array<{ id: string }> }).data
  assert.ok(prestigeExecs.some(e => e.id === exec.id))

  // Cross-workspace isolation: Apex cannot see Prestige's agent executions
  const listApex = await app.request('/api/v1/ai-agents/executions', { headers: apexHeaders }, demoEnv)
  assert.equal(listApex.status, 200)
  const apexExecs = (await listApex.json() as { data: Array<{ id: string }> }).data
  assert.equal(apexExecs.some(e => e.id === exec.id), false)

  // Audit finding: POST /ai-agents/pipeline/run does NOT persist executions to /ai-agents/executions
  const beforeCount = prestigeExecs.length
  const pipeRes = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      pipeline: 'lead',
      leadId: 'lead-re-1',
      input: { leadName: 'Arjun', budgetNumeric: 2_000_000, minimumBudget: 1_000_000, timelineDays: 30 },
    }),
  }, demoEnv)
  assert.equal(pipeRes.status, 201)
  const afterList = await app.request('/api/v1/ai-agents/executions', { headers: clientHeaders }, demoEnv)
  const afterExecs = (await afterList.json() as { data: Array<{ id: string }> }).data
  assert.equal(afterExecs.length, beforeCount, 'Audit confirmed: /ai-agents/pipeline/run does not persist to ai_agent_executions')
})

test('Phase 3 Audit — Unqualified Lead with Booking Intent & Pending DNA Snapshot Behavior', async () => {
  // Audit finding: unqualified lead with booking_intent=true still routes to booking_assistant in pipeline-graph.ts:263-266
  const unqualBooking = await runLeadPipelineGraph(baseCtx, {
    leadName: 'LowBudgetBooker',
    serviceInquiry: 'Looking for $200k condo',
    budgetNumeric: 200_000,
    minimumBudget: 1_000_000,
    timelineDays: 30,
    latestMessage: 'I want to book a viewing',
    requestedSlot: 'Sunday 10am',
  })
  assert.equal(unqualBooking.qualification?.classification, 'unqualified')
  assert.equal(unqualBooking.conversation?.booking_intent, true)
  assert.equal(unqualBooking.nextStep, 'booking')
  assert.ok(unqualBooking.booking, 'Audit confirmed: unqualified lead with booking_intent reaches booking_assistant')

  // Phase 3.1 fixed behavior: pending DNA edit continues using last approved v1 snapshot
  const submitRes = await app.request('/api/v1/business-dna', {
    method: 'PUT',
    headers: clientHeaders,
    body: JSON.stringify({ ...realEstateDna, client_approved: false }),
  }, demoEnv)
  assert.equal(submitRes.status, 200)

  const v1Res = await app.request('/api/v1/ai-agents/lead-qualification/run', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      leadId: 'lead-re-1',
      input: { leadName: 'Arjun', budgetNumeric: 2_000_000, minimumBudget: 1_000_000, timelineDays: 30 },
    }),
  }, demoEnv)
  assert.equal(v1Res.status, 201)
  const v1Body = await v1Res.json() as { data: { dnaVersion: number | null } }
  assert.equal(v1Body.data.dnaVersion, 1, 'Pending DNA edit continues using approved v1 snapshot')
})
