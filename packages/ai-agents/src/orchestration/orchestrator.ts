import { AGENT_PROMPTS, AGENT_REGISTRY } from '../prompts/registry.ts'
import { assertAgentPolicy } from '../policies/guardrails.ts'
import { runBusinessAnalysisAgent, type BusinessAnalysisInput, type BusinessAnalysisOutput } from '../agents/business-analysis.ts'
import { runFunnelStrategyAgent, type FunnelStrategyInput, type FunnelStrategyOutput } from '../agents/funnel-strategy.ts'
import { runLeadQualificationAgent, type LeadQualificationInput, type LeadQualificationOutput } from '../agents/lead-qualification.ts'
import { runLeadScoringAgent, type LeadScoringInput, type LeadScoringOutput } from '../agents/lead-scoring.ts'
import { runConversationAssistantAgent, type ConversationAssistantInput, type ConversationAssistantOutput } from '../agents/conversation-assistant.ts'
import { runFollowUpStrategyAgent, type FollowUpStrategyInput, type FollowUpStrategyOutput } from '../agents/follow-up-strategy.ts'
import { runBookingAssistantAgent, type BookingAssistantInput, type BookingAssistantOutput } from '../agents/booking-assistant.ts'
import { runNoShowRecoveryAgent, type NoShowRecoveryInput, type NoShowRecoveryOutput } from '../agents/no-show-recovery.ts'
import type { AgentContext, AgentExecutionRecord, AgentName, AgentRegistryEntry } from '../types.ts'

export type AgentInputMap = {
  'business-analysis': BusinessAnalysisInput
  'funnel-strategy': FunnelStrategyInput
  'lead-qualification': LeadQualificationInput
  'lead-scoring': LeadScoringInput
  'conversation-assistant': ConversationAssistantInput
  'follow-up-strategy': FollowUpStrategyInput
  'booking-assistant': BookingAssistantInput
  'no-show-recovery': NoShowRecoveryInput
}

export type AgentOutputMap = {
  'business-analysis': BusinessAnalysisOutput
  'funnel-strategy': FunnelStrategyOutput
  'lead-qualification': LeadQualificationOutput
  'lead-scoring': LeadScoringOutput
  'conversation-assistant': ConversationAssistantOutput
  'follow-up-strategy': FollowUpStrategyOutput
  'booking-assistant': BookingAssistantOutput
  'no-show-recovery': NoShowRecoveryOutput
}

export function getAgentRegistry(): AgentRegistryEntry[] {
  return AGENT_REGISTRY
}

export async function executeAgent<K extends AgentName>(
  agentName: K,
  ctx: AgentContext,
  input: AgentInputMap[K],
  meta?: { leadId?: string; conversationId?: string; optedOut?: boolean }
): Promise<AgentExecutionRecord<AgentOutputMap[K]>> {
  assertAgentPolicy(agentName, ctx, { optedOut: meta?.optedOut })
  const start = Date.now()
  const entry = AGENT_REGISTRY.find(a => a.name === agentName)

  let result: { output: AgentOutputMap[K]; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }

  switch (agentName) {
    case 'business-analysis':
      result = (await runBusinessAnalysisAgent(ctx, input as BusinessAnalysisInput)) as typeof result
      break
    case 'funnel-strategy':
      result = (await runFunnelStrategyAgent(ctx, input as FunnelStrategyInput)) as typeof result
      break
    case 'lead-qualification':
      result = (await runLeadQualificationAgent(ctx, input as LeadQualificationInput)) as typeof result
      break
    case 'lead-scoring':
      result = (await runLeadScoringAgent(ctx, input as LeadScoringInput)) as typeof result
      break
    case 'conversation-assistant':
      result = (await runConversationAssistantAgent(ctx, input as ConversationAssistantInput)) as typeof result
      break
    case 'follow-up-strategy':
      result = (await runFollowUpStrategyAgent(ctx, input as FollowUpStrategyInput)) as typeof result
      break
    case 'booking-assistant':
      result = (await runBookingAssistantAgent(ctx, input as BookingAssistantInput)) as typeof result
      break
    case 'no-show-recovery':
      result = (await runNoShowRecoveryAgent(ctx, input as NoShowRecoveryInput)) as typeof result
      break
    default:
      throw new Error(`Unknown AI agent: ${String(agentName)}`)
  }

  const confidence =
    typeof (result.output as { confidence?: unknown })?.confidence === 'number'
      ? (result.output as { confidence: number }).confidence
      : 0.8

  return {
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    agentName,
    agentVersion: entry?.version ?? '1.0.0',
    promptVersion: AGENT_PROMPTS[agentName].version,
    model: ctx.model,
    leadId: meta?.leadId,
    conversationId: meta?.conversationId,
    output: result.output,
    confidence,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    latencyMs: Math.max(1, Date.now() - start),
    validationStatus: result.validationStatus,
    executionMode: ctx.provider && result.validationStatus === 'validated' && (result.inputTokens > 0 || result.outputTokens > 0) ? 'live_ai' : 'deterministic_fallback',
    toolsUsed: entry?.allowedTools ?? [],
    createdAt: new Date().toISOString(),
  }
}
