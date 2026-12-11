import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../worker/src/app.ts'

const demoEnv = { DEMO_MODE: 'true' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }

test('Admin Workspace Lifecycle: create production workspace, create owner login, sign in isolated, and delete', async () => {
  const slug = `prod-test-${Date.now()}`
  const createRes = await app.request('/api/v1/admin/workspaces', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name: 'Prod Test Clinic', slug, is_demo: false, package_code: 'scale' }),
  }, demoEnv)
  assert.equal(createRes.status, 201)
  const createdWs = (await createRes.json() as { data: { id: string; is_demo: boolean; package_code: string } }).data
  assert.equal(createdWs.is_demo, false)
  assert.equal(createdWs.package_code, 'scale')

  // Provision client owner login
  const ownerEmail = `owner-${Date.now()}@prodtestclinic.com`
  const ownerPassword = 'TestPassword123!'
  const ownerRes = await app.request(`/api/v1/admin/workspaces/${createdWs.id}/create-owner`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name: 'Clinic Owner', email: ownerEmail, password: ownerPassword }),
  }, demoEnv)
  assert.equal(ownerRes.status, 201)

  // Sign in as the newly provisioned client
  const signInRes = await app.request('/api/v1/auth/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
  }, demoEnv)
  assert.equal(signInRes.status, 200)
  const signInData = (await signInRes.json() as { data: { access_token: string; workspace_id: string } }).data
  assert.equal(signInData.workspace_id, createdWs.id)

  // New workspace is completely isolated from Prestige Luxury Realty demo leads
  const leadsRes = await app.request('/api/v1/leads', {
    headers: { Authorization: `Bearer ${signInData.access_token}` },
  }, demoEnv)
  assert.equal(leadsRes.status, 200)
  const leads = (await leadsRes.json() as { data: unknown[] }).data
  assert.equal(leads.length, 0)

  // Delete the temporary test workspace
  const delRes = await app.request(`/api/v1/admin/workspaces/${createdWs.id}`, {
    method: 'DELETE',
    headers: adminHeaders,
  }, demoEnv)
  assert.equal(delRes.status, 200)
  assert.equal((await delRes.json() as { data: { deleted: boolean } }).data.deleted, true)

  // Existing demo workspace remains intact
  const listRes = await app.request('/api/v1/admin/workspaces', { headers: adminHeaders }, demoEnv)
  const allWs = (await listRes.json() as { data: Array<{ slug: string }> }).data
  assert.ok(allWs.some(w => w.slug === 'prestige-realty'))
  assert.equal(allWs.some(w => w.slug === slug), false)
})
