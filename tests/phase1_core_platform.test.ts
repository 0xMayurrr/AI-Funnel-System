import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import app from '../worker/src/app.ts'

const demoEnv = { DEMO_MODE: 'true', APP_ORIGIN: 'http://localhost:5173' }
const adminHeaders = { Authorization: 'Bearer buildicy-session-admin-token', 'Content-Type': 'application/json' }
const clientHeaders = { Authorization: 'Bearer buildicy-session-client-token', 'Content-Type': 'application/json' }
const apexHeaders = { Authorization: 'Bearer buildicy-session-apex-token', 'Content-Type': 'application/json' }

test('Phase 1 Auth & RBAC: password verification, refresh tokens, sign-out, and suspension enforcement', async () => {
  // Wrong password rejected
  const badLogin = await app.request('/api/v1/auth/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'client@prestigerealty.com', password: 'WrongPassword!' }),
  }, demoEnv)
  assert.equal(badLogin.status, 401)

  // Valid login succeeds
  const goodLogin = await app.request('/api/v1/auth/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'client@prestigerealty.com', password: 'Password123!' }),
  }, demoEnv)
  assert.equal(goodLogin.status, 200)
  const loginData = (await goodLogin.json() as { data: { access_token: string; refresh_token: string; role: string } }).data
  assert.equal(loginData.role, 'workspace_owner')

  // Refresh token works
  const refreshRes = await app.request('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: loginData.refresh_token }),
  }, demoEnv)
  assert.equal(refreshRes.status, 200)

  // Sign-out works
  const signOutRes = await app.request('/api/v1/auth/sign-out', {
    method: 'POST',
    headers: { Authorization: `Bearer ${loginData.access_token}` },
  }, demoEnv)
  assert.equal(signOutRes.status, 200)

  // Client cannot access admin workspace edit
  const forbiddenEdit = await app.request('/api/v1/admin/workspaces/00000000-0000-4000-8000-000000000001', {
    method: 'PATCH',
    headers: clientHeaders,
    body: JSON.stringify({ name: 'Hacked' }),
  }, demoEnv)
  assert.equal(forbiddenEdit.status, 403)
})

test('Phase 1 Admin Portal: workspace edit, suspension isolation, and dynamic owner refresh', async () => {
  const slug = `phase1-ws-${Date.now()}`
  const createRes = await app.request('/api/v1/admin/workspaces', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name: 'Phase 1 Clinic', slug, is_demo: false, package_code: 'starter' }),
  }, demoEnv)
  assert.equal(createRes.status, 201)
  const ws = (await createRes.json() as { data: { id: string; name: string; slug: string } }).data

  // Edit workspace name and slug
  const updatedSlug = `${slug}-edited`
  const editRes = await app.request(`/api/v1/admin/workspaces/${ws.id}`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ name: 'Phase 1 Clinic Updated', slug: updatedSlug }),
  }, demoEnv)
  assert.equal(editRes.status, 200)
  const edited = (await editRes.json() as { data: { name: string; slug: string } }).data
  assert.equal(edited.name, 'Phase 1 Clinic Updated')
  assert.equal(edited.slug, updatedSlug)

  // Provision owner and sign in + refresh
  const ownerEmail = `owner-${Date.now()}@phase1clinic.com`
  const ownerRes = await app.request(`/api/v1/admin/workspaces/${ws.id}/create-owner`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ name: 'Clinic Owner', email: ownerEmail, password: 'SecurePassword123!' }),
  }, demoEnv)
  assert.equal(ownerRes.status, 201)

  const signInRes = await app.request('/api/v1/auth/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ownerEmail, password: 'SecurePassword123!' }),
  }, demoEnv)
  assert.equal(signInRes.status, 200)
  const session = (await signInRes.json() as { data: { access_token: string; refresh_token: string } }).data

  const dynRefresh = await app.request('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  }, demoEnv)
  assert.equal(dynRefresh.status, 200)

  // Suspend workspace -> owner blocked with 403 WORKSPACE_SUSPENDED
  const suspendRes = await app.request(`/api/v1/admin/workspaces/${ws.id}/status`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'suspended' }),
  }, demoEnv)
  assert.equal(suspendRes.status, 200)

  const blockedCall = await app.request('/api/v1/leads', {
    headers: { Authorization: `Bearer ${session.access_token}` },
  }, demoEnv)
  assert.equal(blockedCall.status, 403)

  // Reactivate -> owner access restored
  const reactivateRes = await app.request(`/api/v1/admin/workspaces/${ws.id}/status`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'active' }),
  }, demoEnv)
  assert.equal(reactivateRes.status, 200)

  const restoredCall = await app.request('/api/v1/leads', {
    headers: { Authorization: `Bearer ${session.access_token}` },
  }, demoEnv)
  assert.equal(restoredCall.status, 200)

  // Cleanup
  const delRes = await app.request(`/api/v1/admin/workspaces/${ws.id}`, {
    method: 'DELETE',
    headers: adminHeaders,
  }, demoEnv)
  assert.equal(delRes.status, 200)
})

test('Phase 1 Storage & Business DNA: multipart upload, download, cross-workspace isolation, and delete', async () => {
  // Unsupported file type rejected (422)
  const badFd = new FormData()
  badFd.append('file', new Blob(['#!/bin/sh'], { type: 'application/x-sh' }), 'payload.sh')
  badFd.append('title', 'Bad Script')
  const badTypeRes = await app.request('/api/v1/documents/upload', {
    method: 'POST',
    headers: { Authorization: 'Bearer buildicy-session-client-token' },
    body: badFd,
  }, demoEnv)
  assert.equal(badTypeRes.status, 422)

  const fd = new FormData()
  const fileContent = 'Prestige Realty 2026 Price List: Waterfront Villas from $3.5M.'
  fd.append('file', new Blob([fileContent], { type: 'text/plain' }), 'price-list-2026.txt')
  fd.append('title', '2026 Price List')
  fd.append('category', 'price_list')

  const uploadRes = await app.request('/api/v1/documents/upload', {
    method: 'POST',
    headers: { Authorization: 'Bearer buildicy-session-client-token' },
    body: fd,
  }, demoEnv)
  assert.equal(uploadRes.status, 201)
  const doc = (await uploadRes.json() as { data: { id: string; storage_path: string; download_url: string } }).data
  assert.ok(doc.id)
  assert.ok(doc.storage_path.includes('00000000-0000-4000-8000-000000000001'))

  // Client can list and download their document
  const listRes = await app.request('/api/v1/documents', { headers: clientHeaders }, demoEnv)
  assert.equal(listRes.status, 200)
  const docs = (await listRes.json() as { data: Array<{ id: string }> }).data
  assert.ok(docs.some(d => d.id === doc.id))

  const downloadRes = await app.request(`/api/v1/documents/${doc.id}/download`, { headers: clientHeaders }, demoEnv)
  assert.equal(downloadRes.status, 200)
  assert.equal(await downloadRes.text(), fileContent)

  // Cross-workspace isolation: Apex Advisory cannot download or delete Prestige's document
  const crossDownload = await app.request(`/api/v1/documents/${doc.id}/download`, { headers: apexHeaders }, demoEnv)
  assert.equal(crossDownload.status, 404)

  const crossDelete = await app.request(`/api/v1/documents/${doc.id}`, { method: 'DELETE', headers: apexHeaders }, demoEnv)
  assert.equal(crossDelete.status, 404)

  // Client deletes document -> download returns 404
  const delRes = await app.request(`/api/v1/documents/${doc.id}`, { method: 'DELETE', headers: clientHeaders }, demoEnv)
  assert.equal(delRes.status, 200)

  const afterDel = await app.request(`/api/v1/documents/${doc.id}/download`, { headers: clientHeaders }, demoEnv)
  assert.equal(afterDel.status, 404)
})

test('Phase 1 Admin-Client Communication: change requests, DNA approval, handover, and notifications', async () => {
  // 1. Client submits change request
  const crRes = await app.request('/api/v1/change-requests', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      category: 'landing_page',
      title: 'Update Waterfront Hero Copy',
      description: 'Add Q4 private viewing availability to hero banner.',
      priority: 'high',
    }),
  }, demoEnv)
  assert.equal(crRes.status, 201)
  const cr = (await crRes.json() as { data: { id: string } }).data

  // 2. Admin completes change request with notes -> client receives notification
  const adminCrRes = await app.request(`/api/v1/admin/change-requests/${cr.id}`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'completed', admin_notes: 'Hero banner updated and published.' }),
  }, demoEnv)
  assert.equal(adminCrRes.status, 200)

  // 3. Admin approves Business DNA -> client receives notification
  const dnaApprove = await app.request('/api/v1/admin/business-dna/00000000-0000-4000-8000-000000000001/approve', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ notes: 'Business DNA verified for production.' }),
  }, demoEnv)
  assert.equal(dnaApprove.status, 200)

  // 4. Handover + task update -> client receives notifications
  const handoverRes = await app.request('/api/v1/leads/lead-re-1/conversation/handover', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({ reason: 'VIP requested direct broker call' }),
  }, demoEnv)
  assert.equal(handoverRes.status, 200)
  const task = (await handoverRes.json() as { data: { task: { id: string } } }).data.task

  const taskPatch = await app.request(`/api/v1/tasks/${task.id}`, {
    method: 'PATCH',
    headers: clientHeaders,
    body: JSON.stringify({ status: 'completed', outcome: 'contacted', outcome_notes: 'Broker spoke with lead.' }),
  }, demoEnv)
  assert.equal(taskPatch.status, 200)

  // Verify client notifications reflect all 4 events
  const notifsRes = await app.request('/api/v1/notifications', { headers: clientHeaders }, demoEnv)
  assert.equal(notifsRes.status, 200)
  const notifs = (await notifsRes.json() as { data: Array<{ type: string; title: string }> }).data
  assert.ok(notifs.some(n => (n.type === 'change_request' || n.type === 'change_request_updated') && n.title.includes('Update Waterfront Hero Copy')))
  assert.ok(notifs.some(n => n.type === 'business_dna_approved'))
  assert.ok(notifs.some(n => n.type === 'handover'))
  assert.ok(notifs.some(n => n.type === 'task_updated'))

  // Verify admin notifications list & mark-as-read
  const adminNotifsRes = await app.request('/api/v1/admin/notifications', { headers: adminHeaders }, demoEnv)
  assert.equal(adminNotifsRes.status, 200)
  const adminNotifs = (await adminNotifsRes.json() as { data: Array<{ id: string; type: string; read: boolean }> }).data
  const crNotif = adminNotifs.find(n => n.type === 'change_request_submitted')
  assert.ok(crNotif)
  const markRead = await app.request(`/api/v1/admin/notifications/${crNotif.id}/read`, { method: 'POST', headers: adminHeaders }, demoEnv)
  assert.equal(markRead.status, 200)
})

test('Phase 1 Migration: 20261215_storage_and_core_fixes.sql defines bucket, RLS, and admin RPCs', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261215_storage_and_core_fixes.sql'), 'utf8')
  assert.ok(sql.includes("'workspace-documents'"))
  assert.ok(sql.includes('workspace_docs_select'))
  assert.ok(sql.includes('workspace_docs_insert'))
  assert.ok(sql.includes('workspace_docs_delete'))
  assert.ok(sql.includes('admin_update_workspace'))
  assert.ok(sql.includes('admin_set_workspace_package'))
  assert.ok(sql.includes('tenant_insert_notifications'))
})
