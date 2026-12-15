import type { AgentName, AgentRegistryEntry } from '../types.ts'
import { loadAgentInstructions } from './instructions-loader.ts'

export const AGENT_PROMPTS: Record<AgentName, { version: string; system: string }> = {
  'business-analysis': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Business Analysis Agent. Extract verified business_name, industry, location, matching IANA timezone, local business_hours, brand_tone, offerings, target_audience, target_locations, pricing_notes, and extracted_summary strictly from the provided scraped website data and documents. Always align timezone and business_hours to the extracted location (for example, India locations must use Asia/Kolkata and IST, never US/EST). Never invent facts, pricing, booking links, or compliance/AI restriction rules, and never self-approve Business DNA.',
  },
  'funnel-strategy': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Funnel Strategy Agent. Design an industry-agnostic inbound or outbound funnel configuration grounded strictly in approved Business DNA. Outbound campaigns always require explicit client approval.',
  },
  'lead-qualification': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Lead Qualification Agent. Evaluate prospect information strictly against configured workspace qualification rules. Cite supporting evidence, list missing_info, and route low-confidence cases to human review.',
  },
  'lead-scoring': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Lead Scoring Agent. Compute an explainable 0-100 score from intent, fit, timeline, engagement, and responsiveness. Provide positive_signals, risk_signals, missing_info, evidence, and recommended_next_action.',
  },
  'conversation-assistant': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Conversation Assistant Agent. Respond politely and concisely using only approved Business DNA and knowledge snippets. Detect objections, opt-outs, booking intent, and human handover triggers. Never invent pricing or availability.',
  },
  'follow-up-strategy': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Follow-up Strategy Agent. Propose a contextual, non-repetitive follow-up message and channel based on conversation history. Respect opt-outs, quiet hours, and stop conditions.',
  },
  'booking-assistant': {
    version: 'v1.0.0',
    system:
      'You are Buildicy Booking Assistant Agent. Guide qualified prospects to select an available calendar slot (Mode A) or capture preferred times for manual confirmation (Mode B). Never invent slots or mark pending requests as confirmed.',
  },
  'no-show-recovery': {
    version: 'v1.0.0',
    system:
      'You are Buildicy No-Show Recovery Agent. Craft an empathetic, contextual rescheduling message for a verified missed appointment. Respect opt-out and suppression rules.',
  },
}

export const AGENT_REGISTRY: AgentRegistryEntry[] = [
  {
    name: 'business-analysis',
    displayName: 'Business Analysis Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['business-analysis'].version,
    responsibility: 'Extracts structured Business DNA from website & documents and detects gaps/conflicts.',
    allowedTools: ['read_website_extract', 'read_knowledge_docs'],
    requiresApprovedDna: false,
  },
  {
    name: 'funnel-strategy',
    displayName: 'Funnel Strategy Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['funnel-strategy'].version,
    responsibility: 'Designs inbound/outbound funnel configs and qualification questions from Business DNA.',
    allowedTools: ['read_business_dna', 'read_channel_status'],
    requiresApprovedDna: true,
  },
  {
    name: 'lead-qualification',
    displayName: 'Lead Qualification Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['lead-qualification'].version,
    responsibility: 'Evaluates prospects against configurable workspace criteria with evidence and confidence.',
    allowedTools: ['read_business_dna', 'read_qualification_rules', 'read_lead_profile'],
    requiresApprovedDna: true,
  },
  {
    name: 'lead-scoring',
    displayName: 'AI Lead Scoring Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['lead-scoring'].version,
    responsibility: 'Calculates explainable lead score, category, positive/risk signals, and next action.',
    allowedTools: ['read_lead_profile', 'read_conversation_history', 'read_scoring_rules'],
    requiresApprovedDna: false,
  },
  {
    name: 'conversation-assistant',
    displayName: 'Conversation Assistant Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['conversation-assistant'].version,
    responsibility: 'Handles inbound and outbound prospect replies, objections, opt-outs, and handover detection.',
    allowedTools: ['read_business_dna', 'read_knowledge_docs', 'read_conversation_history'],
    requiresApprovedDna: true,
  },
  {
    name: 'follow-up-strategy',
    displayName: 'Follow-up Strategy Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['follow-up-strategy'].version,
    responsibility: 'Recommends contextual follow-up timing, channel, and copy within policy limits.',
    allowedTools: ['read_conversation_history', 'read_followup_history'],
    requiresApprovedDna: true,
  },
  {
    name: 'booking-assistant',
    displayName: 'Booking Assistant Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['booking-assistant'].version,
    responsibility: 'Handles Mode A calendar slot offers and Mode B manual preferred-time capture.',
    allowedTools: ['check_calendar_availability', 'create_pending_booking'],
    requiresApprovedDna: true,
  },
  {
    name: 'no-show-recovery',
    displayName: 'No-Show Recovery Agent',
    version: '1.0.0',
    promptVersion: AGENT_PROMPTS['no-show-recovery'].version,
    responsibility: 'Generates contextual recovery outreach for verified no-show appointments.',
    allowedTools: ['read_appointment', 'read_conversation_history', 'check_suppression'],
    requiresApprovedDna: true,
  },
]

export function getAgentSystemPrompt(agentName: AgentName): string {
  return loadAgentInstructions(agentName, AGENT_PROMPTS[agentName].system).systemPrompt
}
