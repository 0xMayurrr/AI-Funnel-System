import assert from 'node:assert/strict'
import test from 'node:test'
import app from '../worker/src/app.ts'
import { sanitizeLogData } from '../worker/src/logger.ts'
import { createRateLimitMiddleware, defaultDemoRateLimitStore, MemoryRateLimitStore, RATE_LIMIT_POLICIES } from '../worker/src/rate-limit.ts'
import { resolveApprovedBusinessDnaSnapshot } from '../worker/src/dna-snapshot.ts'
import { persistQualificationEvaluation } from '../worker/src/qualification-store.ts'
import { createApiClient, type AuthStorageAdapter } from '../src/lib/api-client.ts'
import { Hono } from 'hono'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173', RATE_LIMIT_DISABLED: 'true' }
const prestigeHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }
const APEX_WS = '00000000-0000-4000-8000-000000000002'

function createMemoryStorage(): AuthStorageAdapter & { dump(): Record<string, string> } {
  const s = new Map<string, string>()
  const l = new Map<string, string>()
  return {
    getSession: (k) => s.get(k) ?? null,
    setSession: (k, v) => { s.set(k, v) },
    removeSession: (k) => { s.delete(k) },
    getLocal: (k) => l.get(k) ?? null,
    setLocal: (k, v) => { l.set(k, v) },
    removeLocal: (k) => { l.delete(k) },
    dump: () => ({ ...Object.fromEntries(s), ...Object.fromEntries(l) }),
  }
}

// ============================================================================
// 1. Request Correlation & Structured Log Redaction
// ============================================================================
test('Request correlation: generates unique X-Request-Id, propagates valid ID, and correlates errors', async () => {
  const res1 = await app.request('/api/v1/health', {}, demoEnv)
  const res2 = await app.request('/api/v1/health', {}, demoEnv)
  const id1 = res1.headers.get('X-Request-Id')
  const id2 = res2.headers.get('X-Request-Id')
  assert.ok(id1 && id1.length >= 8)
  assert.ok(id2 && id2.length >= 8)
  assert.notEqual(id1, id2)

  const customId = 'req-trace-abc-12345'
  const propagated = await app.request('/api/v1/nonexistent-endpoint', {
    headers: { 'X-Request-Id': customId },
  }, demoEnv)
  assert.equal(propagated.status, 404)
  assert.equal(propagated.headers.get('X-Request-Id'), customId)
  const body = (await propagated.json()) as { error: { code: string; requestId: string } }
  assert.equal(body.error.code, 'NOT_FOUND')
  assert.equal(body.error.requestId, customId)
})

test('Structured logging: redacts passwords, tokens, secrets, authorization headers, and JWTs', () => {
  const sanitized = sanitizeLogData({
    password: 'SuperSecretPassword!',
    access_token: 'tok-123',
    refresh_token: 'ref-456',
    apiKey: 'sk-live-999',
    headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig' },
    message: 'Failed with Bearer my-secret-token and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    safeField: 'workspace-123',
  }) as Record<string, any>

  assert.equal(sanitized.password, '[REDACTED]')
  assert.equal(sanitized.access_token, '[REDACTED]')
  assert.equal(sanitized.refresh_token, '[REDACTED]')
  assert.equal(sanitized.apiKey, '[REDACTED]')
  assert.equal(sanitized.headers.Authorization, '[REDACTED]')
  assert.ok(!String(sanitized.message).includes('my-secret-token'))
  assert.ok(!String(sanitized.message).includes('eyJ'))
  assert.equal(sanitized.safeField, 'workspace-123')
})

// ============================================================================
// 2. Error Handling & Database Integrity
// ============================================================================
test('Error handling: critical DB failures propagate instead of returning false missing/success states', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: 'PostgreSQL connection pool exhausted' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch

  try {
    await assert.rejects(
      () =>
        resolveApprovedBusinessDnaSnapshot({
          env: { DEMO_MODE: 'false', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon' },
          accessToken: 'user-jwt',
          workspaceId: '00000000-0000-4000-8000-000000000001',
          memoryBusinessDna: {},
          memoryBusinessDnaVersions: {},
        }),
      (err: any) => err.status === 503
    )

    await assert.rejects(
      () =>
        persistQualificationEvaluation({
          env: { DEMO_MODE: 'false', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon' },
          accessToken: 'user-jwt',
          workspaceId: '00000000-0000-4000-8000-000000000001',
          leadId: 'lead-1',
          evaluation: {
            qualification_status: 'qualified',
            db_classification: 'hot',
            score: 88,
            confidence: 0.9,
            dna_version: 1,
            score_breakdown: {},
            missing_information: [],
            reasoning_summary: 'Strong fit',
            reasons: ['Strong fit'],
            provider: 'mock',
            model: 'mock',
          },
          dnaApproved: true,
          memoryQualificationEvaluations: [],
          memoryLeads: [],
          idempotencyKey: 'idem-1',
        }),
      (err: any) => err.status === 503
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Error handling: Storage upload performs compensating DELETE when DB insert fails', async () => {
  const calls: Array<{ url: string; method: string }> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method })

    if (url.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: '00000000-0000-4000-a000-000000000002' }), { status: 200 })
    }
    if (url.includes('/rest/v1/workspace_memberships')) {
      return new Response(
        JSON.stringify([{
          workspace_id: '00000000-0000-4000-8000-000000000001',
          role_id: 'role-owner',
          status: 'active',
          roles: { code: 'workspace_owner' },
          workspaces: { status: 'active' },
        }]),
        { status: 200 }
      )
    }
    if (url.includes('/rest/v1/workspace_modules')) {
      return new Response(JSON.stringify([{ enabled: true }]), { status: 200 })
    }
    if (url.includes('/rest/v1/role_permissions')) {
      return new Response(JSON.stringify([{ permission_code: 'workspace.manage' }]), { status: 200 })
    }
    if (url.includes('/storage/v1/object/workspace-documents/') && method === 'POST') {
      return new Response(JSON.stringify({ Key: 'ok' }), { status: 200 })
    }
    if (url.includes('/rest/v1/knowledge_sources') && method === 'POST') {
      return new Response(JSON.stringify({ message: 'DB insert failed' }), { status: 500 })
    }
    if (url.includes('/storage/v1/object/workspace-documents/') && method === 'DELETE') {
      return new Response(JSON.stringify({ message: 'deleted' }), { status: 200 })
    }
    return new Response(JSON.stringify([]), { status: 200 })
  }) as typeof fetch

  try {
    const res = await app.request('/api/v1/documents/upload', {
      method: 'POST',
      headers: { Authorization: 'Bearer live-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Brochure', filename: 'brochure.txt', content: 'Luxury villas brochure content.' }),
    }, {
      DEMO_MODE: 'false',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      RATE_LIMIT_DISABLED: 'true',
    })
    assert.equal(res.status, 500)
    assert.ok(calls.some((c) => c.url.includes('/storage/v1/object/workspace-documents/') && c.method === 'DELETE'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ============================================================================
// 3. Authentication: Single-Flight Refresh Mutex, Failure, Expiry & Logout
// ============================================================================
test('Auth client: concurrent 401 responses trigger exactly ONE refresh call and resume all requests', async () => {
  const storage = createMemoryStorage()
  storage.setSession('buildicy_access_token', 'expired-token')
  storage.setSession('buildicy_refresh_token', 'valid-refresh')

  let refreshCalls = 0
  let expiredTriggered = 0
  const client = createApiClient({
    storage,
    onSessionExpired: () => { expiredTriggered += 1 },
    fetch: (async (input, init) => {
      const url = String(input)
      if (url === '/api/v1/auth/refresh') {
        refreshCalls += 1
        await new Promise((r) => setTimeout(r, 25))
        return new Response(JSON.stringify({ data: { access_token: 'fresh-token', refresh_token: 'fresh-refresh' } }), { status: 200 })
      }
      const auth = (init?.headers as Record<string, string>)?.Authorization
      if (auth === 'Bearer expired-token') {
        return new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: 'Expired' } }), { status: 401 })
      }
      if (auth === 'Bearer fresh-token') {
        return new Response(JSON.stringify({ data: { ok: true, path: url } }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED' } }), { status: 401 })
    }) as typeof fetch,
  })

  const results = await Promise.all([
    client.api<{ ok: boolean; path: string }>('/leads'),
    client.api<{ ok: boolean; path: string }>('/funnels'),
    client.api<{ ok: boolean; path: string }>('/business-dna'),
  ])

  assert.equal(refreshCalls, 1)
  assert.equal(expiredTriggered, 0)
  assert.equal(results.length, 3)
  assert.ok(results.every((r) => r.ok))
  assert.equal(client.getToken(), 'fresh-token')
  assert.equal(client.getRefreshToken(), 'fresh-refresh')
})

test('Auth client: refresh failure clears session safely and triggers onSessionExpired once', async () => {
  const storage = createMemoryStorage()
  storage.setSession('buildicy_access_token', 'expired-token')
  storage.setSession('buildicy_refresh_token', 'revoked-refresh')

  let expiredTriggered = 0
  const client = createApiClient({
    storage,
    onSessionExpired: () => { expiredTriggered += 1 },
    fetch: (async (input) => {
      if (String(input) === '/api/v1/auth/refresh') {
        return new Response(JSON.stringify({ error: { code: 'SESSION_EXPIRED' } }), { status: 401 })
      }
      return new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED' } }), { status: 401 })
    }) as typeof fetch,
  })

  await Promise.allSettled([client.api('/leads'), client.api('/funnels')])
  assert.equal(expiredTriggered, 1)
  assert.deepEqual(storage.dump(), {})
})

test('Auth client: prevents infinite retry loop when retried request still returns 401', async () => {
  const storage = createMemoryStorage()
  storage.setSession('buildicy_access_token', 'expired-token')
  storage.setSession('buildicy_refresh_token', 'valid-refresh')

  let refreshCalls = 0
  let apiCalls = 0
  const client = createApiClient({
    storage,
    onSessionExpired: () => {},
    fetch: (async (input) => {
      if (String(input) === '/api/v1/auth/refresh') {
        refreshCalls += 1
        return new Response(JSON.stringify({ data: { access_token: 'still-rejected-token' } }), { status: 200 })
      }
      apiCalls += 1
      return new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: 'Still 401' } }), { status: 401 })
    }) as typeof fetch,
  })

  await assert.rejects(() => client.api('/leads'), (err: any) => err.status === 401)
  assert.equal(refreshCalls, 1)
  assert.equal(apiCalls, 2) // initial + 1 retry, no infinite loop
  assert.deepEqual(storage.dump(), {})
})

test('Auth client: deduplicates concurrent signOut calls', async () => {
  const storage = createMemoryStorage()
  storage.setSession('buildicy_access_token', 'tok-1')
  let signOutCalls = 0
  const client = createApiClient({
    storage,
    fetch: (async (input) => {
      if (String(input) === '/api/v1/auth/sign-out') {
        signOutCalls += 1
        await new Promise((r) => setTimeout(r, 15))
      }
      return new Response(JSON.stringify({ data: { signedOut: true } }), { status: 200 })
    }) as typeof fetch,
  })

  await Promise.all([client.signOut(), client.signOut(), client.signOut()])
  assert.equal(signOutCalls, 1)
  assert.deepEqual(storage.dump(), {})
})

// ============================================================================
// 4. Rate Limiting & Tenant Isolation
// ============================================================================
test('Rate limiting: enforces limit, returns 429 with Retry-After, and isolates workspaces', async () => {
  const store = new MemoryRateLimitStore()
  const testApp = new Hono()
  testApp.use(
    '/ai/*',
    createRateLimitMiddleware({
      policy: { id: 'test_ai', maxRequests: 2, windowSeconds: 60 },
      getEnv: () => ({ DEMO_MODE: 'true' }),
      scope: 'workspace_or_ip',
      store,
    })
  )
  testApp.post('/ai/run', (c) => c.json({ data: { ok: true } }))

  const r1 = await testApp.request('/ai/run', { method: 'POST', headers: { 'X-Workspace-Id': 'ws-a' } })
  const r2 = await testApp.request('/ai/run', { method: 'POST', headers: { 'X-Workspace-Id': 'ws-a' } })
  const r3 = await testApp.request('/ai/run', { method: 'POST', headers: { 'X-Workspace-Id': 'ws-a' } })
  assert.equal(r1.status, 200)
  assert.equal(r2.status, 200)
  assert.equal(r3.status, 429)
  assert.ok(Number(r3.headers.get('Retry-After')) >= 1)
  assert.equal(r3.headers.get('X-RateLimit-Remaining'), '0')

  // Workspace B must remain unaffected by Workspace A's rate limit
  const rOther = await testApp.request('/ai/run', { method: 'POST', headers: { 'X-Workspace-Id': 'ws-b' } })
  assert.equal(rOther.status, 200)
})

test('Rate limiting: live mode uses durable Supabase check_rate_limit RPC', async () => {
  defaultDemoRateLimitStore.reset()
  let rpcCalled = false
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input) => {
    if (String(input).includes('/rest/v1/rpc/check_rate_limit')) {
      rpcCalled = true
      return new Response(
        JSON.stringify({ allowed: false, limit: 15, remaining: 0, reset_at: 9999999999, retry_after_seconds: 42 }),
        { status: 200 }
      )
    }
    return new Response(JSON.stringify({}), { status: 200 })
  }) as typeof fetch

  try {
    const testApp = new Hono()
    testApp.use(
      '/auth/sign-in',
      createRateLimitMiddleware({
        policy: RATE_LIMIT_POLICIES.authSignIn,
        getEnv: () => ({
          DEMO_MODE: 'false',
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_ANON_KEY: 'anon',
          SUPABASE_SERVICE_ROLE_KEY: 'service-role',
        }),
        scope: 'ip',
      })
    )
    testApp.post('/auth/sign-in', (c) => c.json({ data: { ok: true } }))

    const res = await testApp.request('/auth/sign-in', { method: 'POST' })
    assert.equal(rpcCalled, true)
    assert.equal(res.status, 429)
    assert.equal(res.headers.get('Retry-After'), '42')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ============================================================================
// 5. Multi-Tenant & Admin Security
// ============================================================================
test('Security: blocks cross-workspace spoofing, unauthorized admin access, and body workspace override', async () => {
  const spoofRes = await app.request('/api/v1/leads', {
    headers: { ...prestigeHeaders, 'X-Workspace-Id': APEX_WS },
  }, demoEnv)
  assert.equal(spoofRes.status, 403)

  const adminRes = await app.request('/api/v1/admin/workspaces', {
    headers: apexHeaders,
  }, demoEnv)
  assert.equal(adminRes.status, 403)

  const agentSpoofRes = await app.request('/api/v1/ai-agents/lead-qualification/run', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ workspace_id: APEX_WS, input: {} }),
  }, demoEnv)
  assert.equal(agentSpoofRes.status, 403)
})
