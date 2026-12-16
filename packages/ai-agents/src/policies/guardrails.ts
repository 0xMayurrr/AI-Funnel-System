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

export type AgentPolicyErrorCode =
  | 'CALL_DEPTH_EXCEEDED'
  | 'CONTACT_OPTED_OUT'
  | 'DNA_MISSING'
  | 'DNA_UNAPPROVED'
  | 'DNA_REVOKED'
  | 'DNA_VERSION_MISSING'
  | 'DNA_WORKSPACE_MISMATCH'

export class AgentPolicyError extends Error {
  readonly status: 400 | 403 | 409
  readonly code: AgentPolicyErrorCode

  constructor(message: string, code: AgentPolicyErrorCode, status: 400 | 403 | 409 = 409) {
    super(message)
    this.name = 'AgentPolicyError'
    this.code = code
    this.status = status
  }
}

export const DNA_DEPENDENT_AGENTS: ReadonlyArray<AgentName> = [
  'conversation-assistant',
  'funnel-strategy',
  'lead-qualification',
  'lead-scoring',
  'follow-up-strategy',
  'booking-assistant',
  'no-show-recovery',
]

export function assertAgentPolicy(agentName: AgentName, ctx: AgentContext, opts?: { optedOut?: boolean }): void {
  const depth = ctx.callDepth ?? 0
  const maxDepth = ctx.maxCallDepth ?? 3
  if (depth > maxDepth) {
    throw new AgentPolicyError(
      `Circular or excessive agent call depth (${depth}) blocked for ${agentName}.`,
      'CALL_DEPTH_EXCEEDED',
      400
    )
  }
  if (opts?.optedOut) {
    throw new AgentPolicyError(
      `Opted-out contact cannot be processed for outbound outreach by ${agentName}.`,
      'CONTACT_OPTED_OUT',
      409
    )
  }
  if (DNA_DEPENDENT_AGENTS.includes(agentName)) {
    if (ctx.dnaStatus === 'changes_requested' || ctx.dnaStatus === 'revoked') {
      throw new AgentPolicyError(
        `Agent "${agentName}" blocked: Business DNA approval is "${ctx.dnaStatus}".`,
        'DNA_REVOKED',
        409
      )
    }
    if (!ctx.businessDna) {
      throw new AgentPolicyError(
        `Agent "${agentName}" requires approved Business DNA, but none is present.`,
        'DNA_MISSING',
        409
      )
    }
    if (!ctx.dnaApproved) {
      throw new AgentPolicyError(
        `Agent "${agentName}" requires approved Business DNA. Current DNA is pending approval.`,
        'DNA_UNAPPROVED',
        409
      )
    }
    if (typeof ctx.dnaVersion !== 'number' || !Number.isInteger(ctx.dnaVersion) || ctx.dnaVersion < 1) {
      throw new AgentPolicyError(
        `Agent "${agentName}" requires a valid approved Business DNA version.`,
        'DNA_VERSION_MISSING',
        409
      )
    }
    if (!ctx.dnaWorkspaceId || ctx.dnaWorkspaceId !== ctx.workspaceId) {
      throw new AgentPolicyError(
        `Agent "${agentName}" blocked: Business DNA workspace ownership mismatch.`,
        'DNA_WORKSPACE_MISMATCH',
        403
      )
    }
  }
}
