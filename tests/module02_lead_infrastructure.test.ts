import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import app from '../worker/src/app.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173', RATE_LIMIT_DISABLED: 'true' }
const prestigeHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }
const APEX_WS = '00000000-0000-4000-8000-000000000002'

test('Migration 202612160001: idempotent, non-destructive, excludes employee assignment, defines indexes & append-only RLS', () => {
  const sql = readFileSync('supabase/migrations/202612160001_module02_lead_infrastructure.sql', 'utf8')
  assert.ok(!sql.includes('lead_assignment_history'))
  assert.ok(!sql.includes('assign_lead'))
  assert.ok(!sql.includes('assigned_user_id'))
  assert.ok(!sql.includes('assigned_at'))
  assert.ok(sql.includes('uq_leads_workspace_external_source'))
  assert.ok(sql.includes('idx_leads_workspace_created_at'))
  assert.ok(sql.includes('tenant_select_lead_activities'))
  assert.ok(sql.includes('tenant_insert_lead_activities'))
  assert.ok(!/DROP TABLE/i.test(sql))
  assert.ok(!/TRUNCATE/i.test(sql))
})

test('Scope correction: employee assignment endpoints and fields are removed', async () => {
  const createRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ name: 'No Assign Lead', email: `noassign-${Date.now()}@example.com`, service: 'Villa' }),
  }, demoEnv)
  assert.equal(createRes.status, 201)
  const leadId = ((await createRes.json()) as { data: { id: string } }).data.id

  const assignRes = await app.request(`/api/v1/leads/${leadId}/assign`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ assigned_user_id: '00000000-0000-4000-a000-000000000002' }),
  }, demoEnv)
  assert.equal(assignRes.status, 404)

  const historyRes = await app.request(`/api/v1/leads/${leadId}/assignments`, {
    headers: prestigeHeaders,
  }, demoEnv)
  assert.equal(historyRes.status, 404)

  const patchRes = await app.request(`/api/v1/leads/${leadId}`, {
    method: 'PATCH',
    headers: prestigeHeaders,
    body: JSON.stringify({ assigned_user_id: '00000000-0000-4000-a000-000000000002', company: 'Updated Co' }),
  }, demoEnv)
  assert.equal(patchRes.status, 200)
  const patched = ((await patchRes.json()) as { data: Record<string, unknown> }).data
  assert.equal(patched.company, 'Updated Co')
  assert.equal(patched.assigned_user_id, undefined)
  assert.equal(patched.assigned_at, undefined)
})

test('Lead API: create, update, pagination, filtering, search, sorting, and archive', async () => {
  const unique = crypto.randomUUID().slice(0, 8)
  const createRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      name: `Module02 Prospect ${unique}`,
      email: `m02-${unique}@example.com`,
      phone: '+91 98400 12345',
      company: 'Kovai Holdings',
      service: '3BHK Luxury Villa',
      budget: '2.5 Cr',
    }),
  }, demoEnv)
  assert.equal(createRes.status, 201)
  const created = ((await createRes.json()) as { data: { id: string; name: string } }).data

  const patchRes = await app.request(`/api/v1/leads/${created.id}`, {
    method: 'PATCH',
    headers: prestigeHeaders,
    body: JSON.stringify({
      preferred_channel: 'whatsapp',
      currency: 'INR',
      requirements: 'Corner plot preferred',
      opt_out: false,
    }),
  }, demoEnv)
  assert.equal(patchRes.status, 200)
  const patched = ((await patchRes.json()) as { data: { preferred_channel: string; requirements: string } }).data
  assert.equal(patched.preferred_channel, 'whatsapp')
  assert.equal(patched.requirements, 'Corner plot preferred')

  const listRes = await app.request(`/api/v1/leads?q=${unique}&limit=5&offset=0&sort_by=created_at&sort_dir=desc`, {
    headers: prestigeHeaders,
  }, demoEnv)
  assert.equal(listRes.status, 200)
  const listBody = (await listRes.json()) as { data: Array<{ id: string }>; meta: { total: number; limit: number } }
  assert.equal(listBody.data.length, 1)
  assert.equal(listBody.data[0].id, created.id)

  const archRes = await app.request(`/api/v1/leads/${created.id}/archive`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ reason: 'Duplicate test lead cleanup' }),
  }, demoEnv)
  assert.equal(archRes.status, 200)

  const activeOnlyRes = await app.request(`/api/v1/leads?q=${unique}`, { headers: prestigeHeaders }, demoEnv)
  assert.equal(((await activeOnlyRes.json()) as { data: unknown[] }).data.length, 0)

  const withArchivedRes = await app.request(`/api/v1/leads?q=${unique}&include_archived=true`, { headers: prestigeHeaders }, demoEnv)
  assert.equal(((await withArchivedRes.json()) as { data: unknown[] }).data.length, 1)
})

test('Lead Lifecycle: validates transitions, blocks invalid jumps, and records audit history', async () => {
  const createRes = await app.request('/api/v1/leads', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ name: 'Lifecycle Test', email: `lc-${Date.now()}@example.com`, service: 'Villa' }),
  }, demoEnv)
  const leadId = ((await createRes.json()) as { data: { id: string } }).data.id

  const badJump = await app.request(`/api/v1/leads/${leadId}/lifecycle`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ lifecycle_state: 'converted' }),
  }, demoEnv)
  assert.equal(badJump.status, 409)

  const step1 = await app.request(`/api/v1/leads/${leadId}/lifecycle`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ lifecycle_state: 'contacted', reason: 'Initial WhatsApp outreach' }),
  }, demoEnv)
  assert.equal(step1.status, 200)
  assert.equal(((await step1.json()) as { data: { stage: string } }).data.stage, 'CONTACTED')

  const overrideNoReason = await app.request(`/api/v1/leads/${leadId}/lifecycle`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ stage: 'WON', override: true, reason: 'ok' }),
  }, demoEnv)
  assert.equal(overrideNoReason.status, 422)

  const overrideOk = await app.request(`/api/v1/leads/${leadId}/lifecycle`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ stage: 'WON', override: true, reason: 'Signed direct contract at office' }),
  }, demoEnv)
  assert.equal(overrideOk.status, 200)

  const actRes = await app.request(`/api/v1/leads/${leadId}/activities`, { headers: prestigeHeaders }, demoEnv)
  assert.equal(actRes.status, 200)
  const activities = ((await actRes.json()) as { data: Array<{ action: string }> }).data
  assert.ok(activities.some((a) => a.action === 'LIFECYCLE_OVERRIDDEN'))
})

test('Deduplication & Security: handles external_source_id, duplicate resolution, and blocks cross-workspace access', async () => {
  const extId = `meta-lead-${Date.now()}`
  const d1 = await app.request('/api/v1/leads/deduplicate', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      name: 'Dedup Buyer',
      email: `dedup-${extId}@example.com`,
      source: 'meta_ads',
      external_source_id: extId,
    }),
  }, demoEnv)
  assert.equal(d1.status, 201)
  const lead1Id = ((await d1.json()) as { data: { canonical_lead_id: string } }).data.canonical_lead_id

  const d2 = await app.request('/api/v1/leads/deduplicate', {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({
      name: 'Dedup Buyer',
      email: `dedup-${extId}@example.com`,
      source: 'meta_ads',
      external_source_id: extId,
    }),
  }, demoEnv)
  assert.equal(d2.status, 200)
  const d2Body = (await d2.json()) as { data: { is_duplicate: boolean; canonical_lead_id: string } }
  assert.equal(d2Body.data.is_duplicate, true)
  assert.equal(d2Body.data.canonical_lead_id, lead1Id)

  // Apex workspace cannot read or spoof Prestige lead
  const crossActivities = await app.request(`/api/v1/leads/${lead1Id}/activities`, { headers: apexHeaders }, demoEnv)
  assert.equal(crossActivities.status, 404)

  const spoofRes = await app.request(`/api/v1/leads/${lead1Id}/activities`, {
    headers: { ...prestigeHeaders, 'X-Workspace-Id': APEX_WS },
  }, demoEnv)
  assert.equal(spoofRes.status, 403)

  const resolveRes = await app.request(`/api/v1/leads/${lead1Id}/resolve-duplicate`, {
    method: 'POST',
    headers: prestigeHeaders,
    body: JSON.stringify({ action: 'dismiss', reason: 'Verified unique enquiry' }),
  }, demoEnv)
  assert.equal(resolveRes.status, 200)
})

test('Live-mode mocked dedup: concurrent 23505 recovery & AI agent registry remains intact', async () => {
  const aiRegRes = await app.request('/api/v1/ai-agents/registry', { headers: prestigeHeaders }, demoEnv)
  assert.equal(aiRegRes.status, 200)
  const aiAgents = ((await aiRegRes.json()) as { data: unknown[] }).data
  assert.ok(aiAgents.length >= 8)

  let dedupPostAttempts = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: '00000000-0000-4000-a000-000000000002' }), { status: 200 })
    }
    if (url.includes('/rest/v1/workspace_memberships')) {
      return new Response(JSON.stringify([{
        workspace_id: '00000000-0000-4000-8000-000000000001',
        role_id: 'role-owner',
        status: 'active',
        roles: { code: 'workspace_owner' },
        workspaces: { status: 'active' },
      }]), { status: 200 })
    }
    if (url.includes('/rest/v1/workspace_modules')) {
      return new Response(JSON.stringify([{ enabled: true }]), { status: 200 })
    }
    if (url.includes('/rest/v1/role_permissions')) {
      return new Response(JSON.stringify([{ permission_code: 'leads.manage' }, { permission_code: 'leads.read' }]), { status: 200 })
    }
    if (url.includes('/rest/v1/leads') && (init?.method ?? 'GET') === 'GET') {
      if (dedupPostAttempts > 0) {
        return new Response(JSON.stringify([{ id: 'lead-raced-1', workspace_id: '00000000-0000-4000-8000-000000000001', name: 'Raced', status: 'new', created_at: new Date().toISOString() }]), { status: 200 })
      }
      return new Response(JSON.stringify([]), { status: 200 })
    }
    if (url.includes('/rest/v1/leads') && init?.method === 'POST') {
      dedupPostAttempts += 1
      return new Response(JSON.stringify({ code: '23505', message: 'duplicate key value violates unique constraint' }), { status: 409 })
    }
    return new Response(JSON.stringify([]), { status: 200 })
  }) as typeof fetch

  const liveEnv = {
    DEMO_MODE: 'false',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    RATE_LIMIT_DISABLED: 'true',
  }

  try {
    const dedupRes = await app.request('/api/v1/leads/deduplicate', {
      method: 'POST',
      headers: { Authorization: 'Bearer live-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'raced@example.com', source: 'meta_ads', external_source_id: 'ext-race-1' }),
    }, liveEnv)
    assert.equal(dedupRes.status, 200)
    const dedupBody = (await dedupRes.json()) as { data: { action: string; canonical_lead_id: string } }
    assert.equal(dedupBody.data.action, 'MERGED')
    assert.equal(dedupBody.data.canonical_lead_id, 'lead-raced-1')
  } finally {
    globalThis.fetch = originalFetch
  }
})
