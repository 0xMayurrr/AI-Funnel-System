import { z } from 'zod'
import { computeRetryBackoffMinutes } from '../../packages/automations/src/retry/backoff.ts'
import { evaluateAutomationPolicy } from '../../packages/automations/src/policies/safeguards.ts'
import { logEvent } from './logger.ts'
import { persistWorkspaceNotification, type WorkspaceNotificationRecord } from './notification-service.ts'
import { cancelEntityScheduledActions } from './scheduler.ts'
import { resolveApprovedBusinessDnaSnapshot } from './dna-snapshot.ts'
import { configured, supabaseServiceRequest, SupabaseHttpError, type PrivilegedEnv } from './supabase.ts'

export const WORKFLOW_EVENT_TYPES = [
  'lead.created',
  'lead.updated',
  'lead.duplicate_detected',
  'lead.qualification.completed',
  'lead.qualification.failed',
  'conversation.created',
  'conversation.message_received',
  'conversation.message_sent',
  'conversation.human_handover',
  'appointment.created',
  'appointment.confirmed',
  'appointment.rescheduled',
  'appointment.cancelled',
  'appointment.visited',
  'appointment.no_show',
  'business_dna.submitted',
  'business_dna.approved',
  'business_dna.rejected',
  'campaign.created',
  'campaign.approved',
  'campaign.started',
  'campaign.paused',
  'campaign.completed',
] as const

export type WorkflowEventType = (typeof WORKFLOW_EVENT_TYPES)[number]

export const WORKFLOW_EXECUTION_STATES = [
  'pending',
  'queued',
  'running',
  'completed',
  'succeeded',
  'retrying',
  'retry',
  'failed',
  'waiting_for_approval',
  'cancelled',
  'timed_out',
  'partially_completed',
] as const

export type WorkflowExecutionState = (typeof WORKFLOW_EXECUTION_STATES)[number]

export const WORKFLOW_STEP_STATES = [
  'pending',
  'running',
  'completed',
  'retrying',
  'failed',
  'skipped',
  'waiting_for_approval',
  'cancelled',
  'timed_out',
] as const

export type WorkflowStepState = (typeof WORKFLOW_STEP_STATES)[number]

const ALLOWED_EXECUTION_TRANSITIONS: Record<WorkflowExecutionState, readonly WorkflowExecutionState[]> = {
  pending: ['queued', 'running', 'waiting_for_approval', 'cancelled', 'failed'],
  queued: ['running', 'waiting_for_approval', 'cancelled', 'failed'],
  running: ['completed', 'succeeded', 'retrying', 'retry', 'failed', 'waiting_for_approval', 'cancelled', 'timed_out', 'partially_completed'],
  retrying: ['running', 'queued', 'cancelled', 'failed', 'timed_out'],
  retry: ['running', 'queued', 'cancelled', 'failed', 'timed_out'],
  waiting_for_approval: ['queued', 'running', 'cancelled', 'failed'],
  partially_completed: ['retrying', 'queued', 'running', 'completed', 'cancelled', 'failed'],
  failed: ['queued', 'retrying'],
  timed_out: ['queued', 'retrying'],
  completed: [],
  succeeded: [],
  cancelled: [],
}

export function assertWorkflowExecutionTransition(from: WorkflowExecutionState, to: WorkflowExecutionState) {
  if (from === to) return
  const allowed = ALLOWED_EXECUTION_TRANSITIONS[from] ?? []
  if (!allowed.includes(to)) {
    throw Object.assign(new Error(`Invalid workflow execution transition: ${from} -> ${to}`), { status: 409, code: 'INVALID_WORKFLOW_TRANSITION' })
  }
}

export const workflowEventIngestSchema = z.object({
  event_type: z.enum(WORKFLOW_EVENT_TYPES),
  workspace_id: z.string().uuid().optional(),
  entity_type: z.string().trim().min(1).max(80),
  entity_id: z.string().trim().min(1).max(160),
  payload: z.record(z.string(), z.unknown()).default({}),
  source: z.string().trim().min(1).max(80).default('platform'),
  correlation_id: z.string().trim().min(1).max(160).optional(),
  idempotency_key: z.string().trim().min(1).max(200),
  schema_version: z.string().trim().min(1).max(20).default('1.0'),
  occurred_at: z.string().datetime().optional(),
})

export type WorkflowEventIngestInput = z.infer<typeof workflowEventIngestSchema>

export const workflowStepDefinitionSchema = z.object({
  key: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(140),
  type: z.enum([
    'validate_context',
    'check_safety_policy',
    'route_qualification_outcome',
    'sync_appointment_reminders',
    'cancel_conflicting_workflows',
    'record_notification',
    'invoke_agent_boundary',
    'noop_audit',
  ]),
  config: z.record(z.string(), z.unknown()).default({}),
  max_attempts: z.number().int().min(1).max(10).default(3),
  timeout_ms: z.number().int().min(500).max(60000).default(15000),
})

export const workflowDefinitionCreateSchema = z.object({
  key: z.string().trim().min(2).max(100),
  name: z.string().trim().min(2).max(140),
  description: z.string().trim().max(500).default(''),
  trigger_event: z.enum(WORKFLOW_EVENT_TYPES),
  enabled: z.boolean().default(true),
  requires_approval: z.boolean().default(false),
  steps: z.array(workflowStepDefinitionSchema).min(1).max(20),
  retry_policy: z.object({
    max_attempts: z.number().int().min(1).max(10).default(3),
    base_delay_minutes: z.number().min(1).max(60).default(2),
    max_delay_minutes: z.number().min(1).max(240).default(60),
  }).default({ max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 }),
  timeout_policy: z.object({
    step_timeout_ms: z.number().int().min(500).max(60000).default(15000),
    execution_timeout_ms: z.number().int().min(1000).max(300000).default(60000),
  }).default({ step_timeout_ms: 15000, execution_timeout_ms: 60000 }),
})

// Typed AI Agent Team Integration Boundary Contract (no AI prompts/inventory/reasoning)
export const agentIntegrationRequestSchema = z.object({
  workspace_id: z.string().uuid(),
  lead_id: z.string().min(1).max(160),
  conversation_id: z.string().min(1).max(160).optional(),
  approved_dna_version: z.number().int().positive().nullable().optional(),
  qualification_evaluation_id: z.string().min(1).max(160).optional(),
  workflow_execution_id: z.string().min(1).max(160),
  step_execution_id: z.string().min(1).max(160).optional(),
  correlation_id: z.string().min(1).max(160),
  agent_key: z.string().trim().min(1).max(100),
  context_payload: z.record(z.string(), z.unknown()).default({}),
  timeout_ms: z.number().int().min(500).max(60000).default(15000),
})

export const agentIntegrationResponseSchema = z.object({
  accepted: z.boolean(),
  invocation_id: z.string().min(1),
  agent_key: z.string().min(1),
  status: z.enum(['completed', 'queued', 'rejected', 'failed']),
  output_ref: z.record(z.string(), z.unknown()).default({}),
  error_code: z.string().optional(),
  error_message: z.string().optional(),
})

export type WorkflowStepDefinition = z.infer<typeof workflowStepDefinitionSchema>
export type AgentIntegrationRequest = z.infer<typeof agentIntegrationRequestSchema>
export type AgentIntegrationResponse = z.infer<typeof agentIntegrationResponseSchema>

export type WorkflowEventRecord = {
  id: string
  workspace_id: string
  event_type: WorkflowEventType
  entity_type: string
  entity_id: string
  payload: Record<string, unknown>
  source: string
  correlation_id: string | null
  idempotency_key: string
  schema_version: string
  status: 'ingested' | 'routed' | 'ignored' | 'failed'
  routed_execution_ids: string[]
  occurred_at: string
  created_at: string
}

export type WorkflowDefinitionRecord = {
  id: string
  workspace_id: string | null
  key: string
  name: string
  description: string
  trigger_event: WorkflowEventType
  active_version: number
  enabled: boolean
  requires_approval: boolean
  steps: WorkflowStepDefinition[]
  retry_policy: { max_attempts: number; base_delay_minutes: number; max_delay_minutes: number }
  timeout_policy: { step_timeout_ms: number; execution_timeout_ms: number }
  created_at: string
  updated_at: string
}

export type WorkflowExecutionRecord = {
  id: string
  workspace_id: string
  lead_id: string | null
  sequence_id: string | null
  event_id: string | null
  event_type: string | null
  definition_id: string | null
  definition_version: number | null
  entity_type: string | null
  entity_id: string | null
  correlation_id: string | null
  state: WorkflowExecutionState
  idempotency_key: string
  attempt: number
  max_attempts: number
  next_retry_at: string | null
  claimed_by: string | null
  locked_until: string | null
  approval_required: boolean
  approval_status: 'not_required' | 'pending' | 'approved' | 'rejected'
  approved_by: string | null
  approved_at: string | null
  dna_version: number | null
  error_code: string | null
  last_error: string | null
  started_at: string | null
  completed_at: string | null
  metadata: Record<string, unknown>
  created_at: string
  updated_at: string
}

export type WorkflowStepExecutionRecord = {
  id: string
  workspace_id: string
  execution_id: string
  step_index: number
  step_key: string
  step_name: string
  step_type: string
  status: WorkflowStepState
  attempt: number
  max_attempts: number
  input_ref: Record<string, unknown>
  output_ref: Record<string, unknown>
  error_code: string | null
  error_message: string | null
  idempotency_key: string
  retry_config: Record<string, unknown>
  started_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export type WorkflowDeadLetterRecord = {
  id: string
  workspace_id: string
  execution_id: string
  event_id: string | null
  event_type: string | null
  failed_step_key: string | null
  error_code: string | null
  error_message: string | null
  payload: Record<string, unknown>
  resolved: boolean
  resolved_at: string | null
  resolved_by: string | null
  created_at: string
}

// Built-in default workflow definitions (used directly in demo mode and seeded lazily in DB)
const DEFAULT_DEFINITIONS: Array<Omit<WorkflowDefinitionRecord, 'created_at' | 'updated_at'>> = [
  {
    id: '10000000-0000-4000-8000-000000000101',
    workspace_id: null,
    key: 'lead-created-pipeline',
    name: 'Lead Created Processing',
    description: 'Validates new lead context, checks opt-out policy, and prepares qualification routing.',
    trigger_event: 'lead.created',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'validate_lead', name: 'Validate Lead Context', type: 'validate_context', config: {}, max_attempts: 3, timeout_ms: 10000 },
      { key: 'safety_check', name: 'Check Suppression & Policy', type: 'check_safety_policy', config: {}, max_attempts: 2, timeout_ms: 5000 },
    ],
    retry_policy: { max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000102',
    workspace_id: null,
    key: 'lead-qualification-routing',
    name: 'Qualification Outcome Routing',
    description: 'Reads persisted qualification_results and routes qualified/needs_more_info/disqualified/needs_human_review.',
    trigger_event: 'lead.qualification.completed',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'route_outcome', name: 'Route Qualification Outcome', type: 'route_qualification_outcome', config: {}, max_attempts: 3, timeout_ms: 10000 },
    ],
    retry_policy: { max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000103',
    workspace_id: null,
    key: 'appointment-lifecycle-sync',
    name: 'Appointment Created Lifecycle',
    description: 'Audits appointment creation and ensures reminder/notification consistency.',
    trigger_event: 'appointment.created',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'sync_reminders', name: 'Sync Appointment Reminders', type: 'sync_appointment_reminders', config: { mode: 'created' }, max_attempts: 3, timeout_ms: 10000 },
    ],
    retry_policy: { max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000104',
    workspace_id: null,
    key: 'appointment-rescheduled-sync',
    name: 'Appointment Rescheduled Sync',
    description: 'Cancels obsolete reminders and records rescheduling workflow execution.',
    trigger_event: 'appointment.rescheduled',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'sync_reminders', name: 'Sync Rescheduled Reminders', type: 'sync_appointment_reminders', config: { mode: 'rescheduled' }, max_attempts: 3, timeout_ms: 10000 },
    ],
    retry_policy: { max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000105',
    workspace_id: null,
    key: 'appointment-cancelled-sync',
    name: 'Appointment Cancelled Cleanup',
    description: 'Cancels pending appointment reminders and records lifecycle completion.',
    trigger_event: 'appointment.cancelled',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'cancel_reminders', name: 'Cancel Pending Reminders', type: 'sync_appointment_reminders', config: { mode: 'cancelled' }, max_attempts: 3, timeout_ms: 10000 },
    ],
    retry_policy: { max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000106',
    workspace_id: null,
    key: 'conversation-handover-pause',
    name: 'Human Handover Automation Pause',
    description: 'Pauses/cancels conflicting automated workflows when a conversation enters human handover.',
    trigger_event: 'conversation.human_handover',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'pause_automations', name: 'Pause Conflicting Workflows', type: 'cancel_conflicting_workflows', config: {}, max_attempts: 3, timeout_ms: 10000 },
    ],
    retry_policy: { max_attempts: 3, base_delay_minutes: 2, max_delay_minutes: 60 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000107',
    workspace_id: null,
    key: 'campaign-started-guard',
    name: 'Campaign Execution Guard',
    description: 'Enforces client approval and safety checks before campaign workflow execution.',
    trigger_event: 'campaign.started',
    active_version: 1,
    enabled: true,
    requires_approval: true,
    steps: [
      { key: 'safety_check', name: 'Verify Campaign Approval & Consent', type: 'check_safety_policy', config: { campaign: true }, max_attempts: 2, timeout_ms: 10000 },
    ],
    retry_policy: { max_attempts: 2, base_delay_minutes: 2, max_delay_minutes: 30 },
    timeout_policy: { step_timeout_ms: 15000, execution_timeout_ms: 60000 },
  },
  {
    id: '10000000-0000-4000-8000-000000000108',
    workspace_id: null,
    key: 'business-dna-approved-sync',
    name: 'Business DNA Approved Notification',
    description: 'Records workflow audit when a Business DNA snapshot is approved.',
    trigger_event: 'business_dna.approved',
    active_version: 1,
    enabled: true,
    requires_approval: false,
    steps: [
      { key: 'audit_dna', name: 'Audit DNA Approval', type: 'noop_audit', config: {}, max_attempts: 2, timeout_ms: 5000 },
    ],
    retry_policy: { max_attempts: 2, base_delay_minutes: 1, max_delay_minutes: 15 },
    timeout_policy: { step_timeout_ms: 10000, execution_timeout_ms: 30000 },
  },
]

export const memoryWorkflowEvents: WorkflowEventRecord[] = []
export const memoryWorkflowDefinitions: WorkflowDefinitionRecord[] = DEFAULT_DEFINITIONS.map((d) => ({
  ...d,
  steps: d.steps.map((s) => ({ ...s })),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
}))
export const memoryWorkflowDefinitionVersions: Array<{
  id: string
  definition_id: string
  workspace_id: string | null
  version: number
  trigger_event: WorkflowEventType
  steps: WorkflowStepDefinition[]
  execution_config: Record<string, unknown>
  retry_policy: Record<string, unknown>
  timeout_policy: Record<string, unknown>
  approval_required: boolean
  is_published: boolean
  created_at: string
}> = memoryWorkflowDefinitions.map((d) => ({
  id: `ver-${d.id}-v1`,
  definition_id: d.id,
  workspace_id: d.workspace_id,
  version: d.active_version,
  trigger_event: d.trigger_event,
  steps: d.steps.map((s) => ({ ...s })),
  execution_config: {},
  retry_policy: d.retry_policy,
  timeout_policy: d.timeout_policy,
  approval_required: d.requires_approval,
  is_published: true,
  created_at: d.created_at,
}))
export const memoryWorkflowExecutionsV2: WorkflowExecutionRecord[] = []
export const memoryWorkflowSteps: WorkflowStepExecutionRecord[] = []
export const memoryWorkflowDeadLetters: WorkflowDeadLetterRecord[] = []
export const memoryNotificationsFallback: WorkspaceNotificationRecord[] = []

let defaultDefinitionsSeeded = false

async function ensureDefaultDefinitionsInDb(env: PrivilegedEnv): Promise<void> {
  if (defaultDefinitionsSeeded || !configured(env)) return
  try {
    const existing = await supabaseServiceRequest<Array<{ id: string; key: string }>>(
      env,
      '/rest/v1/workflow_definitions?select=id,key&workspace_id=is.null'
    )
    const existingKeys = new Set(existing.map((r) => r.key))
    for (const def of DEFAULT_DEFINITIONS) {
      if (existingKeys.has(def.key)) continue
      try {
        await supabaseServiceRequest(env, '/rest/v1/workflow_definitions', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify({
            id: def.id,
            workspace_id: null,
            key: def.key,
            name: def.name,
            description: def.description,
            trigger_event: def.trigger_event,
            active_version: def.active_version,
            enabled: def.enabled,
            requires_approval: def.requires_approval,
          }),
        })
        await supabaseServiceRequest(env, '/rest/v1/workflow_definition_versions', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify({
            definition_id: def.id,
            workspace_id: null,
            version: def.active_version,
            trigger_event: def.trigger_event,
            steps: def.steps,
            retry_policy: def.retry_policy,
            timeout_policy: d.timeout_policy_or_default(def.timeout_policy),
            approval_required: def.requires_approval,
            is_published: true,
          }),
        })
      } catch (err) {
        logEvent('warn', 'workflow_definition_seed_skipped', { key: def.key, error: err instanceof Error ? err.message : String(err) })
      }
    }
    defaultDefinitionsSeeded = true
  } catch (err) {
    logEvent('warn', 'workflow_definitions_seed_failed', { error: err instanceof Error ? err.message : String(err) })
  }
}

const d = {
  timeout_policy_or_default: (p: { step_timeout_ms: number; execution_timeout_ms: number }) => p,
}

async function resolveMatchingDefinitions(
  env: PrivilegedEnv,
  workspaceId: string,
  eventType: WorkflowEventType
): Promise<WorkflowDefinitionRecord[]> {
  if (!configured(env)) {
    return memoryWorkflowDefinitions.filter(
      (def) =>
        def.enabled &&
        def.trigger_event === eventType &&
        (def.workspace_id === null || def.workspace_id === workspaceId)
    )
  }

  await ensureDefaultDefinitionsInDb(env)
  const defs = await supabaseServiceRequest<Array<Record<string, unknown>>>(
    env,
    `/rest/v1/workflow_definitions?select=*&trigger_event=eq.${encodeURIComponent(eventType)}&enabled=eq.true&or=(workspace_id.is.null,workspace_id.eq.${encodeURIComponent(workspaceId)})`
  )
  if (defs.length === 0) return []

  const results: WorkflowDefinitionRecord[] = []
  for (const row of defs) {
    const versionRows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
      env,
      `/rest/v1/workflow_definition_versions?select=*&definition_id=eq.${String(row.id)}&version=eq.${Number(row.active_version ?? 1)}&limit=1`
    )
    const ver = versionRows[0]
    results.push({
      id: String(row.id),
      workspace_id: row.workspace_id ? String(row.workspace_id) : null,
      key: String(row.key),
      name: String(row.name),
      description: String(row.description ?? ''),
      trigger_event: String(row.trigger_event) as WorkflowEventType,
      active_version: Number(row.active_version ?? 1),
      enabled: Boolean(row.enabled),
      requires_approval: Boolean(row.requires_approval ?? ver?.approval_required ?? false),
      steps: Array.isArray(ver?.steps) ? (ver.steps as WorkflowStepDefinition[]) : [],
      retry_policy: (ver?.retry_policy as WorkflowDefinitionRecord['retry_policy']) ?? {
        max_attempts: 3,
        base_delay_minutes: 2,
        max_delay_minutes: 60,
      },
      timeout_policy: (ver?.timeout_policy as WorkflowDefinitionRecord['timeout_policy']) ?? {
        step_timeout_ms: 15000,
        execution_timeout_ms: 60000,
      },
      created_at: String(row.created_at ?? new Date().toISOString()),
      updated_at: String(row.updated_at ?? new Date().toISOString()),
    })
  }
  return results
}

function addJitterSeconds(baseMinutes: number): number {
  const baseSeconds = Math.max(5, Math.round(baseMinutes * 60))
  const jitter = Math.floor(Math.random() * Math.min(30, Math.max(1, Math.floor(baseSeconds * 0.2))))
  return baseSeconds + jitter
}

export async function ingestWorkflowEvent(
  env: PrivilegedEnv,
  rawInput: WorkflowEventIngestInput & { workspace_id: string; executeNow?: boolean },
  options?: { memoryNotifications?: WorkspaceNotificationRecord[] }
): Promise<{
  event: WorkflowEventRecord
  executions: WorkflowExecutionRecord[]
  deduplicated: boolean
}> {
  const parsed = workflowEventIngestSchema.parse(rawInput)
  const workspaceId = rawInput.workspace_id
  const correlationId = parsed.correlation_id ?? `wf-${crypto.randomUUID().slice(0, 12)}`
  const nowIso = new Date().toISOString()

  if (!configured(env)) {
    const existingEvent = memoryWorkflowEvents.find(
      (e) => e.workspace_id === workspaceId && e.idempotency_key === parsed.idempotency_key
    )
    if (existingEvent) {
      const existingExecs = memoryWorkflowExecutionsV2.filter((ex) => ex.event_id === existingEvent.id)
      return { event: existingEvent, executions: existingExecs, deduplicated: true }
    }

    const eventRecord: WorkflowEventRecord = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      event_type: parsed.event_type,
      entity_type: parsed.entity_type,
      entity_id: parsed.entity_id,
      payload: parsed.payload,
      source: parsed.source,
      correlation_id: correlationId,
      idempotency_key: parsed.idempotency_key,
      schema_version: parsed.schema_version,
      status: 'ingested',
      routed_execution_ids: [],
      occurred_at: parsed.occurred_at ?? nowIso,
      created_at: nowIso,
    }
    memoryWorkflowEvents.unshift(eventRecord)

    const defs = await resolveMatchingDefinitions(env, workspaceId, parsed.event_type)
    const executions: WorkflowExecutionRecord[] = []
    for (const def of defs) {
      const approvalPending =
        def.requires_approval && parsed.payload.client_approved !== true && parsed.payload.approved !== true
      const execId = crypto.randomUUID()
      const leadId =
        parsed.entity_type === 'lead'
          ? parsed.entity_id
          : typeof parsed.payload.lead_id === 'string'
            ? parsed.payload.lead_id
            : null
      const exec: WorkflowExecutionRecord = {
        id: execId,
        workspace_id: workspaceId,
        lead_id: leadId,
        sequence_id: null,
        event_id: eventRecord.id,
        event_type: parsed.event_type,
        definition_id: def.id,
        definition_version: def.active_version,
        entity_type: parsed.entity_type,
        entity_id: parsed.entity_id,
        correlation_id: correlationId,
        state: approvalPending ? 'waiting_for_approval' : 'queued',
        idempotency_key: `${parsed.idempotency_key}:${def.id}:v${def.active_version}`,
        attempt: 0,
        max_attempts: def.retry_policy.max_attempts,
        next_retry_at: null,
        claimed_by: null,
        locked_until: null,
        approval_required: def.requires_approval,
        approval_status: approvalPending ? 'pending' : def.requires_approval ? 'approved' : 'not_required',
        approved_by: null,
        approved_at: null,
        dna_version: typeof parsed.payload.dna_version === 'number' ? parsed.payload.dna_version : null,
        error_code: null,
        last_error: null,
        started_at: null,
        completed_at: null,
        metadata: { payload: parsed.payload, definition_key: def.key },
        created_at: nowIso,
        updated_at: nowIso,
      }
      memoryWorkflowExecutionsV2.unshift(exec)
      for (let i = 0; i < def.steps.length; i++) {
        const s = def.steps[i]
        memoryWorkflowSteps.push({
          id: crypto.randomUUID(),
          workspace_id: workspaceId,
          execution_id: exec.id,
          step_index: i,
          step_key: s.key,
          step_name: s.name,
          step_type: s.type,
          status: approvalPending ? 'waiting_for_approval' : 'pending',
          attempt: 0,
          max_attempts: s.max_attempts,
          input_ref: { event_type: parsed.event_type, entity_id: parsed.entity_id, payload: parsed.payload },
          output_ref: {},
          error_code: null,
          error_message: null,
          idempotency_key: `${exec.id}:${s.key}`,
          retry_config: { timeout_ms: s.timeout_ms },
          started_at: null,
          completed_at: null,
          created_at: nowIso,
          updated_at: nowIso,
        })
      }
      executions.push(exec)
      if (!approvalPending && rawInput.executeNow !== false) {
        await executeWorkflowExecution(env, exec, def.steps, options)
      }
    }

    eventRecord.status = executions.length > 0 ? 'routed' : 'ignored'
    eventRecord.routed_execution_ids = executions.map((e) => e.id)
    return { event: eventRecord, executions, deduplicated: false }
  }

  // Live Supabase Path
  const existingEvents = await supabaseServiceRequest<WorkflowEventRecord[]>(
    env,
    `/rest/v1/workflow_events?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&idempotency_key=eq.${encodeURIComponent(parsed.idempotency_key)}&limit=1`
  )
  if (existingEvents[0]) {
    const existingExecs = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
      env,
      `/rest/v1/workflow_executions?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&event_id=eq.${encodeURIComponent(existingEvents[0].id)}`
    )
    return { event: existingEvents[0], executions: existingExecs, deduplicated: true }
  }

  let insertedEvent: WorkflowEventRecord
  try {
    const rows = await supabaseServiceRequest<WorkflowEventRecord[]>(env, '/rest/v1/workflow_events', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        workspace_id: workspaceId,
        event_type: parsed.event_type,
        entity_type: parsed.entity_type,
        entity_id: parsed.entity_id,
        payload: parsed.payload,
        source: parsed.source,
        correlation_id: correlationId,
        idempotency_key: parsed.idempotency_key,
        schema_version: parsed.schema_version,
        status: 'ingested',
        occurred_at: parsed.occurred_at ?? nowIso,
      }),
    })
    insertedEvent = rows[0]
  } catch (err) {
    if (err instanceof SupabaseHttpError && err.status === 409) {
      const raced = await supabaseServiceRequest<WorkflowEventRecord[]>(
        env,
        `/rest/v1/workflow_events?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&idempotency_key=eq.${encodeURIComponent(parsed.idempotency_key)}&limit=1`
      )
      if (raced[0]) {
        const racedExecs = await supabaseServiceRequest<WorkflowExecutionRecord[]>(
          env,
          `/rest/v1/workflow_executions?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&event_id=eq.${encodeURIComponent(raced[0].id)}`
        )
        return { event: raced[0], executions: racedExecs, deduplicated: true }
      }
    }
    throw err
  }

  const defs = await resolveMatchingDefinitions(env, workspaceId, parsed.event_type)
  let approvedDnaVersion: number | null =
    typeof parsed.payload.dna_version === 'number' ? parsed.payload.dna_version : null
  if (approvedDnaVersion === null) {
    try {
      const dna = await resolveApprovedBusinessDnaSnapshot({
        env,
        workspaceId,
        memoryBusinessDna: {},
        memoryBusinessDnaVersions: {},
      })
      approvedDnaVersion = dna.version ?? null
    } catch {
      approvedDnaVersion = null
    }
  }

  const executions: WorkflowExecutionRecord[] = []
  for (const def of defs) {
    const approvalPending =
      def.requires_approval && parsed.payload.client_approved !== true && parsed.payload.approved !== true
    const leadId =
      parsed.entity_type === 'lead'
        ? parsed.entity_id
        : typeof parsed.payload.lead_id === 'string'
          ? parsed.payload.lead_id
          : null
    const execIdemKey = `${parsed.idempotency_key}:${def.id}:v${def.active_version}`

    const execRows = await supabaseServiceRequest<WorkflowExecutionRecord[]>(env, '/rest/v1/workflow_executions', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        workspace_id: workspaceId,
        lead_id: leadId && /^[0-9a-f-]{36}$/i.test(leadId) ? leadId : null,
        sequence_id: null,
        event_id: insertedEvent.id,
        event_type: parsed.event_type,
        definition_id: def.id,
        definition_version: def.active_version,
        entity_type: parsed.entity_type,
        entity_id: parsed.entity_id,
        correlation_id: correlationId,
        state: approvalPending ? 'waiting_for_approval' : 'queued',
        idempotency_key: execIdemKey,
        attempt: 0,
        max_attempts: def.retry_policy.max_attempts,
        approval_required: def.requires_approval,
        approval_status: approvalPending ? 'pending' : def.requires_approval ? 'approved' : 'not_required',
        dna_version: approvedDnaVersion,
        metadata: { payload: parsed.payload, definition_key: def.key },
      }),
    })
    const exec = execRows[0]
    if (!exec) continue

    if (def.steps.length > 0) {
      await supabaseServiceRequest(env, '/rest/v1/workflow_step_executions', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(
          def.steps.map((s, idx) => ({
            workspace_id: workspaceId,
            execution_id: exec.id,
            step_index: idx,
            step_key: s.key,
            step_name: s.name,
            step_type: s.type,
            status: approvalPending ? 'waiting_for_approval' : 'pending',
            attempt: 0,
            max_attempts: s.max_attempts,
            input_ref: { event_type: parsed.event_type, entity_id: parsed.entity_id, payload: parsed.payload },
            idempotency_key: `${exec.id}:${s.key}`,
            retry_config: { timeout_ms: s.timeout_ms },
          }))
        ),
      })
    }

    executions.push(exec)
    if (!approvalPending && rawInput.executeNow !== false) {
      await executeWorkflowExecution(env, exec, def.steps, options)
    }
  }

  await supabaseServiceRequest(
    env,
    `/rest/v1/workflow_events?id=eq.${encodeURIComponent(insertedEvent.id)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        status: executions.length > 0 ? 'routed' : 'ignored',
        routed_execution_ids: executions.map((e) => e.id),
      }),
    }
  )

  return {
    event: {
      ...insertedEvent,
      status: executions.length > 0 ? 'routed' : 'ignored',
      routed_execution_ids: executions.map((e) => e.id),
    },
    executions,
    deduplicated: false,
  }
}

async function runSingleStep(
  env: PrivilegedEnv,
  exec: WorkflowExecutionRecord,
  step: WorkflowStepExecutionRecord,
  options?: { memoryNotifications?: WorkspaceNotificationRecord[] }
): Promise<Record<string, unknown>> {
  const payload = (exec.metadata?.payload as Record<string, unknown> | undefined) ?? {}
  const memNotifs = options?.memoryNotifications ?? memoryNotificationsFallback

  switch (step.step_type) {
    case 'validate_context': {
      if (!exec.workspace_id || !exec.entity_id) {
        throw Object.assign(new Error('Missing workspace_id or entity_id in workflow context.'), { permanent: true })
      }
      return { validated: true, entity_type: exec.entity_type, entity_id: exec.entity_id }
    }

    case 'check_safety_policy': {
      if (payload.opt_out === true || payload.suppressed === true) {
        const decision = evaluateAutomationPolicy({
          channel: 'internal',
          optedOut: true,
          suppressed: true,
          hasConsent: false,
        })
        return { policy_allowed: decision.allowed, reason: decision.reason ?? 'contact_opted_out' }
      }
      if (exec.approval_required && exec.approval_status !== 'approved') {
        throw Object.assign(new Error('Workflow execution requires client approval.'), {
          permanent: true,
          code: 'APPROVAL_REQUIRED',
        })
      }
      return { policy_allowed: true, dna_version: exec.dna_version }
    }

    case 'route_qualification_outcome': {
      const qualStatus = String(payload.qualification_status ?? 'needs_more_info')
      const bookingEligible = qualStatus === 'qualified'
      let routeTarget = 'info_collection_workflow'
      if (qualStatus === 'qualified') {
        routeTarget = 'booking_agent_eligible'
      } else if (qualStatus === 'disqualified') {
        routeTarget = 'booking_stopped_disqualified'
      } else if (qualStatus === 'needs_human_review') {
        routeTarget = 'human_review_required'
        await persistWorkspaceNotification(
          env,
          {
            workspaceId: exec.workspace_id,
            category: 'system',
            title: 'Lead Requires Human Review',
            body: `Lead ${exec.entity_id} requires manual review before booking progression.`,
            entityType: 'lead',
            entityId: exec.entity_id,
            idempotencyKey: `wf-human-review-${exec.id}`,
            requestId: exec.correlation_id ?? undefined,
          },
          memNotifs
        )
      }
      return {
        qualification_status: qualStatus,
        booking_eligible: bookingEligible,
        route_target: routeTarget,
        evaluation_id: payload.evaluation_id ?? null,
      }
    }

    case 'sync_appointment_reminders': {
      const mode = String((step.input_ref?.mode as string | undefined) ?? exec.event_type ?? '')
      if ((mode.includes('cancelled') || mode.includes('rescheduled')) && exec.entity_id) {
        const cancelledCount = await cancelEntityScheduledActions(
          env,
          exec.workspace_id,
          'appointment',
          exec.entity_id,
          `workflow_${exec.event_type}`
        )
        return { synced: true, mode, cancelled_obsolete_actions: cancelledCount }
      }
      return { synced: true, mode }
    }

    case 'cancel_conflicting_workflows': {
      const leadId = exec.lead_id ?? (typeof payload.lead_id === 'string' ? payload.lead_id : null)
      if (!configured(env)) {
        let paused = 0
        for (const other of memoryWorkflowExecutionsV2) {
          if (
            other.id !== exec.id &&
            other.workspace_id === exec.workspace_id &&
            other.lead_id === leadId &&
            (other.state === 'pending' || other.state === 'queued' || other.state === 'retrying')
          ) {
            other.state = 'cancelled'
            other.error_code = 'human_handover_active'
            other.updated_at = new Date().toISOString()
            paused += 1
          }
        }
        return { paused_workflows: paused }
      }
      if (leadId && /^[0-9a-f-]{36}$/i.test(leadId)) {
        await supabaseServiceRequest(
          env,
          `/rest/v1/workflow_executions?workspace_id=eq.${encodeURIComponent(exec.workspace_id)}&lead_id=eq.${encodeURIComponent(leadId)}&id=neq.${encodeURIComponent(exec.id)}&state=in.(pending,queued,retrying)`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              state: 'cancelled',
              error_code: 'human_handover_active',
              updated_at: new Date().toISOString(),
            }),
          }
        )
      }
      return { paused_workflows: true, lead_id: leadId }
    }

    case 'invoke_agent_boundary': {
      const req = agentIntegrationRequestSchema.parse({
        workspace_id: exec.workspace_id,
        lead_id: exec.lead_id ?? exec.entity_id ?? 'unknown',
        approved_dna_version: exec.dna_version,
        workflow_execution_id: exec.id,
        step_execution_id: step.id,
        correlation_id: exec.correlation_id ?? exec.id,
        agent_key: String(payload.agent_key ?? 'booking-assistant'),
        context_payload: payload,
      })
      return {
        boundary_contract_validated: true,
        agent_key: req.agent_key,
        approved_dna_version: req.approved_dna_version ?? null,
        status: 'ready_for_agent_team',
      }
    }

    case 'record_notification':
    case 'noop_audit':
    default:
      return { audited: true, event_type: exec.event_type }
  }
}

export async function executeWorkflowExecution(
  env: PrivilegedEnv,
  exec: WorkflowExecutionRecord,
  definitionSteps?: WorkflowStepDefinition[],
  options?: { memoryNotifications?: WorkspaceNotificationRecord[]; simulateStepFailureKey?: string }
): Promise<WorkflowExecutionRecord> {
  if (exec.state === 'completed' || exec.state === 'succeeded' || exec.state === 'cancelled') {
    return exec
  }
  if (exec.approval_required && exec.approval_status !== 'approved') {
    return exec
  }

  const nowIso = new Date().toISOString()
  const steps = !configured(env)
    ? memoryWorkflowSteps
        .filter((s) => s.execution_id === exec.id)
        .sort((a, b) => a.step_index - b.step_index)
    : await supabaseServiceRequest<WorkflowStepExecutionRecord[]>(
        env,
        `/rest/v1/workflow_step_executions?select=*&execution_id=eq.${encodeURIComponent(exec.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}&order=step_index.asc`
      )

  // Transition execution to running
  exec.state = 'running'
  exec.started_at = exec.started_at ?? nowIso
  exec.updated_at = nowIso
  if (configured(env)) {
    await supabaseServiceRequest(
      env,
      `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(exec.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          state: 'running',
          started_at: exec.started_at,
          updated_at: nowIso,
        }),
      }
    )
  }

  let completedSteps = 0
  for (const step of steps) {
    if (step.status === 'completed' || step.status === 'skipped') {
      completedSteps += 1
      continue
    }

    const stepStart = new Date().toISOString()
    step.status = 'running'
    step.attempt += 1
    step.started_at = step.started_at ?? stepStart
    step.updated_at = stepStart

    if (configured(env)) {
      await supabaseServiceRequest(
        env,
        `/rest/v1/workflow_step_executions?id=eq.${encodeURIComponent(step.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            status: 'running',
            attempt: step.attempt,
            started_at: step.started_at,
            updated_at: stepStart,
          }),
        }
      )
    }

    try {
      if (options?.simulateStepFailureKey && options.simulateStepFailureKey === step.step_key) {
        throw Object.assign(new Error(`Simulated transient failure at ${step.step_key}`), { transient: true })
      }
      const timeoutMs =
        Number((step.retry_config as { timeout_ms?: number })?.timeout_ms ?? 15000) ||
        definitionSteps?.[step.step_index]?.timeout_ms ||
        15000
      const output = await Promise.race([
        runSingleStep(env, exec, step, options),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(Object.assign(new Error(`Step ${step.step_key} timed out after ${timeoutMs}ms`), { timedOut: true, transient: true })),
            timeoutMs
          )
        ),
      ])

      const doneIso = new Date().toISOString()
      step.status = 'completed'
      step.output_ref = output
      step.completed_at = doneIso
      step.updated_at = doneIso
      completedSteps += 1

      if (configured(env)) {
        await supabaseServiceRequest(
          env,
          `/rest/v1/workflow_step_executions?id=eq.${encodeURIComponent(step.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              status: 'completed',
              output_ref: output,
              completed_at: doneIso,
              updated_at: doneIso,
            }),
          }
        )
      }
    } catch (error) {
      const err = error as { message?: string; code?: string; permanent?: boolean; timedOut?: boolean }
      const msg = String(err.message ?? 'Step execution failed').slice(0, 400)
      const failIso = new Date().toISOString()
      const { willRetry, delayMinutes } = computeRetryBackoffMinutes(exec.attempt + 1, exec.max_attempts)
      const canRetry = !err.permanent && willRetry
      const nextRetryAt = canRetry ? new Date(Date.now() + addJitterSeconds(delayMinutes) * 1000).toISOString() : null
      const nextState: WorkflowExecutionState = canRetry
        ? 'retrying'
        : err.timedOut
          ? 'timed_out'
          : completedSteps > 0
            ? 'partially_completed'
            : 'failed'

      step.status = canRetry ? 'retrying' : err.timedOut ? 'timed_out' : 'failed'
      step.error_code = err.code ?? (err.timedOut ? 'STEP_TIMEOUT' : 'STEP_FAILED')
      step.error_message = msg
      step.updated_at = failIso

      exec.state = nextState
      exec.error_code = step.error_code
      exec.last_error = msg
      exec.next_retry_at = nextRetryAt
      exec.locked_until = null
      exec.updated_at = failIso

      logEvent(canRetry ? 'warn' : 'error', 'workflow_execution_step_failed', {
        executionId: exec.id,
        workspaceId: exec.workspace_id,
        stepKey: step.step_key,
        state: nextState,
        error: msg,
        correlationId: exec.correlation_id,
      })

      if (!configured(env)) {
        if (!canRetry) {
          memoryWorkflowDeadLetters.unshift({
            id: crypto.randomUUID(),
            workspace_id: exec.workspace_id,
            execution_id: exec.id,
            event_id: exec.event_id,
            event_type: exec.event_type,
            failed_step_key: step.step_key,
            error_code: step.error_code,
            error_message: msg,
            payload: exec.metadata,
            resolved: false,
            resolved_at: null,
            resolved_by: null,
            created_at: failIso,
          })
        }
      } else {
        await supabaseServiceRequest(
          env,
          `/rest/v1/workflow_step_executions?id=eq.${encodeURIComponent(step.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              status: step.status,
              error_code: step.error_code,
              error_message: msg,
              updated_at: failIso,
            }),
          }
        )
        await supabaseServiceRequest(
          env,
          `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(exec.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              state: nextState,
              error_code: step.error_code,
              last_error: msg,
              next_retry_at: nextRetryAt,
              locked_until: null,
              updated_at: failIso,
            }),
          }
        )
        if (!canRetry) {
          await supabaseServiceRequest(env, '/rest/v1/workflow_dead_letters', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              workspace_id: exec.workspace_id,
              execution_id: exec.id,
              event_id: exec.event_id,
              event_type: exec.event_type,
              failed_step_key: step.step_key,
              error_code: step.error_code,
              error_message: msg,
              payload: exec.metadata,
            }),
          })
        }
      }
      return exec
    }
  }

  const finishedIso = new Date().toISOString()
  exec.state = 'completed'
  exec.completed_at = finishedIso
  exec.locked_until = null
  exec.next_retry_at = null
  exec.updated_at = finishedIso

  if (configured(env)) {
    await supabaseServiceRequest(
      env,
      `/rest/v1/workflow_executions?id=eq.${encodeURIComponent(exec.id)}&workspace_id=eq.${encodeURIComponent(exec.workspace_id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          state: 'completed',
          completed_at: finishedIso,
          locked_until: null,
          next_retry_at: null,
          updated_at: finishedIso,
        }),
      }
    )
  }

  return exec
}

export async function processWorkflowBatch(
  env: PrivilegedEnv,
  options?: { batchSize?: number; workerId?: string; leaseSeconds?: number }
): Promise<{ claimed: number; completed: number; failed: number }> {
  const batchSize = Math.max(1, Math.min(100, options?.batchSize ?? 25))
  const workerId = options?.workerId ?? `node-wf-${crypto.randomUUID().slice(0, 8)}`
  const leaseSeconds = Math.max(30, Math.min(3600, options?.leaseSeconds ?? 300))
  const nowMs = Date.now()

  if (!configured(env)) {
    const due = memoryWorkflowExecutionsV2
      .filter(
        (ex) =>
          ((ex.state === 'pending' || ex.state === 'queued' || ex.state === 'retrying' || ex.state === 'retry') &&
            (!ex.next_retry_at || new Date(ex.next_retry_at).getTime() <= nowMs)) ||
          (ex.state === 'running' && ex.locked_until !== null && new Date(ex.locked_until).getTime() <= nowMs)
      )
      .slice(0, batchSize)

    let completed = 0
    let failed = 0
    for (const ex of due) {
      ex.claimed_by = workerId
      ex.locked_until = new Date(nowMs + leaseSeconds * 1000).toISOString()
      ex.attempt += 1
      const res = await executeWorkflowExecution(env, ex)
      if (res.state === 'completed') completed += 1
      else if (res.state === 'failed' || res.state === 'timed_out' || res.state === 'partially_completed') failed += 1
    }
    return { claimed: due.length, completed, failed }
  }

  const claimed = await supabaseServiceRequest<WorkflowExecutionRecord[]>(env, '/rest/v1/rpc/claim_due_workflows', {
    method: 'POST',
    body: JSON.stringify({
      batch_size: batchSize,
      worker_id: workerId,
      lease_seconds: leaseSeconds,
    }),
  })

  let completed = 0
  let failed = 0
  for (const ex of claimed) {
    const res = await executeWorkflowExecution(env, ex)
    if (res.state === 'completed') completed += 1
    else if (res.state === 'failed' || res.state === 'timed_out' || res.state === 'partially_completed') failed += 1
  }

  return { claimed: claimed.length, completed, failed }
}
