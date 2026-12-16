import { Annotation, END, START, StateGraph } from '@langchain/langgraph/web'
import type { ThinkingProfile } from '../../../ai-core/src/index.ts'
import { AGENT_PROMPTS, AGENT_REGISTRY } from '../prompts/registry.ts'
import { assertAgentPolicy } from '../policies/guardrails.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import { runBusinessAnalysisAgent, type BusinessAnalysisInput, type BusinessAnalysisOutput } from '../agents/business-analysis.ts'
import { runFunnelStrategyAgent, type FunnelStrategyInput, type FunnelStrategyOutput } from '../agents/funnel-strategy.ts'
import { runLeadQualificationAgent, type LeadQualificationInput, type LeadQualificationOutput } from '../agents/lead-qualification.ts'
import { runLeadScoringAgent, type LeadScoringInput, type LeadScoringOutput } from '../agents/lead-scoring.ts'
import { runConversationAssistantAgent, type ConversationAssistantInput, type ConversationAssistantOutput } from '../agents/conversation-assistant.ts'
import { runFollowUpStrategyAgent, type FollowUpStrategyInput, type FollowUpStrategyOutput } from '../agents/follow-up-strategy.ts'
import { runBookingAssistantAgent, type BookingAssistantInput, type BookingAssistantOutput } from '../agents/booking-assistant.ts'
import { runNoShowRecoveryAgent, type NoShowRecoveryInput, type NoShowRecoveryOutput } from '../agents/no-show-recovery.ts'
import type { AgentContext, AgentExecutionRecord, AgentName, AgentRegistryEntry, AgentTraceStep } from '../types.ts'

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

type AgentMeta = { leadId?: string; conversationId?: string; optedOut?: boolean }
type RawAgentResult = { output: unknown; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }
type AgentRunner = (ctx: AgentContext, input: any) => Promise<RawAgentResult>

const AGENT_RUNNERS: Record<AgentName, AgentRunner> = {
  'business-analysis': runBusinessAnalysisAgent,
  'funnel-strategy': runFunnelStrategyAgent,
  'lead-qualification': runLeadQualificationAgent,
  'lead-scoring': runLeadScoringAgent,
  'conversation-assistant': runConversationAssistantAgent,
  'follow-up-strategy': runFollowUpStrategyAgent,
  'booking-assistant': runBookingAssistantAgent,
  'no-show-recovery': runNoShowRecoveryAgent,
}

const AgentExecutionState = Annotation.Root({
  agentName: Annotation<AgentName>,
  ctx: Annotation<AgentContext>,
  input: Annotation<unknown>,
  meta: Annotation<AgentMeta | undefined>,
  startedAt: Annotation<number>,
  thinkingProfile: Annotation<ThinkingProfile | undefined>,
  result: Annotation<RawAgentResult | undefined>,
  trace: Annotation<AgentTraceStep[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  record: Annotation<AgentExecutionRecord | undefined>,
})

type ExecutionGraphState = typeof AgentExecutionState.State

function makeAgentNode(name: AgentName) {
  const runner = AGENT_RUNNERS[name]
  return async (state: ExecutionGraphState) => {
    const nodeStart = Date.now()
    const calibratedCtx: AgentContext = state.thinkingProfile
      ? { ...state.ctx, thinkingProfile: state.thinkingProfile }
      : state.ctx
    const result = await runner(calibratedCtx, state.input)
    return {
      result,
      trace: [{
        node: name,
        status: 'completed' as const,
        detail: `Executed ${name} (${result.validationStatus})`,
        durationMs: Math.max(1, Date.now() - nodeStart),
      }],
    }
  }
}

function buildAgentExecutionGraph() {
  const agentNames = Object.keys(AGENT_RUNNERS) as AgentName[]
  const routeMap = Object.fromEntries(agentNames.map(n => [n, n])) as Record<AgentName, AgentName>

  return new StateGraph(AgentExecutionState)
    .addNode('policy_guard', (state: ExecutionGraphState) => {
      assertAgentPolicy(state.agentName, state.ctx, { optedOut: state.meta?.optedOut })
      return {
        trace: [{
          node: 'policy_guard',
          status: 'completed' as const,
          detail: `Policy verified for ${state.agentName} (depth=${state.ctx.callDepth ?? 0})`,
        }],
      }
    })
    .addNode('thinking_budget_router', (state: ExecutionGraphState) => {
      const profile = resolveAgentThinkingProfile(
        state.agentName,
        state.ctx,
        (state.input && typeof state.input === 'object') ? state.input as Record<string, unknown> : undefined
      )
      return {
        thinkingProfile: profile,
        trace: [{
          node: 'thinking_budget_router',
          status: 'completed' as const,
          detail: `effort=${profile.effort}, budget=${profile.budgetTokens} (${profile.reason})`,
        }],
      }
    })
    .addNode('business-analysis', makeAgentNode('business-analysis'))
    .addNode('funnel-strategy', makeAgentNode('funnel-strategy'))
    .addNode('lead-qualification', makeAgentNode('lead-qualification'))
    .addNode('lead-scoring', makeAgentNode('lead-scoring'))
    .addNode('conversation-assistant', makeAgentNode('conversation-assistant'))
    .addNode('follow-up-strategy', makeAgentNode('follow-up-strategy'))
    .addNode('booking-assistant', makeAgentNode('booking-assistant'))
    .addNode('no-show-recovery', makeAgentNode('no-show-recovery'))
    .addNode('finalize_record', (state: ExecutionGraphState) => {
      if (!state.result) {
        throw new Error(`LangGraph agent node "${state.agentName}" produced no result.`)
      }
      const entry = AGENT_REGISTRY.find(a => a.name === state.agentName)
      const confidence =
        typeof (state.result.output as { confidence?: unknown })?.confidence === 'number'
          ? (state.result.output as { confidence: number }).confidence
          : 0.8

      const finalTrace: AgentTraceStep[] = [
        ...state.trace,
        {
          node: 'finalize_record',
          status: 'completed',
          detail: `Recorded ${state.result.validationStatus} execution (confidence=${confidence})`,
        },
      ]

      const record: AgentExecutionRecord = {
        id: crypto.randomUUID(),
        threadId: `${state.ctx.workspaceId}:${state.meta?.leadId ?? state.meta?.conversationId ?? state.agentName}`,
        workspaceId: state.ctx.workspaceId,
        agentName: state.agentName,
        agentVersion: entry?.version ?? '1.0.0',
        promptVersion: AGENT_PROMPTS[state.agentName].version,
        model: state.ctx.model,
        dnaVersion: state.ctx.dnaVersion ?? null,
        leadId: state.meta?.leadId,
        conversationId: state.meta?.conversationId,
        output: state.result.output,
        confidence,
        inputTokens: state.result.inputTokens,
        outputTokens: state.result.outputTokens,
        latencyMs: Math.max(1, Date.now() - state.startedAt),
        validationStatus: state.result.validationStatus,
        executionMode: state.ctx.provider && state.result.validationStatus === 'validated' && (state.result.inputTokens > 0 || state.result.outputTokens > 0)
          ? 'live_ai'
          : 'deterministic_fallback',
        orchestrationEngine: 'langgraph',
        thinkingEffort: state.thinkingProfile?.effort,
        thinkingBudgetTokens: state.thinkingProfile?.budgetTokens,
        graphTrace: finalTrace,
        toolsUsed: entry?.allowedTools ?? [],
        createdAt: new Date().toISOString(),
      }
      return {
        trace: [{ node: 'finalize_record', status: 'completed' as const, detail: record.executionMode }],
        record,
      }
    })
    .addEdge(START, 'policy_guard')
    .addEdge('policy_guard', 'thinking_budget_router')
    .addConditionalEdges(
      'thinking_budget_router',
      (state: ExecutionGraphState) => {
        if (!(state.agentName in AGENT_RUNNERS)) {
          throw new Error(`Unknown AI agent: ${String(state.agentName)}`)
        }
        return state.agentName
      },
      routeMap
    )
    .addEdge('business-analysis', 'finalize_record')
    .addEdge('funnel-strategy', 'finalize_record')
    .addEdge('lead-qualification', 'finalize_record')
    .addEdge('lead-scoring', 'finalize_record')
    .addEdge('conversation-assistant', 'finalize_record')
    .addEdge('follow-up-strategy', 'finalize_record')
    .addEdge('booking-assistant', 'finalize_record')
    .addEdge('no-show-recovery', 'finalize_record')
    .addEdge('finalize_record', END)
    .compile()
}

const compiledAgentGraph = buildAgentExecutionGraph()

export function getAgentRegistry(): AgentRegistryEntry[] {
  return AGENT_REGISTRY
}

export async function executeAgent<K extends AgentName>(
  agentName: K,
  ctx: AgentContext,
  input: AgentInputMap[K],
  meta?: AgentMeta
): Promise<AgentExecutionRecord<AgentOutputMap[K]>> {
  const finalState = await compiledAgentGraph.invoke({
    agentName,
    ctx,
    input,
    meta,
    startedAt: Date.now(),
    thinkingProfile: undefined,
    result: undefined,
    trace: [],
    record: undefined,
  })

  if (!finalState.record) {
    throw new Error(`LangGraph execution failed to produce an execution record for ${agentName}.`)
  }
  return finalState.record as AgentExecutionRecord<AgentOutputMap[K]>
}
