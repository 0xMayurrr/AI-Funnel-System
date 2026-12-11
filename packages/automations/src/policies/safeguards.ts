import type { AutomationPolicyDecision, AutomationPolicyInput } from '../types.ts'

export function isWithinQuietHours(hourUtc: number, startUtc: number, endUtc: number): boolean {
  if (startUtc === endUtc) return false
  if (startUtc < endUtc) return hourUtc >= startUtc && hourUtc < endUtc
  return hourUtc >= startUtc || hourUtc < endUtc
}

export function evaluateAutomationPolicy(input: AutomationPolicyInput): AutomationPolicyDecision {
  if (input.optedOut || input.suppressed) {
    return { allowed: false, deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live', action: 'block', reason: 'contact_opted_out' }
  }

  if (input.channel !== 'internal' && !input.hasConsent) {
    return { allowed: false, deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live', action: 'block', reason: 'missing_channel_consent' }
  }

  if (input.conversationStatus === 'waiting_human' && input.channel !== 'internal') {
    return { allowed: false, deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live', action: 'stop', reason: 'human_handover_active' }
  }

  if (input.hasConfirmedAppointment && input.channel !== 'internal') {
    return { allowed: false, deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live', action: 'stop', reason: 'appointment_already_confirmed' }
  }

  const sent24h = input.messagesSentLast24h ?? 0
  const max24h = input.maxMessagesPer24h ?? 5
  if (input.channel !== 'internal' && sent24h >= max24h) {
    return { allowed: false, deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live', action: 'block', reason: 'frequency_cap_exceeded' }
  }

  if (!input.ignoreQuietHours && input.channel !== 'internal' && input.quietHoursStartUtc !== undefined && input.quietHoursEndUtc !== undefined) {
    const hour = input.currentHourUtc ?? new Date().getUTCHours()
    if (isWithinQuietHours(hour, input.quietHoursStartUtc, input.quietHoursEndUtc)) {
      return { allowed: false, deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live', action: 'defer', reason: 'quiet_hours' }
    }
  }

  return {
    allowed: true,
    deliveryMode: input.isDemoWorkspace ? 'simulated' : 'live',
    action: 'execute',
  }
}
