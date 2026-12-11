import { z } from 'zod'
import type { AgentContext } from '../types.ts'

export const bookingAssistantInputSchema = z.object({
  leadName: z.string(),
  bookingMode: z.enum(['connected_calendar', 'manual']),
  availableSlots: z.array(z.string()).default([]),
  requestedSlot: z.string().optional(),
  timezone: z.string().default('UTC'),
})

export const bookingAssistantOutputSchema = z.object({
  action: z.enum(['offer_slots', 'create_confirmed_booking', 'create_pending_request', 'request_preferred_time']),
  booking_status_to_set: z.enum(['confirmed', 'pending']).optional(),
  reply_text: z.string(),
  offered_slots: z.array(z.string()),
  requires_human_confirmation: z.boolean(),
  confidence: z.number().min(0).max(1),
})

export type BookingAssistantInput = z.infer<typeof bookingAssistantInputSchema>
export type BookingAssistantOutput = z.infer<typeof bookingAssistantOutputSchema>

export async function runBookingAssistantAgent(
  ctx: AgentContext,
  rawInput: BookingAssistantInput
): Promise<{ output: BookingAssistantOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = bookingAssistantInputSchema.parse(rawInput)
  const businessName = ctx.businessDna?.business_profile.business_name ?? 'our team'

  if (input.bookingMode === 'connected_calendar') {
    if (input.requestedSlot && input.availableSlots.includes(input.requestedSlot)) {
      return {
        output: {
          action: 'create_confirmed_booking',
          booking_status_to_set: 'confirmed',
          reply_text: `Great — I have requested your ${input.requestedSlot} (${input.timezone}) slot with ${businessName}. You will receive a calendar confirmation shortly.`,
          offered_slots: [],
          requires_human_confirmation: false,
          confidence: 0.94,
        },
        validationStatus: 'validated',
        inputTokens: 0,
        outputTokens: 0,
      }
    }
    if (input.availableSlots.length > 0) {
      return {
        output: {
          action: 'offer_slots',
          reply_text: `Here are the next available times with ${businessName} (${input.timezone}): ${input.availableSlots.slice(0, 3).join(', ')}. Which works best?`,
          offered_slots: input.availableSlots.slice(0, 3),
          requires_human_confirmation: false,
          confidence: 0.9,
        },
        validationStatus: 'validated',
        inputTokens: 0,
        outputTokens: 0,
      }
    }
  }

  // Mode B (manual) OR connected_calendar with no pre-fetched slots: never invent slots or mark confirmed!
  if (input.requestedSlot) {
    return {
      output: {
        action: 'create_pending_request',
        booking_status_to_set: 'pending',
        reply_text: `Thank you, ${input.leadName}. We have noted your preferred time (${input.requestedSlot}, ${input.timezone}) as a pending request. A team member from ${businessName} will confirm your appointment shortly.`,
        offered_slots: [],
        requires_human_confirmation: true,
        confidence: 0.92,
      },
      validationStatus: 'validated',
      inputTokens: 0,
      outputTokens: 0,
    }
  }

  return {
    output: {
      action: 'request_preferred_time',
      reply_text: `Hi ${input.leadName}, what day and time window (${input.timezone}) would you prefer for your appointment with ${businessName}?`,
      offered_slots: [],
      requires_human_confirmation: true,
      confidence: 0.88,
    },
    validationStatus: 'validated',
    inputTokens: 0,
    outputTokens: 0,
  }
}
