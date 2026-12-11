import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../worker/src/app.ts'
import { z } from 'zod'
import {
  AGENT_PROMPTS,
  executeAgent,
  getAgentRegistry,
  loadAgentInstructions,
  resolveAgentThinkingProfile,
  runLeadPipelineGraph,
  runOnboardingPipelineGraph,
  runRecoveryPipelineGraph,
} from '../packages/ai-agents/src/index.ts'
import { resolveThinkingProfile } from '../packages/ai-core/src/index.ts'
import {
  createAIProvider,
  normalizeModelForProvider,
  resolveAIProviderCredentials,
} from '../worker/src/ai-provider.ts'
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

  // LangGraph trace metadata and thinking efficiency calibration are attached
  assert.equal(analysis.orchestrationEngine, 'langgraph')
  assert.ok(analysis.threadId && analysis.threadId.startsWith('ws-saas:'))
  assert.equal(analysis.thinkingEffort, 'high')
  assert.equal(analysis.thinkingBudgetTokens, 6144)
  assert.deepEqual(analysis.graphTrace?.map(s => s.node), ['policy_guard', 'thinking_budget_router', 'business-analysis', 'finalize_record'])
  assert.ok(analysis.graphTrace?.every(s => typeof s.durationMs === 'number' && s.durationMs >= 0))
  assert.equal(score.thinkingEffort, 'minimal')
  assert.equal(score.thinkingBudgetTokens, 0)
  assert.equal(convoOptOut.thinkingEffort, 'minimal')
})

test('Instructions & Thinking Efficiency: every agent has instructions.md synced with prompts and adaptive thinking', () => {
  const registry = getAgentRegistry()
  for (const entry of registry) {
    const loaded = loadAgentInstructions(entry.name, AGENT_PROMPTS[entry.name].system)
    assert.equal(loaded.source, 'instructions_md', `Expected instructions.md for ${entry.name}`)
    assert.equal(loaded.systemPrompt, AGENT_PROMPTS[entry.name].system)
    assert.ok(loaded.guardrailsSection.length > 0, `Expected Guardrails & Policy section in ${entry.name}/instructions.md`)
    assert.ok(loaded.thinkingSection.length > 0, `Expected Thinking Efficiency section in ${entry.name}/instructions.md`)
    assert.ok(['minimal', 'low', 'medium', 'high'].includes(String(loaded.defaultEffort)), `Expected parsed defaultEffort for ${entry.name}`)
  }

  const baseCtx = { workspaceId: 'ws-think', model: 'gpt-4o-mini', dnaApproved: true }
  assert.equal(resolveAgentThinkingProfile('business-analysis', baseCtx, { websiteText: '' }).effort, 'low')
  assert.equal(resolveAgentThinkingProfile('business-analysis', baseCtx, { websiteText: 'x'.repeat(1600) }).effort, 'high')
  assert.equal(resolveAgentThinkingProfile('conversation-assistant', baseCtx, { latestMessage: 'Please unsubscribe me' }).effort, 'minimal')
  assert.equal(resolveAgentThinkingProfile('conversation-assistant', baseCtx, { latestMessage: 'Tell me more', history: [{}, {}, {}, {}] }).effort, 'high')
})

test('LangGraph Multi-Agent Pipelines: onboarding and recovery workflows cover all remaining agents', async () => {
  const ctx = { workspaceId: 'ws-pipelines', model: 'gpt-4o-mini', dnaApproved: true }

  const onboarding = await runOnboardingPipelineGraph(ctx, {
    businessName: 'Apex MedSpa',
    industry: 'Aesthetics',
    websiteText: 'Laser skin rejuvenation and concierge wellness consultations.',
    funnelObjective: 'Book high-intent aesthetic consultations',
    funnelDirection: 'inbound',
    funnelChannel: 'whatsapp',
  })
  assert.equal(onboarding.orchestrationEngine, 'langgraph')
  assert.equal(onboarding.requiresClientApproval, true)
  assert.ok(onboarding.analysis?.offerings.length)
  assert.ok(onboarding.funnelStrategy?.qualification_questions.length)
  assert.deepEqual(onboarding.trace.map(t => t.node), ['policy_guard', 'business-analysis', 'funnel-strategy'])

  const recovery = await runRecoveryPipelineGraph(ctx, {
    leadName: 'Jordan',
    appointmentTitle: 'VIP Tour',
    missedAt: new Date().toISOString(),
    verifiedNoShow: true,
    channel: 'whatsapp',
  })
  assert.equal(recovery.eligibleForOutreach, true)
  assert.equal(recovery.noShowRecovery?.recovery_status, 'scheduled')
  assert.equal(recovery.followUp?.should_send, true)
  assert.deepEqual(recovery.trace.map(t => t.node), ['policy_guard', 'no-show-recovery', 'follow-up-strategy'])

  const recoveryApi = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      pipelineType: 'recovery',
      leadName: 'Jordan',
      verifiedNoShow: false,
    }),
  }, demoEnv)
  assert.equal(recoveryApi.status, 201)
  const recoveryBody = (await recoveryApi.json()) as { data: { eligibleForOutreach: boolean } }
  assert.equal(recoveryBody.data.eligibleForOutreach, false)
})

test('Plug-and-Play AI Provider Layer: auto-detects OpenAI, OpenRouter, Claude, and Gemini with thinking controls', async () => {
  const orCreds = resolveAIProviderCredentials({ AI_API_KEY: 'sk-or-v1-test-key' })
  assert.equal(orCreds?.kind, 'openrouter')
  assert.equal(orCreds?.apiUrl, 'https://openrouter.ai/api/v1')
  assert.equal(normalizeModelForProvider('openrouter', 'gpt-4o-mini', 'openai/gpt-4o-mini'), 'openai/gpt-4o-mini')

  const claudeCreds = resolveAIProviderCredentials({ AI_API_KEY: 'sk-ant-api03-test-key' })
  assert.equal(claudeCreds?.kind, 'anthropic')
  assert.equal(claudeCreds?.apiUrl, 'https://api.anthropic.com/v1')
  assert.equal(normalizeModelForProvider('anthropic', 'gpt-4o-mini', 'claude-sonnet-4-20250514'), 'claude-3-5-haiku-latest')

  const geminiCreds = resolveAIProviderCredentials({ GEMINI_API_KEY: 'AIzaSyTestGeminiKey123' })
  assert.equal(geminiCreds?.kind, 'gemini')
  assert.equal(geminiCreds?.apiUrl, 'https://generativelanguage.googleapis.com/v1beta')
  assert.equal(normalizeModelForProvider('gemini', 'gpt-4o-mini', 'gemini-2.5-flash'), 'gemini-2.5-flash')

  const openaiCreds = resolveAIProviderCredentials({ OPENAI_API_KEY: 'sk-proj-test-key' })
  assert.equal(openaiCreds?.kind, 'openai')
  assert.equal(openaiCreds?.apiUrl, 'https://api.openai.com/v1')

  // Verify wire payloads sent to Anthropic, Gemini, and OpenRouter via mocked fetch
  const originalFetch = globalThis.fetch
  const captured: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = []
  const replySchema = z.object({ ok: z.boolean() })

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const headers = (init?.headers ?? {}) as Record<string, string>
      captured.push({ url, headers, body })

      if (url.includes('anthropic.com')) {
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"ok":true}' }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 })
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 } }), { status: 200 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 9, completion_tokens: 3 } }), { status: 200 })
    }) as typeof fetch

    const anthropic = createAIProvider({ AI_API_KEY: 'sk-ant-test' })
    await anthropic.generate({
      model: 'claude-sonnet-4-20250514',
      systemPrompt: 'Test',
      input: { q: 1 },
      outputSchema: replySchema,
      timeoutMs: 5000,
      maxRetries: 0,
      thinking: resolveThinkingProfile({ effort: 'high' }),
    })
    assert.ok(captured[0].url.endsWith('/messages'))
    assert.equal(captured[0].headers['x-api-key'], 'sk-ant-test')
    assert.deepEqual(captured[0].body.thinking, { type: 'enabled', budget_tokens: 6144 })

    const gemini = createAIProvider({ AI_API_KEY: 'AIzaTestKey' })
    await gemini.generate({
      model: 'gpt-4o-mini',
      systemPrompt: 'Test',
      input: { q: 2 },
      outputSchema: replySchema,
      timeoutMs: 5000,
      maxRetries: 0,
      thinking: resolveThinkingProfile({ effort: 'minimal' }),
    })
    assert.ok(captured[1].url.includes('gemini-2.5-flash:generateContent'))
    assert.equal(captured[1].headers['x-goog-api-key'], 'AIzaTestKey')
    assert.deepEqual((captured[1].body.generationConfig as { thinkingConfig?: unknown }).thinkingConfig, { thinkingBudget: 0 })

    const openrouter = createAIProvider({ AI_API_KEY: 'sk-or-v1-test' })
    await openrouter.generate({
      model: 'gpt-4o-mini',
      systemPrompt: 'Test',
      input: { q: 3 },
      outputSchema: replySchema,
      timeoutMs: 5000,
      maxRetries: 0,
      thinking: resolveThinkingProfile({ effort: 'medium' }),
    })
    assert.ok(captured[2].url.includes('openrouter.ai/api/v1/chat/completions'))
    assert.equal(captured[2].body.model, 'openai/gpt-4o-mini')
    assert.deepEqual(captured[2].body.reasoning, { effort: 'medium' })

    const groqCreds = resolveAIProviderCredentials({ AI_API_KEY: 'gsk_testGroqKey123' })
    assert.equal(groqCreds?.kind, 'groq')
    assert.equal(groqCreds?.apiUrl, 'https://api.groq.com/openai/v1')
    assert.equal(normalizeModelForProvider('groq', 'gpt-4o-mini', 'openai/gpt-oss-20b'), 'openai/gpt-oss-20b')

    const groq = createAIProvider({ GROQ_API_KEY: 'gsk_testGroqKey123' })
    await groq.generate({
      model: 'gpt-4o-mini',
      systemPrompt: 'Test',
      input: { q: 4 },
      outputSchema: replySchema,
      timeoutMs: 5000,
      maxRetries: 0,
      thinking: resolveThinkingProfile({ effort: 'high' }),
    })
    assert.ok(captured[3].url.includes('api.groq.com/openai/v1/chat/completions'))
    assert.equal(captured[3].body.model, 'openai/gpt-oss-20b')
    assert.equal(captured[3].body.reasoning_effort, 'high')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('LangGraph Multi-Agent Pipeline: coordinates qualification, scoring, conversation, booking, and handover routing', async () => {
  const ctx = { workspaceId: 'ws-pipeline', model: 'gpt-4o-mini', dnaApproved: true }

  const bookingFlow = await runLeadPipelineGraph(ctx, {
    leadId: 'lead-p1',
    leadName: 'Elena Vance',
    serviceInquiry: 'Waterfront luxury villa viewing next week',
    budgetNumeric: 3200000,
    minimumBudget: 1000000,
    timelineDays: 21,
    latestMessage: 'Can we book a private viewing on Friday 2pm?',
    requestedSlot: 'Friday 2pm',
    bookingMode: 'manual',
    timezone: 'America/New_York',
  })
  assert.equal(bookingFlow.orchestrationEngine, 'langgraph')
  assert.equal(bookingFlow.nextStep, 'booking')
  assert.equal(bookingFlow.booking?.action, 'create_pending_request')
  assert.deepEqual(bookingFlow.trace.map(t => t.node), [
    'policy_guard',
    'lead-qualification',
    'lead-scoring',
    'conversation-assistant',
    'booking-assistant',
  ])

  const handoverFlow = await runLeadPipelineGraph(ctx, {
    leadId: 'lead-p2',
    leadName: 'Marcus',
    serviceInquiry: 'Custom commercial deal',
    latestMessage: 'Please let me speak to a human representative',
  })
  assert.equal(handoverFlow.nextStep, 'human_handover')
  assert.equal(handoverFlow.conversation?.requires_human, true)
  assert.deepEqual(handoverFlow.trace.map(t => t.node), [
    'policy_guard',
    'lead-qualification',
    'lead-scoring',
    'conversation-assistant',
  ])

  // API endpoint executes multi-agent LangGraph pipeline
  const apiRes = await app.request('/api/v1/ai-agents/pipeline/run', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      leadName: 'API Pipeline Lead',
      serviceInquiry: 'Looking for beachfront villa',
      budgetNumeric: 2500000,
      minimumBudget: 1000000,
      timelineDays: 14,
      autoBookThreshold: 70,
    }),
  }, demoEnv)
  assert.equal(apiRes.status, 201)
  const apiBody = (await apiRes.json()) as { data: { orchestrationEngine: string; nextStep: string } }
  assert.equal(apiBody.data.orchestrationEngine, 'langgraph')
  assert.equal(apiBody.data.nextStep, 'booking')

  // Free-text enquiry extracts budget + timeline for scoring automatically via LangGraph
  const freeTextFlow = await runLeadPipelineGraph(ctx, {
    leadId: 'lead-p-free',
    leadName: 'Jordan Lee',
    serviceInquiry: 'Looking for a $4.5M waterfront villa in Miami, cash buyer ready in 30 days.',
    minimumBudget: 1000000,
    autoBookThreshold: 70,
  })
  assert.equal(freeTextFlow.qualification?.classification, 'qualified')
  assert.equal(freeTextFlow.qualification?.extracted_fields.budgetNumeric, 4500000)
  assert.equal(freeTextFlow.qualification?.extracted_fields.timelineDays, 30)
  assert.ok((freeTextFlow.scoring?.score ?? 0) >= 70)
  assert.ok(freeTextFlow.trace.every(t => typeof t.durationMs === 'number' && t.durationMs >= 0))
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

test('Composio Tool Connections: demo lifecycle and live v3 API link/status/disconnect', async () => {
  // 1. Demo mode connect, verify, and disconnect
  const statusInit = await app.request('/api/v1/integrations/composio/status', { headers: clientHeaders }, demoEnv)
  assert.equal(statusInit.status, 200)
  const initBody = (await statusInit.json()) as { data: { configured: boolean; mode: string; accounts: unknown[] } }
  assert.equal(initBody.data.configured, false)
  assert.equal(initBody.data.mode, 'demo_simulated')

  const demoConnect = await app.request('/api/v1/integrations/composio/connect', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ toolkitSlug: 'googlecalendar' }),
  }, demoEnv)
  assert.equal(demoConnect.status, 201)
  const connBody = (await demoConnect.json()) as { data: { connectedAccountId: string; status: string } }
  assert.equal(connBody.data.status, 'ACTIVE')

  const testRes = await app.request('/api/v1/integrations/test', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ channelId: 'google_calendar', toolkitSlug: 'googlecalendar' }),
  }, demoEnv)
  assert.equal(testRes.status, 200)
  const testBody = (await testRes.json()) as { data: { ok: boolean; status: string } }
  assert.equal(testBody.data.ok, true)
  assert.equal(testBody.data.status, 'connected')

  const delRes = await app.request(`/api/v1/integrations/composio/accounts/${connBody.data.connectedAccountId}`, {
    method: 'DELETE',
    headers: clientHeaders,
  }, demoEnv)
  assert.equal(delRes.status, 200)
  assert.equal(((await delRes.json()) as { data: { disconnected: boolean } }).data.disconnected, true)

  // 2. Live Composio v3 API integration with mocked fetch
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; method: string; apiKey?: string }> = []
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ url, method: init?.method ?? 'GET', apiKey: headers['x-api-key'] })
      if (url.includes('/auth_configs?')) {
        return new Response(JSON.stringify({ items: [{ id: 'ac_live_hubspot', disabled: false }] }), { status: 200 })
      }
      if (url.includes('/connected_accounts/link')) {
        return new Response(JSON.stringify({
          redirect_url: 'https://connect.composio.dev/link/test-session',
          connected_account_id: 'ca_live_123',
          expires_at: '2026-12-12T00:00:00Z',
        }), { status: 201 })
      }
      return new Response(JSON.stringify({ items: [{ id: 'ca_live_123', toolkit: { slug: 'hubspot' }, status: 'ACTIVE' }] }), { status: 200 })
    }) as typeof fetch

    const liveEnv = { DEMO_MODE: 'true', COMPOSIO_API_KEY: 'ak_live_test_key' }
    const liveConnect = await app.request('/api/v1/integrations/composio/connect', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({ toolkitSlug: 'hubspot', callbackUrl: 'http://localhost:5173' }),
    }, liveEnv)
    assert.equal(liveConnect.status, 201)
    const liveBody = (await liveConnect.json()) as { data: { mode: string; redirectUrl: string; connectedAccountId: string } }
    assert.equal(liveBody.data.mode, 'composio_live')
    assert.equal(liveBody.data.redirectUrl, 'https://connect.composio.dev/link/test-session')
    assert.equal(liveBody.data.connectedAccountId, 'ca_live_123')
    assert.equal(calls[0].apiKey, 'ak_live_test_key')
  } finally {
    globalThis.fetch = originalFetch
  }
})
