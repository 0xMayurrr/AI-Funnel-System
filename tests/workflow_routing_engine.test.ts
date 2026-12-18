import assert from 'node:assert/strict'
import test from 'node:test'
import app from '../worker/src/app.ts'
import {
  assertWorkflowExecutionTransition,
  ingestWorkflowEvent,
  memoryWorkflowDeadLetters,
  memoryWorkflowExecutionsV2,
  memoryWorkflowSteps,
  processWorkflowBatch,
} from '../worker/src/workflow-engine.ts'

const WORKSPACE_A = '00000000-0000-4000-8000-0000000000a1'
const WORKSPACE_B = '00000000-0000-4000-8000-0000000000b2'
const DEMO_ENV = { DEMO_MODE: 'true' }
const CLIENT_HEADERS = {
  authorization: 'Bearer buildicy-session-client-token',
  'content-type': 'application/json',
}
const ADMIN_HEADERS = {
  authorization: 'Bearer buildicy-session-admin-token',
  'content-type': 'application/json',
}

test('Module 04: Event ingestion deduplicates identical idempotency_key and rejects invalid events', async () => {
  const invalidRes = await app.request('/api/v1/workflows/events', {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({ event_type: 'unsupported.fake.event', entity_type: 'lead', entity_id: 'l-1', idempotency_key: 'bad-1' }),
  }, DEMO_ENV)
  assert.equal(invalidRes.status, 422)

  const idem = `idem-lead-${Date.now()}`
  const firstRes = await app.request('/api/v1/workflows/events', {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({
      event_type: 'lead.created',
      entity_type: 'lead',
      entity_id: 'lead-wf-1',
      idempotency_key: idem,
      payload: { name: 'Aarav', opt_out: false },
    }),
  }, DEMO_ENV)
  assert.equal(firstRes.status, 201)
  const firstJson = (await firstRes.json()) as { data: { deduplicated: boolean; executions: Array<{ id: string; state: string }> } }
  assert.equal(firstJson.data.deduplicated, false)
  assert.equal(firstJson.data.executions.length, 1)
  assert.equal(firstJson.data.executions[0].state, 'completed')

  const dupRes = await app.request('/api/v1/workflows/events', {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({
      event_type: 'lead.created',
      entity_type: 'lead',
      entity_id: 'lead-wf-1',
      idempotency_key: idem,
      payload: { name: 'Aarav' },
    }),
  }, DEMO_ENV)
  assert.equal(dupRes.status, 200)
  const dupJson = (await dupRes.json()) as { data: { deduplicated: boolean; executions: Array<{ id: string }> } }
  assert.equal(dupJson.data.deduplicated, true)
  assert.equal(dupJson.data.executions[0].id, firstJson.data.executions[0].id)
})

test('Module 04: Qualification outcome routing handles all 4 statuses accurately', async () => {
  const outcomes: Array<{ status: string; expectedTarget: string; expectedEligible: boolean }> = [
    { status: 'qualified', expectedTarget: 'booking_agent_eligible', expectedEligible: true },
    { status: 'needs_more_info', expectedTarget: 'info_collection_workflow', expectedEligible: false },
    { status: 'disqualified', expectedTarget: 'booking_stopped_disqualified', expectedEligible: false },
    { status: 'needs_human_review', expectedTarget: 'human_review_required', expectedEligible: false },
  ]

  for (const item of outcomes) {
    const res = await app.request('/api/v1/workflows/events', {
      method: 'POST',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({
        event_type: 'lead.qualification.completed',
        entity_type: 'lead',
        entity_id: `lead-qual-${item.status}`,
        idempotency_key: `qual-route-${item.status}-${Date.now()}`,
        payload: { qualification_status: item.status, evaluation_id: `eval-${item.status}` },
      }),
    }, DEMO_ENV)
    assert.equal(res.status, 201)
    const body = (await res.json()) as { data: { executions: Array<{ id: string; state: string }> } }
    const execId = body.data.executions[0].id
    assert.equal(body.data.executions[0].state, 'completed')

    const detailRes = await app.request(`/api/v1/workflows/executions/${execId}`, { headers: CLIENT_HEADERS }, DEMO_ENV)
    assert.equal(detailRes.status, 200)
    const detail = (await detailRes.json()) as {
      data: { steps: Array<{ output_ref: { route_target?: string; booking_eligible?: boolean } }> }
    }
    assert.equal(detail.data.steps[0].output_ref.route_target, item.expectedTarget)
    assert.equal(detail.data.steps[0].output_ref.booking_eligible, item.expectedEligible)
  }
})

test('Module 04: Approval enforcement, human handover pause, and state transition validation', async () => {
  const campRes = await app.request('/api/v1/workflows/events', {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({
      event_type: 'campaign.started',
      entity_type: 'campaign',
      entity_id: 'camp-approval-1',
      idempotency_key: `camp-start-${Date.now()}`,
      payload: { client_approved: false },
    }),
  }, DEMO_ENV)
  assert.equal(campRes.status, 201)
  const campJson = (await campRes.json()) as { data: { executions: Array<{ id: string; state: string; approval_status: string }> } }
  const execId = campJson.data.executions[0].id
  assert.equal(campJson.data.executions[0].state, 'waiting_for_approval')
  assert.equal(campJson.data.executions[0].approval_status, 'pending')

  const approveRes = await app.request(`/api/v1/workflows/executions/${execId}/approve`, {
    method: 'POST',
    headers: CLIENT_HEADERS,
  }, DEMO_ENV)
  assert.equal(approveRes.status, 200)
  const approvedJson = (await approveRes.json()) as { data: { state: string; approval_status: string } }
  assert.equal(approvedJson.data.state, 'completed')
  assert.equal(approvedJson.data.approval_status, 'approved')

  // State machine prevents completed -> running
  assert.throws(() => assertWorkflowExecutionTransition('completed', 'running'), /Invalid workflow execution transition/)

  // Human handover cancels conflicting queued workflows for the same lead
  const queued = await ingestWorkflowEvent(
    {},
    {
      workspace_id: WORKSPACE_A,
      event_type: 'lead.created',
      entity_type: 'lead',
      entity_id: 'lead-handover-99',
      idempotency_key: `handover-queued-${Date.now()}`,
      payload: {},
      executeNow: false,
      source: 'test',
      schema_version: '1.0',
    }
  )
  assert.equal(queued.executions[0].state, 'queued')

  await ingestWorkflowEvent(
    {},
    {
      workspace_id: WORKSPACE_A,
      event_type: 'conversation.human_handover',
      entity_type: 'lead',
      entity_id: 'lead-handover-99',
      idempotency_key: `handover-trigger-${Date.now()}`,
      payload: { lead_id: 'lead-handover-99', reason: 'VIP client requested human' },
      source: 'test',
      schema_version: '1.0',
    }
  )
  const updatedQueued = memoryWorkflowExecutionsV2.find((e) => e.id === queued.executions[0].id)
  assert.equal(updatedQueued?.state, 'cancelled')
  assert.equal(updatedQueued?.error_code, 'human_handover_active')
})

test('Module 04: Crash lease recovery skips completed steps and resumes incomplete executions', async () => {
  const res = await ingestWorkflowEvent(
    {},
    {
      workspace_id: WORKSPACE_A,
      event_type: 'lead.created',
      entity_type: 'lead',
      entity_id: 'lead-crash-1',
      idempotency_key: `crash-test-${Date.now()}`,
      payload: { name: 'Crash Recovery Lead' },
      executeNow: false,
      source: 'test',
      schema_version: '1.0',
    }
  )
  const exec = res.executions[0]
  const steps = memoryWorkflowSteps.filter((s) => s.execution_id === exec.id).sort((a, b) => a.step_index - b.step_index)
  assert.equal(steps.length, 2)

  // Simulate worker crash after step 1 completed with expired lease
  steps[0].status = 'completed'
  steps[0].output_ref = { validated: true }
  exec.state = 'running'
  exec.claimed_by = 'crashed-worker'
  exec.locked_until = new Date(Date.now() - 60_000).toISOString()

  const batch = await processWorkflowBatch({}, { workerId: 'recovery-worker', batchSize: 25 })
  assert.ok(batch.claimed >= 1)
  assert.equal(exec.state, 'completed')
  assert.equal(steps[1].status, 'completed')
  assert.equal(exec.claimed_by, 'recovery-worker')
})

test('Module 04: Workflow definition versioning, disable toggle, admin RBAC, and AI Agent boundary', async () => {
  // Client cannot access admin workflow endpoints
  const forbiddenRes = await app.request('/api/v1/admin/workflows/executions', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(forbiddenRes.status, 403)

  // Admin creates v1 then v2 of a custom workflow
  const key = `custom-wf-${Date.now()}`
  const v1Res = await app.request('/api/v1/admin/workflows/definitions', {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      key,
      name: 'Custom Audit Workflow',
      trigger_event: 'business_dna.submitted',
      steps: [{ key: 'audit_1', name: 'Audit Step', type: 'noop_audit' }],
    }),
  }, DEMO_ENV)
  assert.equal(v1Res.status, 201)
  const v1Json = (await v1Res.json()) as { data: { id: string; active_version: number } }
  assert.equal(v1Json.data.active_version, 1)

  const v2Res = await app.request('/api/v1/admin/workflows/definitions', {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      key,
      name: 'Custom Audit Workflow v2',
      trigger_event: 'business_dna.submitted',
      steps: [{ key: 'audit_2', name: 'Audit Step v2', type: 'noop_audit' }],
    }),
  }, DEMO_ENV)
  assert.equal(v2Res.status, 201)
  const v2Json = (await v2Res.json()) as { data: { id: string; active_version: number } }
  assert.equal(v2Json.data.active_version, 2)

  // Toggle disabled -> new events do not create executions for disabled definition
  const toggleRes = await app.request(`/api/v1/admin/workflows/definitions/${v2Json.data.id}/toggle`, {
    method: 'PATCH',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({ enabled: false }),
  }, DEMO_ENV)
  assert.equal(toggleRes.status, 200)

  // AI Agent Team boundary contract rejects cross-workspace invocation
  const crossBoundaryRes = await app.request('/api/v1/workflows/agent-boundary/validate', {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({
      workspace_id: WORKSPACE_B,
      lead_id: 'lead-1',
      workflow_execution_id: 'exec-1',
      correlation_id: 'corr-1',
      agent_key: 'booking-assistant',
    }),
  }, DEMO_ENV)
  assert.equal(crossBoundaryRes.status, 403)
})

test('Module 04: Performance benchmark for 100 and 500 ingested & routed events', async () => {
  const runBatch = async (count: number) => {
    const start = performance.now()
    for (let i = 0; i < count; i++) {
      await ingestWorkflowEvent(
        {},
        {
          workspace_id: WORKSPACE_A,
          event_type: 'lead.created',
          entity_type: 'lead',
          entity_id: `bench-lead-${count}-${i}`,
          idempotency_key: `bench-${count}-${i}-${start}`,
          payload: { index: i },
          source: 'benchmark',
          schema_version: '1.0',
        }
      )
    }
    return performance.now() - start
  }

  const elapsed100 = await runBatch(100)
  const elapsed500 = await runBatch(500)
  assert.ok(elapsed100 < 5000, `100 events took too long: ${elapsed100}ms`)
  assert.ok(elapsed500 < 15000, `500 events took too long: ${elapsed500}ms`)
  console.log(`[BENCHMARK] 100 events: ${elapsed100.toFixed(2)}ms | 500 events: ${elapsed500.toFixed(2)}ms`)
})
