import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { AGENT_PROMPTS } from '../prompts/registry.ts'
import { sanitizeUntrustedText } from '../policies/guardrails.ts'
import type { AgentContext } from '../types.ts'

export const businessAnalysisInputSchema = z.object({
  businessName: z.string().min(1),
  industry: z.string().default('General Business'),
  websiteUrl: z.string().optional(),
  websiteText: z.string().default(''),
  documentTexts: z.array(z.object({ title: z.string(), content: z.string() })).default([]),
})

export const businessAnalysisOutputSchema = z.object({
  offerings: z.array(z.string()),
  target_audience: z.string(),
  pricing_notes: z.string(),
  suggested_questions: z.array(z.string()),
  missing_information: z.array(z.string()),
  conflicts: z.array(z.string()),
  requires_client_approval: z.literal(true),
  confidence: z.number().min(0).max(1),
})

export type BusinessAnalysisInput = z.infer<typeof businessAnalysisInputSchema>
export type BusinessAnalysisOutput = z.infer<typeof businessAnalysisOutputSchema>

export async function runBusinessAnalysisAgent(
  ctx: AgentContext,
  rawInput: BusinessAnalysisInput
): Promise<{ output: BusinessAnalysisOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = businessAnalysisInputSchema.parse(rawInput)
  const sanitizedDocs = input.documentTexts.map(d => ({ title: d.title, content: sanitizeUntrustedText(d.content, 2000) }))
  const sanitizedSite = sanitizeUntrustedText(input.websiteText, 4000)

  if (ctx.provider) {
    try {
      const res = await generateValidated(ctx.provider, {
        model: ctx.model,
        systemPrompt: AGENT_PROMPTS['business-analysis'].system,
        input: { ...input, websiteText: sanitizedSite, documentTexts: sanitizedDocs },
        outputSchema: businessAnalysisOutputSchema,
        timeoutMs: 25000,
        maxRetries: 1,
      })
      return {
        output: { ...res.output, requires_client_approval: true },
        validationStatus: 'validated',
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
      }
    } catch {
      // Fall through to deterministic extraction
    }
  }

  const missing: string[] = []
  if (!sanitizedSite && sanitizedDocs.length === 0) missing.push('Website content or supporting documents')
  if (!ctx.businessDna?.required_integrations.booking_url) missing.push('Calendar or booking preference')
  if (!ctx.businessDna?.services_and_products.minimum_budget) missing.push('Minimum budget / eligibility criteria')

  const offerings = ctx.businessDna?.services_and_products.offerings.length
    ? ctx.businessDna.services_and_products.offerings
    : [`${input.businessName} Core Consultation`, `${input.industry} Service Package`]

  return {
    output: {
      offerings,
      target_audience: ctx.businessDna?.target_customer.ideal_customer_profile || `Prospective ${input.industry} clients`,
      pricing_notes: ctx.businessDna?.services_and_products.pricing_notes || 'Verify pricing tiers with client before publishing.',
      suggested_questions: [
        'What specific service or outcome are you looking for?',
        'What is your target timeline to get started?',
        'What budget range have you allocated for this?',
      ],
      missing_information: missing,
      conflicts: [],
      requires_client_approval: true,
      confidence: sanitizedSite || sanitizedDocs.length > 0 ? 0.82 : 0.58,
    },
    validationStatus: 'fallback',
    inputTokens: 0,
    outputTokens: 0,
  }
}
