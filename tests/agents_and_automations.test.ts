import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../worker/src/app.ts'
import { executeAgent, getAgentRegistry } from '../packages/ai-agents/src/index.ts'
import { evaluateAutomationPolicy, computeRetryBackoffMinutes, AUTOMATION_REGISTRY } from '../packages/automations/src/index.ts'

const demoEnv = { DEMO_MODE: 'true' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }

test('AI Agents Engine: all 8 agents are registered and execute across multiple industries', async () => {
  const registry = getAgentRegistry()
  assert.equal(registry.length, 8)

  // Industry 1: Dental Clinic (Healthcare)
  const dentalCtx = { workspaceId: 'ws-dental', model: 'gpt-4o-mini', dnaApproved: true }
  const analysis = await executeAgent('business-analysis', dentalCtx, {
    businessName: 'Summit Dental Studio',
    industry: 'Healthcare / Dentistry',
    websiteText: 'Implants, Invisalign, and cosmetic smile makeovers.',
  })
  assert.equal(analysis.output.requires_client_approval, true)

  const qual = await executeAgent('lead-qualification', dentalCtx, {
    leadName: 'Aarav Mehta',
    serviceInquiry: 'Interested in Invisalign treatment',
    budgetNumeric: 4500,
    timelineDays: 14,
    rules: { minimum_budget: 2000, required_fields: [], disqualifiers: ['free consultation only'], minimum_confidence: 0.65 },
  })
  assert.equal(qual.output.classification, 'qualified')

  // Industry 2: B2B SaaS
  const saasCtx = { workspaceId: 'ws-saas', model: 'gpt-4o-mini', dnaApproved: true }
  const score = await executeAgent('lead-scoring', saasCtx, {
    budgetNumeric: 25000,
    minimumBudget: 10000,
    timelineDays: 20,
    messagesExchanged: 4,
    buyingSignals: ['Requested enterprise SOC2 docs'],
  })
  assert.ok(score.output.score >= 75)
  assert.equal(score.output.category, 'high_priority')

  const convoOptOut = await executeAgent('conversation-assistant', saasCtx, {
    leadName: 'Chris',
    latestMessage: 'Please STOP messaging me, unsubscribe',
  })
  assert.equal(convoOptOut.output.opt_out_detected, true)

  const convoHuman = await executeAgent('conversation-assistant', saasCtx, {
    leadName: 'Chris',
    latestMessage: 'Can I speak to a human representative?',
  })
  assert.equal(convoHuman.output.requires_human, true)

  const bookingManual = await executeAgent('booking-assistant', saasCtx, {
    leadName: 'Maya',
    bookingMode: 'manual',
    requestedSlot: 'Thursday 3pm',
    timezone: 'America/New_York',
  })
  assert.equal(bookingManual.output.action, 'create_pending_request')
  assert.equal(bookingManual.output.booking_status_to_set, 'pending')

  const unverifiedNoShow = await executeAgent('no-show-recovery', saasCtx, {
    leadName: 'Maya',
    missedAt: new Date().toISOString(),
    verifiedNoShow: false,
  })
  assert.equal(unverifiedNoShow.output.eligible, false)
  assert.equal(unverifiedNoShow.output.recovery_status, 'suppressed')

  // Circular depth guard
  await assert.rejects(
    () => executeAgent('lead-scoring', { ...saasCtx, callDepth: 5, maxCallDepth: 3 }, {}),
    /call depth/
  )
})

test('Automation Engine: enforces demo isolation, opt-out, quiet hours, handover pause, and backoff', () => {
  assert.equal(AUTOMATION_REGISTRY.length, 14)

  const demoDecision = evaluateAutomationPolicy({ channel: 'whatsapp', hasConsent: true, optedOut: false, isDemoWorkspace: true })
  assert.equal(demoDecision.allowed, true)
  assert.equal(demoDecision.deliveryMode, 'simulated')

  const optOutDecision = evaluateAutomationPolicy({ channel: 'email', hasConsent: true, optedOut: true })
  assert.equal(optOutDecision.allowed, false)
  assert.equal(optOutDecision.action, 'block')

  const handoverDecision = evaluateAutomationPolicy({ channel: 'whatsapp', hasConsent: true, optedOut: false, conversationStatus: 'waiting_human' })
  assert.equal(handoverDecision.allowed, false)
  assert.equal(handoverDecision.action, 'stop')

  const quietDecision = evaluateAutomationPolicy({ channel: 'whatsapp', hasConsent: true, optedOut: false, currentHourUtc: 2, quietHoursStartUtc: 22, quietHoursEndUtc: 7 })
  assert.equal(quietDecision.allowed, false)
  assert.equal(quietDecision.action, 'defer')

  const backoff = computeRetryBackoffMinutes(2, 5)
  assert.equal(backoff.willRetry, true)
  assert.equal(backoff.delayMinutes, 4)
})

test('Platform API: outbound campaign approval gate, visitor tracking, human handover, and manual booking confirm', async () => {
  // 1. Outbound campaign cannot activate before client approval
  const campRes = await app.request('/api/v1/campaigns', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ name: 'Spring Outbound Wave', direction: 'outbound', channel: 'whatsapp', objective: 'Re-engage Q1 leads' }),
  }, demoEnv)
  assert.equal(campRes.status, 201)
  const campId = (await campRes.json() as { data: { id: string } }).data.id

  const unapprovedStart = await app.request(`/api/v1/campaigns/${campId}/status`, {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ status: 'active' }),
  }, demoEnv)
  assert.equal(unapprovedStart.status, 409)

  const approveRes = await app.request(`/api/v1/campaigns/${campId}/approve`, { method: 'POST', headers: clientHeaders }, demoEnv)
  assert.equal(approveRes.status, 200)

  // 2. Anonymous visitor tracking
  const visRes = await app.request('/api/v1/public/visitor-events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace_slug: 'prestige-realty', session_key: 'anon-sess-1', event_type: 'page_view', page_url: 'https://example.com', consent_granted: false }),
  }, demoEnv)
  assert.equal(visRes.status, 201)
  const visData = (await visRes.json() as { data: { anonymous: boolean } }).data
  assert.equal(visData.anonymous, true)

  // 3. Human handover -> log task outcome -> resume AI
  const hoRes = await app.request('/api/v1/leads/lead-re-1/conversation/handover', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ reason: 'VIP requested custom terms' }),
  }, demoEnv)
  assert.equal(hoRes.status, 200)
  const taskId = (await hoRes.json() as { data: { ai_paused: boolean; task: { id: string } } }).data.task.id

  const taskPatch = await app.request(`/api/v1/tasks/${taskId}`, {
    method: 'PATCH',
    headers: clientHeaders,
    body: JSON.stringify({ status: 'completed', outcome: 'appointment_scheduled', outcome_notes: 'Confirmed via phone call' }),
  }, demoEnv)
  assert.equal(taskPatch.status, 200)

  const resumeRes = await app.request('/api/v1/leads/lead-re-1/conversation/resume-ai', { method: 'POST', headers: clientHeaders }, demoEnv)
  assert.equal(resumeRes.status, 200)

  // 4. Manual booking -> confirm
  const start = new Date(Date.now() + 86400000 * 14).toISOString()
  const end = new Date(Date.now() + 86400000 * 14 + 3600000).toISOString()
  const aptRes = await app.request('/api/v1/appointments', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ lead_id: 'lead-re-1', agent_id: 'agent-3', booking_mode: 'manual', start_time: start, end_time: end }),
  }, demoEnv)
  assert.equal(aptRes.status, 201)
  const apt = (await aptRes.json() as { data: { id: string; status: string } }).data
  assert.equal(apt.status, 'PENDING')

  const confirmRes = await app.request(`/api/v1/appointments/${apt.id}/confirm`, { method: 'POST', headers: clientHeaders }, demoEnv)
  assert.equal(confirmRes.status, 200)
  assert.equal((await confirmRes.json() as { data: { status: string } }).data.status, 'CONFIRMED')

  // 5. Persisted Conversion Intelligence
  const ciRes = await app.request('/api/v1/analytics/conversion-intelligence', { headers: clientHeaders }, demoEnv)
  assert.equal(ciRes.status, 200)
})
