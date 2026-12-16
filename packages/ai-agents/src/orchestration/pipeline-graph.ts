import { Annotation, END, START, StateGraph } from '@langchain/langgraph/web'
import { assertAgentPolicy } from '../policies/guardrails.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import { runBusinessAnalysisAgent, type BusinessAnalysisInput, type BusinessAnalysisOutput } from '../agents/business-analysis.ts'
import { runFunnelStrategyAgent, type FunnelStrategyInput, type FunnelStrategyOutput } from '../agents/funnel-strategy.ts'
import { runLeadQualificationAgent, type LeadQualificationInput, type LeadQualificationOutput } from '../agents/lead-qualification.ts'
import { runLeadScoringAgent, type LeadScoringOutput } from '../agents/lead-scoring.ts'
import { runConversationAssistantAgent, type ConversationAssistantOutput } from '../agents/conversation-assistant.ts'
import { runBookingAssistantAgent, type BookingAssistantOutput } from '../agents/booking-assistant.ts'
import { runFollowUpStrategyAgent, type FollowUpStrategyOutput } from '../agents/follow-up-strategy.ts'
import { runNoShowRecoveryAgent, type NoShowRecoveryInput, type NoShowRecoveryOutput } from '../agents/no-show-recovery.ts'
import type { DnaLeadEvaluationResult, QualificationStatus, ScoreBreakdown } from '../../../ai-core/src/dna-qualification.ts'
import type { AgentContext, AgentName, AgentTraceStep } from '../types.ts'

export interface LeadPipelineInput {
  leadId?: string
  conversationId?: string
  leadName: string
  email?: string
  phone?: string
  serviceInquiry: string
  budgetText?: string
  budgetNumeric?: number
  minimumBudget?: number
  location?: string
  timelineText?: string
  timelineDays?: number
  financingStatus?: string
  answers?: Record<string, unknown>
  latestMessage?: string
  channel?: 'web_form' | 'web_chat' | 'whatsapp' | 'instagram' | 'messenger' | 'email'
  bookingMode?: 'connected_calendar' | 'manual'
  availableSlots?: string[]
  requestedSlot?: string
  timezone?: string
  optedOut?: boolean
  hasConfirmedAppointment?: boolean
  autoBookThreshold?: number
  messagesExchanged?: number
  hoursSinceLastActivity?: number
  rules?: LeadQualificationInput['rules']
}

export interface LeadPipelineResult {
  orchestrationEngine: 'langgraph'
  leadId?: string
  conversationId?: string
  qualification?: LeadQualificationOutput
  scoring?: LeadScoringOutput
  qualificationStatus?: QualificationStatus
  qualificationScore?: number
  scoreBreakdown?: ScoreBreakdown
  qualificationReasons?: string[]
  missingInformation?: string[]
  dnaVersion?: number | null
  evaluationId?: string
  dnaEvaluation?: DnaLeadEvaluationResult
  conversation?: ConversationAssistantOutput
  booking?: BookingAssistantOutput
  followUp?: FollowUpStrategyOutput
  nextStep: 'booking' | 'follow_up' | 'human_handover' | 'opt_out_stop'
  trace: AgentTraceStep[]
  totalInputTokens: number
  totalOutputTokens: number
}

function withCalibratedThinking(agentName: AgentName, ctx: AgentContext, input: Record<string, unknown>, depthOffset: number): AgentContext {
  return {
    ...ctx,
    callDepth: (ctx.callDepth ?? 0) + depthOffset,
    thinkingProfile: resolveAgentThinkingProfile(agentName, ctx, input),
  }
}

const LeadPipelineAnnotation = Annotation.Root({
  ctx: Annotation<AgentContext>,
  input: Annotation<LeadPipelineInput>,
  qualification: Annotation<LeadQualificationOutput | undefined>,
  scoring: Annotation<LeadScoringOutput | undefined>,
  qualificationStatus: Annotation<QualificationStatus | undefined>,
  qualificationScore: Annotation<number | undefined>,
  scoreBreakdown: Annotation<ScoreBreakdown | undefined>,
  qualificationReasons: Annotation<string[] | undefined>,
  missingInformation: Annotation<string[] | undefined>,
  dnaVersion: Annotation<number | null | undefined>,
  dnaEvaluation: Annotation<DnaLeadEvaluationResult | undefined>,
  conversation: Annotation<ConversationAssistantOutput | undefined>,
  booking: Annotation<BookingAssistantOutput | undefined>,
  followUp: Annotation<FollowUpStrategyOutput | undefined>,
  nextStep: Annotation<LeadPipelineResult['nextStep']>,
  totalInputTokens: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  totalOutputTokens: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  trace: Annotation<AgentTraceStep[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
})

type PipelineState = typeof LeadPipelineAnnotation.State

function buildLeadPipelineGraph() {
  return new StateGraph(LeadPipelineAnnotation)
    .addNode('policy_guard', (state: PipelineState) => {
      assertAgentPolicy('lead-qualification', state.ctx, { optedOut: state.input.optedOut })
      return {
        trace: [{
          node: 'policy_guard',
          status: 'completed' as const,
          detail: `Pipeline policy verified for workspace ${state.ctx.workspaceId}`,
        }],
      }
    })
    .addNode('lead_qualification', async (state: PipelineState) => {
      const nodeStart = Date.now()
      const qualInput: LeadQualificationInput = {
        leadId: state.input.leadId,
        leadName: state.input.leadName,
        email: state.input.email,
        phone: state.input.phone,
        serviceInquiry: state.input.serviceInquiry,
        budgetText: state.input.budgetText,
        budgetNumeric: state.input.budgetNumeric,
        location: state.input.location,
        timelineText: state.input.timelineText,
        timelineDays: state.input.timelineDays,
        financingStatus: state.input.financingStatus,
        answers: state.input.answers ?? {},
        rules: state.input.rules ?? {
          minimum_budget: state.input.minimumBudget,
          required_fields: [],
          disqualifiers: [],
          minimum_confidence: 0.65,
        },
      }
      const res = await runLeadQualificationAgent(withCalibratedThinking('lead-qualification', state.ctx, qualInput, 0), qualInput)
      return {
        qualification: res.output,
        qualificationStatus: res.evaluation.qualification_status,
        qualificationScore: res.evaluation.score,
        scoreBreakdown: res.evaluation.score_breakdown,
        qualificationReasons: res.evaluation.reasons,
        missingInformation: res.evaluation.missing_information,
        dnaVersion: res.evaluation.dna_version,
        dnaEvaluation: res.evaluation,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{
          node: 'lead-qualification',
          status: 'completed' as const,
          detail: `${res.output.qualification_status} (score=${res.evaluation.score}, dna_v=${res.evaluation.dna_version}, confidence=${res.output.confidence})`,
          durationMs: Math.max(1, Date.now() - nodeStart),
        }],
      }
    })
    .addNode('lead_scoring', async (state: PipelineState) => {
      const nodeStart = Date.now()
      const scoreInput = {
        leadId: state.input.leadId,
        leadName: state.input.leadName,
        email: state.input.email,
        phone: state.input.phone,
        serviceInquiry: state.input.serviceInquiry,
        budgetText: state.input.budgetText,
        budgetNumeric: state.input.budgetNumeric,
        minimumBudget: state.input.minimumBudget ?? state.ctx.businessDna?.services_and_products.minimum_budget,
        location: state.input.location,
        timelineText: state.input.timelineText,
        timelineDays: state.input.timelineDays,
        financingStatus: state.input.financingStatus,
        answers: state.input.answers ?? {},
        messagesExchanged: state.input.messagesExchanged ?? 1,
        sourceQualityScore: 7,
        hoursSinceLastActivity: state.input.hoursSinceLastActivity ?? 0,
        hasOptedIn: !state.input.optedOut,
        buyingSignals: state.qualification?.evidence ?? [],
        objections: [],
        dnaEvaluation: state.dnaEvaluation,
      }
      const calibratedCtx = withCalibratedThinking('lead-scoring', state.ctx, scoreInput, 1)
      assertAgentPolicy('lead-scoring', calibratedCtx)
      const res = await runLeadScoringAgent(calibratedCtx, scoreInput)
      return {
        scoring: res.output,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{
          node: 'lead-scoring',
          status: 'completed' as const,
          detail: `score=${res.output.score}/100 (${res.output.category})`,
          durationMs: Math.max(1, Date.now() - nodeStart),
        }],
      }
    })
    .addNode('conversation_assistant', async (state: PipelineState) => {
      const convoInput = {
        leadName: state.input.leadName,
        channel: state.input.channel ?? 'whatsapp',
        direction: 'inbound' as const,
        latestMessage: state.input.latestMessage || state.input.serviceInquiry || 'Hello',
        history: [],
        optedOut: Boolean(state.input.optedOut),
      }
      const calibratedCtx = withCalibratedThinking('conversation-assistant', state.ctx, convoInput, 2)
      assertAgentPolicy('conversation-assistant', calibratedCtx, { optedOut: state.input.optedOut })
      const res = await runConversationAssistantAgent(calibratedCtx, convoInput)
      const nextStep: LeadPipelineResult['nextStep'] = res.output.opt_out_detected
        ? 'opt_out_stop'
        : res.output.requires_human
          ? 'human_handover'
          : 'follow_up'
      return {
        conversation: res.output,
        nextStep,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{
          node: 'conversation-assistant',
          status: 'completed' as const,
          detail: `intent=${res.output.intent}, booking_intent=${res.output.booking_intent}, requires_human=${res.output.requires_human}`,
        }],
      }
    })
    .addNode('booking_assistant', async (state: PipelineState) => {
      const bookingInput = {
        leadName: state.input.leadName,
        bookingMode: state.input.bookingMode ?? ('manual' as const),
        availableSlots: state.input.availableSlots ?? [],
        requestedSlot: state.input.requestedSlot,
        timezone: state.input.timezone ?? 'UTC',
      }
      const calibratedCtx = withCalibratedThinking('booking-assistant', state.ctx, bookingInput, 3)
      assertAgentPolicy('booking-assistant', calibratedCtx, { optedOut: state.input.optedOut })
      const res = await runBookingAssistantAgent(calibratedCtx, bookingInput)
      return {
        booking: res.output,
        nextStep: 'booking' as const,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{
          node: 'booking-assistant',
          status: 'completed' as const,
          detail: `action=${res.output.action}`,
        }],
      }
    })
    .addNode('follow_up_strategy', async (state: PipelineState) => {
      const channel = state.input.channel === 'email' ? ('email' as const) : ('whatsapp' as const)
      const followUpInput = {
        leadName: state.input.leadName,
        stage: state.qualification?.classification ?? 'review',
        hoursSinceLastReply: state.input.hoursSinceLastActivity ?? 1,
        channel,
        optedOut: Boolean(state.input.optedOut),
        hasConfirmedAppointment: Boolean(state.input.hasConfirmedAppointment),
        attemptsSoFar: 0,
      }
      const calibratedCtx = withCalibratedThinking('follow-up-strategy', state.ctx, followUpInput, 3)
      assertAgentPolicy('follow-up-strategy', calibratedCtx, { optedOut: state.input.optedOut })
      const res = await runFollowUpStrategyAgent(calibratedCtx, followUpInput)
      return {
        followUp: res.output,
        nextStep: state.qualification?.requires_human ? ('human_handover' as const) : ('follow_up' as const),
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{
          node: 'follow-up-strategy',
          status: 'completed' as const,
          detail: `should_send=${res.output.should_send} via ${res.output.recommended_channel}`,
        }],
      }
    })
    .addEdge(START, 'policy_guard')
    .addEdge('policy_guard', 'lead_qualification')
    .addEdge('lead_qualification', 'lead_scoring')
    .addConditionalEdges(
      'lead_scoring',
      (state: PipelineState) => {
        if (state.input.latestMessage) return 'conversation_assistant'
        const threshold = state.input.autoBookThreshold ?? 75
        if (state.qualification?.classification === 'qualified' && (state.scoring?.score ?? 0) >= threshold) {
          return 'booking_assistant'
        }
        return 'follow_up_strategy'
      },
      {
        conversation_assistant: 'conversation_assistant',
        booking_assistant: 'booking_assistant',
        follow_up_strategy: 'follow_up_strategy',
      }
    )
    .addConditionalEdges(
      'conversation_assistant',
      (state: PipelineState) => {
        if (state.conversation?.opt_out_detected || state.conversation?.requires_human) {
          return END
        }
        const threshold = state.input.autoBookThreshold ?? 75
        if (
          state.conversation?.booking_intent ||
          (state.qualification?.classification === 'qualified' && (state.scoring?.score ?? 0) >= threshold)
        ) {
          return 'booking_assistant'
        }
        return 'follow_up_strategy'
      },
      {
        booking_assistant: 'booking_assistant',
        follow_up_strategy: 'follow_up_strategy',
        [END]: END,
      }
    )
    .addEdge('booking_assistant', END)
    .addEdge('follow_up_strategy', END)
    .compile()
}

export interface OnboardingPipelineInput {
  businessName: string
  industry?: string
  websiteUrl?: string
  websiteText?: string
  documentTexts?: Array<{ title: string; content: string }>
  funnelObjective?: string
  funnelDirection?: FunnelStrategyInput['direction']
  funnelChannel?: FunnelStrategyInput['channel']
}

export interface OnboardingPipelineResult {
  orchestrationEngine: 'langgraph'
  analysis?: BusinessAnalysisOutput
  funnelStrategy?: FunnelStrategyOutput
  requiresClientApproval: boolean
  trace: AgentTraceStep[]
  totalInputTokens: number
  totalOutputTokens: number
}

const OnboardingPipelineAnnotation = Annotation.Root({
  ctx: Annotation<AgentContext>,
  input: Annotation<OnboardingPipelineInput>,
  analysis: Annotation<BusinessAnalysisOutput | undefined>,
  funnelStrategy: Annotation<FunnelStrategyOutput | undefined>,
  totalInputTokens: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  totalOutputTokens: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  trace: Annotation<AgentTraceStep[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
})

type OnboardingState = typeof OnboardingPipelineAnnotation.State

function buildOnboardingPipelineGraph() {
  return new StateGraph(OnboardingPipelineAnnotation)
    .addNode('policy_guard', (state: OnboardingState) => {
      assertAgentPolicy('business-analysis', state.ctx)
      return {
        trace: [{ node: 'policy_guard', status: 'completed' as const, detail: 'Onboarding policy verified' }],
      }
    })
    .addNode('business_analysis', async (state: OnboardingState) => {
      const analysisInput: BusinessAnalysisInput = {
        businessName: state.input.businessName,
        industry: state.input.industry ?? 'General Business',
        websiteUrl: state.input.websiteUrl,
        websiteText: state.input.websiteText ?? '',
        documentTexts: state.input.documentTexts ?? [],
      }
      const res = await runBusinessAnalysisAgent(withCalibratedThinking('business-analysis', state.ctx, analysisInput, 0), analysisInput)
      return {
        analysis: res.output,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{ node: 'business-analysis', status: 'completed' as const, detail: `Extracted ${res.output.offerings.length} offerings` }],
      }
    })
    .addNode('funnel_strategy', async (state: OnboardingState) => {
      const funnelInput: FunnelStrategyInput = {
        objective: state.input.funnelObjective ?? 'Capture and qualify inbound enquiries',
        direction: state.input.funnelDirection ?? 'inbound',
        channel: state.input.funnelChannel ?? 'whatsapp',
        industry: state.input.industry ?? 'General Business',
      }
      const calibratedCtx = withCalibratedThinking('funnel-strategy', state.ctx, funnelInput, 1)
      assertAgentPolicy('funnel-strategy', calibratedCtx)
      const res = await runFunnelStrategyAgent(calibratedCtx, funnelInput)
      return {
        funnelStrategy: res.output,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{ node: 'funnel-strategy', status: 'completed' as const, detail: `Designed ${res.output.suggested_name}` }],
      }
    })
    .addEdge(START, 'policy_guard')
    .addEdge('policy_guard', 'business_analysis')
    .addConditionalEdges(
      'business_analysis',
      (state: OnboardingState) => (state.input.funnelObjective && state.ctx.dnaApproved ? 'funnel_strategy' : END),
      { funnel_strategy: 'funnel_strategy', [END]: END }
    )
    .addEdge('funnel_strategy', END)
    .compile()
}

export interface RecoveryPipelineInput {
  leadId?: string
  leadName: string
  appointmentTitle?: string
  missedAt: string
  verifiedNoShow: boolean
  optedOut?: boolean
  attemptNumber?: number
  channel?: 'whatsapp' | 'email'
}

export interface RecoveryPipelineResult {
  orchestrationEngine: 'langgraph'
  noShowRecovery?: NoShowRecoveryOutput
  followUp?: FollowUpStrategyOutput
  eligibleForOutreach: boolean
  trace: AgentTraceStep[]
  totalInputTokens: number
  totalOutputTokens: number
}

const RecoveryPipelineAnnotation = Annotation.Root({
  ctx: Annotation<AgentContext>,
  input: Annotation<RecoveryPipelineInput>,
  noShowRecovery: Annotation<NoShowRecoveryOutput | undefined>,
  followUp: Annotation<FollowUpStrategyOutput | undefined>,
  totalInputTokens: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  totalOutputTokens: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  trace: Annotation<AgentTraceStep[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
})

type RecoveryState = typeof RecoveryPipelineAnnotation.State

function buildRecoveryPipelineGraph() {
  return new StateGraph(RecoveryPipelineAnnotation)
    .addNode('policy_guard', (state: RecoveryState) => {
      assertAgentPolicy('no-show-recovery', state.ctx, { optedOut: state.input.optedOut })
      return {
        trace: [{ node: 'policy_guard', status: 'completed' as const, detail: 'Recovery policy verified' }],
      }
    })
    .addNode('no_show_recovery', async (state: RecoveryState) => {
      const recoveryInput: NoShowRecoveryInput = {
        leadName: state.input.leadName,
        appointmentTitle: state.input.appointmentTitle ?? 'Appointment',
        missedAt: state.input.missedAt,
        verifiedNoShow: state.input.verifiedNoShow,
        optedOut: Boolean(state.input.optedOut),
        attemptNumber: state.input.attemptNumber ?? 1,
        channel: state.input.channel ?? 'whatsapp',
      }
      const res = await runNoShowRecoveryAgent(withCalibratedThinking('no-show-recovery', state.ctx, recoveryInput, 0), recoveryInput)
      return {
        noShowRecovery: res.output,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{ node: 'no-show-recovery', status: 'completed' as const, detail: `status=${res.output.recovery_status}` }],
      }
    })
    .addNode('follow_up_strategy', async (state: RecoveryState) => {
      const followInput = {
        leadName: state.input.leadName,
        stage: 'NO_SHOW',
        hoursSinceLastReply: 24,
        channel: state.input.channel ?? ('whatsapp' as const),
        optedOut: Boolean(state.input.optedOut),
        hasConfirmedAppointment: false,
        attemptsSoFar: state.input.attemptNumber ?? 1,
      }
      const calibratedCtx = withCalibratedThinking('follow-up-strategy', state.ctx, followInput, 1)
      assertAgentPolicy('follow-up-strategy', calibratedCtx, { optedOut: state.input.optedOut })
      const res = await runFollowUpStrategyAgent(calibratedCtx, followInput)
      return {
        followUp: res.output,
        totalInputTokens: res.inputTokens,
        totalOutputTokens: res.outputTokens,
        trace: [{ node: 'follow-up-strategy', status: 'completed' as const, detail: `delay=${res.output.delay_minutes}m` }],
      }
    })
    .addEdge(START, 'policy_guard')
    .addEdge('policy_guard', 'no_show_recovery')
    .addConditionalEdges(
      'no_show_recovery',
      (state: RecoveryState) => (state.noShowRecovery?.eligible ? 'follow_up_strategy' : END),
      { follow_up_strategy: 'follow_up_strategy', [END]: END }
    )
    .addEdge('follow_up_strategy', END)
    .compile()
}

const compiledLeadPipelineGraph = buildLeadPipelineGraph()
const compiledOnboardingPipelineGraph = buildOnboardingPipelineGraph()
const compiledRecoveryPipelineGraph = buildRecoveryPipelineGraph()

export async function runLeadPipelineGraph(
  ctx: AgentContext,
  input: LeadPipelineInput
): Promise<LeadPipelineResult> {
  const finalState = await compiledLeadPipelineGraph.invoke({
    ctx,
    input,
    qualification: undefined,
    scoring: undefined,
    qualificationStatus: undefined,
    qualificationScore: undefined,
    scoreBreakdown: undefined,
    qualificationReasons: undefined,
    missingInformation: undefined,
    dnaVersion: ctx.dnaVersion ?? null,
    dnaEvaluation: undefined,
    conversation: undefined,
    booking: undefined,
    followUp: undefined,
    nextStep: 'follow_up',
    totalInputTokens: 0,
    totalOutputTokens: 0,
    trace: [],
  })

  return {
    orchestrationEngine: 'langgraph',
    leadId: input.leadId,
    conversationId: input.conversationId,
    qualification: finalState.qualification,
    scoring: finalState.scoring,
    qualificationStatus: finalState.qualificationStatus,
    qualificationScore: finalState.qualificationScore,
    scoreBreakdown: finalState.scoreBreakdown,
    qualificationReasons: finalState.qualificationReasons,
    missingInformation: finalState.missingInformation,
    dnaVersion: finalState.dnaVersion ?? ctx.dnaVersion ?? null,
    dnaEvaluation: finalState.dnaEvaluation,
    conversation: finalState.conversation,
    booking: finalState.booking,
    followUp: finalState.followUp,
    nextStep: finalState.nextStep,
    trace: finalState.trace,
    totalInputTokens: finalState.totalInputTokens,
    totalOutputTokens: finalState.totalOutputTokens,
  }
}

export async function runOnboardingPipelineGraph(
  ctx: AgentContext,
  input: OnboardingPipelineInput
): Promise<OnboardingPipelineResult> {
  const finalState = await compiledOnboardingPipelineGraph.invoke({
    ctx,
    input,
    analysis: undefined,
    funnelStrategy: undefined,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    trace: [],
  })

  return {
    orchestrationEngine: 'langgraph',
    analysis: finalState.analysis,
    funnelStrategy: finalState.funnelStrategy,
    requiresClientApproval: true,
    trace: finalState.trace,
    totalInputTokens: finalState.totalInputTokens,
    totalOutputTokens: finalState.totalOutputTokens,
  }
}

export async function runRecoveryPipelineGraph(
  ctx: AgentContext,
  input: RecoveryPipelineInput
): Promise<RecoveryPipelineResult> {
  const finalState = await compiledRecoveryPipelineGraph.invoke({
    ctx,
    input,
    noShowRecovery: undefined,
    followUp: undefined,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    trace: [],
  })

  return {
    orchestrationEngine: 'langgraph',
    noShowRecovery: finalState.noShowRecovery,
    followUp: finalState.followUp,
    eligibleForOutreach: Boolean(finalState.noShowRecovery?.eligible),
    trace: finalState.trace,
    totalInputTokens: finalState.totalInputTokens,
    totalOutputTokens: finalState.totalOutputTokens,
  }
}
