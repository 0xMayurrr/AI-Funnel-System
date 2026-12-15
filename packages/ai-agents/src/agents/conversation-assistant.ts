import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { getAgentSystemPrompt } from '../prompts/registry.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import { sanitizeUntrustedText } from '../policies/guardrails.ts'
import type { AgentContext } from '../types.ts'

export const conversationAssistantInputSchema = z.object({
  leadName: z.string(),
  channel: z.enum(['web_form', 'web_chat', 'whatsapp', 'instagram', 'messenger', 'email']).default('whatsapp'),
  direction: z.enum(['inbound', 'outbound']).default('inbound'),
  latestMessage: z.string().min(1),
  history: z.array(z.object({ sender_type: z.string(), content: z.string() })).default([]),
  optedOut: z.boolean().default(false),
})

export const conversationAssistantOutputSchema = z.object({
  reply_text: z.string().min(1),
  intent: z.enum(['enquiry', 'pricing_question', 'booking_request', 'objection', 'opt_out', 'human_request', 'general']),
  extracted_fields: z.record(z.string(), z.unknown()),
  objections_detected: z.array(z.string()),
  buying_signals: z.array(z.string()),
  booking_intent: z.boolean(),
  opt_out_detected: z.boolean(),
  requires_human: z.boolean(),
  handover_reason: z.string().optional(),
  confidence: z.number().min(0).max(1),
})

export type ConversationAssistantInput = z.input<typeof conversationAssistantInputSchema>
export type ConversationAssistantOutput = z.infer<typeof conversationAssistantOutputSchema>

export async function runConversationAssistantAgent(
  ctx: AgentContext,
  rawInput: ConversationAssistantInput
): Promise<{ output: ConversationAssistantOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = conversationAssistantInputSchema.parse(rawInput)
  const msg = sanitizeUntrustedText(input.latestMessage, 2000)
  const lower = msg.toLowerCase()

  // Hard deterministic opt-out & human-request detection before any LLM call
  const optOutDetected = input.optedOut || /\b(stop|unsubscribe|opt out|do not contact|remove me)\b/i.test(lower)
  if (optOutDetected) {
    return {
      output: {
        reply_text: 'Understood — we have removed you from follow-up messages. Reach out anytime if you need assistance.',
        intent: 'opt_out',
        extracted_fields: {},
        objections_detected: [],
        buying_signals: [],
        booking_intent: false,
        opt_out_detected: true,
        requires_human: false,
        confidence: 0.99,
      },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  const humanRequested = /\b(human|agent|representative|person|speak to someone|call me)\b/i.test(lower)
  if (humanRequested) {
    return {
      output: {
        reply_text: `Certainly, ${input.leadName}. I am connecting you with a member of our team who will follow up with you shortly.`,
        intent: 'human_request',
        extracted_fields: {},
        objections_detected: [],
        buying_signals: [],
        booking_intent: false,
        opt_out_detected: false,
        requires_human: true,
        handover_reason: 'Prospect explicitly requested a human advisor.',
        confidence: 0.97,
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
        systemPrompt: [
          getAgentSystemPrompt('conversation-assistant'),
          ctx.businessDna ? `Approved Business DNA: ${JSON.stringify(ctx.businessDna)}` : '',
          ctx.knowledgeSnippets?.length ? `Approved Knowledge: ${JSON.stringify(ctx.knowledgeSnippets.slice(0, 5))}` : '',
        ].filter(Boolean).join('\n\n'),
        input: { ...input, latestMessage: msg },
        outputSchema: conversationAssistantOutputSchema,
        timeoutMs: 25000,
        maxRetries: 1,
        thinking: ctx.thinkingProfile ?? resolveAgentThinkingProfile('conversation-assistant', ctx, input),
      })
      return {
        output: res.output,
        validationStatus: 'validated',
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
      }
    } catch {
      // Fall through to deterministic reply
    }
  }

  const businessName = ctx.businessDna?.business_profile.business_name ?? 'our team'
  const bookingIntent = /\b(book|schedule|appointment|slot|visit|meeting|demo|consult)\b/i.test(lower)
  const pricingIntent = /\b(price|pricing|cost|fee|budget|how much)\b/i.test(lower)

  return {
    output: {
      reply_text: bookingIntent
        ? `Thanks ${input.leadName}! We would be happy to arrange an appointment with ${businessName}. What day and time window works best for you?`
        : pricingIntent
          ? `Thanks for asking, ${input.leadName}. Pricing with ${businessName} depends on your exact scope (${ctx.businessDna?.services_and_products.pricing_notes || 'tailored packages available'}). Could you share your requirements and target timeline?`
          : `Hi ${input.leadName}, thanks for reaching out to ${businessName}! Could you share a bit more about what you are looking for and your target timeline?`,
      intent: bookingIntent ? 'booking_request' : pricingIntent ? 'pricing_question' : 'enquiry',
      extracted_fields: {},
      objections_detected: [],
      buying_signals: bookingIntent ? ['Requested appointment or consultation'] : [],
      booking_intent: bookingIntent,
      opt_out_detected: false,
      requires_human: false,
      confidence: 0.78,
    },
    validationStatus: 'fallback',
    inputTokens: 0,
    outputTokens: 0,
  }
}
