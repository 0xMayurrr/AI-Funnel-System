import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { getAgentSystemPrompt } from '../prompts/registry.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import type { AgentContext } from '../types.ts'

export const followUpStrategyInputSchema = z.object({
  leadName: z.string(),
  stage: z.string(),
  hoursSinceLastReply: z.number().nonnegative().default(24),
  channel: z.enum(['email', 'whatsapp']).default('email'),
  optedOut: z.boolean().default(false),
  hasConfirmedAppointment: z.boolean().default(false),
  attemptsSoFar: z.number().int().nonnegative().default(0),
})

export const followUpStrategyOutputSchema = z.object({
  should_send: z.boolean(),
  stop_reason: z.string().optional(),
  recommended_channel: z.enum(['email', 'whatsapp']),
  delay_minutes: z.number().int().nonnegative(),
  subject: z.string().optional(),
  message_body: z.string(),
  confidence: z.number().min(0).max(1),
})

export type FollowUpStrategyInput = z.infer<typeof followUpStrategyInputSchema>
export type FollowUpStrategyOutput = z.infer<typeof followUpStrategyOutputSchema>

export async function runFollowUpStrategyAgent(
  ctx: AgentContext,
  rawInput: FollowUpStrategyInput
): Promise<{ output: FollowUpStrategyOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = followUpStrategyInputSchema.parse(rawInput)
  const businessName = ctx.businessDna?.business_profile.business_name ?? 'our team'

  if (input.optedOut) {
    return {
      output: { should_send: false, stop_reason: 'opted_out', recommended_channel: input.channel, delay_minutes: 0, message_body: '', confidence: 1 },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  if (input.hasConfirmedAppointment) {
    return {
      output: { should_send: false, stop_reason: 'appointment_already_confirmed', recommended_channel: input.channel, delay_minutes: 0, message_body: '', confidence: 1 },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  if (input.attemptsSoFar >= 5) {
    return {
      output: { should_send: false, stop_reason: 'frequency_cap_reached', recommended_channel: input.channel, delay_minutes: 0, message_body: '', confidence: 0.95 },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  const delayMinutes = input.hoursSinceLastReply < 1 ? 60 : input.attemptsSoFar === 0 ? 15 : 1440

  if (ctx.provider && ctx.dnaApproved) {
    try {
      const res = await generateValidated(ctx.provider, {
        model: ctx.model,
        systemPrompt: getAgentSystemPrompt('follow-up-strategy'),
        input: { ...input, businessName, delayMinutes, dna: ctx.businessDna ?? null },
        outputSchema: followUpStrategyOutputSchema,
        timeoutMs: 20000,
        maxRetries: 1,
        thinking: ctx.thinkingProfile ?? resolveAgentThinkingProfile('follow-up-strategy', ctx, input),
      })
      return {
        output: { ...res.output, should_send: true, recommended_channel: input.channel },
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
      should_send: true,
      recommended_channel: input.channel,
      delay_minutes: delayMinutes,
      subject: input.channel === 'email' ? `Quick check-in from ${businessName}` : undefined,
      message_body: `Hi ${input.leadName}, following up on your enquiry with ${businessName}. Would you like to share any questions or pick a time to connect?`,
      confidence: 0.85,
    },
    validationStatus: 'validated',
    inputTokens: 0,
    outputTokens: 0,
  }
}
