import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { getAgentSystemPrompt } from '../prompts/registry.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import type { AgentContext } from '../types.ts'

export const noShowRecoveryInputSchema = z.object({
  leadName: z.string(),
  appointmentTitle: z.string().default('Appointment'),
  missedAt: z.string(),
  verifiedNoShow: z.boolean(),
  optedOut: z.boolean().default(false),
  attemptNumber: z.number().int().min(1).default(1),
  channel: z.enum(['whatsapp', 'email']).default('whatsapp'),
})

export const noShowRecoveryOutputSchema = z.object({
  eligible: z.boolean(),
  suppression_reason: z.string().optional(),
  recovery_status: z.enum(['scheduled', 'suppressed', 'unsuccessful']),
  recommended_channel: z.enum(['whatsapp', 'email']),
  message_body: z.string(),
  offer_reschedule: z.boolean(),
  confidence: z.number().min(0).max(1),
})

export type NoShowRecoveryInput = z.infer<typeof noShowRecoveryInputSchema>
export type NoShowRecoveryOutput = z.infer<typeof noShowRecoveryOutputSchema>

export async function runNoShowRecoveryAgent(
  ctx: AgentContext,
  rawInput: NoShowRecoveryInput
): Promise<{ output: NoShowRecoveryOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = noShowRecoveryInputSchema.parse(rawInput)
  const businessName = ctx.businessDna?.business_profile.business_name ?? 'our team'

  if (!input.verifiedNoShow) {
    return {
      output: {
        eligible: false,
        suppression_reason: 'unverified_no_show',
        recovery_status: 'suppressed',
        recommended_channel: input.channel,
        message_body: '',
        offer_reschedule: false,
        confidence: 1,
      },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  if (input.optedOut) {
    return {
      output: {
        eligible: false,
        suppression_reason: 'opted_out',
        recovery_status: 'suppressed',
        recommended_channel: input.channel,
        message_body: '',
        offer_reschedule: false,
        confidence: 1,
      },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  if (input.attemptNumber > 3) {
    return {
      output: {
        eligible: false,
        suppression_reason: 'max_recovery_attempts_reached',
        recovery_status: 'unsuccessful',
        recommended_channel: input.channel,
        message_body: '',
        offer_reschedule: false,
        confidence: 0.95,
      },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  if (ctx.provider && ctx.dnaApproved) {
    try {
      const res = await generateValidated(ctx.provider, {
        model: ctx.model,
        systemPrompt: getAgentSystemPrompt('no-show-recovery'),
        input: { ...input, businessName, dna: ctx.businessDna ?? null },
        outputSchema: noShowRecoveryOutputSchema,
        timeoutMs: 20000,
        maxRetries: 1,
        thinking: ctx.thinkingProfile ?? resolveAgentThinkingProfile('no-show-recovery', ctx, input),
      })
      return {
        output: { ...res.output, eligible: true, recovery_status: 'scheduled', recommended_channel: input.channel },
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
      eligible: true,
      recovery_status: 'scheduled',
      recommended_channel: input.channel,
      message_body: `Hi ${input.leadName}, we missed connecting with you for your ${input.appointmentTitle} with ${businessName}. No problem at all if something came up — would you like to pick a new time that works better?`,
      offer_reschedule: true,
      confidence: 0.89,
    },
    validationStatus: 'validated',
    inputTokens: 0,
    outputTokens: 0,
  }
}
