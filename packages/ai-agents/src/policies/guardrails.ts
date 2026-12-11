import type { AgentContext, AgentName } from '../types.ts'

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s+prompt/i,
  /execute\s+sql/i,
  /drop\s+table/i,
]

export function sanitizeUntrustedText(raw: string, maxLen = 4000): string {
  const trimmed = (raw || '').slice(0, maxLen)
  return INJECTION_PATTERNS.reduce((acc, rx) => acc.replace(rx, '[redacted]'), trimmed)
}

export function assertAgentPolicy(agentName: AgentName, ctx: AgentContext, opts?: { optedOut?: boolean }): void {
  const depth = ctx.callDepth ?? 0
  const maxDepth = ctx.maxCallDepth ?? 3
  if (depth > maxDepth) {
    throw new Error(`Circular or excessive agent call depth (${depth}) blocked for ${agentName}.`)
  }
  if (opts?.optedOut) {
    throw new Error(`Opted-out contact cannot be processed for outbound outreach by ${agentName}.`)
  }
  if (
    ['conversation-assistant', 'funnel-strategy', 'lead-qualification', 'follow-up-strategy', 'booking-assistant', 'no-show-recovery'].includes(agentName) &&
    ctx.businessDna &&
    !ctx.dnaApproved
  ) {
    throw new Error(`Agent "${agentName}" requires approved Business DNA. Current DNA is pending approval.`)
  }
}
