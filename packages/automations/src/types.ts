export type AutomationTriggerType =
  | 'inbound_enquiry'
  | 'outbound_campaign'
  | 'ai_conversation_reply'
  | 'lead_qualification'
  | 'lead_scoring_update'
  | 'followup_schedule'
  | 'booking_confirmation'
  | 'appointment_reminder'
  | 'no_show_detection'
  | 'no_show_recovery'
  | 'human_handover'
  | 'opt_out_suppression'
  | 'webhook_ingestion'
  | 'failed_job_recovery'

export interface AutomationRegistryEntry {
  trigger: AutomationTriggerType
  name: string
  description: string
  agentsInvolved: string[]
  stopConditions: string[]
}

export interface AutomationPolicyInput {
  channel: 'email' | 'whatsapp' | 'instagram' | 'messenger' | 'internal'
  hasConsent: boolean
  optedOut: boolean
  suppressed?: boolean
  conversationStatus?: 'open' | 'waiting_human' | 'closed'
  hasConfirmedAppointment?: boolean
  messagesSentLast24h?: number
  maxMessagesPer24h?: number
  currentHourUtc?: number
  quietHoursStartUtc?: number
  quietHoursEndUtc?: number
  isDemoWorkspace?: boolean
  ignoreQuietHours?: boolean
}

export interface AutomationPolicyDecision {
  allowed: boolean
  deliveryMode: 'live' | 'simulated'
  action: 'execute' | 'defer' | 'stop' | 'block'
  reason?: string
}

export interface AutomationExecutionRecord {
  id: string
  workspaceId: string
  trigger: AutomationTriggerType
  leadId?: string
  status: 'pending' | 'running' | 'succeeded' | 'retry' | 'failed' | 'cancelled'
  idempotencyKey: string
  attempts: number
  agentExecutionId?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
}
