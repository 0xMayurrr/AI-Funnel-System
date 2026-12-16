import { z } from 'zod'
import {
  evaluateLeadWithBusinessDna,
  scoreBreakdownSchema,
  type ApprovedDnaResolution,
  type DnaLeadEvaluationResult,
} from '../../../ai-core/src/dna-qualification.ts'
import { assertAgentPolicy, sanitizeUntrustedText } from '../policies/guardrails.ts'
import type { AgentContext } from '../types.ts'

export const leadQualificationInputSchema = z.object({
  leadId: z.string().optional(),
  leadName: z.string(),
  email: z.string().optional(),
  phone: z.string().optional(),
  serviceInquiry: z.string().default(''),
  budgetText: z.string().optional(),
  budgetNumeric: z.number().optional(),
  location: z.string().optional(),
  timelineText: z.string().optional(),
  timelineDays: z.number().optional(),
  financingStatus: z.string().optional(),
  answers: z.record(z.string(), z.unknown()).default({}),
  rules: z.object({
    minimum_budget: z.number().optional(),
    required_fields: z.array(z.string()).default([]),
    disqualifiers: z.array(z.string()).default([]),
    minimum_confidence: z.number().min(0).max(1).default(0.65),
  }).default({ required_fields: [], disqualifiers: [], minimum_confidence: 0.65 }),
})

export const leadQualificationOutputSchema = z.object({
  classification: z.enum(['qualified', 'unqualified', 'review']),
  qualification_status: z.enum(['qualified', 'disqualified', 'needs_more_info', 'needs_human_review']),
  score: z.number().int().min(0).max(100),
  score_breakdown: scoreBreakdownSchema,
  dna_version: z.number().int().positive().nullable(),
  reasoning_summary: z.string(),
  confidence: z.number().min(0).max(1),
  extracted_fields: z.record(z.string(), z.unknown()),
  missing_information: z.array(z.string()),
  evidence: z.array(z.string()),
  next_question: z.string().optional(),
  requires_human: z.boolean(),
})

export type LeadQualificationInput = z.input<typeof leadQualificationInputSchema>
export type LeadQualificationOutput = z.infer<typeof leadQualificationOutputSchema>

export async function runLeadQualificationAgent(
  ctx: AgentContext,
  rawInput: LeadQualificationInput
): Promise<{
  output: LeadQualificationOutput
  evaluation: DnaLeadEvaluationResult
  validationStatus: 'validated' | 'fallback'
  inputTokens: number
  outputTokens: number
}> {
  assertAgentPolicy('lead-qualification', ctx)
  const input = leadQualificationInputSchema.parse(rawInput)
  const inquiry = sanitizeUntrustedText(input.serviceInquiry, 2000)

  const dnaResolution: ApprovedDnaResolution = {
    ok: true,
    workspaceId: ctx.workspaceId,
    version: ctx.dnaVersion!,
    dna: ctx.businessDna!,
  }

  const evaluation = await evaluateLeadWithBusinessDna({
    dnaResolution,
    lead: {
      leadId: input.leadId || 'pipeline-lead',
      name: input.leadName,
      email: input.email,
      phone: input.phone,
      serviceInquiry: inquiry,
      budgetText: input.budgetText,
      budgetNumeric: input.budgetNumeric,
      location: input.location,
      timelineText: input.timelineText,
      timelineDays: input.timelineDays,
      financingStatus: input.financingStatus,
      answers: input.answers,
    },
    knowledgeSnippets: ctx.knowledgeSnippets,
    provider: ctx.provider,
    model: ctx.model,
  })

  const missing = evaluation.missing_information
  const nextQuestion = missing.length
    ? `Could you share your ${missing[0]} so we can match you with the right option?`
    : undefined

  const output: LeadQualificationOutput = {
    classification: evaluation.db_classification,
    qualification_status: evaluation.qualification_status,
    score: evaluation.score,
    score_breakdown: evaluation.score_breakdown,
    dna_version: evaluation.dna_version,
    reasoning_summary: evaluation.reasoning_summary,
    confidence: evaluation.confidence,
    extracted_fields: {
      ...input.answers,
      ...(input.budgetNumeric !== undefined ? { budgetNumeric: input.budgetNumeric } : {}),
      ...(input.timelineDays !== undefined ? { timelineDays: input.timelineDays } : {}),
    },
    missing_information: missing,
    evidence: evaluation.reasons,
    next_question: nextQuestion,
    requires_human: evaluation.qualification_status === 'needs_human_review',
  }

  return {
    output,
    evaluation,
    validationStatus: evaluation.provider === 'dna-rule-engine' || evaluation.provider === 'dna-guardrail' ? 'fallback' : 'validated',
    inputTokens: evaluation.inputTokens ?? 0,
    outputTokens: evaluation.outputTokens ?? 0,
  }
}
