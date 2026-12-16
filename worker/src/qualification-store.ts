import type { DnaLeadEvaluationResult } from '../../packages/ai-core/src/dna-qualification.ts'
import { configured, supabaseRequest, supabaseServiceRequest, type SupabaseEnv } from './supabase.ts'

export type MemoryQualificationRecord = DnaLeadEvaluationResult & {
  id: string
  workspace_id: string
  lead_id: string
  classification: string
  created_at: string
  idempotency_key?: string
}

export async function persistQualificationEvaluation(params: {
  env: SupabaseEnv
  accessToken?: string
  workspaceId: string
  leadId: string
  evaluation: DnaLeadEvaluationResult
  dnaApproved: boolean
  idempotencyKey?: string
  memoryQualificationEvaluations: MemoryQualificationRecord[]
  memoryLeads: Array<Record<string, any>>
}): Promise<{ id: string; record: Record<string, unknown> | MemoryQualificationRecord }> {
  const {
    env,
    accessToken,
    workspaceId,
    leadId,
    evaluation,
    dnaApproved,
    idempotencyKey,
    memoryQualificationEvaluations,
    memoryLeads,
  } = params

  if (!configured(env)) {
    if (idempotencyKey) {
      const existing = memoryQualificationEvaluations.find(
        e => e.workspace_id === workspaceId && e.lead_id === leadId && e.idempotency_key === idempotencyKey
      )
      if (existing) {
        return { id: existing.id, record: existing }
      }
    }

    const storedEval: MemoryQualificationRecord = {
      id: `eval-${crypto.randomUUID().slice(0, 8)}`,
      workspace_id: workspaceId,
      lead_id: leadId,
      classification: evaluation.db_classification,
      ...evaluation,
      created_at: evaluation.evaluated_at,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    }
    memoryQualificationEvaluations.unshift(storedEval)

    const memLead = memoryLeads.find(l => l.id === leadId && l.workspace_id === workspaceId)
    if (memLead && dnaApproved) {
      memLead.status =
        evaluation.qualification_status === 'disqualified'
          ? 'unqualified'
          : evaluation.qualification_status === 'qualified'
            ? 'qualified'
            : memLead.status
      memLead.recovery_score = evaluation.score
    }
    return { id: storedEval.id, record: storedEval }
  }

  const writeFn = accessToken
    ? <T>(p: string, init?: RequestInit) => supabaseRequest<T>(env, accessToken, p, init)
    : <T>(p: string, init?: RequestInit) => supabaseServiceRequest<T>(env, p, init)

  if (idempotencyKey) {
    const existingRows = await writeFn<Array<Record<string, unknown>>>(
      `/rest/v1/qualification_results?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&lead_id=eq.${encodeURIComponent(leadId)}&validated_summary->>idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`
    )
    if (existingRows[0]?.id) {
      return { id: String(existingRows[0].id), record: existingRows[0] }
    }
  }

  const resultPayload = {
    workspace_id: workspaceId,
    lead_id: leadId,
    classification: evaluation.db_classification,
    qualification_status: evaluation.qualification_status,
    score: evaluation.score,
    confidence: evaluation.confidence,
    dna_version: evaluation.dna_version,
    score_breakdown: evaluation.score_breakdown,
    missing_information: evaluation.missing_information,
    reasoning_summary: evaluation.reasoning_summary,
    validated_summary: {
      summary: evaluation.reasoning_summary,
      reasons: evaluation.reasons,
      qualification_status: evaluation.qualification_status,
      score_breakdown: evaluation.score_breakdown,
      missing_information: evaluation.missing_information,
      dna_version: evaluation.dna_version,
      provider: evaluation.provider,
      model: evaluation.model,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    },
  }

  const storedRows = await writeFn<Array<Record<string, unknown>>>('/rest/v1/qualification_results', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(resultPayload),
  })
  const stored = storedRows[0] ?? resultPayload

  if (dnaApproved) {
    const nextStatus =
      evaluation.qualification_status === 'disqualified'
        ? 'unqualified'
        : evaluation.qualification_status === 'qualified'
          ? 'qualified'
          : undefined
    if (nextStatus) {
      await writeFn('/rest/v1/rpc/update_lead_status', {
        method: 'POST',
        body: JSON.stringify({
          selected_workspace: workspaceId,
          target_lead: leadId,
          requested_status: nextStatus,
        }),
      })
    }
  }

  return { id: String(stored.id ?? ''), record: stored }
}
