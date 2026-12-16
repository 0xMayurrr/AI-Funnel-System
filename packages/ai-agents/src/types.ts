import type { AIProvider, ThinkingEffort, ThinkingProfile } from '../../ai-core/src/index.ts'
import type { BusinessDnaInput } from '../../contracts/src/index.ts'

export type AgentName =
  | 'business-analysis'
  | 'funnel-strategy'
  | 'lead-qualification'
  | 'lead-scoring'
  | 'conversation-assistant'
  | 'follow-up-strategy'
  | 'booking-assistant'
  | 'no-show-recovery'

export interface AgentContext {
  workspaceId: string
  actorUserId?: string
  model: string
  provider?: AIProvider
  businessDna?: BusinessDnaInput
  dnaApproved: boolean
  dnaVersion?: number | null
  dnaWorkspaceId?: string
  dnaStatus?: string
  knowledgeSnippets?: Array<{ title: string; content: string }>
  thinkingEffort?: ThinkingEffort
  thinkingProfile?: ThinkingProfile
  callDepth?: number
  maxCallDepth?: number
}

export interface AgentTraceStep {
  node: string
  status: 'completed' | 'skipped'
  detail: string
  durationMs?: number
}

export interface AgentExecutionRecord<TOutput = unknown> {
  id: string
  threadId?: string
  workspaceId: string
  agentName: AgentName
  agentVersion: string
  promptVersion: string
  model: string
  leadId?: string
  conversationId?: string
  output: TOutput
  confidence: number
  inputTokens: number
  outputTokens: number
  latencyMs: number
  validationStatus: 'validated' | 'failed' | 'fallback'
  executionMode: 'live_ai' | 'deterministic_fallback'
  orchestrationEngine?: 'langgraph'
  dnaVersion?: number | null
  thinkingEffort?: ThinkingEffort
  thinkingBudgetTokens?: number
  graphTrace?: AgentTraceStep[]
  toolsUsed: string[]
  createdAt: string
}

export interface AgentRegistryEntry {
  name: AgentName
  displayName: string
  version: string
  promptVersion: string
  responsibility: string
  allowedTools: string[]
  requiresApprovedDna: boolean
}
