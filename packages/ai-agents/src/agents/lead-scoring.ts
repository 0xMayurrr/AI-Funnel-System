import { z } from 'zod'
import { calculateRecoveryScore } from '../../../workflow-core/src/index.ts'
import type { AgentContext } from '../types.ts'

export const leadScoringInputSchema = z.object({
  budgetNumeric: z.number().optional(),
  minimumBudget: z.number().optional(),
  timelineDays: z.number().optional(),
  messagesExchanged: z.number().int().nonnegative().default(1),
  sourceQualityScore: z.number().min(0).max(10).default(7),
  hoursSinceLastActivity: z.number().nonnegative().default(0),
  hasOptedIn: z.boolean().default(true),
  buyingSignals: z.array(z.string()).default([]),
  objections: z.array(z.string()).default([]),
})

export const leadScoringOutputSchema = z.object({
  score: z.number().int().min(0).max(100),
  category: z.enum(['high_priority', 'medium_priority', 'low_priority', 'disqualified']),
  confidence: z.number().min(0).max(1),
  positive_signals: z.array(z.string()),
  risk_signals: z.array(z.string()),
  missing_information: z.array(z.string()),
  evidence: z.record(z.string(), z.number()),
  recommended_next_action: z.string(),
  model_version: z.string(),
})

export type LeadScoringInput = z.infer<typeof leadScoringInputSchema>
export type LeadScoringOutput = z.infer<typeof leadScoringOutputSchema>

export async function runLeadScoringAgent(
  _ctx: AgentContext,
  rawInput: LeadScoringInput
): Promise<{ output: LeadScoringOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = leadScoringInputSchema.parse(rawInput)
  const calc = calculateRecoveryScore({
    budgetNumeric: input.budgetNumeric,
    budgetMinCriteria: input.minimumBudget,
    timelineDays: input.timelineDays,
    messagesExchanged: input.messagesExchanged,
    sourceQualityScore: input.sourceQualityScore,
    hoursSinceLastActivity: input.hoursSinceLastActivity,
    hasOptedIn: input.hasOptedIn,
  })

  const positive: string[] = [...input.buyingSignals]
  const risks: string[] = [...input.objections]
  const missing: string[] = []

  if (input.budgetNumeric !== undefined) {
    if (!input.minimumBudget || input.budgetNumeric >= input.minimumBudget) {
      positive.push('Budget aligns with configured criteria')
    } else {
      risks.push('Budget below configured minimum threshold')
    }
  } else {
    missing.push('budget')
  }

  if (input.timelineDays !== undefined) {
    if (input.timelineDays <= 30) positive.push('Short decision timeline (<=30 days)')
  } else {
    missing.push('timeline')
  }

  if (!input.hasOptedIn) risks.push('Missing active communication consent')
  if (input.hoursSinceLastActivity > 24) risks.push(`Inactive for ${Math.round(input.hoursSinceLastActivity)}h`)

  const category: LeadScoringOutput['category'] =
    calc.score >= 75 ? 'high_priority' : calc.score >= 50 ? 'medium_priority' : calc.score >= 30 ? 'low_priority' : 'disqualified'

  const recommended_next_action =
    category === 'high_priority'
      ? 'Offer immediate appointment booking or assign priority human follow-up'
      : category === 'medium_priority'
        ? 'Continue AI qualification to collect missing criteria'
        : category === 'low_priority'
          ? 'Enroll in low-frequency nurture sequence'
          : 'Do not route to sales; polite redirect if applicable'

  const confidence = missing.length === 0 ? 0.9 : missing.length === 1 ? 0.76 : 0.62

  return {
    output: {
      score: calc.score,
      category,
      confidence,
      positive_signals: positive,
      risk_signals: risks,
      missing_information: missing,
      evidence: calc.breakdown,
      recommended_next_action,
      model_version: 'scoring-v1.0',
    },
    validationStatus: 'validated',
    inputTokens: 0,
    outputTokens: 0,
  }
}
