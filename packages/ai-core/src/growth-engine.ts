import { Annotation, END, START, StateGraph } from '@langchain/langgraph/web'

/**
 * Modular AI Growth Engine Orchestration (LangGraph StateGraph)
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

export type GrowthGraphInput = Pick<
  GrowthGraphState,
  'workspaceId' | 'leadId' | 'packageCode' | 'model' | 'channel' | 'inputMessage' | 'knowledgeHits' | 'score'
>

function computeClassificationAndRoute(
  score: number,
  config: GrowthEngineConfig
): { classification: GrowthGraphState['classification']; nextNode: GrowthEngineNode } {
  const classification: GrowthGraphState['classification'] =
    score >= config.qualification_threshold
      ? 'qualified'
      : score >= 45
        ? 'review'
        : 'unqualified'

  const nextNode: GrowthEngineNode =
    classification === 'qualified' && score >= config.auto_book_threshold
      ? 'schedule_booking'
      : classification === 'review'
        ? 'human_handover'
        : 'followup_and_recovery'

  return { classification, nextNode }
}

export function planGrowthGraphExecution(
  state: GrowthGraphInput,
  config: GrowthEngineConfig
): GrowthGraphState {
  const { classification, nextNode } = computeClassificationAndRoute(state.score, config)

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

const GrowthGraphAnnotation = Annotation.Root({
  workspaceId: Annotation<string>,
  leadId: Annotation<string>,
  packageCode: Annotation<'starter' | 'growth' | 'scale'>,
  model: Annotation<string>,
  channel: Annotation<'web' | 'whatsapp' | 'voice' | 'email'>,
  inputMessage: Annotation<string>,
  knowledgeHits: Annotation<string[]>,
  score: Annotation<number>,
  config: Annotation<GrowthEngineConfig>,
  classification: Annotation<GrowthGraphState['classification']>,
  nextNode: Annotation<GrowthEngineNode>,
  trace: Annotation<GrowthGraphState['trace']>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
})

type InternalGrowthState = typeof GrowthGraphAnnotation.State

function buildGrowthEngineGraph() {
  const graph = new StateGraph(GrowthGraphAnnotation)
    .addNode('intake_normalize', (state: InternalGrowthState) => ({
      inputMessage: state.inputMessage.trim(),
      trace: [{
        node: 'intake_normalize' as const,
        status: 'completed' as const,
        detail: `Normalized ${state.channel} enquiry (${state.inputMessage.slice(0, 60)}...)`,
      }],
    }))
    .addNode('knowledge_retrieval', (state: InternalGrowthState) => ({
      trace: [{
        node: 'knowledge_retrieval' as const,
        status: 'completed' as const,
        detail: `Retrieved ${state.knowledgeHits.length} approved Business DNA knowledge chunk(s)`,
      }],
    }))
    .addNode('ai_qualify_and_score', (state: InternalGrowthState) => {
      const { classification, nextNode } = computeClassificationAndRoute(state.score, state.config)
      return {
        classification,
        nextNode,
        trace: [{
          node: 'ai_qualify_and_score' as const,
          status: 'completed' as const,
          detail: `Evaluated with ${state.model} (${state.config.orchestration_mode}): score ${state.score}/100 -> ${classification}`,
        }],
      }
    })
    .addNode('route_decision', (state: InternalGrowthState) => ({
      trace: [{
        node: 'route_decision' as const,
        status: 'completed' as const,
        detail: `Routed to ${state.nextNode}`,
      }],
    }))
    .addNode('schedule_booking', (state: InternalGrowthState) => ({
      trace: [{
        node: 'schedule_booking' as const,
        status: 'simulated' as const,
        detail: `Prepared calendar booking handoff for lead ${state.leadId} (score >= ${state.config.auto_book_threshold})`,
      }],
    }))
    .addNode('followup_and_recovery', (state: InternalGrowthState) => ({
      trace: [{
        node: 'followup_and_recovery' as const,
        status: state.config.noshow_recovery_enabled || state.config.reactivation_enabled ? ('simulated' as const) : ('skipped' as const),
        detail: state.config.noshow_recovery_enabled || state.config.reactivation_enabled
          ? `Queued automated ${state.channel} nurture/recovery step`
          : 'Follow-up recovery disabled by workspace AI config',
      }],
    }))
    .addNode('human_handover', (state: InternalGrowthState) => ({
      trace: [{
        node: 'human_handover' as const,
        status: 'simulated' as const,
        detail: `Escalated lead ${state.leadId} to human advisor (classification=${state.classification})`,
      }],
    }))
    .addEdge(START, 'intake_normalize')
    .addConditionalEdges(
      'intake_normalize',
      (state: InternalGrowthState) =>
        state.config.orchestration_mode === 'single_pass' ? 'ai_qualify_and_score' : 'knowledge_retrieval',
      {
        knowledge_retrieval: 'knowledge_retrieval',
        ai_qualify_and_score: 'ai_qualify_and_score',
      }
    )
    .addEdge('knowledge_retrieval', 'ai_qualify_and_score')
    .addEdge('ai_qualify_and_score', 'route_decision')
    .addConditionalEdges(
      'route_decision',
      (state: InternalGrowthState) => {
        if (state.nextNode === 'schedule_booking') return 'schedule_booking'
        if (state.nextNode === 'human_handover') return 'human_handover'
        return 'followup_and_recovery'
      },
      {
        schedule_booking: 'schedule_booking',
        human_handover: 'human_handover',
        followup_and_recovery: 'followup_and_recovery',
      }
    )
    .addEdge('schedule_booking', END)
    .addEdge('followup_and_recovery', END)
    .addEdge('human_handover', END)

  return graph.compile()
}

const compiledGrowthGraph = buildGrowthEngineGraph()

export async function executeGrowthGraph(
  state: GrowthGraphInput,
  config: GrowthEngineConfig
): Promise<GrowthGraphState> {
  const finalState = await compiledGrowthGraph.invoke({
    ...state,
    config,
    classification: 'review',
    nextNode: 'followup_and_recovery',
    trace: [],
  })

  return {
    workspaceId: finalState.workspaceId,
    leadId: finalState.leadId,
    packageCode: finalState.packageCode,
    model: finalState.model,
    channel: finalState.channel,
    inputMessage: finalState.inputMessage,
    knowledgeHits: finalState.knowledgeHits,
    score: finalState.score,
    classification: finalState.classification,
    nextNode: finalState.nextNode,
    trace: finalState.trace,
  }
}
