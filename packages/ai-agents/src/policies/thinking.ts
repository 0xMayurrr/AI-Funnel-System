import { resolveThinkingProfile, type ThinkingEffort, type ThinkingProfile } from '../../../ai-core/src/index.ts'
import { loadAgentInstructions } from '../prompts/instructions-loader.ts'
import { AGENT_PROMPTS } from '../prompts/registry.ts'
import type { AgentContext, AgentName } from '../types.ts'

const BASE_AGENT_EFFORT: Record<AgentName, ThinkingEffort> = {
  'business-analysis': 'high',
  'funnel-strategy': 'high',
  'lead-qualification': 'medium',
  'lead-scoring': 'minimal',
  'conversation-assistant': 'medium',
  'follow-up-strategy': 'low',
  'booking-assistant': 'minimal',
  'no-show-recovery': 'low',
}

export function resolveAgentThinkingProfile(
  agentName: AgentName,
  ctx: AgentContext,
  rawInput?: Record<string, unknown>
): ThinkingProfile {
  if (ctx.thinkingProfile) return ctx.thinkingProfile
  if (ctx.thinkingEffort) {
    return resolveThinkingProfile({
      effort: ctx.thinkingEffort,
      reason: `Explicit thinkingEffort override (${ctx.thinkingEffort}) for ${agentName}`,
    })
  }

  const input = rawInput ?? {}
  const parsedInstructions = loadAgentInstructions(agentName, AGENT_PROMPTS[agentName].system)
  let effort: ThinkingEffort = parsedInstructions.defaultEffort ?? BASE_AGENT_EFFORT[agentName]
  let reason = `Default ${effort} profile from ${agentName}/instructions.md`

  if (agentName === 'business-analysis') {
    const websiteText = typeof input.websiteText === 'string' ? input.websiteText : ''
    const docs = Array.isArray(input.documentTexts) ? input.documentTexts : []
    if (!websiteText.trim() && docs.length === 0) {
      effort = 'low'
      reason = 'Empty website/document source text stepped down to low thinking'
    } else if (docs.length >= 2 || websiteText.length > 1500) {
      effort = 'high'
      reason = 'Multi-document or long Business DNA text requires high thinking'
    }
  } else if (agentName === 'funnel-strategy') {
    if (input.direction === 'inbound' && input.channel === 'web_form') {
      effort = 'medium'
      reason = 'Standard inbound web-form funnel calibrated to medium thinking'
    }
  } else if (agentName === 'lead-qualification') {
    const answers = input.answers && typeof input.answers === 'object' ? Object.keys(input.answers as object).length : 0
    const rules = input.rules && typeof input.rules === 'object' ? (input.rules as { disqualifiers?: unknown[] }) : undefined
    const disqualifierCount = Array.isArray(rules?.disqualifiers) ? rules.disqualifiers.length : 0
    if (answers >= 3 || disqualifierCount >= 2) {
      effort = 'high'
      reason = 'Complex multi-field answers/disqualifiers escalated to high thinking'
    } else if (input.budgetNumeric === undefined && input.timelineDays === undefined && !input.serviceInquiry) {
      effort = 'low'
      reason = 'Sparse lead payload stepped down to low thinking'
    }
  } else if (agentName === 'conversation-assistant') {
    const msg = typeof input.latestMessage === 'string' ? input.latestMessage.toLowerCase() : ''
    const historyLen = Array.isArray(input.history) ? input.history.length : 0
    const isOptOutOrHuman = Boolean(input.optedOut) ||
      /\b(stop|unsubscribe|opt out|do not contact|remove me|human|agent|representative|person|speak to someone|call me)\b/i.test(msg)
    if (isOptOutOrHuman) {
      effort = 'minimal'
      reason = 'Deterministic opt-out/handover short-circuit uses minimal (0-token) thinking'
    } else if (historyLen >= 4) {
      effort = 'high'
      reason = 'Multi-turn conversation history (>=4 turns) escalated to high thinking'
    }
  } else if (agentName === 'follow-up-strategy') {
    if (input.optedOut || input.hasConfirmedAppointment || Number(input.attemptsSoFar ?? 0) >= 5) {
      effort = 'minimal'
      reason = 'Stop-condition short-circuit uses minimal thinking'
    }
  } else if (agentName === 'no-show-recovery') {
    if (!input.verifiedNoShow || input.optedOut || Number(input.attemptNumber ?? 1) > 3) {
      effort = 'minimal'
      reason = 'Suppression/max-attempt short-circuit uses minimal thinking'
    }
  } else if (agentName === 'lead-scoring') {
    const signals = Array.isArray(input.buyingSignals) ? input.buyingSignals.length : 0
    const objections = Array.isArray(input.objections) ? input.objections.length : 0
    if (ctx.provider && (signals > 0 || objections > 0)) {
      effort = 'low'
      reason = 'Qualitative buying signals/objections present; calibrated to low thinking'
    }
  }

  return resolveThinkingProfile({ effort, reason })
}
