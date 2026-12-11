/**
 * Modular AI Growth Engine Orchestration (LangGraph-compatible StateGraph pattern)
 * Coordinates: Intake -> Knowledge Retrieval -> AI Qualification -> Booking / Follow-up / Recovery -> Handover
 * Supports configurable OpenAI models without coupling domain logic to a single transport.
 */

export type GrowthEngineNode =
  | 'intake_normalize'
  | 'knowledge_retrieval'
  | 'ai_qualify_and_score'
  | 'route_decision'
  | 'schedule_booking'
  | 'followup_and_recovery'
  | 'human_handover'

export interface GrowthGraphState {
  workspaceId: string
  leadId: string
  packageCode: 'starter' | 'growth' | 'scale'
  model: string
  channel: 'web' | 'whatsapp' | 'voice' | 'email'
  inputMessage: string
  knowledgeHits: string[]
  score: number
  classification: 'qualified' | 'unqualified' | 'review'
  nextNode: GrowthEngineNode
  trace: Array<{ node: GrowthEngineNode; status: 'completed' | 'skipped' | 'simulated'; detail: string }>
}

export interface GrowthEngineConfig {
  model: string
  orchestration_mode: 'langgraph_state_graph' | 'single_pass'
  qualification_threshold: number
  auto_book_threshold: number
  confidence_threshold: number
  system_instructions: string
  noshow_recovery_enabled: boolean
  reactivation_enabled: boolean
  voice_receptionist_enabled: boolean
}

export const DEFAULT_GROWTH_ENGINE_CONFIG: GrowthEngineConfig = {
  model: 'gpt-4o-mini',
  orchestration_mode: 'langgraph_state_graph',
  qualification_threshold: 65,
  auto_book_threshold: 80,
  confidence_threshold: 0.72,
  system_instructions: 'Qualify leads strictly using approved Business DNA rules. Never invent pricing, inventory, or legal guarantees.',
  noshow_recovery_enabled: true,
  reactivation_enabled: true,
  voice_receptionist_enabled: true,
}

export function planGrowthGraphExecution(
  state: Pick<GrowthGraphState, 'workspaceId' | 'leadId' | 'packageCode' | 'model' | 'channel' | 'inputMessage' | 'knowledgeHits' | 'score'>,
  config: GrowthEngineConfig
): GrowthGraphState {
  const classification: GrowthGraphState['classification'] =
    state.score >= config.qualification_threshold
      ? 'qualified'
      : state.score >= 45
        ? 'review'
        : 'unqualified'

  const nextNode: GrowthEngineNode =
    classification === 'qualified' && state.score >= config.auto_book_threshold
      ? 'schedule_booking'
      : classification === 'review'
        ? 'human_handover'
        : 'followup_and_recovery'

  const trace: GrowthGraphState['trace'] = [
    {
      node: 'intake_normalize',
      status: 'completed',
      detail: `Normalized ${state.channel} enquiry (${state.inputMessage.slice(0, 60)}...)`,
    },
    {
      node: 'knowledge_retrieval',
      status: 'completed',
      detail: `Retrieved ${state.knowledgeHits.length} approved Business DNA knowledge chunk(s)`,
    },
    {
      node: 'ai_qualify_and_score',
      status: 'completed',
      detail: `Evaluated with ${state.model} (${config.orchestration_mode}): score ${state.score}/100 -> ${classification}`,
    },
    {
      node: 'route_decision',
      status: 'completed',
      detail: `Routed to ${nextNode}`,
    },
  ]

  return {
    ...state,
    classification,
    nextNode,
    trace,
  }
}
