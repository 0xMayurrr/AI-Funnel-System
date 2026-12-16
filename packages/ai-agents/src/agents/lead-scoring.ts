import { z } from 'zod'
import {
  evaluateLeadWithBusinessDna,
  scoreBreakdownSchema,
  type ApprovedDnaResolution,
  type DnaLeadEvaluationResult,
} from '../../../ai-core/src/dna-qualification.ts'
import { assertAgentPolicy } from '../policies/guardrails.ts'
import type { AgentContext } from '../types.ts'

export const leadScoringInputSchema = z.object({
  leadId: z.string().optional(),
  leadName: z.string().default('Prospect'),
  email: z.string().optional(),
  phone: z.string().optional(),
  serviceInquiry: z.string().default(''),
  budgetText: z.string().optional(),
  budgetNumeric: z.number().optional(),
  minimumBudget: z.number().optional(),
  location: z.string().optional(),
  timelineText: z.string().optional(),
  timelineDays: z.number().optional(),
  financingStatus: z.string().optional(),
  answers: z.record(z.string(), z.unknown()).default({}),
  messagesExchanged: z.number().int().nonnegative().default(1),
  sourceQualityScore: z.number().min(0).max(10).default(7),
  hoursSinceLastActivity: z.number().nonnegative().default(0),
  hasOptedIn: z.boolean().default(true),
  buyingSignals: z.array(z.string()).default([]),
  objections: z.array(z.string()).default([]),
  dnaEvaluation: z.custom<DnaLeadEvaluationResult>().optional(),
})

export const leadScoringOutputSchema = z.object({
  score: z.number().int().min(0).max(100),
  category: z.enum(['high_priority', 'medium_priority', 'low_priority', 'disqualified']),
  qualification_status: z.enum(['qualified', 'disqualified', 'needs_more_info', 'needs_human_review']),
  score_breakdown: scoreBreakdownSchema,
  dna_version: z.number().int().positive().nullable(),
  confidence: z.number().min(0).max(1),
  positive_signals: z.array(z.string()),
  risk_signals: z.array(z.string()),
  missing_information: z.array(z.string()),
  evidence: z.record(z.string(), z.number()),
  recommended_next_action: z.string(),
  model_version: z.string(),
})

export type LeadScoringInput = z.input<typeof leadScoringInputSchema>
export type LeadScoringOutput = z.infer<typeof leadScoringOutputSchema>

export async function runLeadScoringAgent(
  ctx: AgentContext,
  rawInput: LeadScoringInput
): Promise<{ output: LeadScoringOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  assertAgentPolicy('lead-scoring', ctx)
  const input = leadScoringInputSchema.parse(rawInput)

  const evaluation: DnaLeadEvaluationResult =
    input.dnaEvaluation ??
    (await evaluateLeadWithBusinessDna({
      dnaResolution: {
        ok: true,
        workspaceId: ctx.workspaceId,
        version: ctx.dnaVersion!,
        dna: ctx.businessDna!,
      } satisfies ApprovedDnaResolution,
      lead: {
        leadId: input.leadId || 'scoring-lead',
        name: input.leadName,
        email: input.email,
        phone: input.phone,
        serviceInquiry: input.serviceInquiry,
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
    }))

  const category: LeadScoringOutput['category'] =
    evaluation.qualification_status === 'disqualified'
      ? 'disqualified'
      : evaluation.score >= 75
        ? 'high_priority'
        : evaluation.score >= 50
          ? 'medium_priority'
          : 'low_priority'

  const recommended_next_action =
    evaluation.qualification_status === 'qualified'
      ? 'Offer immediate appointment booking or assign priority human follow-up'
      : evaluation.qualification_status === 'needs_more_info'
        ? 'Continue AI qualification to collect missing criteria'
        : evaluation.qualification_status === 'needs_human_review'
          ? 'Route to human review per Business DNA policy'
          : 'Do not route to sales; polite redirect if applicable'

  const positive_signals = evaluation.qualification_status === 'disqualified' ? [] : evaluation.reasons
  const risk_signals = evaluation.qualification_status === 'disqualified' ? evaluation.reasons : [...input.objections]

  return {
    output: {
      score: evaluation.score,
      category,
      qualification_status: evaluation.qualification_status,
      score_breakdown: evaluation.score_breakdown,
      dna_version: evaluation.dna_version,
      confidence: evaluation.confidence,
      positive_signals,
      risk_signals,
      missing_information: evaluation.missing_information,
      evidence: evaluation.score_breakdown,
      recommended_next_action,
      model_version: evaluation.model,
    },
    validationStatus: evaluation.provider === 'dna-rule-engine' || evaluation.provider === 'dna-guardrail' ? 'fallback' : 'validated',
    inputTokens: 0,
    outputTokens: 0,
  }
}
