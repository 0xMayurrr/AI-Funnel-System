import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { getAgentSystemPrompt } from '../prompts/registry.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import { sanitizeUntrustedText } from '../policies/guardrails.ts'
import type { AgentContext } from '../types.ts'

export const leadQualificationInputSchema = z.object({
  leadName: z.string(),
  serviceInquiry: z.string().default(''),
  budgetNumeric: z.number().optional(),
  timelineDays: z.number().optional(),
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
  confidence: z.number().min(0).max(1),
  extracted_fields: z.record(z.string(), z.unknown()),
  missing_information: z.array(z.string()),
  evidence: z.array(z.string()),
  next_question: z.string().optional(),
  requires_human: z.boolean(),
})

export type LeadQualificationInput = z.input<typeof leadQualificationInputSchema>
export type LeadQualificationOutput = z.infer<typeof leadQualificationOutputSchema>

function extractBudgetFromText(text: string): number | undefined {
  const mMatch = text.match(/\$\s?(\d+(?:\.\d+)?)\s?(?:m|million)\b/i)
  if (mMatch) return Math.round(Number(mMatch[1]) * 1_000_000)
  const kMatch = text.match(/\$\s?(\d+(?:\.\d+)?)\s?k\b/i)
  if (kMatch) return Math.round(Number(kMatch[1]) * 1_000)
  const plainMatch = text.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d{4,})/)
  if (plainMatch) return Number(plainMatch[1].replace(/,/g, ''))
  return undefined
}

function extractTimelineDaysFromText(text: string): number | undefined {
  const days = text.match(/\b(\d{1,3})\s*(?:-|\sto\s)?\s*days?\b/i)
  if (days) return Number(days[1])
  const weeks = text.match(/\b(\d{1,2})\s*weeks?\b/i)
  if (weeks) return Number(weeks[1]) * 7
  const months = text.match(/\b(\d{1,2})\s*months?\b/i)
  if (months) return Number(months[1]) * 30
  if (/\b(immediate|immediately|asap|this week|this month)\b/i.test(text)) return 14
  return undefined
}

export async function runLeadQualificationAgent(
  ctx: AgentContext,
  rawInput: LeadQualificationInput
): Promise<{ output: LeadQualificationOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = leadQualificationInputSchema.parse(rawInput)
  const inquiry = sanitizeUntrustedText(input.serviceInquiry, 2000)

  if (ctx.provider) {
    try {
      const res = await generateValidated(ctx.provider, {
        model: ctx.model,
        systemPrompt: getAgentSystemPrompt('lead-qualification'),
        input: { ...input, serviceInquiry: inquiry, dna: ctx.businessDna ?? null },
        outputSchema: leadQualificationOutputSchema,
        timeoutMs: 25000,
        maxRetries: 1,
        thinking: ctx.thinkingProfile ?? resolveAgentThinkingProfile('lead-qualification', ctx, input),
      })
      const lowConf = res.output.confidence < input.rules.minimum_confidence
      return {
        output: {
          ...res.output,
          classification: lowConf ? 'review' : res.output.classification,
          requires_human: lowConf || res.output.requires_human,
        },
        validationStatus: 'validated',
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
      }
    } catch {
      // Fall through to rule-based qualification
    }
  }

  const evidence: string[] = []
  const missing: string[] = []
  const lower = inquiry.toLowerCase()
  const minBudget = input.rules.minimum_budget ?? ctx.businessDna?.services_and_products.minimum_budget
  const resolvedBudget = input.budgetNumeric ?? extractBudgetFromText(inquiry)
  const resolvedTimeline = input.timelineDays ?? extractTimelineDaysFromText(inquiry)

  const hitDisqualifier = input.rules.disqualifiers.find(d => lower.includes(d.toLowerCase()))
  if (hitDisqualifier) {
    evidence.push(`Matched configured disqualifier: "${hitDisqualifier}"`)
    return {
      output: {
        classification: 'unqualified',
        confidence: 0.88,
        extracted_fields: { inquiry },
        missing_information: [],
        evidence,
        requires_human: false,
      },
      validationStatus: 'fallback',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  if (minBudget && resolvedBudget !== undefined) {
    if (resolvedBudget < minBudget) {
      evidence.push(`Budget ${resolvedBudget} is below minimum threshold ${minBudget}`)
      return {
        output: {
          classification: 'unqualified',
          confidence: 0.9,
          extracted_fields: { budgetNumeric: resolvedBudget },
          missing_information: [],
          evidence,
          requires_human: false,
        },
        validationStatus: 'fallback',
        inputTokens: 0,
        outputTokens: 0,
      }
    }
    evidence.push(`Budget ${resolvedBudget} meets minimum threshold ${minBudget}`)
  } else if (minBudget) {
    missing.push('budget')
  }

  if (resolvedTimeline === undefined && !input.answers.timeline) {
    missing.push('timeline')
  } else {
    evidence.push('Timeline provided')
  }

  for (const reqField of input.rules.required_fields) {
    if (input.answers[reqField] === undefined || input.answers[reqField] === '') {
      missing.push(reqField)
    }
  }

  const classification = missing.length === 0 && evidence.length > 0 ? 'qualified' : 'review'
  const confidence = missing.length === 0 ? 0.86 : 0.6

  return {
    output: {
      classification,
      confidence,
      extracted_fields: {
        ...input.answers,
        ...(resolvedBudget !== undefined ? { budgetNumeric: resolvedBudget } : {}),
        ...(resolvedTimeline !== undefined ? { timelineDays: resolvedTimeline } : {}),
      },
      missing_information: Array.from(new Set(missing)),
      evidence: evidence.length ? evidence : ['Initial enquiry received; awaiting criteria confirmation'],
      next_question: missing.length ? `Could you share your ${missing[0]} so we can match you with the right option?` : undefined,
      requires_human: confidence < input.rules.minimum_confidence,
    },
    validationStatus: 'fallback',
    inputTokens: 0,
    outputTokens: 0,
  }
}
