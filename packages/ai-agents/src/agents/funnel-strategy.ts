import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { getAgentSystemPrompt } from '../prompts/registry.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import type { AgentContext } from '../types.ts'

export const funnelStrategyInputSchema = z.object({
  objective: z.string().min(2),
  direction: z.enum(['inbound', 'outbound']),
  channel: z.enum(['web_form', 'web_chat', 'whatsapp', 'instagram', 'messenger', 'meta_lead_ads', 'email', 'multi']).default('whatsapp'),
  industry: z.string().default('General Business'),
})

export const funnelStrategyOutputSchema = z.object({
  suggested_name: z.string(),
  headline: z.string(),
  description: z.string(),
  qualification_questions: z.array(z.string()).min(1),
  follow_up_strategy: z.string(),
  handover_trigger: z.string(),
  requires_client_approval: z.boolean(),
  confidence: z.number().min(0).max(1),
})

export type FunnelStrategyInput = z.infer<typeof funnelStrategyInputSchema>
export type FunnelStrategyOutput = z.infer<typeof funnelStrategyOutputSchema>

export async function runFunnelStrategyAgent(
  ctx: AgentContext,
  rawInput: FunnelStrategyInput
): Promise<{ output: FunnelStrategyOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = funnelStrategyInputSchema.parse(rawInput)
  const businessName = ctx.businessDna?.business_profile.business_name ?? 'Your Business'

  if (ctx.provider) {
    try {
      const res = await generateValidated(ctx.provider, {
        model: ctx.model,
        systemPrompt: getAgentSystemPrompt('funnel-strategy'),
        input: { ...input, businessName, dna: ctx.businessDna ?? null },
        outputSchema: funnelStrategyOutputSchema,
        timeoutMs: 25000,
        maxRetries: 1,
        thinking: ctx.thinkingProfile ?? resolveAgentThinkingProfile('funnel-strategy', ctx, input),
      })
      return {
        output: { ...res.output, requires_client_approval: input.direction === 'outbound' ? true : res.output.requires_client_approval },
        validationStatus: 'validated',
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
      }
    } catch {
      // Deterministic fallback
    }
  }

  return {
    output: {
      suggested_name: `${businessName} — ${input.direction === 'outbound' ? 'Reactivation' : 'Enquiry'} (${input.channel})`,
      headline: input.direction === 'outbound'
        ? `Reconnect with ${businessName}`
        : `Get Qualified & Book with ${businessName}`,
      description: `AI-guided ${input.direction} funnel for ${input.objective}.`,
      qualification_questions: [
        'Which service or package are you most interested in?',
        'What is your preferred timeline?',
        'What budget range works best for you?',
      ],
      follow_up_strategy: input.direction === 'outbound'
        ? 'Single personalized outreach + 48h gentle check-in; stop immediately on reply or opt-out.'
        : 'Instant welcome reply (<60s), 24h nudge if unanswered, 72h value check-in.',
      handover_trigger: 'Escalate to human advisor when confidence < 0.65 or prospect requests a human.',
      requires_client_approval: input.direction === 'outbound',
      confidence: ctx.dnaApproved ? 0.88 : 0.7,
    },
    validationStatus: 'fallback',
    inputTokens: 0,
    outputTokens: 0,
  }
}
