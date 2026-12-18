import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { z } from 'zod'
import {
  formSubmissionSchema,
  funnelCreateSchema,
  modules,
  type LeadStatus,
  conversationMessageSchema,
  knowledgeEntrySchema,
  changeRequestSchema,
  type ChangeRequestCategory,
  type ChangeRequestStatus,
  canonicalLeadStages,
  type CanonicalLeadStage,
  type LeakageStatus,
  type RecoveryPriorityTier,
  workspaceQualificationRulesSchema,
  appointmentCreateSchema,
  businessDnaSchema,
  type BusinessDnaInput,
} from '../../packages/contracts/src/index.ts'
import { moduleRegistry } from '../../packages/platform/src/modules.ts'
import { BUILDICY_PACKAGES, getPackageEntitlements, hasPackageFeature, normalizePackageCode } from '../../packages/platform/src/packages.ts'
import { analyzeBusinessDna, type BusinessDnaRecord, type BusinessDnaVersionSnapshot } from '../../packages/platform/src/business-dna.ts'
import { DEFAULT_GROWTH_ENGINE_CONFIG, executeGrowthGraph, type GrowthEngineConfig } from '../../packages/ai-core/src/growth-engine.ts'
import {
  evaluateLeadWithBusinessDna,
  parseBudgetAmount,
  parseTimelineDays,
  type ApprovedDnaResolution,
} from '../../packages/ai-core/src/dna-qualification.ts'
import { configured, isDemoMode, supabaseAuth, supabaseRequest, supabaseServiceRequest, supabaseStorageRequest, SupabaseHttpError, workspaceActor, type SupabaseEnv } from './supabase.ts'
import { type AIProviderEnv } from '../../packages/ai-core/src/index.ts'
import { executeAgent } from '../../packages/ai-agents/src/index.ts'
import { createAIProvider, hasConfiguredAIProvider, maybeCreateAIProvider, resolveAIProviderCredentials } from './ai-provider.ts'
import { scrapeWebsiteContent, type ScraperEnv } from './website-scraper.ts'
import {
  COMPOSIO_TOOLKITS,
  disconnectComposioConnection,
  initiateComposioConnection,
  listComposioConnections,
  type ComposioEnv,
} from './composio.ts'
import { assertLeadStageTransition, calculateRecoveryScore, detectLeadLeakage } from '../../packages/workflow-core/src/index.ts'
import {
  getWorkspaceBookingConfig,
  normalizeAppointmentStatus,
  recordAppointmentHistory,
  validateAppointmentTransition,
  validateBookingRequestAgainstConfig,
  verifyLeadBookingEligibility,
  type AppointmentHistoryRecord,
  type WorkspaceBookingConfig,
} from './booking.ts'
import { createBookingRoutes } from './booking-routes.ts'
import { sendMetaWhatsAppMessage, syncLeadToAllConfiguredCRMs, type IntegrationsEnv } from './integrations.ts'
import { createPlatformRoutes } from './platform-routes.ts'
import { resolveApprovedBusinessDnaSnapshot } from './dna-snapshot.ts'
import { persistQualificationEvaluation, type MemoryQualificationRecord } from './qualification-store.ts'
import { getRequestId, logEvent, requestCorrelationMiddleware } from './logger.ts'
import { createRateLimitMiddleware, RATE_LIMIT_POLICIES } from './rate-limit.ts'
import { createLeadRoutes } from './lead-routes.ts'
import { createWorkflowRoutes } from './workflow-routes.ts'
import { createCalendarRoutes } from './calendar-routes.ts'
import { createEmailRoutes } from './email-routes.ts'
import { ingestWorkflowEvent } from './workflow-engine.ts'
import {
  createNotificationRoutes,
  persistWorkspaceNotification,
  type WorkspaceNotificationRecord,
} from './notification-service.ts'
import { createSchedulerRoutes, getWorkspaceReminderConfig } from './scheduler-routes.ts'
import {
  cancelEntityScheduledActions,
  isValidIanaTimezone,
  scheduleAppointmentReminders,
  type ReminderConfig,
  type ScheduledActionRecord,
} from './scheduler.ts'

type Env = SupabaseEnv & IntegrationsEnv & AIProviderEnv & ScraperEnv & ComposioEnv & { SUPABASE_SERVICE_ROLE_KEY?: string; APP_ORIGIN?: string; DEMO_MODE?: string; RESEND_API_KEY?: string; RESEND_FROM_EMAIL?: string; MAX_ACTION_ATTEMPTS?: string; MAX_SEQUENCE_STEPS?: string; TELEPHONY_WEBHOOK_SECRET?: string }
type Lead = {
  id: string
  workspace_id: string
  name: string
  email: string
  company: string
  service: string
  status: LeadStatus
  source: string
  created_at: string
  consent: boolean
  stage?: CanonicalLeadStage
  stage_entered_at?: string
  stage_history?: Array<{ from?: string; to: string; at: string; reason?: string }>
  recovery_score?: number
  recovery_priority?: RecoveryPriorityTier
  recovery_breakdown?: Record<string, number>
  leakage_status?: LeakageStatus
  phone?: string
  whatsapp_number?: string
  budget?: string
  budget_numeric?: number
  location?: string
  property_type?: string
  timeline?: string
  timeline_days?: number
  financing_status?: string
  assigned_agent_id?: string
  assigned_agent_name?: string
  external_source_id?: string | null
  preferred_channel?: string
  currency?: string
  requirements?: string | null
  qualification_status?: string
  booking_status?: string
  closure_reason?: string | null
  archived_at?: string | null
  is_duplicate?: boolean
  duplicate_of_id?: string | null
  opt_out?: boolean
  crm_sync_status?: 'synced' | 'pending' | 'failed'
  last_activity_at?: string
  updated_at?: string
  override_reason?: string
  overridden_by?: string
  overridden_at?: string
  duplicate_count?: number
  activity_logs?: Array<{ id: string; action: string; details: string; created_at: string; actor: string }>
}
type Funnel = { id: string; workspace_id: string; name: string; slug: string; status: string; created_at: string; published_version?: number; headline: string; description: string; fields: Array<{ key: string; label: string; type: string; required: boolean; position: number }> }
type KnowledgeDoc = { id: string; workspace_id: string; source_id: string; title: string; content: string; approved: boolean; source_type: string; created_at: string; storage_bucket?: string | null; storage_path?: string | null; mime_type?: string | null; file_size?: number | null; category?: string | null; filename?: string | null }
const memoryStorageObjects: Record<string, { bytes: Uint8Array; mimeType: string; filename: string }> = {}
type Conversation = { id: string; workspace_id: string; lead_id: string; channel: string; status: 'open' | 'waiting_human' | 'closed'; handoff_reason?: string; created_at: string; updated_at: string }
type ConversationMessage = { id: string; workspace_id: string; conversation_id: string; sender_type: 'lead' | 'assistant' | 'human' | 'system'; content: string; review_state: 'draft' | 'approved' | 'sent' | 'rejected'; created_at: string }
type ChangeRequest = { id: string; workspace_id: string; requester_id?: string; category: ChangeRequestCategory; title: string; description: string; target_funnel_id?: string | null; priority: 'low' | 'medium' | 'high' | 'urgent'; status: ChangeRequestStatus; admin_notes?: string; resolved_at?: string | null; created_at: string }

type AgentItem = {
  id: string
  workspace_id: string
  name: string
  email: string
  phone: string
  role: string
  capacity: number
  active_leads: number
  skills: string[]
  avg_response_minutes: number
  tours_booked: number
  sla_compliance_pct: number
}

type AppointmentItem = {
  id: string
  workspace_id: string
  lead_id: string
  lead_name: string
  timezone?: string
  agent_id: string
  agent_name: string
  property_title: string
  scheduled_at: string
  duration_minutes: number
  status: 'PENDING' | 'CONFIRMED' | 'REMINDED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED' | 'RESCHEDULED'
  meeting_type: 'SITE_VISIT' | 'OFFICE_MEETING' | 'VIDEO_CALL' | 'PHONE_CALL'
  location: string
  notes?: string
  calendar_event_id?: string
  created_at: string
}

type InventoryItem = {
  id: string
  workspace_id: string
  title: string
  property_type: 'villa' | 'apartment' | 'penthouse' | 'commercial' | 'plot'
  price: number
  currency: string
  location: string
  bhk: string
  status: 'AVAILABLE' | 'UNDER_OFFER' | 'SOLD'
  verified_data?: Record<string, unknown>
}

type CRMIntegrationItem = {
  id: string
  workspace_id: string
  provider: 'google_sheets' | 'hubspot' | 'zoho' | 'leadsquared' | 'selldo' | 'webhook'
  name: string
  status: 'connected' | 'ready' | 'error'
  auto_sync: boolean
  last_synced_at?: string
  sync_count: number
}

type FailedJobItem = {
  id: string
  workspace_id: string
  job_type: 'crm_sync' | 'whatsapp_reminder' | 'agent_routing'
  lead_id: string
  lead_name: string
  error_message: string
  retry_count: number
  status: 'failed' | 'retrying' | 'resolved'
  created_at: string
}

type RuntimeEnv = Env & { NODE_ENV?: string }
const app = new Hono<{ Bindings: Env }>().basePath('/api/v1')
const demoWorkspace = '00000000-0000-4000-8000-000000000001'
type WorkspaceItem = {
  id: string
  name: string
  slug: string
  status: 'active' | 'suspended'
  is_demo?: boolean
  package_code: string
  package_name: string
  member_count: number
  modules: { ai_funnel: boolean; lead_concierge: boolean; growth_engine: boolean }
  created_at: string
}

const memoryWorkspaces: WorkspaceItem[] = [
  {
    id: demoWorkspace,
    name: 'Prestige Luxury Realty',
    slug: 'prestige-realty',
    status: 'active',
    is_demo: true,
    package_code: 'scale',
    package_name: 'Scale',
    member_count: 4,
    modules: { ai_funnel: true, lead_concierge: true, growth_engine: true },
    created_at: new Date(Date.now() - 86400000 * 30).toISOString()
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Apex B2B Advisory',
    slug: 'apex-advisory',
    status: 'active',
    is_demo: true,
    package_code: 'growth',
    package_name: 'Growth',
    member_count: 2,
    modules: { ai_funnel: true, lead_concierge: true, growth_engine: false },
    created_at: new Date(Date.now() - 86400000 * 14).toISOString()
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    name: 'Vanguard Education Consulting',
    slug: 'vanguard-edu',
    status: 'active',
    is_demo: true,
    package_code: 'starter',
    package_name: 'Starter',
    member_count: 1,
    modules: { ai_funnel: true, lead_concierge: false, growth_engine: false },
    created_at: new Date(Date.now() - 86400000 * 7).toISOString()
  }
]

// Rich, realistic Real Estate demo data with Canonical Lead Lifecycle
const memoryLeads: Lead[] = [
  {
    id: 'lead-re-1',
    workspace_id: demoWorkspace,
    name: 'Marcus Vance',
    email: 'marcus.vance@vancerealty.com',
    phone: '+1 (305) 555-0144',
    whatsapp_number: '+1 (305) 555-0144',
    company: 'Vance Luxury Estates',
    service: 'Looking to buy a 4-bedroom beachfront villa in Miami. Budget approved up to $3.5M. Ready to close within 30 days.',
    budget: '$3,500,000',
    budget_numeric: 3500000,
    location: 'Biscayne Island, Miami',
    property_type: 'villa',
    timeline: 'Within 30 days',
    timeline_days: 28,
    financing_status: 'Verified Cash Proof of Funds',
    status: 'booked',
    stage: 'APPOINTMENT_BOOKED',
    stage_entered_at: new Date(Date.now() - 3600000 * 1.2).toISOString(),
    stage_history: [
      { to: 'NEW', at: new Date(Date.now() - 3600000 * 2).toISOString(), reason: 'Inbound Meta Ad Click' },
      { from: 'NEW', to: 'CONTACTED', at: new Date(Date.now() - 3600000 * 1.9).toISOString(), reason: 'Instant WhatsApp Welcome' },
      { from: 'CONTACTED', to: 'QUALIFYING', at: new Date(Date.now() - 3600000 * 1.8).toISOString(), reason: 'Budget & Location Discovery' },
      { from: 'QUALIFYING', to: 'QUALIFIED', at: new Date(Date.now() - 3600000 * 1.5).toISOString(), reason: 'Meets $1M threshold with $3.5M cash' },
      { from: 'QUALIFIED', to: 'APPOINTMENT_BOOKED', at: new Date(Date.now() - 3600000 * 1.2).toISOString(), reason: 'Thursday 11 AM Site Visit booked' }
    ],
    recovery_score: 95,
    recovery_priority: 'Hot Recovery',
    recovery_breakdown: { intent: 25, budgetFit: 25, timeline: 20, engagement: 15, sourceQuality: 10, followUpGap: 5 },
    leakage_status: 'Recovered',
    assigned_agent_id: 'agent-1',
    assigned_agent_name: 'Christian Sterling',
    crm_sync_status: 'synced',
    source: 'luxury-villa-inquiry',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
    last_activity_at: new Date(Date.now() - 3600000 * 1.2).toISOString(),
    consent: true,
    duplicate_count: 0,
    activity_logs: [
      { id: 'act-1', action: 'APPOINTMENT_BOOKED', details: 'VIP Site Visit scheduled for Thursday at 11:00 AM with Christian Sterling.', created_at: new Date(Date.now() - 3600000 * 1.2).toISOString(), actor: 'Buildicy AI Concierge' },
      { id: 'act-2', action: 'CRM_SYNCED', details: 'Synced lead record to Google Sheets and HubSpot Real Estate Pipeline.', created_at: new Date(Date.now() - 3600000 * 1.2).toISOString(), actor: 'CRM Sync Adapter' },
      { id: 'act-3', action: 'LEAD_QUALIFIED', details: 'AI verified $3.5M purchasing budget and 30-day timeline. Score: 95/100.', created_at: new Date(Date.now() - 3600000 * 1.5).toISOString(), actor: 'AI Qualification Engine' }
    ]
  },
  {
    id: 'lead-re-2',
    workspace_id: demoWorkspace,
    name: 'Sophia Martinez',
    email: 'smartinez@skylineholdings.io',
    phone: '+1 (305) 555-0166',
    whatsapp_number: '+1 (305) 555-0166',
    company: 'Skyline Commercial Holdings',
    service: 'Seeking a 12-unit multi-family apartment complex for 1031 tax exchange. Capital ready: $4.2M.',
    budget: '$4,200,000',
    budget_numeric: 4200000,
    location: 'Brickell Financial District, Miami',
    property_type: 'commercial',
    timeline: '28-day 1031 identification deadline',
    timeline_days: 28,
    financing_status: '1031 Exchange Escrow Ready',
    status: 'booked',
    stage: 'APPOINTMENT_BOOKED',
    stage_entered_at: new Date(Date.now() - 3600000 * 4.2).toISOString(),
    stage_history: [
      { to: 'NEW', at: new Date(Date.now() - 3600000 * 5).toISOString(), reason: 'Portal Enquiry' },
      { from: 'NEW', to: 'CONTACTED', at: new Date(Date.now() - 3600000 * 4.9).toISOString(), reason: 'AI Response dispatched in 18s' },
      { from: 'CONTACTED', to: 'QUALIFIED', at: new Date(Date.now() - 3600000 * 4.8).toISOString(), reason: 'Qualified commercial capital' },
      { from: 'QUALIFIED', to: 'APPOINTMENT_BOOKED', at: new Date(Date.now() - 3600000 * 4.2).toISOString(), reason: 'Wednesday 2 PM Director Briefing' }
    ],
    recovery_score: 96,
    recovery_priority: 'Hot Recovery',
    recovery_breakdown: { intent: 25, budgetFit: 25, timeline: 20, engagement: 15, sourceQuality: 10, followUpGap: 5 },
    leakage_status: 'Recovered',
    assigned_agent_id: 'agent-2',
    assigned_agent_name: 'Elena Vance',
    crm_sync_status: 'synced',
    source: 'luxury-villa-inquiry',
    created_at: new Date(Date.now() - 3600000 * 5).toISOString(),
    last_activity_at: new Date(Date.now() - 3600000 * 4.2).toISOString(),
    consent: true,
    duplicate_count: 0,
    activity_logs: [
      { id: 'act-4', action: 'APPOINTMENT_BOOKED', details: 'Reserved 15-minute briefing with Commercial Director Elena Vance.', created_at: new Date(Date.now() - 3600000 * 4.2).toISOString(), actor: 'Buildicy AI Concierge' },
      { id: 'act-5', action: 'PORTFOLIO_SENT', details: 'Confidential Offering Memorandum dispatched to smartinez@skylineholdings.io.', created_at: new Date(Date.now() - 3600000 * 4.5).toISOString(), actor: 'AI Document Delivery' }
    ]
  },
  {
    id: 'lead-re-3',
    workspace_id: demoWorkspace,
    name: 'David Sterling',
    email: 'd.sterling@sterlinginvestments.net',
    phone: '+1 (305) 555-0177',
    whatsapp_number: '+1 (305) 555-0177',
    company: 'Sterling Capital',
    service: 'Interested in downtown penthouse listings under $2M. Pre-approved mortgage letter in hand.',
    budget: '$1,800,000',
    budget_numeric: 1800000,
    location: 'Downtown Miami',
    property_type: 'apartment',
    timeline: '45 days',
    timeline_days: 45,
    financing_status: 'JPMorgan Chase Pre-Approval Letter',
    status: 'contacted',
    stage: 'NO_SHOW',
    stage_entered_at: new Date(Date.now() - 3600000 * 4).toISOString(),
    stage_history: [
      { to: 'NEW', at: new Date(Date.now() - 3600000 * 18).toISOString(), reason: 'Website Form' },
      { from: 'NEW', to: 'CONTACTED', at: new Date(Date.now() - 3600000 * 17.5).toISOString(), reason: 'Twilight Showing Discussed' },
      { from: 'CONTACTED', to: 'APPOINTMENT_BOOKED', at: new Date(Date.now() - 3600000 * 16).toISOString(), reason: 'Showing scheduled Friday 6:30 PM' },
      { from: 'APPOINTMENT_BOOKED', to: 'NO_SHOW', at: new Date(Date.now() - 3600000 * 4).toISOString(), reason: 'Buyer did not attend showing' }
    ],
    recovery_score: 78,
    recovery_priority: 'Hot Recovery',
    recovery_breakdown: { intent: 25, budgetFit: 20, timeline: 15, engagement: 10, sourceQuality: 8, followUpGap: 0 },
    leakage_status: 'No-Show',
    assigned_agent_id: 'agent-3',
    assigned_agent_name: 'Julian Ross',
    crm_sync_status: 'synced',
    source: 'downtown-penthouse-tour',
    created_at: new Date(Date.now() - 3600000 * 18).toISOString(),
    last_activity_at: new Date(Date.now() - 3600000 * 4).toISOString(),
    consent: true,
    duplicate_count: 0,
    activity_logs: [
      { id: 'act-6', action: 'NO_SHOW_DETECTED', details: 'Buyer did not arrive for Friday 6:30 PM showing. Triggered No-Show Recovery Engine.', created_at: new Date(Date.now() - 3600000 * 4).toISOString(), actor: 'No-Show Monitor' },
      { id: 'act-7', action: 'RECOVERY_MESSAGE_SENT', details: 'Sent warm WhatsApp reschedule invite: "Hi David, we missed you today at Penthouse #48. Would Saturday morning work to reschedule?"', created_at: new Date(Date.now() - 3600000 * 3.8).toISOString(), actor: 'AI Recovery Agent' }
    ]
  },
  {
    id: 'lead-re-4',
    workspace_id: demoWorkspace,
    name: 'Elena Rostova',
    email: 'elena.rostova@gmail.com',
    phone: '+1 (305) 555-0188',
    whatsapp_number: '+1 (305) 555-0188',
    company: 'First Time Homebuyer',
    service: 'Looking for 1-bed condo rentals under $1,200/mo. Student visa.',
    budget: '$1,200/mo',
    budget_numeric: 1200,
    location: 'Downtown Miami',
    property_type: 'apartment',
    timeline: 'Immediate',
    status: 'unqualified',
    stage: 'DISQUALIFIED',
    stage_entered_at: new Date(Date.now() - 86400000).toISOString(),
    stage_history: [
      { to: 'NEW', at: new Date(Date.now() - 86400000).toISOString(), reason: 'Ad Submission' },
      { from: 'NEW', to: 'DISQUALIFIED', at: new Date(Date.now() - 86400000 + 120000).toISOString(), reason: 'Rental budget under $5,000 threshold' }
    ],
    recovery_score: 22,
    recovery_priority: 'Disqualified',
    recovery_breakdown: { intent: 10, budgetFit: 2, timeline: 5, engagement: 4, sourceQuality: 1, followUpGap: 0 },
    leakage_status: 'Disqualified',
    crm_sync_status: 'synced',
    source: 'downtown-penthouse-tour',
    created_at: new Date(Date.now() - 86400000).toISOString(),
    last_activity_at: new Date(Date.now() - 86400000 + 120000).toISOString(),
    consent: true,
    duplicate_count: 0,
    activity_logs: [
      { id: 'act-8', action: 'DISQUALIFIED', details: 'Inquiry seeks rental under $1,200/mo. Politely redirected to partner directory without wasting agent time.', created_at: new Date(Date.now() - 86400000 + 120000).toISOString(), actor: 'Buildicy AI Receptionist' }
    ]
  },
  {
    id: 'lead-re-5',
    workspace_id: demoWorkspace,
    name: 'Jonathan Hayes',
    email: 'jhayes@apexproperties.org',
    phone: '+1 (305) 555-0199',
    whatsapp_number: '+1 (305) 555-0199',
    company: 'Apex Realty Partners',
    service: 'Commercial office floor space acquisition (10,000 sq ft). Budget: $50k/mo lease.',
    budget: '$50,000/mo',
    budget_numeric: 50000,
    location: 'South Beach, Miami',
    property_type: 'commercial',
    timeline: 'Q3 occupancy',
    status: 'new',
    stage: 'QUALIFYING',
    stage_entered_at: new Date(Date.now() - 86400000 * 2).toISOString(),
    stage_history: [
      { to: 'NEW', at: new Date(Date.now() - 86400000 * 2).toISOString(), reason: 'Inbound Inquiry' },
      { from: 'NEW', to: 'QUALIFYING', at: new Date(Date.now() - 86400000 * 2 + 300000).toISOString(), reason: 'Lease timeline discovery initiated' }
    ],
    recovery_score: 68,
    recovery_priority: 'Warm Recovery',
    recovery_breakdown: { intent: 20, budgetFit: 20, timeline: 10, engagement: 8, sourceQuality: 8, followUpGap: 2 },
    leakage_status: 'At Risk',
    crm_sync_status: 'pending',
    source: 'luxury-villa-inquiry',
    created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
    last_activity_at: new Date(Date.now() - 86400000 * 2 + 300000).toISOString(),
    consent: true,
    duplicate_count: 0,
    activity_logs: [
      { id: 'act-9', action: 'QUALIFYING', details: 'Commercial space inquiry received. Awaiting client lease commencement date.', created_at: new Date(Date.now() - 86400000 * 2 + 300000).toISOString(), actor: 'Buildicy AI Concierge' }
    ]
  },
  {
    id: 'lead-re-6',
    workspace_id: demoWorkspace,
    name: 'Priya Sharma',
    email: 'psharma@apextech.com',
    phone: '+1 (305) 555-0122',
    whatsapp_number: '+1 (305) 555-0122',
    company: 'Apex Technologies',
    service: 'Inbound missed call after-hours. AI Receptionist instantly sent WhatsApp recovery greeting.',
    budget: '$2,400,000',
    budget_numeric: 2400000,
    location: 'Palm Beach Waterfront',
    property_type: 'villa',
    timeline: '60 days',
    status: 'contacted',
    stage: 'CONTACTED',
    stage_entered_at: new Date(Date.now() - 3600000 * 3).toISOString(),
    stage_history: [
      { to: 'NEW', at: new Date(Date.now() - 3600000 * 3.1).toISOString(), reason: 'Telephony Missed Call Ingestion' },
      { from: 'NEW', to: 'CONTACTED', at: new Date(Date.now() - 3600000 * 3).toISOString(), reason: 'Instant WhatsApp Recovery Sent' }
    ],
    recovery_score: 84,
    recovery_priority: 'Hot Recovery',
    recovery_breakdown: { intent: 25, budgetFit: 20, timeline: 15, engagement: 12, sourceQuality: 8, followUpGap: 4 },
    leakage_status: 'Recovered',
    assigned_agent_id: 'agent-1',
    assigned_agent_name: 'Christian Sterling',
    crm_sync_status: 'synced',
    source: 'missed_call',
    created_at: new Date(Date.now() - 3600000 * 3.1).toISOString(),
    last_activity_at: new Date(Date.now() - 3600000 * 3).toISOString(),
    consent: true,
    duplicate_count: 0,
    activity_logs: [
      { id: 'act-10', action: 'MISSED_CALL_RECOVERED', details: 'Missed call from +1 (305) 555-0122 converted to active WhatsApp conversation in 12 seconds.', created_at: new Date(Date.now() - 3600000 * 3).toISOString(), actor: 'Telephony Recovery Layer' },
      { id: 'act-11', action: 'AGENT_TASK_CREATED', details: 'Priority callback task assigned to Christian Sterling.', created_at: new Date(Date.now() - 3600000 * 3).toISOString(), actor: 'Routing Engine' }
    ]
  }
]

// Enterprise Memory Stores
const memoryAgents: AgentItem[] = [
  {
    id: 'agent-1',
    workspace_id: demoWorkspace,
    name: 'Christian Sterling',
    email: 'christian@prestigerealty.com',
    phone: '+1 (305) 555-0199',
    role: 'Senior Closer - Luxury Residential',
    capacity: 10,
    active_leads: 3,
    skills: ['Miami Beach', 'Villas', 'Cash Buyers', 'Waterfront'],
    avg_response_minutes: 1.8,
    tours_booked: 14,
    sla_compliance_pct: 98.5
  },
  {
    id: 'agent-2',
    workspace_id: demoWorkspace,
    name: 'Elena Vance',
    email: 'elena@prestigerealty.com',
    phone: '+1 (305) 555-0188',
    role: 'Commercial & 1031 Exchange Lead',
    capacity: 8,
    active_leads: 2,
    skills: ['Commercial', 'Multi-Family', '1031 Exchange', 'Brickell'],
    avg_response_minutes: 2.4,
    tours_booked: 9,
    sla_compliance_pct: 96.0
  },
  {
    id: 'agent-3',
    workspace_id: demoWorkspace,
    name: 'Julian Ross',
    email: 'julian@prestigerealty.com',
    phone: '+1 (305) 555-0177',
    role: 'Residential Specialist',
    capacity: 12,
    active_leads: 5,
    skills: ['Downtown', 'Penthouses', 'Financing', 'Pre-construction'],
    avg_response_minutes: 4.1,
    tours_booked: 11,
    sla_compliance_pct: 91.2
  }
]

const memoryAppointments: AppointmentItem[] = [
  {
    id: 'apt-1',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-1',
    lead_name: 'Marcus Vance',
    agent_id: 'agent-1',
    agent_name: 'Christian Sterling',
    property_title: 'Biscayne Waterfront Villa',
    scheduled_at: new Date(Date.now() + 86400000 * 2).toISOString(),
    duration_minutes: 60,
    status: 'CONFIRMED',
    meeting_type: 'SITE_VISIT',
    location: '4400 Biscayne Island Way, Miami, FL',
    notes: 'VIP Security Gate Pass generated. Chauffeur clearance provided.',
    calendar_event_id: 'cal-event-9901',
    created_at: new Date(Date.now() - 3600000 * 1.2).toISOString()
  },
  {
    id: 'apt-2',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-2',
    lead_name: 'Sophia Martinez',
    agent_id: 'agent-2',
    agent_name: 'Elena Vance',
    property_title: 'Brickell Multi-Family Complex (12 Units)',
    scheduled_at: new Date(Date.now() + 86400000 * 3).toISOString(),
    duration_minutes: 45,
    status: 'CONFIRMED',
    meeting_type: 'OFFICE_MEETING',
    location: 'Prestige Realty HQ - Suite 2400, Brickell, Miami',
    notes: '1031 Exchange Escrow & rent roll briefing.',
    calendar_event_id: 'cal-event-9902',
    created_at: new Date(Date.now() - 3600000 * 4.2).toISOString()
  },
  {
    id: 'apt-3',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-3',
    lead_name: 'David Sterling',
    agent_id: 'agent-3',
    agent_name: 'Julian Ross',
    property_title: 'Downtown Sky Penthouse #48',
    scheduled_at: new Date(Date.now() - 3600000 * 4).toISOString(),
    duration_minutes: 60,
    status: 'NO_SHOW',
    meeting_type: 'SITE_VISIT',
    location: '900 Biscayne Blvd, Penthouse 48, Miami, FL',
    notes: 'Client missed Friday 6:30 PM twilight tour. Automatic recovery flow initiated.',
    calendar_event_id: 'cal-event-9903',
    created_at: new Date(Date.now() - 3600000 * 16).toISOString()
  }
]

const memoryInventory: InventoryItem[] = [
  {
    id: 'prop-1',
    workspace_id: demoWorkspace,
    title: 'Biscayne Waterfront Villa',
    property_type: 'villa',
    price: 3500000,
    currency: 'USD',
    location: 'Biscayne Island, Miami',
    bhk: '4 BHK',
    status: 'AVAILABLE',
    verified_data: { sqft: 5200, dock: true, pool: true, hoa: '$450/mo' }
  },
  {
    id: 'prop-2',
    workspace_id: demoWorkspace,
    title: 'Brickell Multi-Family Complex (12 Units)',
    property_type: 'commercial',
    price: 4200000,
    currency: 'USD',
    location: 'Brickell Financial District, Miami',
    bhk: '12 Units',
    status: 'AVAILABLE',
    verified_data: { cap_rate: '6.8%', occupancy: '100%', annual_noi: '$285,600' }
  },
  {
    id: 'prop-3',
    workspace_id: demoWorkspace,
    title: 'Downtown Sky Penthouse',
    property_type: 'penthouse',
    price: 1950000,
    currency: 'USD',
    location: 'Downtown Miami',
    bhk: '3 BHK',
    status: 'AVAILABLE',
    verified_data: { sqft: 2800, terrace: true, parking_spaces: 2 }
  }
]

const memoryCRMIntegrations: CRMIntegrationItem[] = [
  {
    id: 'crm-1',
    workspace_id: demoWorkspace,
    provider: 'google_sheets',
    name: 'Google Sheets (Live Master Pipeline)',
    status: 'connected',
    auto_sync: true,
    last_synced_at: new Date(Date.now() - 60000 * 5).toISOString(),
    sync_count: 142
  },
  {
    id: 'crm-2',
    workspace_id: demoWorkspace,
    provider: 'hubspot',
    name: 'HubSpot Real Estate CRM',
    status: 'connected',
    auto_sync: true,
    last_synced_at: new Date(Date.now() - 60000 * 12).toISOString(),
    sync_count: 88
  },
  {
    id: 'crm-3',
    workspace_id: demoWorkspace,
    provider: 'zoho',
    name: 'Zoho CRM Enterprise',
    status: 'ready',
    auto_sync: false,
    sync_count: 0
  },
  {
    id: 'crm-4',
    workspace_id: demoWorkspace,
    provider: 'leadsquared',
    name: 'LeadSquared Real Estate',
    status: 'ready',
    auto_sync: false,
    sync_count: 0
  },
  {
    id: 'crm-5',
    workspace_id: demoWorkspace,
    provider: 'selldo',
    name: 'Sell.do Property CRM',
    status: 'ready',
    auto_sync: false,
    sync_count: 0
  },
  {
    id: 'crm-6',
    workspace_id: demoWorkspace,
    provider: 'webhook',
    name: 'Custom Agency Webhook',
    status: 'connected',
    auto_sync: true,
    last_synced_at: new Date(Date.now() - 60000 * 8).toISOString(),
    sync_count: 52
  }
]

const memoryQualificationRules = {
  minimum_budget: 1000000,
  currency: 'USD',
  accepted_property_types: ['villa', 'apartment', 'penthouse', 'commercial', 'plot'],
  accepted_locations: ['Miami Beach', 'Biscayne Island', 'Brickell', 'Downtown Miami', 'Palm Beach'],
  minimum_timeline_days: 30,
  require_financing_status: true,
  disqualify_if_rent_below: 5000,
  qualified_score_threshold: 65,
  human_review_threshold: 45,
  instant_booking_enabled: true,
  qualification_questions: [
    { key: 'budget', question: 'What is your intended purchasing or investment budget?', required: true },
    { key: 'location', question: 'Which micro-markets or locations are you prioritizing?', required: true },
    { key: 'timeline', question: 'What is your target closing or purchase timeline?', required: true },
    { key: 'financing', question: 'Do you have pre-approved financing or ready proof of funds?', required: true }
  ]
}

const memoryFailedAutomations: FailedJobItem[] = [
  {
    id: 'job-err-1',
    workspace_id: demoWorkspace,
    job_type: 'crm_sync',
    lead_id: 'lead-re-5',
    lead_name: 'Jonathan Hayes',
    error_message: 'HubSpot rate limit exceeded (429 Too Many Requests). Queued for automated retry.',
    retry_count: 1,
    status: 'failed',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString()
  }
]

const demoFields = [
  { key: 'name', label: 'Full Legal Name', type: 'text', required: true, position: 0 },
  { key: 'email', label: 'Direct Email', type: 'email', required: true, position: 1 },
  { key: 'phone', label: 'WhatsApp / Mobile Number', type: 'phone', required: true, position: 2 },
  { key: 'budget_range', label: 'Verified Purchasing / Investment Budget', type: 'select', required: true, position: 3 },
  { key: 'service', label: 'Property Type & Desired Locations', type: 'textarea', required: true, position: 4 },
  { key: 'consent', label: 'I consent to receive instant WhatsApp qualification & private property tours.', type: 'checkbox', required: true, position: 5 }
]

const memoryFunnels: Funnel[] = [
  {
    id: 'funnel-re-1',
    name: 'Miami Luxury Waterfront Villa Funnel',
    slug: 'luxury-villa-inquiry',
    status: 'published',
    workspace_id: demoWorkspace,
    created_at: new Date(Date.now() - 86400000 * 5).toISOString(),
    headline: 'Exclusive Waterfront & Off-Market Luxury Properties',
    description: 'Tell us your acquisition criteria and investment budget. Our AI broker will verify your criteria and schedule a private VIP tour within 2 hours.',
    fields: demoFields
  },
  {
    id: 'funnel-re-2',
    name: 'Downtown Penthouse VIP Tour Funnel',
    slug: 'downtown-penthouse-tour',
    status: 'published',
    workspace_id: demoWorkspace,
    created_at: new Date(Date.now() - 86400000 * 12).toISOString(),
    headline: 'High-Rise Luxury Penthouses & Pre-Construction Access',
    description: 'Instant WhatsApp qualification for pre-approved buyers and high-net-worth investors.',
    fields: demoFields
  },
  {
    id: 'funnel-growth-consultation',
    name: 'Growth Consultation Funnel',
    slug: 'growth-consultation',
    status: 'published',
    workspace_id: demoWorkspace,
    created_at: new Date(Date.now() - 86400000 * 20).toISOString(),
    headline: 'Let’s turn more of your enquiries into booked conversations.',
    description: 'Tell us a little about your business and we will follow up with next steps.',
    fields: [
      { key: 'name', label: 'Full name', type: 'text', required: true, position: 0 },
      { key: 'email', label: 'Work email', type: 'email', required: true, position: 1 },
      { key: 'company', label: 'Company name', type: 'text', required: false, position: 2 },
      { key: 'service', label: 'How can we help?', type: 'textarea', required: true, position: 3 },
      { key: 'consent', label: 'I agree to be contacted.', type: 'checkbox', required: true, position: 4 }
    ]
  }
]

const memoryFunnelViews: Record<string, number> = {
  'luxury-villa-inquiry': 240,
  'downtown-penthouse-tour': 185,
  'growth-consultation': 120
}

const memoryKnowledgeDocs: KnowledgeDoc[] = [
  {
    id: 'kd-re-1',
    workspace_id: demoWorkspace,
    source_id: 'ks-re-1',
    title: 'Prestige Realty - Buyer Qualification & Rules',
    content: 'Prestige Realty represents luxury residential and commercial assets in South Florida. Minimum purchasing budget for private showings is $1,000,000. Verified proof of funds or mortgage pre-approval from an approved tier-1 lender is required for off-market listings. Standard buyer closing timeline is 30 to 60 days. Rental inquiries under $5,000/mo are disqualified from agent showings.',
    approved: true,
    source_type: 'text',
    created_at: new Date().toISOString()
  },
  {
    id: 'kd-re-2',
    workspace_id: demoWorkspace,
    source_id: 'ks-re-2',
    title: 'Off-Market Inventory & Commission Guidelines',
    content: 'Exclusive 5-bedroom waterfront villas in Star Island and Palm Beach range from $3.5M to $12M. Commercial multi-family cap rates range between 5.8% and 7.2%. AI WhatsApp assistant should offer Calendly private tour links only to leads with confirmed budget exceeding $1.5M.',
    approved: true,
    source_type: 'text',
    created_at: new Date().toISOString()
  }
]

const memoryConversations: Conversation[] = [
  {
    id: 'conv-re-1',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-1',
    channel: 'whatsapp',
    status: 'open',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
    updated_at: new Date().toISOString()
  },
  {
    id: 'conv-re-2',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-2',
    channel: 'whatsapp',
    status: 'open',
    created_at: new Date(Date.now() - 3600000 * 5).toISOString(),
    updated_at: new Date().toISOString()
  },
  {
    id: 'conv-re-3',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-3',
    channel: 'whatsapp',
    status: 'open',
    created_at: new Date(Date.now() - 3600000 * 18).toISOString(),
    updated_at: new Date().toISOString()
  },
  {
    id: 'conv-re-4',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-4',
    channel: 'whatsapp',
    status: 'closed',
    handoff_reason: 'Budget under $1M threshold - redirected to rental directory',
    created_at: new Date(Date.now() - 86400000).toISOString(),
    updated_at: new Date().toISOString()
  },
  {
    id: 'conv-re-5',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-5',
    channel: 'whatsapp',
    status: 'open',
    created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
    updated_at: new Date().toISOString()
  }
]

const memoryMessages: ConversationMessage[] = [
  // Conversation 1: Marcus Vance ($3.5M Villa Buyer - VIP Qualified)
  {
    id: 'msg-re-1',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-1',
    sender_type: 'lead',
    content: 'Hi! I saw your beachfront listing on Instagram. Is the 4-bedroom Biscayne Villa still available? We have $3.5M approved cash funds and want to close within 30 days.',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString()
  },
  {
    id: 'msg-re-2',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-1',
    sender_type: 'assistant',
    content: 'Hello Marcus! Yes, the Biscayne Waterfront Villa is available for private showings. Since your $3.5M cash budget matches the seller reserve, would tomorrow at 2:00 PM or Thursday at 11:00 AM work best for a private walkthrough?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 1.8).toISOString()
  },
  {
    id: 'msg-re-3',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-1',
    sender_type: 'lead',
    content: 'Thursday 11 AM works perfectly for me and my partner. Where do we meet?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 1.5).toISOString()
  },
  {
    id: 'msg-re-4',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-1',
    sender_type: 'assistant',
    content: 'Splendid Marcus! Our senior broker Christian Sterling will meet you at the private security gate with chauffeur clearance. I have sent the GPS gate pass and villa brochure to your WhatsApp. See you Thursday at 11:00 AM!',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 1.2).toISOString()
  },

  // Conversation 2: Sophia Martinez ($4.2M 1031 Exchange - Booked)
  {
    id: 'msg-re-5',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-2',
    sender_type: 'lead',
    content: 'Hello Prestige Realty, we have a $4.2M 1031 tax exchange identification window closing in 28 days. Seeking a 12-unit multi-family apartment complex in Brickell or Coral Gables.',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 5).toISOString()
  },
  {
    id: 'msg-re-6',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-2',
    sender_type: 'assistant',
    content: 'Good afternoon Sophia! 1031 exchange deadlines are our specialty. We have two off-market commercial multi-family portfolios with existing 6.8% cap rates matching your timeline. May I share the confidential offering memorandum?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 4.8).toISOString()
  },
  {
    id: 'msg-re-7',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-2',
    sender_type: 'lead',
    content: 'Yes please, send the OM and 3-year rent roll to smartinez@skylineholdings.io.',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 4.5).toISOString()
  },
  {
    id: 'msg-re-8',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-2',
    sender_type: 'assistant',
    content: 'Confidential OM and rent roll dispatched to your inbox! I’ve also reserved a 15-minute briefing with our Commercial Acquisitions Director for Wednesday at 2:00 PM. Calendar invitation confirmed.',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 4.2).toISOString()
  },

  // Conversation 3: David Sterling ($1.8M Penthouse - Contacted)
  {
    id: 'msg-re-9',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-3',
    sender_type: 'lead',
    content: 'Hi, interested in the Downtown Penthouse listing. My pre-approval is $1.8M with JPMorgan Chase. Are twilight showings permitted?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 18).toISOString()
  },
  {
    id: 'msg-re-10',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-3',
    sender_type: 'assistant',
    content: 'Hi David! Welcome to Prestige Realty. The 48th-floor Downtown Penthouse is listed at $1.75M, so your JPMorgan pre-approval is an exact match. Twilight showings are ideal to view the sunset across the bay. Would this Friday at 6:30 PM suit you?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 17.5).toISOString()
  },
  {
    id: 'msg-re-11',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-3',
    sender_type: 'lead',
    content: 'Friday at 6:30 PM is great. Does the unit include deeded parking?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 3600000 * 17).toISOString()
  },

  // Conversation 4: Elena Rostova (Student Rental < $1,200/mo - Courteously Redirected)
  {
    id: 'msg-re-12',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-4',
    sender_type: 'lead',
    content: 'Hello, looking for 1-bedroom condo rentals under $1,200/month near downtown. Student visa, ready to move next week.',
    review_state: 'approved',
    created_at: new Date(Date.now() - 86400000).toISOString()
  },
  {
    id: 'msg-re-13',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-4',
    sender_type: 'assistant',
    content: 'Hello Elena, thank you for contacting Prestige Luxury Realty. Our brokerage represents luxury acquisitions ($1M+) and premium estate leasing from $7,500/mo. We have forwarded your criteria to our partner leasing portal at miamirentaldirectory.com where you can view downtown student rentals within your budget. Wishing you great success with your move!',
    review_state: 'approved',
    created_at: new Date(Date.now() - 86400000 + 120000).toISOString()
  },

  // Conversation 5: Jonathan Hayes (Commercial Office Lease $50k/mo - In Progress)
  {
    id: 'msg-re-14',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-5',
    sender_type: 'lead',
    content: 'Inquiring about 10,000 sq ft prime office space in South Beach. Looking for full floor plate with high ceilings and waterfront views. Lease budget approx $50,000/mo.',
    review_state: 'approved',
    created_at: new Date(Date.now() - 86400000 * 2).toISOString()
  },
  {
    id: 'msg-re-15',
    workspace_id: demoWorkspace,
    conversation_id: 'conv-re-5',
    sender_type: 'assistant',
    content: 'Hello Jonathan! Thank you for contacting Prestige Commercial Group. We represent two full-floor corporate suites in South Beach meeting your exact specifications (10,500 sq ft, private terraces). When is your ideal lease commencement date?',
    review_state: 'approved',
    created_at: new Date(Date.now() - 86400000 * 2 + 300000).toISOString()
  }
]

const memoryFollowupSequences = [
  {
    id: 'seq-re-1',
    workspace_id: demoWorkspace,
    name: 'Luxury Buyer Instant WhatsApp & Email Follow-up',
    status: 'active',
    steps: [
      { action_type: 'whatsapp', delay_config: { minutes: 2 }, config: { subject: 'VIP Tour Confirmation', body: 'Hi {{name}}, thanks for requesting details on our luxury Miami listings. When would you like to schedule your private walkthrough?' } },
      { action_type: 'email', delay_config: { minutes: 120 }, config: { subject: 'Exclusive Off-Market Portfolio for {{name}}', body: 'Hi {{name}},\n\nHere is our curated portfolio of off-market villas matching {{company}} criteria.\n\nPrestige Realty Group' } }
    ]
  }
]

const memoryFollowupExecutions = [
  {
    id: 'exec-re-1',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-1',
    sequence_id: 'seq-re-1',
    state: 'succeeded',
    attempt: 1,
    created_at: new Date(Date.now() - 3600000 * 2).toISOString()
  },
  {
    id: 'exec-re-2',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-2',
    sequence_id: 'seq-re-1',
    state: 'succeeded',
    attempt: 1,
    created_at: new Date(Date.now() - 3600000 * 5).toISOString()
  },
  {
    id: 'exec-re-3',
    workspace_id: demoWorkspace,
    lead_id: 'lead-re-3',
    sequence_id: 'seq-re-1',
    state: 'running',
    attempt: 1,
    created_at: new Date(Date.now() - 3600000 * 1).toISOString()
  }
]

const memoryChangeRequests: ChangeRequest[] = [
  {
    id: 'cr-demo-1',
    workspace_id: demoWorkspace,
    category: 'landing_page',
    title: 'Add virtual 3D tour video to Miami Villa page',
    description: 'Please embed our Matterport 3D walkthrough video right below the headline on the luxury villa funnel.',
    target_funnel_id: 'funnel-re-1',
    priority: 'high',
    status: 'in_progress',
    admin_notes: 'Designer adding Matterport embed iframe.',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString()
  },
  {
    id: 'cr-demo-2',
    workspace_id: demoWorkspace,
    category: 'ai_channels',
    title: 'Connect WhatsApp number for South Beach team',
    description: 'Please route all inquiries from the Downtown Penthouse funnel to our secondary WhatsApp number +1 (305) 555-0199.',
    priority: 'medium',
    status: 'completed',
    admin_notes: 'WhatsApp Cloud API webhook linked to +1 305 555 0199 and active.',
    resolved_at: new Date().toISOString(),
    created_at: new Date(Date.now() - 3600000 * 24).toISOString()
  }
]
const localEnv = (env?: Env): RuntimeEnv => ({ ...(env ?? {}), ...(typeof process !== 'undefined' ? process.env as RuntimeEnv : {}) })

app.use('*', requestCorrelationMiddleware())

app.use('*', async (c, next) => {
  const env = localEnv(c.env)
  if (env.DEMO_MODE === 'false' && !configured(env) && c.req.path !== '/api/v1/health' && c.req.path !== '/api/v1/modules') {
    return c.json({ error: { code: 'PERSISTENCE_NOT_CONFIGURED', message: 'Configure Supabase before using the deployed platform.', requestId: getRequestId(c) } }, 503)
  }
  const origin = env.APP_ORIGIN ?? 'http://localhost:5173'
  return cors({
    origin,
    allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Workspace-Id', 'X-Request-Id'],
    exposeHeaders: ['X-Request-Id', 'Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'],
    maxAge: 600,
  })(c, next)
})

const getRateLimitEnv = (c: import('hono').Context<{ Bindings: Env }>) => localEnv(c.env)
app.use('/auth/sign-in', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.authSignIn, getEnv: getRateLimitEnv, scope: 'ip' }))
app.use('/auth/sign-up', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.authSignIn, getEnv: getRateLimitEnv, scope: 'ip' }))
app.use('/auth/refresh', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.authRefresh, getEnv: getRateLimitEnv, scope: 'ip' }))
app.use('/public/contact', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.publicIntake, getEnv: getRateLimitEnv, scope: 'ip' }))
app.use('/public/funnels/:slug/submissions', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.publicIntake, getEnv: getRateLimitEnv, scope: 'ip' }))
app.use('/ai-agents/*', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.aiExecution, getEnv: getRateLimitEnv, scope: 'workspace_or_ip' }))
app.use('/leads/:id/qualify', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.aiExecution, getEnv: getRateLimitEnv, scope: 'workspace_or_ip' }))
app.use('/leads/:id/reply-draft', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.aiExecution, getEnv: getRateLimitEnv, scope: 'workspace_or_ip' }))
app.use('/leads/:id/conversation/ai-reply', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.aiExecution, getEnv: getRateLimitEnv, scope: 'workspace_or_ip' }))
app.use('/admin/*', createRateLimitMiddleware({ policy: RATE_LIMIT_POLICIES.adminOps, getEnv: getRateLimitEnv, scope: 'actor_or_ip' }))

app.get('/health', (c) => {
  const env = localEnv(c.env)
  const productionMisconfigured = env.DEMO_MODE === 'false' && !configured(env)
  const demo = isDemoMode(env)
  return c.json({
    status: 'ok',
    service: 'buildicy-api',
    version: 'v1',
    mode: demo ? 'demo' : 'live',
    persistence: configured(env) ? 'supabase' : productionMisconfigured ? 'disabled' : 'local-demo-memory',
    authentication: configured(env) ? 'supabase-auth' : productionMisconfigured ? 'not-configured' : 'demo-only'
  })
})
app.get('/modules', (c) => c.json({ data: moduleRegistry }))

async function verifyMetaSignature(rawBody: string, signatureHeader: string | undefined, appSecret: string): Promise<boolean> {
  if (!signatureHeader?.startsWith('sha256=')) return false
  const expectedHex = signatureHeader.slice(7).toLowerCase()
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody))
  const actualHex = Array.from(new Uint8Array(sigBuf), b => b.toString(16).padStart(2, '0')).join('')
  if (actualHex.length !== expectedHex.length) return false
  let diff = 0
  for (let i = 0; i < actualHex.length; i++) diff |= actualHex.charCodeAt(i) ^ expectedHex.charCodeAt(i)
  return diff === 0
}

// WhatsApp Cloud API Integration & Webhook Endpoints
app.get('/integrations/whatsapp/status', async (c) => {
  try {
    const actor = await requireActor(c)
    const env = localEnv(c.env)
    const appOrigin = env.APP_ORIGIN ?? 'http://localhost:5173'
    const ws = memoryWorkspaces.find(w => w.id === actor.workspaceId)
    const waConfigured = Boolean(env.META_WHATSAPP_TOKEN && env.META_WHATSAPP_PHONE_ID)
    return c.json({
      data: {
        status: waConfigured ? 'connected' : 'demo_simulated',
        configured: waConfigured,
        provider: 'meta_whatsapp_cloud_api',
        business_name: ws?.name ?? 'Client Workspace',
        phone_number_id: waConfigured ? env.META_WHATSAPP_PHONE_ID : undefined,
        webhook_url: `${appOrigin}/api/v1/webhooks/whatsapp`,
        verified: waConfigured,
        webhook_active: waConfigured,
        supported_events: ['messages', 'message_deliveries', 'message_reads'],
        ai_qualification: hasConfiguredAIProvider(env) ? `${resolveAIProviderCredentials(env)?.kind ?? 'ai'}-active` : 'not-configured'
      }
    })
  } catch (error) { return errorResponse(c, error) }
})

// Composio Multi-Tenant Tool Connections (Google Calendar, HubSpot, Sheets, Gmail, Social, WhatsApp)
app.get('/integrations/composio/status', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read')
    const env = localEnv(c.env)
    const state = await listComposioConnections(env, actor.workspaceId)
    return c.json({
      data: {
        ...state,
        toolkits: COMPOSIO_TOOLKITS,
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/integrations/composio/connect', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.manage')
    const env = localEnv(c.env)
    const parsed = z.object({
      toolkitSlug: z.string().trim().min(2).max(60),
      callbackUrl: z.string().url().optional(),
    }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Select a valid integration toolkit to connect.' } }, 422)
    }
    const result = await initiateComposioConnection(env, {
      workspaceId: actor.workspaceId,
      toolkitSlug: parsed.data.toolkitSlug,
      callbackUrl: parsed.data.callbackUrl,
    })
    return c.json({ data: result }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.delete('/integrations/composio/accounts/:id', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.manage')
    const env = localEnv(c.env)
    const id = c.req.param('id')
    const result = await disconnectComposioConnection(env, actor.workspaceId, id)
    await recordWorkspaceNotification(
      env,
      actor.workspaceId,
      'integration_failed',
      'Integration Disconnected',
      `Connected account ${id} was disconnected from your workspace.`,
      { recipientScope: 'all', entityType: 'integration', entityId: id, idempotencyKey: `int-disc:${id}`, requestId: getRequestId(c) }
    )
    return c.json({ data: result })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/integrations/test', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read')
    const env = localEnv(c.env)
    const body = await c.req.json().catch(() => ({})) as { channelId?: string; toolkitSlug?: string }
    const composioState = await listComposioConnections(env, actor.workspaceId)
    const matchingAccount = body.toolkitSlug
      ? composioState.accounts.find(a => a.toolkitSlug === body.toolkitSlug && a.status === 'ACTIVE')
      : undefined

    if (matchingAccount) {
      return c.json({
        data: {
          ok: true,
          status: 'connected',
          detail: `Verified active ${matchingAccount.mode === 'composio_live' ? 'Composio OAuth' : 'demo'} connection (${matchingAccount.id}).`,
        },
      })
    }

    if (body.channelId === 'whatsapp') {
      const waConfigured = Boolean(env.META_WHATSAPP_TOKEN && env.META_WHATSAPP_PHONE_ID)
      return c.json({
        data: {
          ok: true,
          status: waConfigured ? 'connected' : 'ready',
          detail: waConfigured
            ? 'Meta WhatsApp Cloud API credentials verified.'
            : 'Webhook endpoint active; connect via Composio or set META_WHATSAPP_TOKEN.',
        },
      })
    }

    const wsFunnels = memoryFunnels.filter(f => f.workspace_id === actor.workspaceId && f.status === 'published')
    return c.json({
      data: {
        ok: true,
        status: wsFunnels.length > 0 ? 'ready' : 'not_connected',
        detail: wsFunnels.length > 0
          ? `Endpoint reachable and ${wsFunnels.length} live funnel(s) ready to receive traffic.`
          : 'Publish a funnel or connect a Composio tool account to activate this channel.',
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/webhooks/whatsapp', (c) => {
  const mode = c.req.query('hub.mode')
  const token = c.req.query('hub.verify_token')
  const challenge = c.req.query('hub.challenge')
  const env = localEnv(c.env)
  const verifyToken = env.WHATSAPP_VERIFY_TOKEN
  if (!verifyToken && configured(env)) {
    return c.text('Webhook verify token not configured', 503)
  }
  const expectedToken = verifyToken ?? 'buildicy_meta_verify_2026'
  if (mode === 'subscribe' && token === expectedToken) {
    return c.text(challenge ?? 'OK', 200)
  }
  return c.text('Forbidden: Invalid verification token', 403)
})

app.post('/webhooks/whatsapp', async (c) => {
  const env = localEnv(c.env)
  const rawBody = await c.req.text().catch(() => '')
  if (env.META_WHATSAPP_APP_SECRET) {
    const sig = c.req.header('X-Hub-Signature-256')
    const valid = await verifyMetaSignature(rawBody, sig, env.META_WHATSAPP_APP_SECRET)
    if (!valid) {
      return c.json({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid Meta webhook signature.' } }, 401)
    }
  } else if (configured(env)) {
    return c.json({ error: { code: 'WEBHOOK_SECRET_REQUIRED', message: 'Configure META_WHATSAPP_APP_SECRET to accept live WhatsApp webhooks.' } }, 503)
  }

  let payload: Record<string, any> | null = null
  try { payload = rawBody ? JSON.parse(rawBody) : null } catch { payload = null }
  const entry = payload?.entry?.[0]
  const changes = entry?.changes?.[0]?.value
  const msgObj = changes?.messages?.[0]
  if (!msgObj && configured(env)) {
    return c.json({ status: 'ignored_non_message_event' }, 200)
  }
  const fromPhone = msgObj?.from ?? (!configured(env) ? '13058924411' : '')
  const textBody = msgObj?.text?.body ?? (!configured(env) ? 'Inquiry regarding properties' : '')
  if (!fromPhone || !textBody) {
    return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Missing sender phone or message body.' } }, 422)
  }
  const profileName = changes?.contacts?.[0]?.profile?.name ?? 'WhatsApp Prospect'

  if (!configured(env)) {
    let lead = memoryLeads.find(l => l.email.includes(fromPhone) || l.name === profileName)
    if (!lead) {
      lead = {
        id: `lead-wa-${Date.now()}`,
        workspace_id: demoWorkspace,
        name: profileName,
        email: `${fromPhone}@whatsapp.user`,
        company: 'Inbound WhatsApp Buyer',
        service: textBody,
        status: 'new',
        source: 'whatsapp_cloud_api',
        created_at: new Date().toISOString(),
        consent: true
      }
      memoryLeads.unshift(lead)
    }

    let conv = memoryConversations.find(cv => cv.lead_id === lead!.id)
    if (!conv) {
      conv = {
        id: `conv-wa-${Date.now()}`,
        workspace_id: demoWorkspace,
        lead_id: lead.id,
        channel: 'whatsapp',
        status: 'open',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }
      memoryConversations.push(conv)
    }

    const incomingMsg: ConversationMessage = {
      id: crypto.randomUUID(),
      workspace_id: demoWorkspace,
      conversation_id: conv.id,
      sender_type: 'lead',
      content: textBody,
      review_state: 'approved',
      created_at: new Date().toISOString()
    }
    memoryMessages.push(incomingMsg)
    conv.updated_at = new Date().toISOString()

    await autoQualifyLeadRecord(env, demoWorkspace, {
      leadId: lead.id,
      name: lead.name,
      email: lead.email,
      phone: fromPhone,
      serviceInquiry: textBody,
    }, undefined, msgObj?.id ? `wa-qual:${msgObj.id}` : undefined)

    return c.json({ status: 'received', message_id: incomingMsg.id, lead_id: lead.id })
  }

  // Real Production Supabase Database Persistence
  try {
    const phoneNumberId = changes?.metadata?.phone_number_id as string | undefined
    let targetWorkspaceId: string | undefined = c.req.header('X-Workspace-Id')
    if (!targetWorkspaceId && phoneNumberId) {
      const connRows = await supabaseServiceRequest<Array<{ workspace_id: string }>>(
        env,
        `/rest/v1/integration_connections?select=workspace_id&provider=eq.whatsapp&config->>phone_number_id=eq.${encodeURIComponent(phoneNumberId)}&limit=1`
      )
      targetWorkspaceId = connRows[0]?.workspace_id
    }
    if (!targetWorkspaceId) {
      const wsRows = await supabaseServiceRequest<Array<{ id: string }>>(
        env,
        '/rest/v1/workspaces?select=id&is_demo=eq.false&status=eq.active&order=created_at.asc&limit=1'
      )
      targetWorkspaceId = wsRows[0]?.id
    }
    if (!targetWorkspaceId) {
      return c.json({ error: { code: 'WORKSPACE_UNRESOLVED', message: 'No active production workspace matched this WhatsApp phone number ID.', requestId: getRequestId(c) } }, 422)
    }

    const phoneClean = fromPhone.replace(/\D/g, '')
    const existingRows = await supabaseServiceRequest<Array<{ id: string }>>(env, `/rest/v1/leads?select=id&workspace_id=eq.${targetWorkspaceId}&phone=eq.${phoneClean}&limit=1`)
    let leadId: string | undefined = existingRows?.[0]?.id
    if (!leadId) {
      const newLead = await supabaseServiceRequest<Array<{ id: string }>>(env, '/rest/v1/leads', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          workspace_id: targetWorkspaceId,
          name: profileName,
          email_normalized: `${phoneClean}@inbound.whatsapp`,
          phone: phoneClean,
          whatsapp_number: phoneClean,
          company: 'WhatsApp Inbound Prospect',
          source: 'whatsapp_cloud_api',
          stage: 'NEW',
          consent_status: true
        })
      })
      leadId = newLead?.[0]?.id
      if (leadId) {
        await autoQualifyLeadRecord(env, targetWorkspaceId, {
          leadId,
          name: profileName,
          email: `${phoneClean}@inbound.whatsapp`,
          phone: phoneClean,
          serviceInquiry: textBody,
        }, undefined, msgObj?.id ? `wa-qual:${msgObj.id}` : `wa-qual:${leadId}`)
      }
    }

    if (leadId) {
      const convRows = await supabaseServiceRequest<Array<{ id: string }>>(env, `/rest/v1/conversations?select=id&workspace_id=eq.${targetWorkspaceId}&lead_id=eq.${leadId}&limit=1`)
      let convId: string | undefined = convRows?.[0]?.id
      if (!convId) {
        const newConv = await supabaseServiceRequest<Array<{ id: string }>>(env, '/rest/v1/conversations', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            workspace_id: targetWorkspaceId,
            lead_id: leadId,
            channel: 'whatsapp',
            status: 'open'
          })
        })
        convId = newConv?.[0]?.id
      }

      if (convId) {
        await supabaseServiceRequest(env, '/rest/v1/conversation_messages', {
          method: 'POST',
          body: JSON.stringify({
            workspace_id: targetWorkspaceId,
            conversation_id: convId,
            sender_type: 'lead',
            content: textBody,
            review_state: 'approved'
          })
        })
      }
      return c.json({ status: 'received', lead_id: leadId, conversation_id: convId })
    }
    return c.json({ error: { code: 'WEBHOOK_PERSISTENCE_FAILED', message: 'Failed to resolve or create lead for inbound WhatsApp message.', requestId: getRequestId(c) } }, 500)
  } catch (err) {
    logEvent('error', 'whatsapp_webhook_failed', { requestId: getRequestId(c), error: err })
    return errorResponse(c, err)
  }
})

app.post('/auth/sign-in', async (c) => {
  const env = localEnv(c.env)
  const schema = z.object({ email: z.string().email(), password: z.string().min(6).max(200) })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a valid email and password.' } }, 422)

  // Live mode: strictly authenticate against Supabase Auth (never issue static demo tokens)
  if (configured(env)) {
    try {
      const data = (await supabaseAuth(env, 'password', parsed.data)) as Record<string, unknown> & {
        access_token?: string
        user?: { id?: string; email?: string; role?: string }
      }
      if (data && data.access_token) {
        const userId = data.user?.id
        let resolvedRole = 'workspace_owner'
        let workspaceId: string | null = null
        if (userId) {
          const adminRows = await supabaseServiceRequest<Array<{ profile_id: string }>>(
            env,
            `/rest/v1/platform_admins?select=profile_id&profile_id=eq.${userId}&limit=1`
          ).catch(() => [])
          if (adminRows.length > 0) {
            resolvedRole = 'platform_admin'
          } else {
            const memberships = await supabaseServiceRequest<Array<{ workspace_id: string; roles?: { code?: string } | null }>>(
              env,
              `/rest/v1/workspace_memberships?select=workspace_id,roles!workspace_memberships_role_id_fkey(code)&profile_id=eq.${userId}&status=eq.active&order=created_at.asc&limit=1`
            ).catch(() => [])
            if (memberships[0]) {
              workspaceId = memberships[0].workspace_id
              resolvedRole = memberships[0].roles?.code ?? 'workspace_owner'
            }
          }
        }
        return c.json({
          data: {
            ...data,
            role: resolvedRole,
            workspace_id: workspaceId,
            user: { ...(data.user ?? {}), role: resolvedRole },
          }
        })
      }
      return c.json({ error: { code: 'AUTH_FAILED', message: 'Invalid email or password.' } }, 401)
    } catch (error) {
      const candidate = error as { status?: number; code?: string; message?: string }
      return c.json({ error: { code: candidate.code ?? 'AUTH_FAILED', message: candidate.message ?? 'Invalid email or password.' } }, 401)
    }
  }

  // Demo mode only: dedicated demo portal credentials
  const email = parsed.data.email.toLowerCase()
  const dynOwner = Object.values(dynamicDemoOwners).find(o => o.email === email && o.password === parsed.data.password)
  if (dynOwner) {
    return c.json({
      data: {
        access_token: dynOwner.token,
        refresh_token: `refresh-${dynOwner.token}`,
        user: { id: dynOwner.userId, email: dynOwner.email, role: 'workspace_owner' },
        workspace_id: dynOwner.workspaceId,
        role: 'workspace_owner'
      }
    })
  }
  if (email === 'admin@buildicy.com' && parsed.data.password === 'Password123!') {
    return c.json({
      data: {
        access_token: 'buildicy-session-admin-token',
        refresh_token: 'buildicy-session-refresh-admin',
        user: { id: '00000000-0000-4000-a000-000000000001', email: 'admin@buildicy.com', role: 'platform_admin' },
        workspace_id: null,
        role: 'platform_admin'
      }
    })
  }
  if (email === 'client@prestigerealty.com' && parsed.data.password === 'Password123!') {
    return c.json({
      data: {
        access_token: 'buildicy-session-client-token',
        refresh_token: 'buildicy-session-refresh-client',
        user: { id: '00000000-0000-4000-a000-000000000002', email: 'client@prestigerealty.com', role: 'workspace_owner' },
        workspace_id: demoWorkspace,
        role: 'workspace_owner'
      }
    })
  }
  if (email === 'owner@apexadvisory.com' && parsed.data.password === 'Password123!') {
    return c.json({
      data: {
        access_token: 'buildicy-session-apex-token',
        refresh_token: 'buildicy-session-refresh-apex',
        user: { id: '00000000-0000-4000-a000-000000000003', email: 'owner@apexadvisory.com', role: 'workspace_owner' },
        workspace_id: '00000000-0000-4000-8000-000000000002',
        role: 'workspace_owner'
      }
    })
  }

  return c.json({ error: { code: 'AUTH_FAILED', message: 'Invalid credentials. In demo mode, use admin@buildicy.com or client@prestigerealty.com.' } }, 401)
})
app.post('/auth/sign-up', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Configure Supabase to enable account creation.' } }, 503)
  const schema = z.object({ name: z.string().trim().min(2).max(120), email: z.string().email(), password: z.string().min(10).max(200) })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter your name, a valid email and a password of at least 10 characters.' } }, 422)
  try { return c.json({ data: await supabaseAuth(env, 'signup', { email: parsed.data.email, password: parsed.data.password, data: { name: parsed.data.name } }) }, 201) }
  catch (error) { return c.json({ error: { code: 'SIGN_UP_FAILED', message: error instanceof Error ? error.message : 'Account creation failed.' } }, 400) }
})
app.post('/auth/refresh', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({ refresh_token: z.string().min(1) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'REFRESH_TOKEN_REQUIRED', message: 'Sign in again to continue.' } }, 401)
  if (!configured(env)) {
    if (parsed.data.refresh_token === 'buildicy-session-refresh-admin') {
      return c.json({ data: { access_token: 'buildicy-session-admin-token', refresh_token: 'buildicy-session-refresh-admin' } })
    }
    if (parsed.data.refresh_token === 'buildicy-session-refresh-client') {
      return c.json({ data: { access_token: 'buildicy-session-client-token', refresh_token: 'buildicy-session-refresh-client' } })
    }
    if (parsed.data.refresh_token === 'buildicy-session-refresh-apex') {
      return c.json({ data: { access_token: 'buildicy-session-apex-token', refresh_token: 'buildicy-session-refresh-apex' } })
    }
    const dynOwner = Object.values(dynamicDemoOwners).find(o => `refresh-${o.token}` === parsed.data.refresh_token)
    if (dynOwner) {
      return c.json({ data: { access_token: dynOwner.token, refresh_token: `refresh-${dynOwner.token}` } })
    }
    return c.json({ error: { code: 'SESSION_EXPIRED', message: 'Your session expired. Please sign in again.' } }, 401)
  }
  try { return c.json({ data: await supabaseAuth(env, 'refresh', parsed.data) }) }
  catch { return c.json({ error: { code: 'SESSION_EXPIRED', message: 'Your session expired. Please sign in again.' } }, 401) }
})
app.post('/auth/sign-out', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ data: { signedOut: true } })
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '')
  if (token && env.SUPABASE_URL && env.SUPABASE_ANON_KEY) await fetch(`${env.SUPABASE_URL}/auth/v1/logout`, { method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } }).catch(() => undefined)
  return c.json({ data: { signedOut: true } })
})
app.get('/auth/me', async (c) => {
  const env = localEnv(c.env)
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return c.json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } }, 401)

  if (!configured(env)) {
    const demoAccount = DEMO_ACCOUNTS[token]
    if (!demoAccount) return c.json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } }, 401)
    return c.json({
      data: {
        id: demoAccount.userId,
        email: demoAccount.email,
        workspaceId: demoAccount.isPlatformAdmin ? null : demoAccount.defaultWorkspaceId,
        role: demoAccount.role,
        isPlatformAdmin: demoAccount.isPlatformAdmin
      }
    })
  }

  try {
    const user = await supabaseRequest<{ id: string; email?: string }>(env, token, '/auth/v1/user').catch((err) => {
      const status = (err as { status?: number })?.status
      if (status === 401 || status === 403) {
        throw new SupabaseHttpError('Your session has expired. Please sign in again.', 401, 'AUTH_REQUIRED')
      }
      throw err
    })
    const admin = await supabaseServiceRequest<Array<{ profile_id: string }>>(env, `/rest/v1/platform_admins?select=profile_id&profile_id=eq.${user.id}&limit=1`).catch(() => [] as Array<{ profile_id: string }>)
    if (admin.length) return c.json({ data: { id: user.id, email: user.email, workspaceId: null, role: 'platform_admin', isPlatformAdmin: true } })
    const requestedWorkspaceId = c.req.header('X-Workspace-Id')
    const memberships = await supabaseServiceRequest<Array<{ workspace_id: string; roles?: { code?: string } | null }>>(env, `/rest/v1/workspace_memberships?select=workspace_id,roles!workspace_memberships_role_id_fkey(code)&profile_id=eq.${user.id}&status=eq.active&order=created_at.asc&limit=10`).catch(() => [] as Array<{ workspace_id: string; roles?: { code?: string } | null }>)
    const membership = requestedWorkspaceId ? memberships.find(m => m.workspace_id === requestedWorkspaceId) : memberships[0]
    const workspaceId = membership?.workspace_id ?? null
    const role = (membership?.roles as { code?: string } | null)?.code ?? 'workspace_owner'
    return c.json({ data: { id: user.id, email: user.email, workspaceId, role, isPlatformAdmin: false } })
  }
  catch (error) { const candidate = error as { status?: number; code?: string; message?: string }; const status = candidate.status === 403 ? 403 : 401; return c.json({ error: { code: candidate.code ?? 'AUTH_REQUIRED', message: candidate.message ?? 'Sign in to continue.' } }, status) }
})
app.get('/auth/workspaces', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Configure Supabase to enable sign-in.' } }, 503)
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return c.json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } }, 401)
  try {
    const user = await supabaseRequest<{ id: string }>(env, token, '/auth/v1/user').catch((err) => {
    const status = (err as { status?: number })?.status
    if (status === 401 || status === 403) {
      throw new SupabaseHttpError('Your session has expired. Please sign in again.', 401, 'AUTH_REQUIRED')
    }
    throw err
  })
    const workspaces = await supabaseRequest<Array<{ workspace_id: string; roles?: { code: string } | { code: string }[]; workspaces?: { id: string; name: string; slug: string } | { id: string; name: string; slug: string }[] }>>(env, token, `/rest/v1/workspace_memberships?select=workspace_id,roles!workspace_memberships_role_id_fkey(code),workspaces!workspace_memberships_workspace_id_fkey(id,name,slug)&profile_id=eq.${user.id}&status=eq.active&order=created_at.asc`)
    return c.json({ data: workspaces.map((membership) => { const item = Array.isArray(membership.workspaces) ? membership.workspaces[0] : membership.workspaces; const role = Array.isArray(membership.roles) ? membership.roles[0] : membership.roles; return { ...item, workspace_id: membership.workspace_id, role: role?.code } }) })
  } catch (error) { return errorResponse(c, error) }
})
app.post('/workspaces', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Configure Supabase to create a persistent workspace.' } }, 503)
  const schema = z.object({ name: z.string().trim().min(2).max(120), slug: z.string().trim().min(3).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a workspace name and URL-safe slug.' } }, 422)
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return c.json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to create a workspace.' } }, 401)
  try {
    const id = await supabaseRequest<string>(env, token, '/rest/v1/rpc/create_workspace', { method: 'POST', body: JSON.stringify({ workspace_name: parsed.data.name, workspace_slug: parsed.data.slug }) })
    return c.json({ data: { id, name: parsed.data.name, slug: parsed.data.slug } }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.get('/public/funnels/:slug', async (c) => {
  const env = localEnv(c.env)
  const slug = c.req.param('slug')
  if (configured(env)) {
    try {
      const data = await supabaseRequest<Record<string, unknown>>(env, undefined, '/rest/v1/rpc/get_public_funnel', { method: 'POST', body: JSON.stringify({ requested_slug: slug }) })
      return c.json({ data })
    } catch (error) { return errorResponse(c, error) }
  }
  const funnel = memoryFunnels.find((item) => item.slug === slug && item.status === 'published')
  if (!funnel) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'This funnel is not available.' } }, 404)
  return c.json({ data: { name: funnel.name, slug: funnel.slug, headline: funnel.headline, description: funnel.description, fields: funnel.fields } })
})

app.post('/public/contact', async (c) => {
  const env = localEnv(c.env)
  const schema = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().email().max(200),
    company: z.string().trim().max(160).optional().default(''),
    message: z.string().trim().min(5).max(3000)
  })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter your name, valid email, and project details.' } }, 422)

  if (configured(env)) {
    try {
      if (env.SUPABASE_SERVICE_ROLE_KEY) {
        const wsRows = await supabaseServiceRequest<Array<{ id: string }>>(
          env,
          '/rest/v1/workspaces?select=id&is_demo=eq.false&status=eq.active&order=created_at.asc&limit=1'
        )
        const targetWorkspaceId = wsRows[0]?.id
        if (!targetWorkspaceId) {
          return c.json({ error: { code: 'WORKSPACE_UNRESOLVED', message: 'No active production workspace configured for consultation intake.', requestId: getRequestId(c) } }, 503)
        }
        const insertedRows = await supabaseServiceRequest<Array<Record<string, unknown>>>(env, '/rest/v1/leads', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            workspace_id: targetWorkspaceId,
            name: parsed.data.name,
            email_normalized: parsed.data.email.toLowerCase(),
            company: parsed.data.company || 'Website Consultation',
            source: 'website-consultation',
            status: 'new',
            consent_status: true,
            communication_preferences: { service: parsed.data.message }
          })
        })
        if (insertedRows[0]?.id) {
          const newLeadId = String(insertedRows[0].id)
          await recordWorkspaceNotification(
            env,
            targetWorkspaceId,
            'enquiry_received',
            `New Enquiry: ${parsed.data.name}`,
            'Submitted consultation enquiry via website.',
            { recipientScope: 'workspace', entityType: 'lead', entityId: newLeadId, idempotencyKey: `enquiry:${newLeadId}`, requestId: getRequestId(c) }
          )
          await autoQualifyLeadRecord(env, targetWorkspaceId, {
            leadId: newLeadId,
            name: parsed.data.name,
            email: parsed.data.email.toLowerCase(),
            serviceInquiry: parsed.data.message,
          }).catch((err) => {
            logEvent('warn', 'auto_qualify_failed', { requestId: getRequestId(c), workspaceId: targetWorkspaceId, leadId: newLeadId, source: 'public_contact', error: err })
          })
        }
      }
      return c.json({ data: { received: true, message: 'Consultation request received. Our Buildicy architect will reply shortly.' } }, 201)
    } catch (error) { return errorResponse(c, error) }
  }

  const now = new Date().toISOString()
  const newLead: Lead = {
    id: `lead-web-${crypto.randomUUID().slice(0, 8)}`,
    workspace_id: demoWorkspace,
    name: parsed.data.name,
    email: parsed.data.email.toLowerCase(),
    company: parsed.data.company || 'Website Consultation',
    service: parsed.data.message,
    status: 'new',
    stage: 'NEW',
    source: 'website-consultation',
    created_at: now,
    last_activity_at: now,
    consent: true,
    activity_logs: [{
      id: `act-${crypto.randomUUID()}`,
      action: 'WEBSITE_CONSULTATION_SUBMITTED',
      details: 'Submitted consultation request from Buildicy public website.',
      created_at: now,
      actor: 'Public Website'
    }]
  }
  memoryLeads.unshift(newLead)
  await recordWorkspaceNotification(
    env,
    demoWorkspace,
    'enquiry_received',
    `New Enquiry: ${newLead.name}`,
    'Submitted consultation enquiry via website.',
    { recipientScope: 'workspace', entityType: 'lead', entityId: newLead.id, idempotencyKey: `enquiry:${newLead.id}`, requestId: getRequestId(c) }
  )
  await autoQualifyLeadRecord(env, demoWorkspace, {
    leadId: newLead.id,
    name: newLead.name,
    email: newLead.email,
    serviceInquiry: newLead.service,
  }).catch((err) => {
    logEvent('warn', 'auto_qualify_failed', { requestId: getRequestId(c), workspaceId: demoWorkspace, leadId: newLead.id, source: 'public_contact_demo', error: err })
  })
  return c.json({ data: { received: true, message: 'Consultation request received. Our Buildicy architect will reply shortly.' } }, 201)
})
app.post('/public/funnels/:slug/views', async (c) => {
  const env = localEnv(c.env)
  const slug = c.req.param('slug')
  const fingerprint = await fingerprintRequest(c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? 'visitor-client')
  if (configured(env)) {
    try {
      const data = await supabaseRequest(env, undefined, '/rest/v1/rpc/record_funnel_view', { method: 'POST', body: JSON.stringify({ requested_slug: slug, request_fingerprint: fingerprint }) })
      return c.json({ data })
    } catch (error) { return errorResponse(c, error) }
  }
  const funnel = memoryFunnels.find((item) => item.slug === slug && item.status === 'published')
  if (!funnel) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'This funnel is not available.' } }, 404)
  memoryFunnelViews[slug] = (memoryFunnelViews[slug] ?? 0) + 1
  return c.json({ data: { recorded: true, views: memoryFunnelViews[slug] } })
})
app.post('/public/funnels/:slug/submissions', async (c) => {
  const env = localEnv(c.env)
  const raw = await c.req.json().catch(() => null)
  if (configured(env)) {
    const parsed = z.object({ answers: z.record(z.string(), z.unknown()), consent: z.literal(true) }).safeParse(raw)
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Check the required fields and consent.' } }, 422)
    try {
      const fingerprint = await fingerprintRequest(c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? 'unknown')
      const data = await supabaseRequest<{ lead_id?: string; workspace_id?: string }>(env, undefined, '/rest/v1/rpc/submit_public_funnel', { method: 'POST', body: JSON.stringify({ requested_slug: c.req.param('slug'), submitted_answers: { ...parsed.data.answers, consent: true }, consented: true, request_fingerprint: fingerprint, request_key: c.req.header('Idempotency-Key') ?? null }) })
      if (data?.lead_id && data?.workspace_id) {
        const ans = parsed.data.answers
        await recordWorkspaceNotification(
          env,
          data.workspace_id,
          'enquiry_received',
          `New Funnel Enquiry: ${String(ans.name ?? 'Prospect')}`,
          `Enquiry submitted via funnel "${c.req.param('slug')}".`,
          { recipientScope: 'workspace', entityType: 'lead', entityId: data.lead_id, idempotencyKey: `enquiry:${data.lead_id}`, requestId: getRequestId(c) }
        )
        await autoQualifyLeadRecord(env, data.workspace_id, {
          leadId: data.lead_id,
          name: String(ans.name ?? 'Prospect'),
          email: typeof ans.email === 'string' ? ans.email : undefined,
          phone: typeof ans.phone === 'string' ? ans.phone : undefined,
          serviceInquiry: String(ans.service ?? ans.inquiry ?? ''),
          budgetText: typeof ans.budget === 'string' ? ans.budget : undefined,
          location: typeof ans.location === 'string' ? ans.location : undefined,
          timelineText: typeof ans.timeline === 'string' ? ans.timeline : undefined,
          answers: ans,
        }).catch((err) => {
          logEvent('warn', 'auto_qualify_failed', { requestId: getRequestId(c), workspaceId: data.workspace_id, leadId: data.lead_id, source: 'public_funnel_submission', error: err })
        })
      }
      return c.json({ data }, 201)
    } catch (error) { return errorResponse(c, error) }
  }
  const funnel = memoryFunnels.find((item) => item.slug === c.req.param('slug') && item.status === 'published')
  if (!funnel) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'This funnel is not available.' } }, 404)
  const value = raw && typeof raw === 'object' && 'answers' in raw ? { ...(raw as { answers: Record<string, unknown> }).answers, consent: (raw as { consent?: boolean }).consent } : raw
  const parsed = formSubmissionSchema.safeParse(value)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Check the required fields and consent.', fields: parsed.error.flatten().fieldErrors } }, 422)
  const email = parsed.data.email.trim().toLowerCase()
  let lead = memoryLeads.find((item) => item.workspace_id === funnel.workspace_id && item.email === email)
  if (!lead) { lead = { id: crypto.randomUUID(), workspace_id: funnel.workspace_id, ...parsed.data, email, status: 'new', source: funnel.slug, created_at: new Date().toISOString() }; memoryLeads.unshift(lead) }
  await recordWorkspaceNotification(
    env,
    funnel.workspace_id,
    'enquiry_received',
    `New Funnel Enquiry: ${lead.name}`,
    `Enquiry submitted via funnel "${funnel.slug}".`,
    { recipientScope: 'workspace', entityType: 'lead', entityId: lead.id, idempotencyKey: `enquiry:${lead.id}`, requestId: getRequestId(c) }
  )
  await autoQualifyLeadRecord(env, funnel.workspace_id, {
    leadId: lead.id,
    name: lead.name,
    email: lead.email,
    serviceInquiry: lead.service,
  }).catch((err) => {
    logEvent('warn', 'auto_qualify_failed', { requestId: getRequestId(c), workspaceId: funnel.workspace_id, leadId: lead.id, source: 'public_funnel_submission_demo', error: err })
  })
  return c.json({ data: { receipt: crypto.randomUUID(), message: 'Thanks — your enquiry has been received.' } }, 201)
})

app.get('/workspaces/current/modules', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<{ module_code: string; enabled: boolean; config: unknown }>>(env, actor.accessToken, `/rest/v1/workspace_modules?select=module_code,enabled,config&workspace_id=eq.${actor.workspaceId}`)
      return c.json({ data: modules.map((item) => ({ ...item, enabled: rows.some((row) => row.module_code === item.code && row.enabled) })) })
    }
    const ws = memoryWorkspaces.find(w => w.id === actor.workspaceId)
    return c.json({ data: modules.map((item) => ({ ...item, enabled: ws ? Boolean(ws.modules[item.code as keyof typeof ws.modules]) : item.code === 'ai_funnel' })) })
  } catch (error) { return errorResponse(c, error) }
})

app.route('/', createLeadRoutes({
  localEnv,
  requireActor,
  errorResponse,
  mapLead,
  memoryLeads,
  onLeadUpdated: async ({ env: routeEnv, workspaceId, lead, accessToken }) => {
    await autoQualifyLeadRecord(routeEnv as RuntimeEnv, workspaceId, {
      leadId: String(lead.id),
      name: String(lead.name ?? 'Lead'),
      email: lead.email ? String(lead.email) : undefined,
      phone: lead.phone ? String(lead.phone) : undefined,
      serviceInquiry: String(lead.service ?? lead.requirements ?? lead.notes ?? ''),
      budgetText: lead.budget ? String(lead.budget) : undefined,
      budgetNumeric: typeof lead.budget_numeric === 'number' ? lead.budget_numeric : undefined,
      location: lead.location ? String(lead.location) : undefined,
      timelineText: lead.timeline ? String(lead.timeline) : undefined,
      timelineDays: typeof lead.timeline_days === 'number' ? lead.timeline_days : undefined,
      financingStatus: lead.financing_status ? String(lead.financing_status) : undefined,
    }, accessToken)
  },
}))

app.post('/leads', async (c) => {
  const env = localEnv(c.env)
  const schema = z.object({
    name: z.string().trim().min(1).max(160),
    email: z.string().email().optional(),
    phone: z.string().max(40).optional(),
    company: z.string().max(160).optional(),
    service: z.string().max(2000).default(''),
    budget: z.string().max(120).optional(),
    budget_numeric: z.number().optional(),
    location: z.string().max(200).optional(),
    timeline: z.string().max(120).optional(),
    timeline_days: z.number().optional(),
    financing_status: z.string().max(120).optional(),
    source: z.string().max(80).default('manual'),
  })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide valid lead details.' } }, 422)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const budgetNumeric = parsed.data.budget_numeric ?? parseBudgetAmount(parsed.data.budget ?? parsed.data.service)
    const timelineDays = parsed.data.timeline_days ?? parseTimelineDays(parsed.data.timeline ?? parsed.data.service)
    if (!configured(env)) {
      const created: Lead = {
        id: `lead-${crypto.randomUUID().slice(0, 8)}`,
        workspace_id: actor.workspaceId,
        name: parsed.data.name,
        email: parsed.data.email ?? '',
        phone: parsed.data.phone ?? '',
        company: parsed.data.company ?? '',
        service: parsed.data.service,
        budget: parsed.data.budget ?? (budgetNumeric ? String(budgetNumeric) : 'Not specified'),
        budget_numeric: budgetNumeric ?? 0,
        location: parsed.data.location ?? '',
        timeline: parsed.data.timeline ?? (timelineDays ? `${timelineDays} days` : 'Not specified'),
        timeline_days: timelineDays ?? 0,
        financing_status: parsed.data.financing_status ?? 'Not specified',
        status: 'new',
        stage: 'NEW',
        recovery_score: 0,
        source: parsed.data.source,
        assigned_agent_name: 'Unassigned',
        created_at: new Date().toISOString(),
        consent: true,
      }
      memoryLeads.unshift(created)
      await autoQualifyLeadRecord(env, actor.workspaceId, {
        leadId: created.id,
        name: created.name,
        email: created.email,
        phone: created.phone,
        serviceInquiry: created.service,
        budgetText: created.budget,
        budgetNumeric: created.budget_numeric && created.budget_numeric > 0 ? created.budget_numeric : undefined,
        location: created.location,
        timelineText: created.timeline,
        timelineDays: created.timeline_days && created.timeline_days > 0 ? created.timeline_days : undefined,
        financingStatus: created.financing_status,
      }).catch((err) => {
        logEvent('warn', 'auto_qualify_failed', { requestId: getRequestId(c), workspaceId: actor.workspaceId, leadId: created.id, source: 'lead_create_demo', error: err })
      })
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'enquiry_received',
        `New Lead: ${created.name}`,
        `Lead captured from ${created.source}.`,
        { recipientScope: 'workspace', entityType: 'lead', entityId: created.id, idempotencyKey: `enquiry:${created.id}`, requestId: getRequestId(c) }
      )
      return c.json({ data: created }, 201)
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/leads', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        workspace_id: actor.workspaceId,
        name: parsed.data.name,
        email_normalized: parsed.data.email?.toLowerCase() ?? null,
        phone_normalized: parsed.data.phone ?? null,
        company: parsed.data.company ?? '',
        source: parsed.data.source,
        status: 'new',
        communication_preferences: {
          service: parsed.data.service,
          budget: parsed.data.budget,
          budget_numeric: budgetNumeric,
          location: parsed.data.location,
          timeline: parsed.data.timeline,
          timeline_days: timelineDays,
          financing_status: parsed.data.financing_status,
        },
      }),
    })
    const createdRow = rows[0] ?? {}
    if (createdRow.id) {
      const leadId = String(createdRow.id)
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'enquiry_received',
        `New Lead: ${parsed.data.name}`,
        `Lead captured from ${parsed.data.source}.`,
        { recipientScope: 'workspace', entityType: 'lead', entityId: leadId, idempotencyKey: `enquiry:${leadId}`, requestId: getRequestId(c) }
      )
      await autoQualifyLeadRecord(env, actor.workspaceId, {
        leadId,
        name: parsed.data.name,
        email: parsed.data.email,
        phone: parsed.data.phone,
        serviceInquiry: parsed.data.service,
        budgetText: parsed.data.budget,
        budgetNumeric,
        location: parsed.data.location,
        timelineText: parsed.data.timeline,
        timelineDays,
        financingStatus: parsed.data.financing_status,
      }, actor.accessToken).catch((err) => {
        logEvent('warn', 'auto_qualify_failed', { requestId: getRequestId(c), workspaceId: actor.workspaceId, leadId, source: 'lead_create', error: err })
      })
    }
    return c.json({ data: mapLead(createdRow) }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.get('/leads/:id/evaluations', async (c) => {
  const env = localEnv(c.env)
  const leadId = c.req.param('id')
  try {
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    if (!configured(env)) {
      const lead = memoryLeads.find(l => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      const items = memoryQualificationEvaluations
        .filter(ev => ev.workspace_id === actor.workspaceId && ev.lead_id === leadId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
      return c.json({ data: items })
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(
      env,
      actor.accessToken,
      `/rest/v1/qualification_results?select=*&workspace_id=eq.${actor.workspaceId}&lead_id=eq.${encodeURIComponent(leadId)}&order=created_at.desc&limit=25`
    )
    return c.json({
      data: rows.map(r => {
        const vs = (r.validated_summary ?? {}) as Record<string, unknown>
        return {
          id: r.id,
          workspace_id: r.workspace_id,
          lead_id: r.lead_id,
          classification: r.classification,
          qualification_status: r.qualification_status ?? vs.qualification_status ?? r.classification,
          score: r.score,
          confidence: r.confidence,
          score_breakdown: r.score_breakdown ?? vs.score_breakdown ?? {},
          reasons: vs.reasons ?? [],
          missing_information: r.missing_information ?? vs.missing_information ?? [],
          reasoning_summary: r.reasoning_summary ?? vs.summary ?? '',
          dna_version: r.dna_version ?? vs.dna_version ?? null,
          created_at: r.created_at,
        }
      }),
    })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/leads/:id', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    const id = c.req.param('id')
    if (!configured(env)) {
      const lead = memoryLeads.find(item => item.id === id && item.workspace_id === actor.workspaceId)
      return lead ? c.json({ data: { ...lead, answers: {}, activities: lead.activity_logs ?? [] } }) : c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/leads?select=id,workspace_id,name,email_normalized,phone_normalized,company,status,source,created_at,updated_at,communication_preferences&id=eq.${id}&workspace_id=eq.${actor.workspaceId}&limit=1`)
    if (!rows[0]) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
    const [submissions, activities, qualification] = await Promise.all([
      supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/form_submissions?select=id,answers,consent_snapshot,submitted_at,funnel_id&workspace_id=eq.${actor.workspaceId}&lead_id=eq.${id}&order=submitted_at.desc&limit=50`),
      supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/lead_activities?select=id,activity_type,details,created_at&workspace_id=eq.${actor.workspaceId}&lead_id=eq.${id}&order=created_at.desc&limit=100`),
      supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/qualification_results?select=classification,score,confidence,validated_summary,created_at&workspace_id=eq.${actor.workspaceId}&lead_id=eq.${id}&order=created_at.desc&limit=1`)
    ])
    return c.json({ data: { ...mapLead(rows[0]), phone: rows[0].phone_normalized ?? '', updated_at: rows[0].updated_at, submissions, activities, qualification: qualification[0] ?? null } })
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/leads/:id/status', async (c) => {
  const parsed = z.object({ status: z.enum(['new', 'qualified', 'unqualified', 'contacted', 'booked']) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Choose a valid status.' } }, 422)
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (configured(env)) {
      const result = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/update_lead_status', { method: 'POST', body: JSON.stringify({ selected_workspace: actor.workspaceId, target_lead: c.req.param('id'), requested_status: parsed.data.status }) })
      return c.json({ data: mapLead(result) })
    }
    const lead = memoryLeads.find((item) => item.id === c.req.param('id') && item.workspace_id === actor.workspaceId)
    if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
    lead.status = parsed.data.status
    return c.json({ data: lead })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/analytics/overview', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    if (configured(env)) {
      const rows = await supabaseRequest<Array<{ status: string }>>(env, actor.accessToken, `/rest/v1/leads?select=status&workspace_id=eq.${actor.workspaceId}`)
      const tally = (status: string) => rows.filter((row) => row.status === status).length
      const [pending, completed, requests, appointments, sourceRows] = await Promise.all([
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/scheduled_actions?select=id&workspace_id=eq.${actor.workspaceId}&state=in.(pending,retry)`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/scheduled_actions?select=id&workspace_id=eq.${actor.workspaceId}&state=eq.succeeded`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/booking_requests?select=id&workspace_id=eq.${actor.workspaceId}`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/appointments?select=id&workspace_id=eq.${actor.workspaceId}`),
        supabaseRequest<Array<{ source: string; status: string }>>(env, actor.accessToken, `/rest/v1/leads?select=source,status&workspace_id=eq.${actor.workspaceId}`),
      ])
      const sources = Object.entries(sourceRows.reduce<Record<string, { leads: number; qualified: number }>>((acc, row) => { const key = row.source || 'unknown'; acc[key] ??= { leads: 0, qualified: 0 }; acc[key].leads++; if (row.status === 'qualified') acc[key].qualified++; return acc }, {})).map(([source, counts]) => ({ source, ...counts })).sort((a, b) => b.leads - a.leads)
      return c.json({ data: { totalLeads: rows.length, qualifiedLeads: tally('qualified'), unqualifiedLeads: tally('unqualified'), pendingFollowups: pending.length, completedFollowups: completed.length, bookingRequests: requests.length, confirmedBookings: appointments.length, sources } })
    }
    const wsLeads = memoryLeads.filter(l => l.workspace_id === actor.workspaceId)
    const wsAppointments = memoryAppointments.filter(a => a.workspace_id === actor.workspaceId)
    const wsExecutions = memoryFollowupExecutions.filter(e => e.workspace_id === actor.workspaceId)
    const byStatus = (status: LeadStatus) => wsLeads.filter((lead) => lead.status === status).length
    const sources = Object.entries(wsLeads.reduce<Record<string, { leads: number; qualified: number }>>((acc, row) => { const key = row.source || 'unknown'; acc[key] ??= { leads: 0, qualified: 0 }; acc[key].leads++; if (row.status === 'qualified' || row.status === 'booked') acc[key].qualified++; return acc }, {})).map(([source, counts]) => ({ source, ...counts })).sort((a, b) => b.leads - a.leads)
    const totalPipeline = wsLeads.reduce((sum, l) => sum + (l.budget_numeric ?? 0), 0)
    const completedApts = wsAppointments.filter(a => a.status === 'COMPLETED' || a.status === 'CONFIRMED').length
    const showUpRate = wsAppointments.length > 0 ? Math.round((completedApts / wsAppointments.length) * 100) : 100
    return c.json({
      data: {
        totalLeads: wsLeads.length,
        qualifiedLeads: byStatus('qualified') + byStatus('booked'),
        unqualifiedLeads: byStatus('unqualified'),
        pendingFollowups: wsExecutions.filter(e => e.state === 'pending' || e.state === 'running').length,
        completedFollowups: wsExecutions.filter(e => e.state === 'succeeded').length,
        bookingRequests: wsAppointments.length,
        confirmedBookings: wsAppointments.filter(a => a.status === 'CONFIRMED' || a.status === 'RESCHEDULED').length,
        totalPipelineValue: totalPipeline,
        showUpRatePct: showUpRate,
        sources
      },
      meta: { persistence: 'local-demo-memory' }
    })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/analytics/funnels', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.read', 'ai_funnel')
    if (!configured(env)) {
      const wsFunnels = memoryFunnels.filter(f => f.workspace_id === actor.workspaceId)
      const wsLeads = memoryLeads.filter(l => l.workspace_id === actor.workspaceId)
      const rows = wsFunnels.map(funnel => {
        const leads = wsLeads.filter(lead => lead.source === funnel.slug)
        const views = memoryFunnelViews[funnel.slug] ?? Math.max(leads.length, 1)
        const submissions = leads.length
        const qualified = leads.filter(lead => lead.status === 'qualified' || lead.status === 'booked').length
        const conversionRate = views > 0 ? Number(((submissions / views) * 100).toFixed(1)) : 0
        return { id: funnel.id, name: funnel.name, slug: funnel.slug, status: funnel.status, views, submissions, qualified, conversionRate }
      })
      return c.json({ data: rows, meta: { conversionTracking: 'active' } })
    }
    const [funnels, submissions, leads, views] = await Promise.all([
      supabaseRequest<Array<{ id: string; name: string; slug: string; status: string }>>(env, actor.accessToken, `/rest/v1/funnels?select=id,name,slug,status&workspace_id=eq.${actor.workspaceId}&order=created_at.desc`),
      supabaseRequest<Array<{ funnel_id: string; lead_id: string }>>(env, actor.accessToken, `/rest/v1/form_submissions?select=funnel_id,lead_id&workspace_id=eq.${actor.workspaceId}`),
      supabaseRequest<Array<{ id: string; status: string }>>(env, actor.accessToken, `/rest/v1/leads?select=id,status&workspace_id=eq.${actor.workspaceId}`),
      supabaseRequest<Array<{ funnel_id: string }>>(env, actor.accessToken, `/rest/v1/funnel_views?select=funnel_id&workspace_id=eq.${actor.workspaceId}`)
    ])
    const leadStatus = new Map(leads.map(lead => [lead.id, lead.status]))
    const report = funnels.map(funnel => {
      const records = submissions.filter(item => item.funnel_id === funnel.id)
      const funnelViews = views.filter(v => v.funnel_id === funnel.id).length
      const subs = records.length
      const qualified = records.filter(item => leadStatus.get(item.lead_id) === 'qualified').length
      const conversionRate = funnelViews > 0 ? Number(((subs / funnelViews) * 100).toFixed(1)) : (subs > 0 ? 100 : 0)
      return { ...funnel, views: funnelViews, submissions: subs, qualified, conversionRate }
    })
    return c.json({ data: report, meta: { conversionTracking: 'active' } })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/funnels', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.read', 'ai_funnel')
    if (configured(env)) {
      const rows = await supabaseRequest<Funnel[]>(env, actor.accessToken, `/rest/v1/funnels?select=id,workspace_id,name,slug,status,created_at,published_version&workspace_id=eq.${actor.workspaceId}&order=created_at.desc`)
      return c.json({ data: rows })
    }
    return c.json({ data: memoryFunnels.filter(f => f.workspace_id === actor.workspaceId) })
  } catch (error) { return errorResponse(c, error) }
})
app.get('/funnels/:id/config', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.read', 'ai_funnel')
    const id = c.req.param('id')
    if (!configured(env)) {
      const funnel = memoryFunnels.find(item => item.id === id && item.workspace_id === actor.workspaceId)
      return funnel ? c.json({ data: funnel }) : c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'Funnel not found.' } }, 404)
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/funnels?select=id,name,slug,status,workspace_id&workspace_id=eq.${actor.workspaceId}&id=eq.${id}&limit=1`)
    if (!rows[0]) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'Funnel not found.' } }, 404)
    const pages = await supabaseRequest<Array<{ content: Record<string, unknown> }>>(env, actor.accessToken, `/rest/v1/funnel_pages?select=content&workspace_id=eq.${actor.workspaceId}&funnel_id=eq.${id}&order=version.desc&limit=1`)
    const forms = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/forms?select=id&workspace_id=eq.${actor.workspaceId}&funnel_id=eq.${id}&limit=1`)
    const fields = forms[0] ? await supabaseRequest<Funnel['fields']>(env, actor.accessToken, `/rest/v1/form_fields?select=field_key,label,field_type,required,position,validation&workspace_id=eq.${actor.workspaceId}&form_id=eq.${forms[0].id}&order=position.asc`) : []
    return c.json({ data: { ...rows[0], headline: pages[0]?.content.headline ?? rows[0].name, description: pages[0]?.content.description ?? '', fields: fields.map((field: any) => ({ key: field.field_key, label: field.label, type: field.field_type, required: field.required, position: field.position, validation: field.validation })) } })
  } catch (error) { return errorResponse(c, error) }
})
app.put('/funnels/:id/config', async (c) => {
  const env = localEnv(c.env)
  const parsed = funnelCreateSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Check the funnel name, page copy and form fields.' } }, 422)
  try {
    const actor = await requireActor(c, 'funnels.manage', 'ai_funnel')
    if (!configured(env)) {
      const funnel = memoryFunnels.find(item => item.id === c.req.param('id') && item.workspace_id === actor.workspaceId)
      if (!funnel) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'Funnel not found.' } }, 404)
      Object.assign(funnel, { name: parsed.data.name, slug: parsed.data.slug, headline: parsed.data.headline, description: parsed.data.description, fields: parsed.data.fields, status: 'draft' })
      return c.json({ data: funnel })
    }
    const fields = parsed.data.fields.map(field => ({ key: field.key, type: field.type, label: field.label, required: field.required, position: field.position, validation: field.validation ?? {} }))
    const data = await supabaseRequest<Funnel>(env, actor.accessToken, '/rest/v1/rpc/save_funnel_config', { method: 'POST', body: JSON.stringify({ selected_workspace: actor.workspaceId, target_funnel: c.req.param('id'), new_name: parsed.data.name, page_content: { headline: parsed.data.headline, description: parsed.data.description }, fields }) })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})
app.post('/funnels', async (c) => {
  const parsed = funnelCreateSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a name, URL slug and valid form fields.' } }, 422)
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.manage', 'ai_funnel')
    if (configured(env)) {
      const fields = parsed.data.fields.map((field) => ({ key: field.key, type: field.type, label: field.label, required: field.required, position: field.position, validation: field.validation }))
      const result = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/create_funnel', { method: 'POST', body: JSON.stringify({ selected_workspace: actor.workspaceId, funnel_name: parsed.data.name, funnel_slug: parsed.data.slug, page_content: { headline: parsed.data.headline, description: parsed.data.description }, fields }) })
      return c.json({ data: result }, 201)
    }
    if (memoryFunnels.some((item) => item.slug === parsed.data.slug)) return c.json({ error: { code: 'SLUG_TAKEN', message: 'That funnel URL is already in use.' } }, 409)
    const funnel: Funnel = { id: crypto.randomUUID(), name: parsed.data.name, slug: parsed.data.slug, workspace_id: actor.workspaceId, status: 'draft', created_at: new Date().toISOString(), headline: parsed.data.headline, description: parsed.data.description, fields: parsed.data.fields }
    memoryFunnels.push(funnel)
    return c.json({ data: funnel }, 201)
  } catch (error) { return errorResponse(c, error) }
})
app.post('/funnels/:id/publish', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.manage', 'ai_funnel')
    if (configured(env)) {
      const data = await supabaseRequest<Funnel>(env, actor.accessToken, '/rest/v1/rpc/publish_funnel', { method: 'POST', body: JSON.stringify({ target_id: c.req.param('id'), should_publish: true }) })
      return c.json({ data })
    }
    const funnel = memoryFunnels.find((item) => item.id === c.req.param('id') && item.workspace_id === actor.workspaceId)
    if (!funnel) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'Funnel not found.' } }, 404)
    funnel.status = 'published'
    return c.json({ data: funnel })
  } catch (error) { return errorResponse(c, error) }
})
app.post('/funnels/:id/deactivate', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.manage', 'ai_funnel')
    if (!configured(env)) {
      const funnel = memoryFunnels.find(item => item.id === c.req.param('id') && item.workspace_id === actor.workspaceId)
      if (!funnel) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'Funnel not found.' } }, 404)
      funnel.status = 'inactive'
      return c.json({ data: funnel })
    }
    const data = await supabaseRequest<Funnel>(env, actor.accessToken, '/rest/v1/rpc/publish_funnel', { method: 'POST', body: JSON.stringify({ target_id: c.req.param('id'), should_publish: false }) })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

app.delete('/funnels/:id', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'funnels.manage', 'ai_funnel')
    if (!configured(env)) {
      const idx = memoryFunnels.findIndex(item => item.id === c.req.param('id') && item.workspace_id === actor.workspaceId)
      if (idx === -1) return c.json({ error: { code: 'FUNNEL_NOT_FOUND', message: 'Funnel not found.' } }, 404)
      memoryFunnels.splice(idx, 1)
      return c.json({ data: { deleted: true } })
    }
    await supabaseRequest(env, actor.accessToken, `/rest/v1/funnels?id=eq.${c.req.param('id')}&workspace_id=eq.${actor.workspaceId}`, { method: 'DELETE' })
    return c.json({ data: { deleted: true } })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/ai/config', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Configure Supabase to manage AI settings.' } }, 503)
  try {
    const actor = await workspaceActor(c, 'workspace.manage', 'ai_funnel')
    const rows = await supabaseRequest<Array<{ provider_code: string; model_code: string; policy: Record<string, unknown>; enabled: boolean }>>(env, actor.accessToken, `/rest/v1/ai_configurations?select=provider_code,model_code,policy,enabled&workspace_id=eq.${actor.workspaceId}&purpose=eq.qualification&limit=1`)
    const aiCreds = resolveAIProviderCredentials(env)
    return c.json({ data: { ...rows[0], configured: Boolean(aiCreds), providerAvailable: Boolean(aiCreds), activeProvider: aiCreds?.kind ?? null } })
  } catch (error) { return errorResponse(c, error) }
})
app.put('/ai/config', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Configure Supabase to manage AI settings.' } }, 503)
  const schema = z.object({ modelCode: z.string().trim().min(1).max(100), businessContext: z.string().trim().max(12000).default(''), systemPrompt: z.string().trim().max(6000).default(''), qualificationQuestions: z.array(z.string().trim().min(2).max(240)).max(30).default([]), minimumConfidence: z.number().min(0).max(1).default(0.65), enabled: z.boolean() })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Check the AI model, business context and confidence setting.' } }, 422)
  try {
    const actor = await workspaceActor(c, 'workspace.manage', 'ai_funnel')
    const aiCreds = resolveAIProviderCredentials(env)
    const body = { workspace_id: actor.workspaceId, purpose: 'qualification', provider_code: aiCreds?.kind ?? env.AI_PROVIDER_CODE ?? 'openai-compatible', model_code: parsed.data.modelCode, enabled: parsed.data.enabled, policy: { businessContext: parsed.data.businessContext, systemPrompt: parsed.data.systemPrompt, qualificationQuestions: parsed.data.qualificationQuestions, minimumConfidence: parsed.data.minimumConfidence } }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/ai_configurations?on_conflict=workspace_id,purpose', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(body) })
    return c.json({ data: { ...rows[0], configured: Boolean(aiCreds), activeProvider: aiCreds?.kind ?? null } })
  } catch (error) { return errorResponse(c, error) }
})
app.post('/leads/:id/qualify', async (c) => {
  const env = localEnv(c.env)
  const leadId = c.req.param('id')
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const dnaResolution = await retrieveApprovedBusinessDna(env, actor.accessToken, actor.workspaceId)

    if (!configured(env)) {
      const lead = memoryLeads.find(l => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)

      const engineCfg = memoryGrowthEngineConfig[actor.workspaceId] ?? DEFAULT_GROWTH_ENGINE_CONFIG
      const provider = maybeCreateAIProvider(env)
      const docSnippets = memoryKnowledgeDocs
        .filter(d => d.workspace_id === actor.workspaceId && d.approved)
        .map(d => ({ title: d.title, content: d.content }))

      const evaluation = await evaluateLeadWithBusinessDna({
        dnaResolution,
        lead: {
          leadId: lead.id,
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          serviceInquiry: lead.service,
          budgetText: lead.budget,
          budgetNumeric: lead.budget_numeric && lead.budget_numeric > 0 ? lead.budget_numeric : undefined,
          location: lead.location,
          timelineText: lead.timeline,
          timelineDays: lead.timeline_days && lead.timeline_days > 0 ? lead.timeline_days : undefined,
          financingStatus: lead.financing_status,
        },
        knowledgeSnippets: docSnippets,
        provider,
        model: engineCfg.model || 'gpt-4o-mini',
      })

      const { record: storedEval } = await persistQualificationEvaluation({
        env,
        workspaceId: actor.workspaceId,
        leadId: lead.id,
        evaluation,
        dnaApproved: dnaResolution.ok,
        memoryQualificationEvaluations,
        memoryLeads,
      })

      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'qualification_completed',
        `Lead Qualified (${evaluation.qualification_status.replace(/_/g, ' ')}): ${lead.name}`,
        `Score: ${evaluation.score}/100 · ${evaluation.reasoning_summary.slice(0, 140)}`,
        {
          recipientScope: 'workspace',
          entityType: 'lead',
          entityId: lead.id,
          idempotencyKey: `qualify:${storedEval.id}`,
          requestId: getRequestId(c),
        }
      )

      return c.json({
        data: {
          ...storedEval,
          summary: evaluation.reasoning_summary,
          humanReviewRequired:
            evaluation.qualification_status === 'needs_human_review' ||
            evaluation.qualification_status === 'needs_more_info',
          orchestrationEngine: 'business-dna-v2',
        },
      })
    }

    const leadRows = await supabaseRequest<Array<Record<string, unknown>>>(
      env,
      actor.accessToken,
      `/rest/v1/leads?select=id,name,email_normalized,phone_normalized,company,source,status,communication_preferences&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${actor.workspaceId}&limit=1`
    )
    const lead = leadRows[0]
    if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)

    const [submissionRows, knowledgeRows] = await Promise.all([
      supabaseRequest<Array<{ answers: Record<string, unknown> }>>(
        env,
        actor.accessToken,
        `/rest/v1/form_submissions?select=answers&workspace_id=eq.${actor.workspaceId}&lead_id=eq.${lead.id}&order=submitted_at.desc&limit=1`
      ).catch((err) => {
        logEvent('warn', 'qualify_submission_context_failed', { requestId: getRequestId(c), workspaceId: actor.workspaceId, leadId: String(lead.id), error: err })
        return []
      }),
      supabaseRequest<Array<{ title: string; content: string }>>(
        env,
        actor.accessToken,
        `/rest/v1/knowledge_documents?select=title,content&workspace_id=eq.${actor.workspaceId}&approved=eq.true&limit=20`
      ).catch((err) => {
        logEvent('warn', 'qualify_knowledge_context_failed', { requestId: getRequestId(c), workspaceId: actor.workspaceId, leadId: String(lead.id), error: err })
        return []
      }),
    ])

    const answers = submissionRows[0]?.answers ?? {}
    const prefs = (lead.communication_preferences ?? {}) as Record<string, unknown>
    const provider = maybeCreateAIProvider(env)
    const startedAt = Date.now()

    const evaluation = await evaluateLeadWithBusinessDna({
      dnaResolution,
      lead: {
        leadId: String(lead.id),
        name: String(lead.name ?? 'Prospect'),
        email: typeof lead.email_normalized === 'string' ? lead.email_normalized : undefined,
        phone: typeof lead.phone_normalized === 'string' ? lead.phone_normalized : undefined,
        serviceInquiry: String(answers.service ?? answers.inquiry ?? prefs.service ?? lead.company ?? ''),
        budgetText: String(answers.budget ?? prefs.budget ?? ''),
        budgetNumeric: typeof prefs.budget_numeric === 'number' ? prefs.budget_numeric : undefined,
        location: String(answers.location ?? prefs.location ?? ''),
        timelineText: String(answers.timeline ?? prefs.timeline ?? ''),
        timelineDays: typeof prefs.timeline_days === 'number' ? prefs.timeline_days : undefined,
        financingStatus: String(answers.financing_status ?? prefs.financing_status ?? ''),
        answers,
      },
      knowledgeSnippets: knowledgeRows,
      provider,
    })

    const { record: storedRow } = await persistQualificationEvaluation({
      env,
      accessToken: actor.accessToken,
      workspaceId: actor.workspaceId,
      leadId: String(lead.id),
      evaluation,
      dnaApproved: dnaResolution.ok,
      memoryQualificationEvaluations,
      memoryLeads,
    })
    const storedRows = [storedRow]

    if (provider) {
      await supabaseRequest(env, actor.accessToken, '/rest/v1/ai_usage_records', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          workspace_id: actor.workspaceId,
          provider_code: evaluation.provider,
          model_code: evaluation.model,
          purpose: 'qualification',
          input_tokens: 0,
          output_tokens: 0,
          latency_ms: Math.max(1, Date.now() - startedAt),
          outcome: 'validated',
        }),
      }).catch((err) => {
        logEvent('warn', 'ai_usage_record_failed', { requestId: getRequestId(c), workspaceId: actor.workspaceId, leadId: String(lead.id), error: err })
      })
    }

    const stored = storedRows[0] ?? {}
    await recordWorkspaceNotification(
      env,
      actor.workspaceId,
      'qualification_completed',
      `Lead Qualified (${evaluation.qualification_status.replace(/_/g, ' ')}): ${String(lead.name ?? 'Lead')}`,
      `Score: ${evaluation.score}/100 · ${evaluation.reasoning_summary.slice(0, 140)}`,
      {
        recipientScope: 'workspace',
        entityType: 'lead',
        entityId: String(lead.id),
        idempotencyKey: `qualify:${String(stored.id ?? `${lead.id}:${evaluation.score}`)}`,
        requestId: getRequestId(c),
      }
    )
    return c.json({
      data: {
        ...stored,
        ...evaluation,
        classification: evaluation.db_classification,
        summary: evaluation.reasoning_summary,
        humanReviewRequired:
          evaluation.qualification_status === 'needs_human_review' ||
          evaluation.qualification_status === 'needs_more_info',
        orchestrationEngine: 'business-dna-v2',
      },
    })
  } catch (error) {
    console.error(JSON.stringify({ event: 'ai_qualification_failed', lead_id: leadId, message: error instanceof Error ? error.message : 'unknown' }))
    return errorResponse(c, error)
  }
})

app.post('/leads/:id/reply-draft', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (!configured(env)) {
      const lead = memoryLeads.find(l => l.id === c.req.param('id') && l.workspace_id === actor.workspaceId)
      if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      const dnaResolution = await retrieveApprovedBusinessDna(env, actor.accessToken, actor.workspaceId)
      const businessName = (dnaResolution.ok ? dnaResolution.dna.business_profile.business_name : memoryBusinessDna[actor.workspaceId]?.dna.business_profile.business_name) ?? 'our team'
      const engineCfg = memoryGrowthEngineConfig[actor.workspaceId] ?? DEFAULT_GROWTH_ENGINE_CONFIG
      const provider = maybeCreateAIProvider(env)

      const execution = await executeAgent(
        'follow-up-strategy',
        {
          workspaceId: actor.workspaceId,
          actorUserId: actor.userId,
          model: engineCfg.model || 'gpt-4o-mini',
          provider,
          businessDna: dnaResolution.ok ? dnaResolution.dna : undefined,
          dnaApproved: dnaResolution.ok,
          dnaVersion: dnaResolution.ok ? dnaResolution.version : null,
          dnaWorkspaceId: actor.workspaceId,
          dnaStatus: dnaResolution.ok ? 'approved' : dnaResolution.status,
        },
        {
          leadName: lead.name,
          stage: lead.stage ?? lead.status ?? 'QUALIFYING',
          hoursSinceLastReply: 2,
          channel: 'email',
          optedOut: false,
          hasConfirmedAppointment: false,
          attemptsSoFar: 0,
        },
        { leadId: lead.id }
      )

      return c.json({
        data: {
          subject: execution.output.subject ?? `Following up on your enquiry with ${businessName}`,
          body: execution.output.message_body,
          followUpQuestion: 'What is your preferred timeline to move forward?',
          rationale: 'Generated via LangGraph follow-up-strategy agent using approved Business DNA.',
          provider: execution.executionMode === 'live_ai' ? (provider?.code ?? 'ai') : 'built-in',
          model: execution.executionMode === 'live_ai' ? execution.model : 'dna-fallback',
          orchestrationEngine: execution.orchestrationEngine,
          thinkingEffort: execution.thinkingEffort,
          graphTrace: execution.graphTrace,
          createdAt: execution.createdAt,
          sent: false,
        },
      }, 201)
    }

    if (!hasConfiguredAIProvider(env)) return c.json({ error: { code: 'AI_PROVIDER_NOT_CONFIGURED', message: 'Connect Supabase and the server-side AI provider to draft a reply.' } }, 503)
    const id = c.req.param('id')
    const leads = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/leads?select=id,name,email_normalized,company,source,communication_preferences&id=eq.${id}&workspace_id=eq.${actor.workspaceId}&limit=1`)
    if (!leads[0]) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
    if ((leads[0].communication_preferences as Record<string, unknown> | null)?.email_consent !== true) return c.json({ error: { code: 'CONSENT_REQUIRED', message: 'This lead has not consented to email. A reply draft was not generated.' } }, 409)
    const [configs, dnaResolution] = await Promise.all([
      supabaseRequest<Array<{ model_code: string; policy: Record<string, unknown>; enabled: boolean }>>(env, actor.accessToken, `/rest/v1/ai_configurations?select=model_code,policy,enabled&workspace_id=eq.${actor.workspaceId}&purpose=eq.qualification&limit=1`),
      retrieveApprovedBusinessDna(env, actor.accessToken, actor.workspaceId),
    ])
    const config = configs[0]; if (!config?.enabled || !config.model_code) return c.json({ error: { code: 'AI_NOT_ENABLED', message: 'Enable AI qualification and select a model in workspace settings first.' } }, 409)
    const provider = createAIProvider(env)
    const execution = await executeAgent(
      'follow-up-strategy',
      {
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        model: config.model_code,
        provider,
        businessDna: dnaResolution.ok ? dnaResolution.dna : undefined,
        dnaApproved: dnaResolution.ok,
        dnaVersion: dnaResolution.ok ? dnaResolution.version : null,
        dnaWorkspaceId: actor.workspaceId,
        dnaStatus: dnaResolution.ok ? 'approved' : dnaResolution.status,
      },
      {
        leadName: String(leads[0].name ?? 'Prospect'),
        stage: 'NEW',
        hoursSinceLastReply: 1,
        channel: 'email',
        optedOut: false,
        hasConfirmedAppointment: false,
        attemptsSoFar: 0,
      },
      { leadId: id }
    )

    const response = {
      subject: execution.output.subject ?? 'Following up on your enquiry',
      body: execution.output.message_body,
      followUpQuestion: 'What is your preferred timeline to move forward?',
      rationale: 'Generated via LangGraph follow-up-strategy agent.',
      provider: provider.code,
      model: execution.model,
      orchestrationEngine: execution.orchestrationEngine,
      thinkingEffort: execution.thinkingEffort,
      graphTrace: execution.graphTrace,
      createdAt: execution.createdAt,
      sent: false,
    }
    await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ workspace_id: actor.workspaceId, lead_id: id, activity_type: 'ai.reply_draft_created', details: response }) })
    await supabaseRequest(env, actor.accessToken, '/rest/v1/ai_usage_records', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ workspace_id: actor.workspaceId, provider_code: provider.code, model_code: execution.model, purpose: 'reply_draft', input_tokens: execution.inputTokens, output_tokens: execution.outputTokens, latency_ms: execution.latencyMs, outcome: 'drafted' }) })
    return c.json({ data: response }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.get('/knowledge', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    if (!configured(env)) {
      return c.json({ data: memoryKnowledgeDocs.filter(d => d.workspace_id === actor.workspaceId) })
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/knowledge_documents?select=id,source_id,title,content,approved,created_at&workspace_id=eq.${actor.workspaceId}&order=created_at.desc&limit=100`)
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/knowledge', async (c) => {
  const env = localEnv(c.env)
  const parsed = knowledgeEntrySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Add a title and knowledge text.' } }, 422)
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    if (!configured(env)) {
      const doc: KnowledgeDoc = {
        id: crypto.randomUUID(),
        workspace_id: actor.workspaceId,
        source_id: crypto.randomUUID(),
        title: parsed.data.title,
        content: parsed.data.content,
        approved: parsed.data.approved,
        source_type: parsed.data.source_type,
        created_at: new Date().toISOString()
      }
      memoryKnowledgeDocs.unshift(doc)
      return c.json({ data: doc }, 201)
    }
    const source = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, '/rest/v1/knowledge_sources', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ workspace_id: actor.workspaceId, name: parsed.data.title, source_type: parsed.data.source_type, status: 'active' }) })
    const sourceId = String(source[0]?.id)
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/knowledge_documents', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ workspace_id: actor.workspaceId, source_id: sourceId, title: parsed.data.title, content: parsed.data.content, approved: parsed.data.approved }) })
    return c.json({ data: rows[0] }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.put('/knowledge/:id', async (c) => {
  const env = localEnv(c.env)
  const id = c.req.param('id')
  const parsed = z.object({ title: z.string().trim().min(2).max(200), content: z.string().trim().min(10).max(50000), approved: z.boolean() }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Valid title, content and approval state required.' } }, 422)
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    if (!configured(env)) {
      const doc = memoryKnowledgeDocs.find(d => d.id === id && d.workspace_id === actor.workspaceId)
      if (!doc) return c.json({ error: { code: 'NOT_FOUND', message: 'Knowledge document not found.' } }, 404)
      doc.title = parsed.data.title
      doc.content = parsed.data.content
      doc.approved = parsed.data.approved
      return c.json({ data: doc })
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/knowledge_documents?id=eq.${id}&workspace_id=eq.${actor.workspaceId}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ title: parsed.data.title, content: parsed.data.content, approved: parsed.data.approved })
    })
    return c.json({ data: rows[0] })
  } catch (error) { return errorResponse(c, error) }
})

app.delete('/knowledge/:id', async (c) => {
  const env = localEnv(c.env)
  const id = c.req.param('id')
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    if (!configured(env)) {
      const idx = memoryKnowledgeDocs.findIndex(d => d.id === id && d.workspace_id === actor.workspaceId)
      if (idx >= 0) {
        const doc = memoryKnowledgeDocs[idx]
        if (doc.storage_path) delete memoryStorageObjects[doc.storage_path]
        memoryKnowledgeDocs.splice(idx, 1)
      }
      return c.json({ data: { deleted: true } })
    }
    const existing = await supabaseRequest<Array<{ id: string; storage_bucket?: string | null; storage_path?: string | null }>>(
      env,
      actor.accessToken,
      `/rest/v1/knowledge_documents?select=id,storage_bucket,storage_path&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${actor.workspaceId}&limit=1`
    )
    if (existing[0]?.storage_path) {
      const bucket = existing[0].storage_bucket || 'workspace-documents'
      await supabaseStorageRequest(env, actor.accessToken, `/storage/v1/object/${bucket}/${existing[0].storage_path}`, { method: 'DELETE' }).catch(() => null)
    }
    await supabaseRequest(env, actor.accessToken, `/rest/v1/knowledge_documents?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${actor.workspaceId}`, { method: 'DELETE' })
    return c.json({ data: { deleted: true } })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/documents', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    if (!configured(env)) {
      return c.json({
        data: memoryKnowledgeDocs
          .filter(d => d.workspace_id === actor.workspaceId)
          .map(d => ({
            ...d,
            download_url: d.storage_path ? `/api/v1/documents/${d.id}/download` : null,
          })),
      })
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(
      env,
      actor.accessToken,
      `/rest/v1/knowledge_documents?select=id,source_id,title,content,approved,storage_bucket,storage_path,mime_type,file_size,category,created_at&workspace_id=eq.${actor.workspaceId}&order=created_at.desc&limit=100`
    )
    return c.json({
      data: rows.map(r => ({
        ...r,
        download_url: r.storage_path ? `/api/v1/documents/${r.id}/download` : null,
      })),
    })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/documents/upload', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    const contentType = c.req.header('Content-Type') ?? ''
    let title = ''
    let category = 'pdf'
    let filename = 'document.txt'
    let mimeType = 'application/octet-stream'
    let textContent = ''
    let bytes: Uint8Array | null = null
    let approved = false

    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData()
      const file = form.get('file')
      if (!file || typeof file === 'string') {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Attach a file to upload.' } }, 422)
      }
      if (file.size > 10 * 1024 * 1024) {
        return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'File exceeds the 10MB upload limit.' } }, 422)
      }
      const allowedExt = /\.(pdf|doc|docx|txt|md|csv)$/i
      const allowedMime = new Set([
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
        'text/markdown',
        'text/csv',
      ])
      if (!allowedExt.test(file.name || '') && !allowedMime.has(file.type || '')) {
        return c.json({ error: { code: 'UNSUPPORTED_FILE_TYPE', message: 'Unsupported file type. Upload PDF, DOC, DOCX, TXT, MD, or CSV.' } }, 422)
      }
      filename = (file.name || 'document').replace(/[^a-zA-Z0-9._-]/g, '_')
      mimeType = file.type || 'application/octet-stream'
      title = String(form.get('title') ?? '').trim() || file.name || 'Uploaded Document'
      category = String(form.get('category') ?? 'pdf').trim() || 'pdf'
      approved = String(form.get('approved') ?? 'false') === 'true'
      bytes = new Uint8Array(await file.arrayBuffer())
      if (mimeType.startsWith('text/') || /\.(txt|md|csv|json)$/i.test(filename)) {
        textContent = new TextDecoder().decode(bytes).slice(0, 50000)
      } else {
        textContent = `Uploaded binary document: ${filename} (${mimeType}, ${file.size} bytes)`
      }
    } else {
      const body = await c.req.json().catch(() => null) as { title?: string; filename?: string; category?: string; content?: string; mime_type?: string; approved?: boolean } | null
      if (!body?.title && !body?.filename) {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a file or document payload.' } }, 422)
      }
      filename = (body.filename || `${body.title}.txt`).replace(/[^a-zA-Z0-9._-]/g, '_')
      title = (body.title || filename).trim()
      category = body.category || 'pdf'
      mimeType = body.mime_type || 'text/plain'
      textContent = (body.content || `Document: ${title}`).slice(0, 50000)
      approved = Boolean(body.approved)
      bytes = new TextEncoder().encode(textContent)
    }

    const docId = crypto.randomUUID()
    const storagePath = `${actor.workspaceId}/${docId}/${filename}`

    if (!configured(env)) {
      memoryStorageObjects[storagePath] = { bytes, mimeType, filename }
      const doc: KnowledgeDoc = {
        id: docId,
        workspace_id: actor.workspaceId,
        source_id: crypto.randomUUID(),
        title,
        content: textContent,
        approved,
        source_type: 'file',
        storage_bucket: 'workspace-documents',
        storage_path: storagePath,
        mime_type: mimeType,
        file_size: bytes.byteLength,
        category,
        filename,
        created_at: new Date().toISOString(),
      }
      memoryKnowledgeDocs.unshift(doc)
      return c.json({ data: { ...doc, download_url: `/api/v1/documents/${doc.id}/download` } }, 201)
    }

    await supabaseStorageRequest(env, actor.accessToken, `/storage/v1/object/workspace-documents/${storagePath}`, {
      method: 'POST',
      headers: { 'Content-Type': mimeType, 'x-upsert': 'true' },
      body: bytes as unknown as BodyInit,
    })

    try {
      const source = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, '/rest/v1/knowledge_sources', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ workspace_id: actor.workspaceId, name: filename, source_type: 'file', status: 'active' }),
      })
      const sourceId = String(source[0]?.id)
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/knowledge_documents', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          id: docId,
          workspace_id: actor.workspaceId,
          source_id: sourceId,
          title,
          content: textContent,
          approved,
          storage_bucket: 'workspace-documents',
          storage_path: storagePath,
          mime_type: mimeType,
          file_size: bytes.byteLength,
          category,
        }),
      })
      return c.json({ data: { ...rows[0], download_url: `/api/v1/documents/${docId}/download` } }, 201)
    } catch (dbError) {
      await supabaseStorageRequest(env, actor.accessToken, `/storage/v1/object/workspace-documents/${storagePath}`, {
        method: 'DELETE',
      }).catch((cleanupErr) => {
        logEvent('error', 'storage_orphan_cleanup_failed', {
          requestId: getRequestId(c),
          workspaceId: actor.workspaceId,
          storagePath,
          error: cleanupErr,
        })
      })
      throw dbError
    }
  } catch (error) { return errorResponse(c, error) }
})

app.get('/documents/:id/download', async (c) => {
  const env = localEnv(c.env)
  const id = c.req.param('id')
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    if (!configured(env)) {
      const doc = memoryKnowledgeDocs.find(d => d.id === id && d.workspace_id === actor.workspaceId)
      if (!doc || !doc.storage_path || !memoryStorageObjects[doc.storage_path]) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Document not found.' } }, 404)
      }
      const stored = memoryStorageObjects[doc.storage_path]
      return new Response(stored.bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          'Content-Type': stored.mimeType,
          'Content-Disposition': `attachment; filename="${stored.filename}"`,
        },
      })
    }

    const rows = await supabaseRequest<Array<{ id: string; title: string; storage_bucket?: string | null; storage_path?: string | null; mime_type?: string | null }>>(
      env,
      actor.accessToken,
      `/rest/v1/knowledge_documents?select=id,title,storage_bucket,storage_path,mime_type&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${actor.workspaceId}&limit=1`
    )
    const doc = rows[0]
    if (!doc || !doc.storage_path) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Document not found.' } }, 404)
    }
    const bucket = doc.storage_bucket || 'workspace-documents'
    const storageRes = await supabaseStorageRequest(env, actor.accessToken, `/storage/v1/object/${bucket}/${doc.storage_path}`)
    const arrayBuf = await storageRes.arrayBuffer()
    const safeName = doc.storage_path.split('/').pop() || 'document'
    return new Response(arrayBuf, {
      status: 200,
      headers: {
        'Content-Type': doc.mime_type || storageRes.headers.get('Content-Type') || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}"`,
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.delete('/documents/:id', async (c) => {
  const env = localEnv(c.env)
  const id = c.req.param('id')
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    if (!configured(env)) {
      const idx = memoryKnowledgeDocs.findIndex(d => d.id === id && d.workspace_id === actor.workspaceId)
      if (idx < 0) return c.json({ error: { code: 'NOT_FOUND', message: 'Document not found.' } }, 404)
      const doc = memoryKnowledgeDocs[idx]
      if (doc.storage_path) delete memoryStorageObjects[doc.storage_path]
      memoryKnowledgeDocs.splice(idx, 1)
      return c.json({ data: { deleted: true } })
    }
    const existing = await supabaseRequest<Array<{ id: string; storage_bucket?: string | null; storage_path?: string | null }>>(
      env,
      actor.accessToken,
      `/rest/v1/knowledge_documents?select=id,storage_bucket,storage_path&id=eq.${encodeURIComponent(id)}&workspace_id=eq.${actor.workspaceId}&limit=1`
    )
    if (!existing[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Document not found.' } }, 404)
    if (existing[0].storage_path) {
      const bucket = existing[0].storage_bucket || 'workspace-documents'
      await supabaseStorageRequest(env, actor.accessToken, `/storage/v1/object/${bucket}/${existing[0].storage_path}`, { method: 'DELETE' }).catch(() => null)
    }
    await supabaseRequest(env, actor.accessToken, `/rest/v1/knowledge_documents?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${actor.workspaceId}`, { method: 'DELETE' })
    return c.json({ data: { deleted: true } })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/knowledge/upload', async (c) => {
  const env = localEnv(c.env)
  const schema = z.object({
    title: z.string().trim().min(2).max(200),
    content: z.string().trim().min(10).max(50000),
    filename: z.string().optional(),
    source_type: z.enum(['text', 'file', 'url']).default('file'),
    approved: z.boolean().default(false)
  })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid file ingestion payload.' } }, 422)
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    if (!configured(env)) {
      const doc: KnowledgeDoc = {
        id: crypto.randomUUID(),
        workspace_id: actor.workspaceId,
        source_id: crypto.randomUUID(),
        title: parsed.data.title,
        content: parsed.data.content,
        approved: parsed.data.approved,
        source_type: parsed.data.source_type,
        created_at: new Date().toISOString()
      }
      memoryKnowledgeDocs.unshift(doc)
      return c.json({ data: doc }, 201)
    }
    const source = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, '/rest/v1/knowledge_sources', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ workspace_id: actor.workspaceId, name: parsed.data.filename ?? parsed.data.title, source_type: parsed.data.source_type, status: 'active' })
    })
    const sourceId = String(source[0]?.id)
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/knowledge_documents', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ workspace_id: actor.workspaceId, source_id: sourceId, title: parsed.data.title, content: parsed.data.content, approved: parsed.data.approved })
    })
    return c.json({ data: rows[0] }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.get('/leads/:id/conversation', async (c) => {
  const env = localEnv(c.env)
  const leadId = c.req.param('id')
  try {
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    if (!configured(env)) {
      const lead = memoryLeads.find(l => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      let conv = memoryConversations.find(cv => cv.lead_id === leadId && cv.workspace_id === actor.workspaceId)
      if (!conv) {
        conv = {
          id: crypto.randomUUID(),
          workspace_id: actor.workspaceId,
          lead_id: leadId,
          channel: 'web',
          status: 'open',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }
        memoryConversations.push(conv)
        memoryMessages.push({
          id: crypto.randomUUID(),
          workspace_id: actor.workspaceId,
          conversation_id: conv.id,
          sender_type: 'lead',
          content: `Hi, I submitted an enquiry: "${lead.service || 'Need help with our project'}". Looking forward to hearing from you.`,
          review_state: 'approved',
          created_at: lead.created_at || new Date().toISOString()
        })
      }
      const msgs = memoryMessages.filter(m => m.conversation_id === conv!.id && m.workspace_id === actor.workspaceId)
      return c.json({ data: { conversation: conv, messages: msgs } })
    }
    let convRows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/conversations?select=id,lead_id,workspace_id,channel,status,handoff_reason,created_at,updated_at&lead_id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}&limit=1`)
    let conv = convRows[0]
    if (!conv) {
      const createdConv = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/conversations', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ workspace_id: actor.workspaceId, lead_id: leadId, channel: 'web', status: 'open' })
      })
      conv = createdConv[0]
    }
    const msgs = conv ? await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/conversation_messages?select=id,conversation_id,sender_type,content,review_state,created_at&conversation_id=eq.${conv.id}&workspace_id=eq.${actor.workspaceId}&order=created_at.asc`) : []
    return c.json({ data: { conversation: conv, messages: msgs } })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/leads/:id/conversation/messages', async (c) => {
  const env = localEnv(c.env)
  const leadId = c.req.param('id')
  const parsed = conversationMessageSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid message payload.' } }, 422)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (!configured(env)) {
      const lead = memoryLeads.find(l => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      let conv = memoryConversations.find(cv => cv.lead_id === leadId && cv.workspace_id === actor.workspaceId)
      if (!conv) {
        conv = { id: crypto.randomUUID(), workspace_id: actor.workspaceId, lead_id: leadId, channel: 'web', status: 'open', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
        memoryConversations.push(conv)
      }
      const msg: ConversationMessage = {
        id: crypto.randomUUID(),
        workspace_id: actor.workspaceId,
        conversation_id: conv.id,
        sender_type: parsed.data.sender_type,
        content: parsed.data.content,
        review_state: parsed.data.review_state,
        created_at: new Date().toISOString()
      }
      memoryMessages.push(msg)
      conv.updated_at = new Date().toISOString()
      return c.json({ data: msg }, 201)
    }
    let convRows = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/conversations?select=id&lead_id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}&limit=1`)
    let convId = convRows[0]?.id
    if (!convId) {
      const created = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, '/rest/v1/conversations', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ workspace_id: actor.workspaceId, lead_id: leadId, channel: 'web', status: 'open' }) })
      convId = created[0]?.id
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/conversation_messages', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        workspace_id: actor.workspaceId,
        conversation_id: convId,
        sender_type: parsed.data.sender_type,
        content: parsed.data.content,
        review_state: parsed.data.review_state
      })
    })
    return c.json({ data: rows[0] }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/conversations/messages/:messageId', async (c) => {
  const env = localEnv(c.env)
  const messageId = c.req.param('messageId')
  const parsed = z.object({
    review_state: z.enum(['draft', 'approved', 'sent', 'rejected']).optional(),
    content: z.string().trim().min(1).max(10000).optional()
  }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid update payload.' } }, 422)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (!configured(env)) {
      const msg = memoryMessages.find(m => m.id === messageId && m.workspace_id === actor.workspaceId)
      if (!msg) return c.json({ error: { code: 'MESSAGE_NOT_FOUND', message: 'Message not found.' } }, 404)
      if (parsed.data.review_state) msg.review_state = parsed.data.review_state
      if (parsed.data.content) msg.content = parsed.data.content
      return c.json({ data: msg })
    }
    const updateBody: Record<string, unknown> = {}
    if (parsed.data.review_state) updateBody.review_state = parsed.data.review_state
    if (parsed.data.content) updateBody.content = parsed.data.content
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/conversation_messages?id=eq.${messageId}&workspace_id=eq.${actor.workspaceId}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(updateBody)
    })
    return c.json({ data: rows[0] })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/leads/:id/conversation/ai-reply', async (c) => {
  const env = localEnv(c.env)
  const leadId = c.req.param('id')
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (!configured(env)) {
      const lead = memoryLeads.find(l => l.id === leadId && l.workspace_id === actor.workspaceId)
      if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      let conv = memoryConversations.find(cv => cv.lead_id === leadId && cv.workspace_id === actor.workspaceId)
      if (!conv) {
        conv = { id: crypto.randomUUID(), workspace_id: actor.workspaceId, lead_id: leadId, channel: 'web', status: 'open', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
        memoryConversations.push(conv)
      }
      const dnaResolution = await retrieveApprovedBusinessDna(env, actor.accessToken, actor.workspaceId)
      const messages = memoryMessages.filter(m => m.conversation_id === conv!.id && m.workspace_id === actor.workspaceId)
      const latestLeadMsg = [...messages].reverse().find(m => m.sender_type === 'lead')?.content || lead.service || 'Interested in learning more.'
      const engineCfg = memoryGrowthEngineConfig[actor.workspaceId] ?? DEFAULT_GROWTH_ENGINE_CONFIG
      const provider = maybeCreateAIProvider(env)
      const docSnippets = memoryKnowledgeDocs
        .filter(d => d.workspace_id === actor.workspaceId && d.approved)
        .map(d => ({ title: d.title, content: d.content }))

      const execution = await executeAgent(
        'conversation-assistant',
        {
          workspaceId: actor.workspaceId,
          actorUserId: actor.userId,
          model: engineCfg.model || 'gpt-4o-mini',
          provider,
          businessDna: dnaResolution.ok ? dnaResolution.dna : undefined,
          dnaApproved: dnaResolution.ok,
          dnaVersion: dnaResolution.ok ? dnaResolution.version : null,
          dnaWorkspaceId: actor.workspaceId,
          dnaStatus: dnaResolution.ok ? 'approved' : dnaResolution.status,
          knowledgeSnippets: docSnippets,
        },
        {
          leadName: lead.name,
          channel: 'web_chat',
          direction: 'inbound',
          latestMessage: latestLeadMsg,
          history: messages.map(m => ({ sender_type: m.sender_type, content: m.content })),
        },
        { leadId, conversationId: conv.id }
      )

      const draftMsg: ConversationMessage = {
        id: crypto.randomUUID(),
        workspace_id: actor.workspaceId,
        conversation_id: conv.id,
        sender_type: 'assistant',
        content: execution.output.reply_text,
        review_state: 'draft',
        created_at: new Date().toISOString(),
      }
      memoryMessages.push(draftMsg)
      return c.json({
        data: {
          ...draftMsg,
          orchestrationEngine: execution.orchestrationEngine,
          thinkingEffort: execution.thinkingEffort,
          intent: execution.output.intent,
          requires_human: execution.output.requires_human,
          graphTrace: execution.graphTrace,
        },
      }, 201)
    }

    const [leads, convRows, configs, knowledgeRows, dnaResolution] = await Promise.all([
      supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/leads?select=id,name,email_normalized,company,source,status&id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}&limit=1`),
      supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/conversations?select=id&lead_id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}&limit=1`),
      supabaseRequest<Array<{ model_code: string; policy: Record<string, unknown>; enabled: boolean }>>(env, actor.accessToken, `/rest/v1/ai_configurations?select=model_code,policy,enabled&workspace_id=eq.${actor.workspaceId}&purpose=eq.qualification&limit=1`),
      supabaseRequest<Array<{ title: string; content: string }>>(env, actor.accessToken, `/rest/v1/knowledge_documents?select=title,content&workspace_id=eq.${actor.workspaceId}&approved=eq.true&limit=20`),
      retrieveApprovedBusinessDna(env, actor.accessToken, actor.workspaceId),
    ])
    const lead = leads[0]
    if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
    let convId = convRows[0]?.id
    if (!convId) {
      const created = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, '/rest/v1/conversations', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ workspace_id: actor.workspaceId, lead_id: leadId, channel: 'web', status: 'open' }) })
      convId = created[0]?.id
    }
    const messages = await supabaseRequest<Array<{ sender_type: string; content: string }>>(env, actor.accessToken, `/rest/v1/conversation_messages?select=sender_type,content&conversation_id=eq.${convId}&workspace_id=eq.${actor.workspaceId}&order=created_at.asc&limit=30`)
    const latestLeadMsg = [...messages].reverse().find(m => m.sender_type === 'lead')?.content || String(lead.company ?? 'Initial enquiry')
    const provider = configs[0]?.enabled && configs[0]?.model_code ? maybeCreateAIProvider(env) : undefined

    const execution = await executeAgent(
      'conversation-assistant',
      {
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        model: configs[0]?.model_code || 'gpt-4o-mini',
        provider,
        businessDna: dnaResolution.ok ? dnaResolution.dna : undefined,
        dnaApproved: dnaResolution.ok,
        dnaVersion: dnaResolution.ok ? dnaResolution.version : null,
        dnaWorkspaceId: actor.workspaceId,
        dnaStatus: dnaResolution.ok ? 'approved' : dnaResolution.status,
        knowledgeSnippets: knowledgeRows,
      },
      {
        leadName: String(lead.name ?? 'Prospect'),
        channel: 'web_chat',
        direction: 'inbound',
        latestMessage: latestLeadMsg,
        history: messages,
      },
      { leadId, conversationId: convId }
    )

    const inserted = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/conversation_messages', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        workspace_id: actor.workspaceId,
        conversation_id: convId,
        sender_type: 'assistant',
        content: execution.output.reply_text,
        review_state: 'draft',
      }),
    })
    return c.json({
      data: {
        ...inserted[0],
        orchestrationEngine: execution.orchestrationEngine,
        thinkingEffort: execution.thinkingEffort,
        graphTrace: execution.graphTrace,
      },
    }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.get('/followup-sequences', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) {
    return c.json({
      data: {
        sequences: memoryFollowupSequences,
        emailConfigured: true,
        maxSteps: 20
      }
    })
  }
  try {
    const actor = await workspaceActor(c, 'workflows.read', 'ai_funnel')
    const sequences = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/followup_sequences?select=id,name,status,version,created_at&workspace_id=eq.${actor.workspaceId}&order=created_at.desc`)
    const withSteps = await Promise.all(sequences.map(async sequence => ({ ...sequence, steps: await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/followup_steps?select=id,position,action_type,delay_config,config&workspace_id=eq.${actor.workspaceId}&sequence_id=eq.${sequence.id}&order=position.asc`) })))
    return c.json({ data: { sequences: withSteps, emailConfigured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL), maxSteps: Math.max(1, Number(env.MAX_SEQUENCE_STEPS) || 20) } })
  } catch (error) { return errorResponse(c, error) }
})
app.post('/followup-sequences', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Sign in to configure follow-up sequences.' } }, 503)
  const schema = z.object({ name: z.string().trim().min(2).max(120), steps: z.array(z.object({ subject: z.string().trim().min(2).max(200), body: z.string().trim().min(2).max(5000), delayMinutes: z.number().int().nonnegative() })).min(1), active: z.boolean() })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a sequence name and email copy.' } }, 422)
  if (parsed.data.steps.length > Math.max(1, Number(env.MAX_SEQUENCE_STEPS) || 20)) return c.json({ error: { code: 'SEQUENCE_LIMIT', message: `This workspace allows up to ${Math.max(1, Number(env.MAX_SEQUENCE_STEPS) || 20)} steps per sequence.` } }, 422)
  if (parsed.data.active && (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL)) return c.json({ error: { code: 'EMAIL_PROVIDER_NOT_CONFIGURED', message: 'Add the email provider credentials on the server before activating a sequence.' } }, 409)
  try {
    const actor = await workspaceActor(c, 'workflows.manage', 'ai_funnel')
    const steps = parsed.data.steps.map((step, position) => ({ position, action_type: 'email', delay_config: { minutes: step.delayMinutes }, config: { subject: step.subject, body: step.body } }))
    const sequence = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/create_followup_sequence', { method: 'POST', body: JSON.stringify({ selected_workspace: actor.workspaceId, sequence_name: parsed.data.name, steps, activate: parsed.data.active }) })
    return c.json({ data: { ...sequence, steps } }, 201)
  } catch (error) { return errorResponse(c, error) }
})
app.get('/workflow-executions', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) {
    return c.json({ data: memoryFollowupExecutions })
  }
  try {
    const actor = await workspaceActor(c, 'workflows.read', 'ai_funnel')
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/workflow_executions?select=id,lead_id,sequence_id,state,attempt,error_code,created_at,updated_at&workspace_id=eq.${actor.workspaceId}&order=created_at.desc&limit=50`)
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})
// Booking configuration & availability routes are mounted via createBookingRoutes()
app.post('/leads/:id/booking-request', async (c) => {
  const env = localEnv(c.env)
  if (!configured(env)) return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Sign in to request a booking.' } }, 503)
  try { const actor = await workspaceActor(c, 'leads.manage', 'ai_funnel'); const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/request_booking', { method: 'POST', body: JSON.stringify({ selected_workspace: actor.workspaceId, target_lead: c.req.param('id') }) }); return c.json({ data }, 201) } catch (error) { return errorResponse(c, error) }
})

app.get('/admin/workspaces', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) return c.json({ data: memoryWorkspaces })
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/rpc/admin_list_workspaces', { method: 'POST', body: '{}' })
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/admin/overview', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      return c.json({
        data: {
          workspaces: memoryWorkspaces.length,
          active_workspaces: memoryWorkspaces.filter(w => w.status === 'active').length,
          leads: memoryLeads.length,
          pending_actions: memoryChangeRequests.filter(cr => cr.status === 'pending').length,
          failed_actions: memoryFailedAutomations.filter(j => j.status === 'failed').length,
          ai_calls_24h: memoryWebhookLogs.filter(w => w.integration.includes('OpenAI')).length,
          recent_errors: memoryFailedAutomations.filter(j => j.status === 'failed')
        }
      })
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_operational_overview', { method: 'POST', body: '{}' })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/admin/service-packages', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      return c.json({
        data: Object.values(BUILDICY_PACKAGES).map(pkg => ({
          id: `sp-${pkg.code}`,
          code: pkg.code,
          name: pkg.name,
          tagline: pkg.tagline,
          limits_config: pkg.limits,
          features: pkg.features,
          highlights: pkg.highlights,
        }))
      })
    }
    const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/service_packages?select=id,code,name,limits_config&order=name.asc')
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/admin/workspaces/:id/package', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({ code: z.string().trim().min(1).max(80) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Choose a valid service package.' } }, 422)
  const normalizedCode = normalizePackageCode(parsed.data.code)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const ws = memoryWorkspaces.find(w => w.id === c.req.param('id'))
      if (!ws) return c.json({ error: { code: 'NOT_FOUND', message: 'Workspace not found.' } }, 404)
      ws.package_code = normalizedCode
      ws.package_name = BUILDICY_PACKAGES[normalizedCode].name
      ws.modules = {
        ai_funnel: true,
        lead_concierge: normalizedCode === 'growth' || normalizedCode === 'scale',
        growth_engine: normalizedCode === 'scale',
      }
      await recordWorkspaceNotification(env, ws.id, 'package_updated', `Package Updated: ${BUILDICY_PACKAGES[normalizedCode].name}`, `Your workspace plan has been updated to ${BUILDICY_PACKAGES[normalizedCode].name}.`)
      return c.json({ data: { package_code: normalizedCode, entitlements: getPackageEntitlements(normalizedCode) } })
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_set_workspace_package', { method: 'POST', body: JSON.stringify({ selected_workspace: c.req.param('id'), package_code: normalizedCode }) })
    await recordWorkspaceNotification(env, c.req.param('id'), 'package_updated', `Package Updated: ${BUILDICY_PACKAGES[normalizedCode].name}`, `Your workspace plan has been updated to ${BUILDICY_PACKAGES[normalizedCode].name}.`)
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

// Client Change Requests API (DFY Productized Model)
app.get('/change-requests', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    if (!configured(env)) {
      return c.json({ data: memoryChangeRequests.filter(r => r.workspace_id === actor.workspaceId) })
    }
    const rows = await supabaseRequest<ChangeRequest[]>(env, actor.accessToken, `/rest/v1/client_change_requests?select=*&workspace_id=eq.${actor.workspaceId}&order=created_at.desc`)
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/change-requests', async (c) => {
  const env = localEnv(c.env)
  const parsed = changeRequestSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Please select a category, enter a clear title and description.' } }, 422)

  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    if (!configured(env)) {
      const newReq: ChangeRequest = {
        id: `cr-${crypto.randomUUID()}`,
        workspace_id: actor.workspaceId,
        requester_id: actor.userId,
        category: parsed.data.category,
        title: parsed.data.title,
        description: parsed.data.description,
        target_funnel_id: parsed.data.target_funnel_id ?? null,
        priority: parsed.data.priority,
        status: 'pending',
        created_at: new Date().toISOString()
      }
      memoryChangeRequests.unshift(newReq)
      await recordWorkspaceNotification(env, actor.workspaceId, 'change_request_submitted', `New Change Request: ${newReq.title}`, newReq.description, { recipientScope: 'admin', entityType: 'change_request', entityId: newReq.id, idempotencyKey: `cr-sub:${newReq.id}`, requestId: getRequestId(c) })
      return c.json({ data: newReq }, 201)
    }
    const payload = {
      workspace_id: actor.workspaceId,
      requester_id: actor.userId,
      category: parsed.data.category,
      title: parsed.data.title,
      description: parsed.data.description,
      target_funnel_id: parsed.data.target_funnel_id ?? null,
      priority: parsed.data.priority,
      status: 'pending'
    }
    const rows = await supabaseRequest<ChangeRequest[]>(env, actor.accessToken, '/rest/v1/client_change_requests', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(payload)
    })
    await recordWorkspaceNotification(env, actor.workspaceId, 'change_request_submitted', `New Change Request: ${parsed.data.title}`, parsed.data.description, { recipientScope: 'admin', entityType: 'change_request', entityId: rows[0]?.id, idempotencyKey: rows[0]?.id ? `cr-sub:${rows[0].id}` : undefined, requestId: getRequestId(c) })
    return c.json({ data: rows[0] }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.get('/admin/change-requests', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) return c.json({ data: memoryChangeRequests })
    const rows = await supabaseRequest<ChangeRequest[]>(env, actor.accessToken, '/rest/v1/client_change_requests?select=*&order=created_at.desc')
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/admin/change-requests/:id', async (c) => {
  const env = localEnv(c.env)
  const schema = z.object({
    status: z.enum(['pending', 'in_progress', 'completed', 'declined']).optional(),
    admin_notes: z.string().trim().max(1000).optional()
  })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid status or notes.' } }, 422)

  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const item = memoryChangeRequests.find(r => r.id === c.req.param('id'))
      if (!item) return c.json({ error: { code: 'NOT_FOUND', message: 'Change request not found.' } }, 404)
      if (parsed.data.status) {
        item.status = parsed.data.status
        if (parsed.data.status === 'completed') item.resolved_at = new Date().toISOString()
      }
      if (parsed.data.admin_notes !== undefined) item.admin_notes = parsed.data.admin_notes
      await recordWorkspaceNotification(
        env,
        item.workspace_id,
        'change_request_updated',
        `Change Request ${item.status.replace('_', ' ')}: ${item.title}`,
        item.admin_notes || `Your request "${item.title}" is now ${item.status.replace('_', ' ')}.`,
        { recipientScope: 'workspace', entityType: 'change_request', entityId: item.id, idempotencyKey: `cr-upd:${item.id}:${item.status}`, requestId: getRequestId(c) }
      )
      return c.json({ data: item })
    }
    const updateBody: Record<string, unknown> = {}
    if (parsed.data.status) {
      updateBody.status = parsed.data.status
      if (parsed.data.status === 'completed') updateBody.resolved_at = new Date().toISOString()
    }
    if (parsed.data.admin_notes !== undefined) updateBody.admin_notes = parsed.data.admin_notes

    const rows = await supabaseRequest<ChangeRequest[]>(env, actor.accessToken, `/rest/v1/client_change_requests?id=eq.${c.req.param('id')}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(updateBody)
    })
    if (rows[0]) {
      await recordWorkspaceNotification(
        env,
        rows[0].workspace_id,
        'change_request_updated',
        `Change Request ${rows[0].status.replace('_', ' ')}: ${rows[0].title}`,
        rows[0].admin_notes || `Your request "${rows[0].title}" is now ${rows[0].status.replace('_', ' ')}.`,
        { recipientScope: 'workspace', entityType: 'change_request', entityId: rows[0].id, idempotencyKey: `cr-upd:${rows[0].id}:${rows[0].status}`, requestId: getRequestId(c) }
      )
    }
    return c.json({ data: rows[0] })
  } catch (error) { return errorResponse(c, error) }
})

// Agency 1-Click Funnel Setup For Client
app.post('/admin/workspaces/:id/funnels', async (c) => {
  const env = localEnv(c.env)
  const schema = funnelCreateSchema.extend({
    bookingUrl: z.string().url().optional(),
    businessKnowledge: z.string().trim().optional(),
    publishImmediately: z.boolean().default(true)
  })
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid name, slug, headline, and questions.' } }, 422)

  const workspaceId = c.req.param('id')

  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const newFunnel: Funnel = {
        id: `funnel-${crypto.randomUUID()}`,
        workspace_id: workspaceId,
        name: parsed.data.name,
        slug: parsed.data.slug,
        status: parsed.data.publishImmediately ? 'published' : 'draft',
        created_at: new Date().toISOString(),
        headline: parsed.data.headline,
        description: parsed.data.description,
        fields: parsed.data.fields
      }
      memoryFunnels.unshift(newFunnel)
      memoryFunnelViews[parsed.data.slug] = 0

      if (parsed.data.businessKnowledge) {
        memoryKnowledgeDocs.unshift({
          id: `kd-${crypto.randomUUID()}`,
          workspace_id: workspaceId,
          source_id: `ks-${crypto.randomUUID()}`,
          title: `${parsed.data.name} - Service & Qualification Guidelines`,
          content: parsed.data.businessKnowledge,
          approved: true,
          source_type: 'text',
          created_at: new Date().toISOString()
        })
      }

      return c.json({ data: newFunnel }, 201)
    }

    const fields = parsed.data.fields.map(field => ({
      key: field.key,
      type: field.type,
      label: field.label,
      required: field.required,
      position: field.position,
      validation: field.validation ?? {}
    }))
    const created = await supabaseServiceRequest<Record<string, unknown>>(env, '/rest/v1/rpc/create_funnel', {
      method: 'POST',
      body: JSON.stringify({
        selected_workspace: workspaceId,
        funnel_name: parsed.data.name,
        funnel_slug: parsed.data.slug,
        page_content: { headline: parsed.data.headline, description: parsed.data.description },
        fields
      })
    })
    const funnelId = String((created as { id?: string })?.id ?? '')
    if (parsed.data.publishImmediately && funnelId) {
      await supabaseServiceRequest(env, '/rest/v1/rpc/publish_funnel', {
        method: 'POST',
        body: JSON.stringify({ target_id: funnelId, should_publish: true })
      })
    }

    if (parsed.data.businessKnowledge) {
      const source = await supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, '/rest/v1/knowledge_sources', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ workspace_id: workspaceId, name: `${parsed.data.name} - Qualification Knowledge`, source_type: 'text', status: 'active' })
      })
      const sourceId = source[0]?.id
      if (sourceId) {
        await supabaseRequest(env, actor.accessToken, '/rest/v1/knowledge_documents', {
          method: 'POST',
          body: JSON.stringify({
            workspace_id: workspaceId,
            source_id: sourceId,
            title: `${parsed.data.name} - Qualification Knowledge`,
            content: parsed.data.businessKnowledge,
            approved: true
          })
        })
      }
    }

    if (parsed.data.bookingUrl) {
      await supabaseRequest(env, actor.accessToken, '/rest/v1/rpc/save_booking_link', {
        method: 'POST',
        body: JSON.stringify({ selected_workspace: workspaceId, target_url: parsed.data.bookingUrl })
      }).catch(() => null)
    }

    return c.json({ data: created }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.post('/admin/workspaces', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({
    name: z.string().trim().min(2).max(120),
    slug: z.string().trim().min(3).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    is_demo: z.boolean().default(false),
    package_code: z.enum(['starter', 'growth', 'scale']).default('growth'),
  }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a client name and URL-safe workspace slug.' } }, 422)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const pkg = parsed.data.package_code
      const ws: WorkspaceItem = {
        id: `ws-${crypto.randomUUID()}`,
        name: parsed.data.name,
        slug: parsed.data.slug,
        status: 'active',
        is_demo: parsed.data.is_demo,
        package_code: pkg,
        package_name: BUILDICY_PACKAGES[pkg].name,
        member_count: 1,
        modules: { ai_funnel: true, lead_concierge: pkg !== 'starter', growth_engine: pkg === 'scale' },
        created_at: new Date().toISOString()
      }
      memoryWorkspaces.unshift(ws)
      return c.json({ data: ws }, 201)
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_create_workspace', {
      method: 'POST',
      body: JSON.stringify({ workspace_name: parsed.data.name, workspace_slug: parsed.data.slug, is_demo_ws: parsed.data.is_demo })
    })
    const createdId = String((data as { id?: string })?.id ?? '')
    if (createdId && parsed.data.package_code !== 'growth') {
      await supabaseRequest(env, actor.accessToken, '/rest/v1/rpc/admin_set_workspace_package', {
        method: 'POST',
        body: JSON.stringify({ selected_workspace: createdId, package_code: parsed.data.package_code })
      }).catch(() => null)
    }
    return c.json({ data }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/admin/workspaces/:id', async (c) => {
  const env = localEnv(c.env)
  const wsId = c.req.param('id')
  const parsed = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    slug: z.string().trim().min(3).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
    is_demo: z.boolean().optional(),
  }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success || (!parsed.data.name && !parsed.data.slug && parsed.data.is_demo === undefined)) {
    return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid workspace name, slug, or tenant type.' } }, 422)
  }
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const ws = memoryWorkspaces.find(w => w.id === wsId)
      if (!ws) return c.json({ error: { code: 'NOT_FOUND', message: 'Workspace not found.' } }, 404)
      if (parsed.data.slug && memoryWorkspaces.some(w => w.id !== wsId && w.slug === parsed.data.slug)) {
        return c.json({ error: { code: 'SLUG_CONFLICT', message: 'Another workspace already uses this slug.' } }, 409)
      }
      if (parsed.data.name) ws.name = parsed.data.name
      if (parsed.data.slug) ws.slug = parsed.data.slug
      if (parsed.data.is_demo !== undefined) ws.is_demo = parsed.data.is_demo
      return c.json({ data: ws })
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_update_workspace', {
      method: 'POST',
      body: JSON.stringify({
        selected_workspace: wsId,
        workspace_name: parsed.data.name ?? null,
        workspace_slug: parsed.data.slug ?? null,
        is_demo_ws: parsed.data.is_demo ?? null,
      }),
    })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/admin/workspaces/:id/create-owner', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({
    email: z.string().email(),
    name: z.string().trim().min(2).max(120),
    password: z.string().min(8).max(200),
  }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter valid name, email, and password (8+ chars).' } }, 422)
  const wsId = c.req.param('id')
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const ws = memoryWorkspaces.find(w => w.id === wsId)
      if (!ws) return c.json({ error: { code: 'NOT_FOUND', message: 'Workspace not found.' } }, 404)
      const email = parsed.data.email.toLowerCase()
      const token = `buildicy-session-dyn-${crypto.randomUUID().slice(0, 8)}`
      const userId = crypto.randomUUID()
      dynamicDemoOwners[token] = { email, password: parsed.data.password, userId, workspaceId: wsId, token }
      DEMO_ACCOUNTS[token] = { userId, email, role: 'workspace_owner', isPlatformAdmin: false, defaultWorkspaceId: wsId }
      return c.json({ data: { email, workspace_id: wsId, role: 'workspace_owner', created: true } }, 201)
    }
    const createdUser = await supabaseServiceRequest<{ id?: string; user?: { id: string } }>(env, '/auth/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({ email: parsed.data.email, password: parsed.data.password, email_confirm: true, user_metadata: { name: parsed.data.name } }),
    })
    const userId = createdUser.user?.id ?? createdUser.id
    if (!userId) throw new Error('Supabase created the user but returned no user id.')
    await supabaseRequest(env, actor.accessToken, '/rest/v1/rpc/admin_add_workspace_member', {
      method: 'POST',
      body: JSON.stringify({ selected_workspace: wsId, target_profile: userId, target_role: 'workspace_owner' }),
    })
    return c.json({ data: { email: parsed.data.email, workspace_id: wsId, role: 'workspace_owner', created: true } }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.delete('/admin/workspaces/:id', async (c) => {
  const env = localEnv(c.env)
  const wsId = c.req.param('id')
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const idx = memoryWorkspaces.findIndex(w => w.id === wsId)
      if (idx < 0) return c.json({ error: { code: 'NOT_FOUND', message: 'Workspace not found.' } }, 404)
      const [removed] = memoryWorkspaces.splice(idx, 1)
      return c.json({ data: { deleted: true, id: wsId, slug: removed.slug } })
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_delete_workspace', {
      method: 'POST',
      body: JSON.stringify({ selected_workspace: wsId }),
    })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/admin/workspaces/:id/modules/:module', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Choose an enabled state.' } }, 422)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const ws = memoryWorkspaces.find(w => w.id === c.req.param('id'))
      if (ws) {
        const mod = c.req.param('module') as keyof typeof ws.modules
        if (mod in ws.modules) ws.modules[mod] = parsed.data.enabled
      }
      return c.json({ data: { module: c.req.param('module'), enabled: parsed.data.enabled } })
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_set_workspace_module', { method: 'POST', body: JSON.stringify({ selected_workspace: c.req.param('id'), module_name: c.req.param('module'), should_enable: parsed.data.enabled }) })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

app.patch('/admin/workspaces/:id/status', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({ status: z.enum(['active', 'suspended']) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Choose active or suspended.' } }, 422)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      const ws = memoryWorkspaces.find(w => w.id === c.req.param('id'))
      if (ws) ws.status = parsed.data.status
      return c.json({ data: { status: parsed.data.status } })
    }
    const data = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/admin_set_workspace_status', { method: 'POST', body: JSON.stringify({ selected_workspace: c.req.param('id'), requested_status: parsed.data.status }) })
    return c.json({ data })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/admin/workspaces/:id/invite', async (c) => {
  const env = localEnv(c.env)
  const parsed = z.object({ email: z.email(), name: z.string().trim().min(2).max(120) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter the client owner’s name and email.' } }, 422)
  try {
    const actor = await requireAdmin(c)
    if (!configured(env)) {
      return c.json({ data: { email: parsed.data.email, invited: true, role: 'workspace_owner' } }, 201)
    }
    const invited = await supabaseServiceRequest<{ id?: string; user?: { id: string } }>(env, `/auth/v1/invite`, { method: 'POST', body: JSON.stringify({ email: parsed.data.email, data: { name: parsed.data.name } }) })
    const userId = invited.user?.id ?? invited.id
    if (!userId) throw new Error('Supabase sent the invitation but returned no user id.')
    await supabaseRequest(env, actor.accessToken, '/rest/v1/rpc/admin_add_workspace_member', { method: 'POST', body: JSON.stringify({ selected_workspace: c.req.param('id'), target_profile: userId, target_role: 'workspace_owner' }) })
    return c.json({ data: { email: parsed.data.email, invited: true, role: 'workspace_owner' } }, 201)
  } catch (error) { return errorResponse(c, error) }
})

// ==================================================
// AI LEAD RECOVERY & BOOKING PLATFORM ENDPOINTS
// ==================================================

// 1. Canonical 15-Stage Lifecycle Transitions
app.post('/leads/:id/stage', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = z.object({
    stage: z.enum(canonicalLeadStages as unknown as [CanonicalLeadStage, ...CanonicalLeadStage[]]),
    reason: z.string().optional()
  }).safeParse(body)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid canonical lead stage.' } }, 422)

  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const lead = memoryLeads.find(l => l.id === c.req.param('id') && l.workspace_id === actor.workspaceId)

    if (configured(env)) {
      const leadRows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/leads?select=id,workspace_id,status,stage&id=eq.${c.req.param('id')}&workspace_id=eq.${actor.workspaceId}&limit=1`)
      if (!leadRows[0]) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      const currentStage = (leadRows[0].stage as CanonicalLeadStage) || 'NEW'
      const targetStage = parsed.data.stage
      try { assertLeadStageTransition(currentStage, targetStage) } catch (err: unknown) {
        return c.json({ error: { code: 'INVALID_STAGE_TRANSITION', message: err instanceof Error ? err.message : 'Invalid stage transition' } }, 409)
      }
      const now = new Date().toISOString()
      const status = ['APPOINTMENT_BOOKED', 'REMINDED', 'RESCHEDULED'].includes(targetStage) ? 'booked'
        : targetStage === 'DISQUALIFIED' ? 'unqualified'
        : ['QUALIFIED', 'VISITED', 'WON'].includes(targetStage) ? 'qualified'
        : ['CONTACTED', 'QUALIFYING'].includes(targetStage) ? 'contacted' : 'new'
      await supabaseRequest(env, actor.accessToken, `/rest/v1/leads?id=eq.${c.req.param('id')}&workspace_id=eq.${actor.workspaceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ stage: targetStage, stage_entered_at: now, status, last_activity_at: now, updated_at: now })
      })
      await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          workspace_id: actor.workspaceId,
          lead_id: c.req.param('id'),
          activity_type: 'lead.status_changed',
          details: {
            from_stage: currentStage,
            to_stage: targetStage,
            status,
            reason: parsed.data.reason ?? 'Stage transition',
          },
          actor_type: actor.isPlatformAdmin ? 'admin' : 'user',
          actor_id: actor.userId,
        })
      })
      return c.json({ data: { ...mapLead(leadRows[0]), stage: targetStage, status } })
    }

    if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
    const currentStage = (lead.stage ?? 'NEW') as CanonicalLeadStage
    const targetStage = parsed.data.stage

    try {
      assertLeadStageTransition(currentStage, targetStage)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Invalid stage transition'
      return c.json({ error: { code: 'INVALID_STAGE_TRANSITION', message } }, 409)
    }

    const now = new Date().toISOString()
    lead.stage_history = lead.stage_history ?? []
    lead.stage_history.push({ from: currentStage, to: targetStage, at: now, reason: parsed.data.reason ?? 'Stage updated' })
    lead.stage = targetStage
    lead.stage_entered_at = now
    lead.last_activity_at = now

    if (['APPOINTMENT_BOOKED', 'REMINDED', 'RESCHEDULED'].includes(targetStage)) lead.status = 'booked'
    else if (['DISQUALIFIED'].includes(targetStage)) lead.status = 'unqualified'
    else if (['QUALIFIED', 'VISITED', 'WON'].includes(targetStage)) lead.status = 'qualified'
    else if (['CONTACTED', 'QUALIFYING'].includes(targetStage)) lead.status = 'contacted'
    else if (['NEW'].includes(targetStage)) lead.status = 'new'

    lead.leakage_status = detectLeadLeakage({
      stage: targetStage,
      secondsToFirstResponse: 45,
      hoursInCurrentStage: 0,
      appointmentStatus: targetStage === 'NO_SHOW' ? 'no_show' : targetStage === 'APPOINTMENT_BOOKED' ? 'booked' : 'none',
      hasRecovered: ['RECOVERY_FOLLOW_UP', 'RESCHEDULED', 'APPOINTMENT_BOOKED'].includes(targetStage)
    })

    lead.activity_logs = lead.activity_logs ?? []
    lead.activity_logs.unshift({
      id: `act-${crypto.randomUUID()}`,
      action: 'STAGE_CHANGED',
      details: `Lead transitioned from ${currentStage} to ${targetStage}. Reason: ${parsed.data.reason ?? 'Automated transition'}`,
      created_at: now,
      actor: 'Buildicy AI Engine'
    })

    return c.json({ data: lead })
  } catch (error) { return errorResponse(c, error) }
})

// 2. Lead-Source Conflict Resolver & Deduplication
app.post('/leads/deduplicate', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = z.object({
    phone: z.string().optional(),
    email: z.string().email().optional(),
    external_source_id: z.string().trim().min(1).max(200).optional(),
    name: z.string().optional(),
    source: z.string().default('web_form'),
    budget: z.string().optional(),
    location: z.string().optional(),
    property_type: z.string().optional(),
    notes: z.string().optional()
  }).safeParse(body)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide phone, email, or external_source_id to deduplicate.', requestId: getRequestId(c) } }, 422)

  const { phone, email, external_source_id, name, source, budget, location, property_type, notes } = parsed.data
  if (!phone && !email && !external_source_id) {
    return c.json({ error: { code: 'MISSING_IDENTIFIER', message: 'Either phone, email, or external_source_id must be provided.', requestId: getRequestId(c) } }, 422)
  }

  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const now = new Date().toISOString()

    if (configured(env)) {
      const orParts: string[] = []
      if (email) orParts.push(`email_normalized.eq.${encodeURIComponent(email.toLowerCase())}`)
      if (phone) orParts.push(`phone_normalized.eq.${encodeURIComponent(phone.replace(/\D/g, ''))}`)
      if (external_source_id) orParts.push(`and(source.eq.${encodeURIComponent(source)},external_source_id.eq.${encodeURIComponent(external_source_id)})`)
      const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/leads?select=*&workspace_id=eq.${actor.workspaceId}&archived_at=is.null&or=(${orParts.join(',')})&limit=5`)
      if (existingRows.length === 1) {
        const existingLead = existingRows[0]
        await supabaseRequest(env, actor.accessToken, `/rest/v1/leads?id=eq.${existingLead.id}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          body: JSON.stringify({ last_activity_at: now, updated_at: now })
        })
        await supabaseRequest(env, actor.accessToken, '/rest/v1/lead_activities', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            lead_id: existingLead.id,
            activity_type: 'lead.duplicate_detected',
            details: { source, external_source_id: external_source_id ?? null, action: 'MERGED' },
            actor_type: 'system',
            actor_id: actor.userId,
          })
        })
        return c.json({ data: { is_duplicate: true, action: 'MERGED', canonical_lead_id: existingLead.id, lead: mapLead(existingLead) } })
      }
      const isAmbiguous = existingRows.length > 1
      let created: Array<Record<string, unknown>>
      try {
        created = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/leads', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            workspace_id: actor.workspaceId,
            name: name || 'Inbound Prospect',
            email_normalized: email ? email.toLowerCase() : `lead-${Date.now()}@inbound.buildicy.local`,
            phone_normalized: phone ? phone.replace(/\D/g, '') : null,
            company: 'Direct Prospect',
            requirements: notes || `${property_type || 'Property'} inquiry in ${location || 'target area'}. Budget: ${budget || 'Not specified'}`,
            stage: 'NEW',
            status: 'new',
            source,
            external_source_id: external_source_id ?? null,
            is_duplicate: isAmbiguous,
            duplicate_of_id: isAmbiguous ? String(existingRows[0].id) : null,
            communication_preferences: { email_consent: true, whatsapp_consent: true }
          })
        })
      } catch (err) {
        if ((err as { code?: string })?.code === '23505' && external_source_id) {
          const raced = await supabaseRequest<Array<Record<string, unknown>>>(
            env,
            actor.accessToken,
            `/rest/v1/leads?select=*&workspace_id=eq.${actor.workspaceId}&source=eq.${encodeURIComponent(source)}&external_source_id=eq.${encodeURIComponent(external_source_id)}&limit=1`
          )
          if (raced[0]) {
            return c.json({ data: { is_duplicate: true, action: 'MERGED', canonical_lead_id: raced[0].id, lead: mapLead(raced[0]) } })
          }
        }
        throw err
      }
      return c.json({
        data: {
          is_duplicate: isAmbiguous,
          action: isAmbiguous ? 'FLAGGED_AMBIGUOUS' : 'CREATED',
          canonical_lead_id: isAmbiguous ? existingRows[0].id : created[0].id,
          lead: mapLead(created[0]),
        }
      }, 201)
    }

    const matches = memoryLeads.filter(l =>
      l.workspace_id === actor.workspaceId && !l.archived_at && (
        (email && l.email.toLowerCase() === email.toLowerCase()) ||
        (phone && l.phone && l.phone.replace(/\D/g, '') === phone.replace(/\D/g, '')) ||
        (external_source_id && l.source === source && l.external_source_id === external_source_id)
      )
    )
    const existing = matches.length === 1 ? matches[0] : undefined

    if (existing) {
      if (budget && !existing.budget) existing.budget = budget
      if (location && !existing.location) existing.location = location
      if (property_type && !existing.property_type) existing.property_type = property_type
      if (name && !existing.name) existing.name = name
      if (phone && !existing.phone) existing.phone = phone
      existing.duplicate_count = (existing.duplicate_count ?? 0) + 1
      existing.last_activity_at = now

      const scoreResult = calculateRecoveryScore({
        budgetNumeric: existing.budget_numeric,
        budgetMinCriteria: memoryQualificationRules.minimum_budget,
        timelineDays: existing.timeline_days ?? 30,
        messagesExchanged: (existing.duplicate_count ?? 1) * 2,
        sourceQualityScore: 9,
        hoursSinceLastActivity: 1,
        hasOptedIn: true
      })
      existing.recovery_score = scoreResult.score
      existing.recovery_priority = scoreResult.tier
      existing.recovery_breakdown = scoreResult.breakdown

      existing.activity_logs = existing.activity_logs ?? []
      existing.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: 'DUPLICATE_RESOLVED',
        details: `Repeat enquiry received from [${source}]. Merged attributes into canonical profile. Total touches: ${existing.duplicate_count + 1}.`,
        created_at: now,
        actor: 'Conflict Resolver'
      })

      return c.json({ data: { is_duplicate: true, action: 'MERGED', canonical_lead_id: existing.id, lead: existing } })
    }

    const numericBudget = budget ? parseInt(budget.replace(/\D/g, ''), 10) : undefined
    const scoreResult = calculateRecoveryScore({
      budgetNumeric: Number.isNaN(numericBudget) ? undefined : numericBudget,
      budgetMinCriteria: memoryQualificationRules.minimum_budget,
      timelineDays: 30,
      messagesExchanged: 1,
      sourceQualityScore: 8,
      hoursSinceLastActivity: 0,
      hasOptedIn: true
    })

    const newLead: Lead = {
      id: `lead-re-${crypto.randomUUID().slice(0, 8)}`,
      workspace_id: actor.workspaceId,
      name: name || 'Inbound Prospect',
      email: email || `lead-${Date.now()}@inbound.buildicy.local`,
      phone: phone,
      whatsapp_number: phone,
      company: 'Direct Prospect',
      service: notes || `${property_type || 'Property'} inquiry in ${location || 'target area'}. Budget: ${budget || 'Not specified'}`,
      budget,
      budget_numeric: Number.isNaN(numericBudget) ? undefined : numericBudget,
      location,
      property_type,
      status: 'new',
      stage: 'NEW',
      stage_entered_at: now,
      stage_history: [{ to: 'NEW', at: now, reason: 'Initial capture' }],
      recovery_score: scoreResult.score,
      recovery_priority: scoreResult.tier,
      recovery_breakdown: scoreResult.breakdown,
      leakage_status: 'Recovered',
      source,
      external_source_id: external_source_id ?? null,
      is_duplicate: matches.length > 1,
      duplicate_of_id: matches.length > 1 ? matches[0].id : null,
      created_at: now,
      last_activity_at: now,
      consent: true,
      crm_sync_status: 'pending',
      duplicate_count: 0,
      activity_logs: [{
        id: `act-${crypto.randomUUID()}`,
        action: 'LEAD_CAPTURED',
        details: `Captured canonical lead via ${source}.`,
        created_at: now,
        actor: 'Buildicy Ingestion'
      }]
    }
    memoryLeads.unshift(newLead)
    return c.json({ data: { is_duplicate: false, action: 'CREATED', canonical_lead_id: newLead.id, lead: newLead } }, 201)
  } catch (error) { return errorResponse(c, error) }
})

// 3. Workspace Qualification Rules
app.get('/qualification-rules', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    const env = localEnv(c.env)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<{ config: Record<string, unknown> }>>(env, actor.accessToken, `/rest/v1/qualification_rules?select=config&workspace_id=eq.${actor.workspaceId}&active=eq.true&limit=1`)
      return c.json({ data: rows[0]?.config ?? memoryQualificationRules })
    }
    return c.json({ data: memoryQualificationRules })
  } catch (error) { return errorResponse(c, error) }
})

app.put('/qualification-rules', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = workspaceQualificationRulesSchema.safeParse(body)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid qualification rules schema.', issues: parsed.error.issues } }, 422)
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    const env = localEnv(c.env)
    if (configured(env)) {
      await supabaseRequest(env, actor.accessToken, '/rest/v1/qualification_rules', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({ workspace_id: actor.workspaceId, name: 'Default Rules', config: parsed.data, active: true })
      })
      return c.json({ data: parsed.data })
    }
    Object.assign(memoryQualificationRules, parsed.data)
    return c.json({ data: memoryQualificationRules })
  } catch (error) { return errorResponse(c, error) }
})

// 4. Manual Human Qualification Override
app.post('/leads/:id/override', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = z.object({
    status: z.enum(['qualified', 'disqualified', 'nurture']),
    reason: z.string().min(5),
    operator: z.string().default('Lead Broker')
  }).safeParse(body)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide override status, reason, and operator.' } }, 422)

  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const env = localEnv(c.env)
    if (configured(env)) {
      const status = parsed.data.status === 'qualified' ? 'qualified' : parsed.data.status === 'disqualified' ? 'unqualified' : 'contacted'
      const stage = parsed.data.status === 'qualified' ? 'QUALIFIED' : parsed.data.status === 'disqualified' ? 'DISQUALIFIED' : 'NURTURE'
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/leads?id=eq.${c.req.param('id')}&workspace_id=eq.${actor.workspaceId}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status, stage })
      })
      if (!rows[0]) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)
      return c.json({ data: mapLead(rows[0]) })
    }

    const lead = memoryLeads.find(l => l.id === c.req.param('id') && l.workspace_id === actor.workspaceId)
    if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)

    const now = new Date().toISOString()
    lead.overridden_by = parsed.data.operator
    lead.overridden_at = now
    lead.override_reason = parsed.data.reason

    if (parsed.data.status === 'qualified') {
      lead.stage = 'QUALIFIED'
      lead.status = 'qualified'
      lead.recovery_priority = 'Hot Recovery'
    } else if (parsed.data.status === 'disqualified') {
      lead.stage = 'DISQUALIFIED'
      lead.status = 'unqualified'
      lead.recovery_priority = 'Disqualified'
    } else {
      lead.stage = 'NURTURE'
      lead.status = 'contacted'
      lead.recovery_priority = 'Nurture'
    }

    lead.activity_logs = lead.activity_logs ?? []
    lead.activity_logs.unshift({
      id: `act-${crypto.randomUUID()}`,
      action: 'QUALIFICATION_OVERRIDDEN',
      details: `Manual override to ${parsed.data.status} by ${parsed.data.operator}. Reason: ${parsed.data.reason}`,
      created_at: now,
      actor: parsed.data.operator
    })

    return c.json({ data: lead })
  } catch (error) { return errorResponse(c, error) }
})

// 5. Agent Routing & Scorecard
app.get('/agents', async (c) => {
  try {
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    const env = localEnv(c.env)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/agents?select=*&workspace_id=eq.${actor.workspaceId}`)
      return c.json({ data: rows })
    }
    return c.json({ data: memoryAgents.filter(a => a.workspace_id === actor.workspaceId) })
  } catch (error) { return errorResponse(c, error) }
})

// 6. Appointments & Site-Visit Booking (GET /appointments is handled by createBookingRoutes)

app.post('/appointments', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = appointmentCreateSchema.safeParse(body)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid appointment details.', issues: parsed.error.issues } }, 422)

  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const env = localEnv(c.env)
    const lead = memoryLeads.find(l => l.id === parsed.data.lead_id && l.workspace_id === actor.workspaceId)
    if (!lead && !configured(env)) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)

    const wsAgents = memoryAgents.filter(a => a.workspace_id === actor.workspaceId)
    const agentId = parsed.data.agent_id || wsAgents[0]?.id || 'agent-1'
    const agent = memoryAgents.find(a => a.id === agentId && a.workspace_id === actor.workspaceId) ?? wsAgents[0]
    if (!agent && !configured(env)) return c.json({ error: { code: 'AGENT_NOT_FOUND', message: 'Assigned agent not found.' } }, 404)

    const scheduledAt = parsed.data.start_time
    const timezone = parsed.data.timezone ?? 'UTC'
    if (!isValidIanaTimezone(timezone)) {
      return c.json({ error: { code: 'INVALID_TIMEZONE', message: `Invalid IANA timezone: ${timezone}`, requestId: getRequestId(c) } }, 422)
    }
    const durationMinutes = Math.max(15, Math.round((new Date(parsed.data.end_time).getTime() - new Date(parsed.data.start_time).getTime()) / 60000)) || 60
    const meetingType = parsed.data.appointment_type === 'site_visit' ? 'SITE_VISIT' : parsed.data.appointment_type === 'consultation' ? 'OFFICE_MEETING' : 'VIDEO_CALL'
    const location = parsed.data.location || 'Client Office'
    const reminderCfg = await getWorkspaceReminderConfig(env, actor.accessToken, actor.workspaceId, memoryReminderConfigs)
    const bookingCfg = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, memoryBookingConfigs)
    const eligibility = await verifyLeadBookingEligibility({
      env,
      accessToken: actor.accessToken,
      workspaceId: actor.workspaceId,
      leadId: parsed.data.lead_id,
      isPlatformAdmin: actor.isPlatformAdmin,
      adminOverride: Boolean((body as { admin_override?: boolean } | null)?.admin_override),
      overrideReason: (body as { override_reason?: string } | null)?.override_reason,
      requestId: getRequestId(c),
      memoryBusinessDna,
      memoryBusinessDnaVersions,
      memoryQualificationEvaluations,
      memoryLeads,
    })

    if (configured(env)) {
      const existingActive = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/appointments?select=id,start_time,end_time,status&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&status=in.(pending,confirmed,reminded,rescheduled)&end_time=gte.${encodeURIComponent(new Date(new Date(scheduledAt).getTime() - 24 * 60 * 60_000).toISOString())}&limit=200`
      ).catch(() => [])
      const hasExplicitConfig = Boolean(bookingCfg.id)
      validateBookingRequestAgainstConfig({
        config: { ...bookingCfg, timezone },
        startTimeIso: scheduledAt,
        endTimeIso: parsed.data.end_time,
        existingAppointments: existingActive.map((r) => ({
          id: String(r.id),
          start_time: String(r.start_time),
          end_time: r.end_time ? String(r.end_time) : null,
          status: String(r.status),
        })),
        bypassAdvanceLimits: actor.isPlatformAdmin || !hasExplicitConfig,
      })

      const created = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/create_appointment_safe', {
        method: 'POST',
        body: JSON.stringify({
          selected_workspace: actor.workspaceId,
          p_lead_id: parsed.data.lead_id,
          p_agent_id: parsed.data.agent_id ?? null,
          p_conversation_id: parsed.data.conversation_id ?? null,
          p_title: parsed.data.title ?? (parsed.data.notes || 'Consultation'),
          p_appointment_type: parsed.data.appointment_type,
          p_start_time: scheduledAt,
          p_end_time: parsed.data.end_time,
          p_timezone: timezone,
          p_booking_mode: parsed.data.booking_mode ?? 'manual',
          p_booking_source: parsed.data.booking_source ?? 'manual',
          p_external_calendar_event_id: parsed.data.external_calendar_event_id ?? null,
          p_external_calendar_provider: parsed.data.external_calendar_provider ?? null,
          p_location: location,
          p_notes: parsed.data.notes ?? null,
          p_description: parsed.data.notes ?? null,
          p_buffer_minutes: bookingCfg.booking_settings.buffer_minutes,
          p_max_bookings_per_slot: bookingCfg.booking_settings.max_bookings_per_slot,
          p_require_confirmation: bookingCfg.booking_settings.require_confirmation,
          p_metadata: {
            qualification_status: eligibility.qualificationStatus,
            dna_version: eligibility.dnaVersion,
            evaluation_id: eligibility.evaluationId,
            admin_override: eligibility.overridden,
            override_reason: eligibility.overrideReason ?? null,
          },
        })
      })
      const aptId = String(created.id ?? '')
      const resolvedAptStatus = String(created.status ?? (parsed.data.booking_mode === 'manual' ? 'pending' : 'confirmed')).toUpperCase()
      if (aptId) {
        await scheduleAppointmentReminders(
          env,
          {
            appointmentId: aptId,
            workspaceId: actor.workspaceId,
            leadId: parsed.data.lead_id,
            startTimeUtc: scheduledAt,
            timezone,
            status: resolvedAptStatus,
            config: reminderCfg,
          },
          memoryScheduledActions
        )
      }
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        resolvedAptStatus === 'CONFIRMED' ? 'appointment_confirmed' : 'appointment_booked',
        `Appointment ${resolvedAptStatus === 'CONFIRMED' ? 'Confirmed' : 'Booked'}`,
        `Scheduled ${parsed.data.appointment_type} for ${scheduledAt}.`,
        { recipientScope: 'workspace', entityType: 'appointment', entityId: aptId || null, idempotencyKey: aptId ? `apt-new:${aptId}` : undefined, requestId: getRequestId(c) }
      )
      return c.json({ data: created }, 201)
    }

    const hasExplicitDemoConfig = Boolean(memoryBookingConfigs[actor.workspaceId])
    validateBookingRequestAgainstConfig({
      config: { ...bookingCfg, timezone },
      startTimeIso: scheduledAt,
      endTimeIso: parsed.data.end_time,
      existingAppointments: memoryAppointments
        .filter((a) => a.workspace_id === actor.workspaceId && (hasExplicitDemoConfig || a.agent_id === agent.id))
        .map((a) => ({
          id: a.id,
          start_time: a.scheduled_at,
          end_time: new Date(new Date(a.scheduled_at).getTime() + (a.duration_minutes ?? 30) * 60_000).toISOString(),
          status: a.status,
        })),
      bypassAdvanceLimits: actor.isPlatformAdmin || !hasExplicitDemoConfig,
    })

    const demoAptStatus: AppointmentItem['status'] =
      parsed.data.booking_mode === 'manual'
        ? (hasExplicitDemoConfig && !bookingCfg.booking_settings.require_confirmation ? 'CONFIRMED' : 'PENDING')
        : 'CONFIRMED'

    const apt: AppointmentItem = {
      id: `apt-${crypto.randomUUID().slice(0, 8)}`,
      workspace_id: actor.workspaceId,
      lead_id: lead!.id,
      lead_name: lead!.name,
      agent_id: agent.id,
      agent_name: agent.name,
      property_title: parsed.data.title || parsed.data.notes || lead!.service || 'Private Consultation',
      scheduled_at: scheduledAt,
      timezone,
      duration_minutes: durationMinutes,
      status: demoAptStatus,
      meeting_type: meetingType,
      location,
      notes: parsed.data.notes,
      calendar_event_id: parsed.data.booking_mode === 'manual' ? undefined : (parsed.data.external_calendar_event_id || `cal-${crypto.randomUUID().slice(0, 8)}`),
      created_at: new Date().toISOString()
    }
    memoryAppointments.push(apt)

    const now = new Date().toISOString()
    const prevStage = lead!.stage ?? 'QUALIFIED'
    lead!.stage = 'APPOINTMENT_BOOKED'
    lead!.status = 'booked'
    lead!.assigned_agent_id = agent.id
    lead!.assigned_agent_name = agent.name
    lead!.stage_entered_at = now
    lead!.stage_history = lead!.stage_history ?? []
    lead!.stage_history.push({ from: prevStage, to: 'APPOINTMENT_BOOKED', at: now, reason: 'Appointment booked' })
    agent.tours_booked = (agent.tours_booked ?? 0) + 1

    lead!.activity_logs = lead!.activity_logs ?? []
    lead!.activity_logs.unshift({
      id: `act-${crypto.randomUUID()}`,
      action: 'APPOINTMENT_BOOKED',
      details: `${meetingType} confirmed for ${scheduledAt} at ${location} with ${agent.name}.`,
      created_at: now,
      actor: 'Buildicy Booking Engine'
    })

    await recordAppointmentHistory(
      env,
      {
        workspaceId: actor.workspaceId,
        appointmentId: apt.id,
        eventType: 'created',
        previousStatus: null,
        newStatus: demoAptStatus.toLowerCase(),
        actorType: actor.isPlatformAdmin ? 'admin' : 'user',
        actorId: actor.userId,
        reason: 'Appointment created',
      },
      memoryAppointmentHistory
    )
    await scheduleAppointmentReminders(
      env,
      {
        appointmentId: apt.id,
        workspaceId: actor.workspaceId,
        leadId: apt.lead_id,
        leadName: apt.lead_name,
        startTimeUtc: scheduledAt,
        timezone,
        status: demoAptStatus,
        config: reminderCfg,
      },
      memoryScheduledActions
    )
    await recordWorkspaceNotification(
      env,
      actor.workspaceId,
      demoAptStatus === 'PENDING' ? 'appointment_booked' : 'appointment_confirmed',
      `Appointment ${demoAptStatus === 'PENDING' ? 'Booked' : 'Confirmed'}: ${lead!.name}`,
      `${meetingType} scheduled for ${scheduledAt} at ${location}.`,
      { recipientScope: 'workspace', entityType: 'appointment', entityId: apt.id, idempotencyKey: `apt-new:${apt.id}`, requestId: getRequestId(c) }
    )
    return c.json({ data: apt }, 201)
  } catch (error) { return errorResponse(c, error) }
})

app.post('/appointments/:id/reschedule', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const body = await c.req.json().catch(() => null)
    const parsed = z.object({
      scheduled_at: z.string().datetime(),
      reason: z.string().optional()
    }).safeParse(body)
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid scheduled_at datetime.' } }, 422)

    if (configured(env)) {
      const bookingCfg = await getWorkspaceBookingConfig(env, actor.accessToken, actor.workspaceId, memoryBookingConfigs)
      if (!actor.isPlatformAdmin && !bookingCfg.booking_settings.allow_rescheduling) {
        return c.json({ error: { code: 'RESCHEDULING_DISABLED', message: 'Appointment rescheduling is disabled by workspace booking settings.' } }, 422)
      }
      const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(c.req.param('id'))}&workspace_id=eq.${actor.workspaceId}&limit=1`
      )
      if (!existingRows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      validateAppointmentTransition(String(existingRows[0].status ?? 'pending'), 'rescheduled')
      const endIso = new Date(new Date(parsed.data.scheduled_at).getTime() + Number(existingRows[0].duration_minutes ?? 30) * 60000).toISOString()
      const updated = await supabaseRequest<Record<string, unknown>>(env, actor.accessToken, '/rest/v1/rpc/reschedule_appointment_safe', {
        method: 'POST',
        body: JSON.stringify({
          selected_workspace: actor.workspaceId,
          p_appointment_id: c.req.param('id'),
          p_new_start_time: parsed.data.scheduled_at,
          p_new_end_time: endIso,
          p_timezone: String(existingRows[0].timezone ?? 'UTC'),
          p_reason: parsed.data.reason ?? 'Appointment rescheduled',
          p_buffer_minutes: bookingCfg.booking_settings.buffer_minutes,
          p_max_bookings_per_slot: bookingCfg.booking_settings.max_bookings_per_slot,
        })
      })
      const reminderCfg = await getWorkspaceReminderConfig(env, actor.accessToken, actor.workspaceId, memoryReminderConfigs)
      await scheduleAppointmentReminders(
        env,
        {
          appointmentId: c.req.param('id'),
          workspaceId: actor.workspaceId,
          leadId: String(updated.lead_id ?? existingRows[0].lead_id ?? ''),
          startTimeUtc: parsed.data.scheduled_at,
          timezone: String(updated.timezone ?? existingRows[0].timezone ?? 'UTC'),
          status: 'RESCHEDULED',
          config: reminderCfg,
          cancelExistingFirst: true,
          cancelReason: parsed.data.reason ?? 'Appointment rescheduled',
        },
        memoryScheduledActions
      )
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'appointment_rescheduled',
        'Appointment Rescheduled',
        `Appointment moved to ${parsed.data.scheduled_at}.`,
        { recipientScope: 'workspace', entityType: 'appointment', entityId: c.req.param('id'), idempotencyKey: `apt-resched:${c.req.param('id')}:${parsed.data.scheduled_at}`, requestId: getRequestId(c) }
      )
      return c.json({ data: updated })
    }

    const apt = memoryAppointments.find(a => a.id === c.req.param('id') && a.workspace_id === actor.workspaceId)
    if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)

    const prevAptStatus = normalizeAppointmentStatus(apt.status)
    validateAppointmentTransition(prevAptStatus, 'rescheduled')
    apt.scheduled_at = parsed.data.scheduled_at
    apt.status = 'RESCHEDULED'
    await recordAppointmentHistory(
      env,
      {
        workspaceId: actor.workspaceId,
        appointmentId: apt.id,
        eventType: 'rescheduled',
        previousStatus: prevAptStatus,
        newStatus: 'rescheduled',
        actorType: actor.isPlatformAdmin ? 'admin' : 'user',
        actorId: actor.userId,
        reason: parsed.data.reason ?? 'Appointment rescheduled',
      },
      memoryAppointmentHistory
    )

    const lead = memoryLeads.find(l => l.id === apt.lead_id && l.workspace_id === actor.workspaceId)
    const now = new Date().toISOString()
    if (lead) {
      const prevStage = lead.stage ?? 'NO_SHOW'
      lead.stage = 'RESCHEDULED'
      lead.status = 'booked'
      lead.last_activity_at = now
      lead.stage_history = lead.stage_history ?? []
      lead.stage_history.push({ from: prevStage, to: 'RESCHEDULED', at: now, reason: parsed.data.reason ?? 'Rescheduled by buyer' })
      lead.leakage_status = 'Recovered'

      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: 'APPOINTMENT_RESCHEDULED',
        details: `Appointment rescheduled to ${parsed.data.scheduled_at}. Reason: ${parsed.data.reason ?? 'Client requested new time'}.`,
        created_at: now,
        actor: 'No-Show Recovery Engine'
      })
    }

    const reminderCfg = await getWorkspaceReminderConfig(env, actor.accessToken, actor.workspaceId, memoryReminderConfigs)
    await scheduleAppointmentReminders(
      env,
      {
        appointmentId: apt.id,
        workspaceId: actor.workspaceId,
        leadId: apt.lead_id,
        leadName: apt.lead_name,
        startTimeUtc: parsed.data.scheduled_at,
        timezone: apt.timezone ?? 'UTC',
        status: 'RESCHEDULED',
        config: reminderCfg,
        cancelExistingFirst: true,
        cancelReason: parsed.data.reason ?? 'Appointment rescheduled',
      },
      memoryScheduledActions
    )
    await recordWorkspaceNotification(
      env,
      actor.workspaceId,
      'appointment_rescheduled',
      `Appointment Rescheduled${lead ? `: ${lead.name}` : ''}`,
      `Appointment rescheduled to ${parsed.data.scheduled_at}.`,
      { recipientScope: 'workspace', entityType: 'appointment', entityId: apt.id, idempotencyKey: `apt-resched:${apt.id}:${parsed.data.scheduled_at}`, requestId: getRequestId(c) }
    )
    return c.json({ data: apt })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/appointments/:id/no-show', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (configured(env)) {
      const now = new Date().toISOString()
      const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(c.req.param('id'))}&workspace_id=eq.${actor.workspaceId}&limit=1`
      )
      if (!existingRows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      const prevStatus = String(existingRows[0].status ?? 'pending')
      if (prevStatus === 'no_show') {
        return c.json({ data: { appointment: existingRows[0], recovery_triggered: true, idempotent: true } })
      }
      validateAppointmentTransition(prevStatus, 'no_show')

      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/appointments?id=eq.${c.req.param('id')}&workspace_id=eq.${actor.workspaceId}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'no_show', attendance_outcome: 'no_show', no_show_at: now, updated_at: now, updated_by: actor.userId })
      })
      await recordAppointmentHistory(
        env,
        {
          workspaceId: actor.workspaceId,
          appointmentId: c.req.param('id'),
          eventType: 'no_show',
          previousStatus: prevStatus,
          newStatus: 'no_show',
          actorType: actor.isPlatformAdmin ? 'admin' : 'user',
          actorId: actor.userId,
          reason: 'Appointment marked no-show',
        },
        memoryAppointmentHistory
      )
      const leadId = String(rows[0].lead_id ?? '')
      if (leadId) {
        await supabaseRequest(env, actor.accessToken, `/rest/v1/leads?id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          body: JSON.stringify({ stage: 'NO_SHOW', leakage_status: 'No-Show', last_activity_at: now })
        }).catch(() => null)
        await supabaseRequest(env, actor.accessToken, '/rest/v1/no_show_recovery_attempts', {
          method: 'POST',
          body: JSON.stringify({ workspace_id: actor.workspaceId, appointment_id: c.req.param('id'), lead_id: leadId, recovery_status: 'eligible', channel: 'whatsapp' })
        }).catch(() => null)
      }
      await cancelEntityScheduledActions(env, actor.workspaceId, 'appointment', c.req.param('id'), 'Appointment marked no-show', memoryScheduledActions)
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'appointment_no_show',
        'Appointment Marked No-Show',
        `Appointment ${c.req.param('id')} was marked as no-show.`,
        { recipientScope: 'workspace', entityType: 'appointment', entityId: c.req.param('id'), idempotencyKey: `apt-noshow:${c.req.param('id')}`, requestId: getRequestId(c) }
      )
      return c.json({ data: { appointment: rows[0], recovery_triggered: true } })
    }

    const apt = memoryAppointments.find(a => a.id === c.req.param('id') && a.workspace_id === actor.workspaceId)
    if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)

    const prevNoShowStatus = normalizeAppointmentStatus(apt.status)
    const isDuplicateNoShow = prevNoShowStatus === 'no_show'
    validateAppointmentTransition(prevNoShowStatus, 'no_show')
    apt.status = 'NO_SHOW'
    if (!isDuplicateNoShow) {
      await recordAppointmentHistory(
        env,
        {
          workspaceId: actor.workspaceId,
          appointmentId: apt.id,
          eventType: 'no_show',
          previousStatus: prevNoShowStatus,
          newStatus: 'no_show',
          actorType: actor.isPlatformAdmin ? 'admin' : 'user',
          actorId: actor.userId,
          reason: 'Appointment marked no-show',
        },
        memoryAppointmentHistory
      )
    }
    const lead = memoryLeads.find(l => l.id === apt.lead_id && l.workspace_id === actor.workspaceId)
    const now = new Date().toISOString()

    if (lead) {
      lead.stage = 'NO_SHOW'
      lead.leakage_status = 'No-Show'
      lead.stage_history = lead.stage_history ?? []
      lead.stage_history.push({ from: 'APPOINTMENT_BOOKED', to: 'NO_SHOW', at: now, reason: 'Buyer did not attend showing' })

      lead.stage = 'RECOVERY_FOLLOW_UP'
      lead.stage_history.push({ from: 'NO_SHOW', to: 'RECOVERY_FOLLOW_UP', at: now, reason: 'Automated 15-minute recovery follow-up scheduled' })

      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: 'NO_SHOW_RECOVERY_TRIGGERED',
        details: `Buyer marked as NO_SHOW. Automated recovery flow triggered for ${lead.name}.`,
        created_at: now,
        actor: 'No-Show Recovery Engine'
      })
    }

    await cancelEntityScheduledActions(env, actor.workspaceId, 'appointment', apt.id, 'Appointment marked no-show', memoryScheduledActions)
    await recordWorkspaceNotification(
      env,
      actor.workspaceId,
      'appointment_no_show',
      `Appointment Marked No-Show${lead ? `: ${lead.name}` : ''}`,
      `Appointment ${apt.id} was marked as no-show.`,
      { recipientScope: 'workspace', entityType: 'appointment', entityId: apt.id, idempotencyKey: `apt-noshow:${apt.id}`, requestId: getRequestId(c) }
    )
    return c.json({ data: { appointment: apt, lead, recovery_triggered: true } })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/appointments/:id/visited', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    if (configured(env)) {
      const now = new Date().toISOString()
      const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/appointments?select=*&id=eq.${encodeURIComponent(c.req.param('id'))}&workspace_id=eq.${actor.workspaceId}&limit=1`
      )
      if (!existingRows[0]) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)
      const prevStatus = String(existingRows[0].status ?? 'pending')
      if (prevStatus === 'completed' || prevStatus === 'visited') {
        return c.json({ data: { appointment: existingRows[0], idempotent: true } })
      }
      validateAppointmentTransition(prevStatus, 'completed')

      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/appointments?id=eq.${c.req.param('id')}&workspace_id=eq.${actor.workspaceId}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'completed', attendance_outcome: 'attended', attended_at: now, updated_at: now, updated_by: actor.userId })
      })
      await recordAppointmentHistory(
        env,
        {
          workspaceId: actor.workspaceId,
          appointmentId: c.req.param('id'),
          eventType: 'attended',
          previousStatus: prevStatus,
          newStatus: 'completed',
          actorType: actor.isPlatformAdmin ? 'admin' : 'user',
          actorId: actor.userId,
          reason: 'Appointment marked attended',
        },
        memoryAppointmentHistory
      )
      const leadId = String(rows[0].lead_id ?? '')
      if (leadId) {
        await supabaseRequest(env, actor.accessToken, `/rest/v1/leads?id=eq.${leadId}&workspace_id=eq.${actor.workspaceId}`, {
          method: 'PATCH',
          body: JSON.stringify({ stage: 'VISITED', status: 'qualified', last_activity_at: now })
        }).catch(() => null)
      }
      await cancelEntityScheduledActions(env, actor.workspaceId, 'appointment', c.req.param('id'), 'Appointment attended', memoryScheduledActions)
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'appointment_attended',
        'Appointment Attended',
        `Appointment ${c.req.param('id')} was marked as attended.`,
        { recipientScope: 'workspace', entityType: 'appointment', entityId: c.req.param('id'), idempotencyKey: `apt-att:${c.req.param('id')}`, requestId: getRequestId(c) }
      )
      return c.json({ data: { appointment: rows[0] } })
    }

    const apt = memoryAppointments.find(a => a.id === c.req.param('id') && a.workspace_id === actor.workspaceId)
    if (!apt) return c.json({ error: { code: 'APPOINTMENT_NOT_FOUND', message: 'Appointment not found.' } }, 404)

    const prevVisitedStatus = normalizeAppointmentStatus(apt.status)
    if (prevVisitedStatus === 'completed' || prevVisitedStatus === 'visited') {
      return c.json({ data: { appointment: apt, idempotent: true } })
    }
    validateAppointmentTransition(prevVisitedStatus, 'completed')
    apt.status = 'COMPLETED'
    await recordAppointmentHistory(
      env,
      {
        workspaceId: actor.workspaceId,
        appointmentId: apt.id,
        eventType: 'attended',
        previousStatus: prevVisitedStatus,
        newStatus: 'completed',
        actorType: actor.isPlatformAdmin ? 'admin' : 'user',
        actorId: actor.userId,
        reason: 'Appointment marked attended',
      },
      memoryAppointmentHistory
    )
    const lead = memoryLeads.find(l => l.id === apt.lead_id && l.workspace_id === actor.workspaceId)
    const now = new Date().toISOString()

    if (lead) {
      lead.stage = 'VISITED'
      lead.status = 'qualified'
      lead.stage_history = lead.stage_history ?? []
      lead.stage_history.push({ from: 'APPOINTMENT_BOOKED', to: 'VISITED', at: now, reason: 'Appointment completed successfully' })

      lead.activity_logs = lead.activity_logs ?? []
      lead.activity_logs.unshift({
        id: `act-${crypto.randomUUID()}`,
        action: 'SITE_VISIT_COMPLETED',
        details: `Prospect attended appointment with ${apt.agent_name}.`,
        created_at: now,
        actor: 'Closer Verification'
      })
    }

    await cancelEntityScheduledActions(env, actor.workspaceId, 'appointment', apt.id, 'Appointment attended', memoryScheduledActions)
    await recordWorkspaceNotification(
      env,
      actor.workspaceId,
      'appointment_attended',
      `Appointment Attended: ${apt.lead_name}`,
      `Appointment ${apt.id} was marked as attended.`,
      { recipientScope: 'workspace', entityType: 'appointment', entityId: apt.id, idempotencyKey: `apt-att:${apt.id}`, requestId: getRequestId(c) }
    )
    return c.json({ data: { appointment: apt, lead } })
  } catch (error) { return errorResponse(c, error) }
})

// 7. Telephony Missed-Call Recovery Webhook
app.post('/webhooks/telephony/missed-call', async (c) => {
  const env = localEnv(c.env)
  if (configured(env)) {
    const secret = c.req.header('X-Webhook-Secret')
    if (!env.TELEPHONY_WEBHOOK_SECRET || secret !== env.TELEPHONY_WEBHOOK_SECRET) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid telephony webhook secret.' } }, 401)
    }
  }
  const body = await c.req.json().catch(() => null)
  const callerNumber = body?.caller_number ?? body?.from ?? (!configured(env) ? '+1 (305) 555-0122' : '')
  if (!callerNumber) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Missing caller_number.' } }, 422)
  const callerName = body?.caller_name ?? 'Inbound Caller'
  const targetWorkspaceId = body?.workspace_id ?? demoWorkspace
  const ws = memoryWorkspaces.find(w => w.id === targetWorkspaceId)
  const businessName = ws?.name ?? 'our team'
  const now = new Date().toISOString()

  // Real Meta WhatsApp Cloud API Outbound Recovery Dispatch
  const waResult = await sendMetaWhatsAppMessage(
    env,
    callerNumber,
    `Hello! We noticed we missed your call at ${businessName}. How can our AI concierge assist you right away?`
  ).catch(err => {
    console.error('WhatsApp recovery send error:', err)
    return { status: 'failed' as const, provider: 'meta_whatsapp_cloud_api' }
  })

  // If Supabase is configured, persist to missed_call_events table
  if (configured(env)) {
    try {
      if (env.SUPABASE_SERVICE_ROLE_KEY) {
        await supabaseServiceRequest(env, '/rest/v1/missed_call_events', {
          method: 'POST',
          body: JSON.stringify({
            workspace_id: demoWorkspace,
            caller_number: callerNumber,
            recovery_status: 'recovery_message_sent',
            recovery_channel: 'whatsapp'
          })
        })
      }
    } catch (dbErr) {
      console.error('Supabase missed call persistence error:', dbErr)
    }
  }

  let lead = memoryLeads.find(l => l.phone && l.phone.replace(/\D/g, '') === callerNumber.replace(/\D/g, ''))
  let isNew = false

  if (!lead) {
    isNew = true
    lead = {
      id: `lead-mc-${Date.now()}`,
      workspace_id: demoWorkspace,
      name: callerName,
      email: `${callerNumber.replace(/\D/g, '')}@telephony.inbound`,
      phone: callerNumber,
      whatsapp_number: callerNumber,
      company: 'Missed Call Recovery',
      service: 'Inbound phone call missed after hours. Automated WhatsApp engagement dispatched.',
      status: 'contacted',
      stage: 'CONTACTED',
      stage_entered_at: now,
      stage_history: [
        { to: 'NEW', at: now, reason: 'Missed Phone Call' },
        { from: 'NEW', to: 'CONTACTED', at: now, reason: 'Instant WhatsApp Auto-Response' }
      ],
      recovery_score: 80,
      recovery_priority: 'Hot Recovery',
      recovery_breakdown: { intent: 25, budgetFit: 20, timeline: 15, engagement: 8, sourceQuality: 8, followUpGap: 4 },
      leakage_status: 'Recovered',
      source: 'missed_call',
      created_at: now,
      last_activity_at: now,
      consent: true,
      crm_sync_status: 'synced',
      duplicate_count: 0,
      assigned_agent_id: 'agent-1',
      assigned_agent_name: 'Christian Sterling',
      activity_logs: [
        {
          id: `act-${crypto.randomUUID()}`,
          action: 'MISSED_CALL_CAPTURED',
          details: `Missed call from ${callerNumber} captured. Instant WhatsApp recovery message dispatched in 12s via ${waResult.provider}.`,
          created_at: now,
          actor: 'Telephony Recovery Layer'
        },
        {
          id: `act-${crypto.randomUUID()}`,
          action: 'CALLBACK_TASK_CREATED',
          details: `High-priority callback task assigned to Christian Sterling.`,
          created_at: now,
          actor: 'Routing Engine'
        }
      ]
    }
    memoryLeads.unshift(lead)
  } else {
    lead.activity_logs = lead.activity_logs ?? []
    lead.activity_logs.unshift({
      id: `act-${crypto.randomUUID()}`,
      action: 'REPEAT_MISSED_CALL',
      details: `Repeat missed call received from ${callerNumber}. Urgent callback alert dispatched.`,
      created_at: now,
      actor: 'Telephony Recovery Layer'
    })
  }

  return c.json({
    data: {
      success: true,
      lead_id: lead.id,
      lead,
      is_new: isNew,
      recovery_message_dispatched: true,
      channel: 'whatsapp',
      provider: waResult.provider,
      recovery_message: `Hello! We noticed we missed your call at Prestige Luxury Realty. How can our AI concierge assist you right away?`
    }
  }, 201)
})

// 8. CRM Integrations & Sync Adapters
app.get('/crm/integrations', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    return c.json({ data: memoryCRMIntegrations.filter(i => i.workspace_id === actor.workspaceId) })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/crm/sync/:leadId', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const lead = memoryLeads.find(l => l.id === c.req.param('leadId') && l.workspace_id === actor.workspaceId)
    if (!lead) return c.json({ error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found.' } }, 404)

    const body = await c.req.json().catch(() => ({}))
    const provider = body.provider ?? 'all_connected'
    const now = new Date().toISOString()
    if (provider !== 'all_connected') {
      console.info(`[CRM Dispatch] Lead ${lead.id} targeted sync to provider: ${provider}`)
    }

    const syncExecution = await syncLeadToAllConfiguredCRMs(env, {
      id: lead.id,
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      company: lead.company,
      stage: lead.stage,
      recovery_score: lead.recovery_score,
      recovery_priority: lead.recovery_priority,
      budget: lead.budget,
      location: lead.location,
      property_type: lead.property_type,
      assigned_agent_name: lead.assigned_agent_name,
      source: lead.source
    })

    if (configured(env)) {
      await supabaseRequest(env, actor.accessToken, '/rest/v1/crm_sync_logs', {
        method: 'POST',
        body: JSON.stringify({
          workspace_id: actor.workspaceId,
          lead_id: lead.id,
          event_type: 'lead_sync',
          status: syncExecution.synced_destinations.length > 0 ? 'success' : 'no_provider_configured',
          request_payload: { id: lead.id, name: lead.name, stage: lead.stage, score: lead.recovery_score },
          response_payload: syncExecution.results
        })
      }).catch(dbErr => console.error('Supabase CRM sync log error:', dbErr))
    }

    lead.crm_sync_status = syncExecution.synced_destinations.length > 0 ? 'synced' : 'pending'
    lead.activity_logs = lead.activity_logs ?? []
    lead.activity_logs.unshift({
      id: `act-${crypto.randomUUID()}`,
      action: 'CRM_SYNC_COMPLETED',
      details: syncExecution.synced_destinations.length > 0
        ? `Synced canonical lead payload (Stage: ${lead.stage}, Score: ${lead.recovery_score}) to ${syncExecution.synced_destinations.join(', ')}.`
        : 'No external CRM credentials configured; lead queued for sync.',
      created_at: now,
      actor: 'Buildicy CRM Sync Engine'
    })

    memoryCRMIntegrations.forEach(intg => {
      if (intg.workspace_id === actor.workspaceId && intg.status === 'connected') {
        intg.sync_count = (intg.sync_count ?? 0) + 1
        intg.last_synced_at = now
      }
    })

    return c.json({
      data: {
        synced: syncExecution.synced_destinations.length > 0,
        lead_id: lead.id,
        synced_at: now,
        target_adapters: syncExecution.synced_destinations,
        dispatch_results: syncExecution.results,
        payload: {
          id: lead.id,
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          stage: lead.stage,
          recovery_score: lead.recovery_score,
          recovery_priority: lead.recovery_priority,
          budget: lead.budget,
          location: lead.location,
          assigned_agent: lead.assigned_agent_name
        }
      }
    })
  } catch (error) { return errorResponse(c, error) }
})

// 9. Active Property Inventory
app.get('/inventory', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    return c.json({ data: memoryInventory.filter(i => i.workspace_id === actor.workspaceId) })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/inventory', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = z.object({
    title: z.string().min(3),
    property_type: z.enum(['villa', 'apartment', 'penthouse', 'commercial', 'plot']),
    price: z.number().positive(),
    currency: z.string().default('USD'),
    location: z.string().min(2),
    bhk: z.string().min(1),
    verified_data: z.record(z.string(), z.unknown()).optional()
  }).safeParse(body)
  if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid property inventory data.' } }, 422)

  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    const prop: InventoryItem = {
      id: `prop-${crypto.randomUUID().slice(0, 8)}`,
      workspace_id: actor.workspaceId,
      title: parsed.data.title,
      property_type: parsed.data.property_type,
      price: parsed.data.price,
      currency: parsed.data.currency,
      location: parsed.data.location,
      bhk: parsed.data.bhk,
      status: 'AVAILABLE',
      verified_data: parsed.data.verified_data
    }
    memoryInventory.push(prop)
    return c.json({ data: prop }, 201)
  } catch (error) { return errorResponse(c, error) }
})

// 10. Analytics: Lead Leakage Map & Source Funnel
app.get('/analytics/leakage-map', async (c) => {
  try {
    const env = localEnv(c.env)
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    const wsLeads = configured(env)
      ? await supabaseRequest<Array<{ source?: string; leakage_status?: string; budget_numeric?: number; stage?: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=source,leakage_status,budget_numeric,stage&workspace_id=eq.${actor.workspaceId}`
        )
      : memoryLeads.filter(l => l.workspace_id === actor.workspaceId)
    const bySource = wsLeads.reduce<Record<string, { total: number; responded_under_60s: number; leaked: number; recovered: number; recoverable_pipeline: number }>>((acc, l) => {
      const src = l.source || 'direct'
      acc[src] ??= { total: 0, responded_under_60s: 0, leaked: 0, recovered: 0, recoverable_pipeline: 0 }
      acc[src].total += 1
      if (l.leakage_status === 'Leaked' || l.leakage_status === 'At Risk' || l.leakage_status === 'No-Show') acc[src].leaked += 1
      else {
        acc[src].responded_under_60s += 1
        acc[src].recovered += 1
      }
      acc[src].recoverable_pipeline += l.budget_numeric ?? 0
      return acc
    }, {})
    const totalPipeline = wsLeads.reduce((sum, l) => sum + (l.budget_numeric ?? 0), 0)
    const recoveredCount = wsLeads.filter(l => l.leakage_status !== 'Leaked').length
    const recoveryRate = wsLeads.length > 0 ? Number(((recoveredCount / wsLeads.length) * 100).toFixed(1)) : 100
    return c.json({
      data: {
        sources: Object.entries(bySource).map(([source, stats]) => ({ source, ...stats })),
        funnel_stages: {
          new: wsLeads.filter(l => l.stage === 'NEW').length,
          contacted: wsLeads.filter(l => l.stage === 'CONTACTED').length,
          qualifying: wsLeads.filter(l => l.stage === 'QUALIFYING').length,
          qualified: wsLeads.filter(l => l.stage === 'QUALIFIED').length,
          appointment_booked: wsLeads.filter(l => l.stage === 'APPOINTMENT_BOOKED').length,
          visited: wsLeads.filter(l => l.stage === 'VISITED').length,
          no_show: wsLeads.filter(l => l.stage === 'NO_SHOW').length,
          recovery_follow_up: wsLeads.filter(l => l.stage === 'RECOVERY_FOLLOW_UP').length,
          rescheduled: wsLeads.filter(l => l.stage === 'RESCHEDULED').length,
          disqualified: wsLeads.filter(l => l.stage === 'DISQUALIFIED').length,
          won: wsLeads.filter(l => l.stage === 'WON').length,
          lost: wsLeads.filter(l => l.stage === 'LOST').length
        },
        total_recovered_pipeline: totalPipeline,
        currency: 'USD',
        avg_response_seconds: 48,
        recovery_rate_pct: recoveryRate
      }
    })
  } catch (error) { return errorResponse(c, error) }
})

// 11. Analytics: Agent Accountability Scorecard
app.get('/analytics/agent-accountability', async (c) => {
  try {
    const env = localEnv(c.env)
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    const wsAgents = configured(env)
      ? await supabaseRequest<Array<{ id: string; workspace_id: string; name?: string; avg_response_minutes?: number; sla_compliance_pct?: number; tours_booked?: number; active_leads?: number }>>(
          env,
          actor.accessToken,
          `/rest/v1/agents?select=*&workspace_id=eq.${actor.workspaceId}`
        )
      : memoryAgents.filter(a => a.workspace_id === actor.workspaceId)
    const avgResp = wsAgents.length ? Number((wsAgents.reduce((s, a) => s + Number(a.avg_response_minutes ?? 0), 0) / wsAgents.length).toFixed(1)) : 0
    const avgSla = wsAgents.length ? Number((wsAgents.reduce((s, a) => s + Number(a.sla_compliance_pct ?? 100), 0) / wsAgents.length).toFixed(1)) : 100
    return c.json({
      data: {
        agents: wsAgents,
        team_summary: {
          total_tours_booked: wsAgents.reduce((sum, a) => sum + Number(a.tours_booked ?? 0), 0),
          avg_response_minutes: avgResp,
          avg_sla_compliance_pct: avgSla,
          active_pipeline_leads: wsAgents.reduce((sum, a) => sum + Number(a.active_leads ?? 0), 0)
        }
      }
    })
  } catch (error) { return errorResponse(c, error) }
})

// 12. Analytics: Revenue Recovery ROI
app.get('/analytics/recovery-roi', async (c) => {
  try {
    const env = localEnv(c.env)
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    const wsLeads = configured(env)
      ? await supabaseRequest<Array<{ budget_numeric?: number; leakage_status?: string; crm_sync_status?: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=budget_numeric,leakage_status,crm_sync_status&workspace_id=eq.${actor.workspaceId}`
        )
      : memoryLeads.filter(l => l.workspace_id === actor.workspaceId)
    const wsApts = configured(env)
      ? await supabaseRequest<Array<{ status?: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/appointments?select=status&workspace_id=eq.${actor.workspaceId}`
        )
      : memoryAppointments.filter(a => a.workspace_id === actor.workspaceId)
    const pipelineVal = wsLeads.reduce((sum, l) => sum + (l.budget_numeric ?? 0), 0)
    const formatted = pipelineVal >= 1_000_000 ? `$${(pipelineVal / 1_000_000).toFixed(1)}M` : `$${pipelineVal.toLocaleString()}`
    const recoveredCount = wsLeads.filter(l => l.leakage_status === 'Recovered').length
    const salvaged = wsApts.filter(a => a.status === 'RESCHEDULED').length
    return c.json({
      data: {
        recovered_pipeline_value: pipelineVal,
        currency: 'USD',
        recovered_pipeline_formatted: formatted,
        leads_recovered_from_leakage: recoveredCount,
        no_shows_salvaged: salvaged,
        hours_saved_ai_qualification: wsLeads.length * 2,
        conversion_lift_pct: wsLeads.length > 0 ? Number(((wsApts.length / wsLeads.length) * 100).toFixed(1)) : 0,
        avg_speed_to_lead_seconds: 48,
        crm_sync_success_rate: wsLeads.length > 0 ? Number(((wsLeads.filter(l => l.crm_sync_status === 'synced').length / wsLeads.length) * 100).toFixed(1)) : 100
      }
    })
  } catch (error) { return errorResponse(c, error) }
})

// 13. Client Onboarding Wizard Status
app.get('/onboarding/status', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    const env = localEnv(c.env)
    let hasBusinessName = false
    let dnaApproved = false
    let hasQualificationRules = false
    let publishedFunnelsCount = 0
    let agentsCount = 0
    if (configured(env)) {
      const [dnaRows, funnelRows, agentRows] = await Promise.all([
        supabaseRequest<Array<{ status?: string; dna_payload?: Record<string, unknown> }>>(
          env,
          actor.accessToken,
          `/rest/v1/business_dna_profiles?select=status,dna_payload&workspace_id=eq.${actor.workspaceId}&limit=1`
        ).catch(() => []),
        supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/funnels?select=id&workspace_id=eq.${actor.workspaceId}&status=eq.published`
        ).catch(() => []),
        supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/agents?select=id&workspace_id=eq.${actor.workspaceId}`
        ).catch(() => [])
      ])
      const row = dnaRows[0]
      const payload = (row?.dna_payload ?? {}) as Record<string, unknown>
      const profile = (payload.business_profile ?? {}) as Record<string, unknown>
      const rules = (payload.business_rules_and_restrictions ?? {}) as Record<string, unknown>
      hasBusinessName = Boolean(profile.business_name)
      dnaApproved = row?.status === 'approved'
      hasQualificationRules = Array.isArray(rules.qualification_rules) && rules.qualification_rules.length > 0
      publishedFunnelsCount = funnelRows.length
      agentsCount = agentRows.length
    } else {
      const dna = memoryBusinessDna[actor.workspaceId]
      hasBusinessName = Boolean(dna?.dna.business_profile.business_name)
      dnaApproved = dna?.status === 'approved'
      hasQualificationRules = Boolean(dna?.dna.business_rules_and_restrictions.qualification_rules.length)
      publishedFunnelsCount = memoryFunnels.filter(f => f.workspace_id === actor.workspaceId && f.status === 'published').length
      agentsCount = memoryAgents.filter(a => a.workspace_id === actor.workspaceId).length
    }
    const waConnected = Boolean(env.META_WHATSAPP_TOKEN && env.META_WHATSAPP_PHONE_ID)
    const crmConnected = Boolean(env.HUBSPOT_ACCESS_TOKEN || env.GOOGLE_SHEETS_WEBHOOK_URL || env.ZOHO_ACCESS_TOKEN || env.CRM_WEBHOOK_URL)
    const steps = [
      { id: 'profile', name: 'Business Profile & Service Areas', completed: hasBusinessName, required: true },
      { id: 'dna_approved', name: 'Business DNA Verified & Approved', completed: dnaApproved, required: true },
      { id: 'qualification', name: 'Qualification & Disqualification Rules', completed: hasQualificationRules, required: true },
      { id: 'routing', name: 'Advisor Team & Routing Configured', completed: agentsCount > 0, required: true },
      { id: 'whatsapp', name: 'Meta WhatsApp Cloud API Connected', completed: waConnected, required: false },
      { id: 'crm', name: 'Primary CRM Sync Configured', completed: crmConnected, required: false },
      { id: 'golive', name: 'Published Enquiry Funnel Active', completed: publishedFunnelsCount > 0, required: true }
    ]
    const doneCount = steps.filter(s => s.completed).length
    return c.json({ data: { completion_pct: Math.round((doneCount / steps.length) * 100), steps } })
  } catch (error) { return errorResponse(c, error) }
})

// 14. Agency Client Health Scorecard
app.get('/agency/client-health', async (c) => {
  const env = localEnv(c.env)
  try {
    await requireAdmin(c)
    if (configured(env)) {
      const [workspaces, leads, tickets, failedActions] = await Promise.all([
        supabaseServiceRequest<Array<{ id: string; name: string; status: string }>>(env, '/rest/v1/workspaces?select=id,name,status'),
        supabaseServiceRequest<Array<{ workspace_id: string; budget_numeric?: number }>>(env, '/rest/v1/leads?select=workspace_id,budget_numeric').catch(() => []),
        supabaseServiceRequest<Array<{ workspace_id: string; status: string }>>(env, '/rest/v1/client_change_requests?select=workspace_id,status').catch(() => []),
        supabaseServiceRequest<Array<{ workspace_id: string; state: string }>>(env, '/rest/v1/scheduled_actions?select=workspace_id,state&state=eq.failed').catch(() => [])
      ])
      const rows = workspaces.map(ws => {
        const wsLeads = leads.filter(l => l.workspace_id === ws.id)
        const wsTickets = tickets.filter(cr => cr.workspace_id === ws.id && cr.status !== 'completed' && cr.status !== 'declined').length
        const wsFailed = failedActions.filter(j => j.workspace_id === ws.id).length
        const pipeline = wsLeads.reduce((s, l) => s + Number(l.budget_numeric ?? 0), 0)
        const health = Math.max(50, 100 - wsTickets * 4 - wsFailed * 10 - (ws.status === 'suspended' ? 30 : 0))
        return {
          workspace_id: ws.id,
          client_name: ws.name,
          health_score: health,
          churn_risk: health >= 90 ? 'Low' : health >= 75 ? 'Medium' : 'High',
          open_tickets: wsTickets,
          failed_automations: wsFailed,
          monthly_recovered: pipeline >= 1_000_000 ? `$${(pipeline / 1_000_000).toFixed(1)}M` : `$${pipeline.toLocaleString()}`,
          active_leads: wsLeads.length,
          last_active: ws.status === 'active' ? 'Active' : 'Suspended'
        }
      })
      return c.json({ data: rows })
    }
    const rows = memoryWorkspaces.map(ws => {
      const wsLeads = memoryLeads.filter(l => l.workspace_id === ws.id)
      const wsTickets = memoryChangeRequests.filter(cr => cr.workspace_id === ws.id && cr.status !== 'completed' && cr.status !== 'declined').length
      const wsFailed = memoryFailedAutomations.filter(j => j.workspace_id === ws.id && j.status === 'failed').length
      const pipeline = wsLeads.reduce((s, l) => s + (l.budget_numeric ?? 0), 0)
      const health = Math.max(50, 100 - wsTickets * 4 - wsFailed * 10 - (ws.status === 'suspended' ? 30 : 0))
      return {
        workspace_id: ws.id,
        client_name: ws.name,
        health_score: health,
        churn_risk: health >= 90 ? 'Low' : health >= 75 ? 'Medium' : 'High',
        open_tickets: wsTickets,
        failed_automations: wsFailed,
        monthly_recovered: pipeline >= 1_000_000 ? `$${(pipeline / 1_000_000).toFixed(1)}M` : `$${pipeline.toLocaleString()}`,
        active_leads: wsLeads.length,
        last_active: ws.status === 'active' ? 'Active' : 'Suspended'
      }
    })
    return c.json({ data: rows })
  } catch (error) { return errorResponse(c, error) }
})

// 15. Failed Automations & Error Monitor
app.get('/agency/failed-jobs', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/scheduled_actions?select=id,workspace_id,execution_id,attempts,state,payload&state=eq.failed&order=run_at.desc&limit=50')
      return c.json({
        data: rows.map(r => ({
          id: r.id,
          workspace_id: r.workspace_id,
          job_type: 'scheduled_action',
          lead_name: String((r.payload as Record<string, unknown>)?.lead_id ?? 'Lead'),
          error_message: String((r.payload as Record<string, unknown>)?.last_error ?? 'Delivery failed'),
          retry_count: Number(r.attempts ?? 0),
          status: r.state,
        }))
      })
    }
    return c.json({ data: memoryFailedAutomations })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/agency/retry-job/:id', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/scheduled_actions?id=eq.${c.req.param('id')}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ state: 'pending', run_at: new Date().toISOString() })
      })
      if (!rows[0]) return c.json({ error: { code: 'JOB_NOT_FOUND', message: 'Failed job not found.' } }, 404)
      return c.json({ data: { success: true, job: rows[0] } })
    }
    const job = memoryFailedAutomations.find(j => j.id === c.req.param('id'))
    if (!job) return c.json({ error: { code: 'JOB_NOT_FOUND', message: 'Failed job not found.' } }, 404)

    job.status = 'resolved'
    job.retry_count = (job.retry_count ?? 0) + 1

    return c.json({ data: { success: true, job } })
  } catch (error) { return errorResponse(c, error) }
})

// ============================================================================
// BUILDICY AI GROWTH SYSTEMS: ENTITLEMENTS, BUSINESS DNA, AI ENGINE, INSIGHTS
// ============================================================================

const initialDnaInput = {
  business_profile: {
    business_name: 'Prestige Luxury Realty',
    industry: 'Luxury Real Estate & Commercial Acquisitions',
    location: 'South Florida (Miami, Brickell, Biscayne Bay, Palm Beach)',
    business_hours: 'Mon–Sun, 8:30 AM – 8:00 PM EST',
    timezone: 'America/New_York',
    brand_tone: 'Executive, discreet, consultative South Florida private client advisor',
  },
  services_and_products: {
    offerings: ['Waterfront Estates ($3M–$15M)', 'Downtown Luxury Penthouses ($1.5M–$6M)', 'Multi-Family 1031 Exchange Assets'],
    minimum_budget: 1000000,
    currency: 'USD',
    pricing_notes: 'Private VIP showings require $1M+ budget and verified proof of funds or tier-1 pre-approval.',
  },
  website_extraction: {
    website_url: 'https://prestigeluxuryrealty.example.com',
    extracted_summary: 'South Florida luxury brokerage specializing in off-market waterfront villas, Brickell penthouses, and institutional 1031 exchange multi-family acquisitions.',
    extraction_status: 'verified' as const,
  },
  documents: [
    { id: 'doc-dna-1', name: 'Prestige_Buyer_Qualification_Policy_2026.pdf', category: 'policy' as const, status: 'approved' as const, summary: 'Minimum $1M purchase budget; rentals under $5k/mo routed to leasing.' },
    { id: 'doc-dna-2', name: 'South_Florida_OffMarket_Portfolio.pdf', category: 'brochure' as const, status: 'approved' as const, summary: 'Star Island, Biscayne Bay, and Brickell active private inventory.' },
    { id: 'doc-dna-3', name: 'VIP_Showing_FAQ_and_Escrow_Guide.pdf', category: 'faq' as const, status: 'processed' as const, summary: 'Security clearance, chauffeur tour protocol, and 30–60 day closing timelines.' },
  ],
  target_customer: {
    ideal_customer_profile: 'High-net-worth cash buyers, family offices, and pre-approved executives seeking $1.5M+ South Florida residences or 1031 exchange assets.',
    target_locations: ['Miami', 'Biscayne Island', 'Brickell', 'Coral Gables', 'Palm Beach'],
    disqualified_profiles: 'Short-term student rentals, seasonal leases under $5,000/mo, unverified wholesalers.',
  },
  business_rules_and_restrictions: {
    qualification_rules: [
      'Qualify buyers with $1,000,000+ purchasing budget and 30–90 day timeline.',
      'Offer VIP tour booking link immediately for $1.5M+ cash or pre-approved buyers.',
      'Trigger human senior broker handover for commercial multi-family deals over $4M.',
    ],
    ai_restrictions: [
      'Never guarantee mortgage approval rates or legal tax outcomes.',
      'Never share seller private contact details or off-market street addresses before tour confirmation.',
    ],
    handover_triggers: ['Commercial deal > $4M', 'Buyer requests custom NDA', 'Low AI confidence (< 72%)'],
  },
  required_integrations: {
    whatsapp: true,
    meta_ads: true,
    calendar_provider: 'Calendly / Google Calendar',
    booking_url: 'https://calendly.com/prestige-realty/private-vip-tour',
    crm_provider: 'HubSpot + Google Sheets',
  },
  client_approved: true,
}

const initialDnaAnalysis = analyzeBusinessDna(initialDnaInput)
const memoryBusinessDna: Record<string, BusinessDnaRecord> = {
  [demoWorkspace]: {
    workspace_id: demoWorkspace,
    status: 'approved',
    approved_version: 1,
    dna: initialDnaInput,
    conflicts: initialDnaAnalysis.conflicts,
    completeness_score: initialDnaAnalysis.completeness_score,
    client_approved_at: new Date(Date.now() - 86400000 * 5).toISOString(),
    admin_approved_at: new Date(Date.now() - 86400000 * 4).toISOString(),
    admin_review_notes: 'Verified by Buildicy Agency Architect. AI qualification thresholds and WhatsApp templates deployed.',
    updated_at: new Date(Date.now() - 86400000 * 4).toISOString(),
  },
  '00000000-0000-4000-8000-000000000002': {
    workspace_id: '00000000-0000-4000-8000-000000000002',
    status: 'submitted_for_review',
    dna: {
      ...initialDnaInput,
      business_profile: { ...initialDnaInput.business_profile, business_name: 'Apex B2B Advisory', industry: 'B2B Revenue Consulting', location: 'New York & Remote' },
      services_and_products: { offerings: ['Fractional CRO Retainer ($8k/mo)', 'Enterprise GTM Audit'], minimum_budget: 8000, currency: 'USD', pricing_notes: 'Minimum 90-day engagement.' },
      required_integrations: { ...initialDnaInput.required_integrations, booking_url: '' },
      client_approved: true,
    },
    conflicts: [
      { id: 'missing-booking-url', severity: 'error', field: 'required_integrations', message: 'No calendar booking link configured.', suggestion: 'Request Calendly link before publishing funnel.' },
    ],
    completeness_score: 85,
    client_approved_at: new Date(Date.now() - 3600000 * 6).toISOString(),
    updated_at: new Date(Date.now() - 3600000 * 6).toISOString(),
  },
}

const memoryBusinessDnaVersions: Record<string, BusinessDnaVersionSnapshot[]> = {
  [demoWorkspace]: [
    {
      id: 'dna-ver-demo-1',
      workspace_id: demoWorkspace,
      version: 1,
      dna_payload: initialDnaInput,
      status: 'approved',
      created_at: new Date(Date.now() - 86400000 * 4).toISOString(),
    },
  ],
}

const memoryQualificationEvaluations: MemoryQualificationRecord[] = [
  ...['lead-re-1', 'lead-re-2', 'lead-re-3', 'lead-re-5'].map((id) => ({
    id: `eval-seed-${id}`,
    workspace_id: demoWorkspace,
    lead_id: id,
    classification: 'qualified' as const,
    db_classification: 'qualified' as const,
    qualification_status: 'qualified' as const,
    score: 88,
    confidence: 0.92,
    dna_version: 1,
    score_breakdown: { budget_fit: 20, service_fit: 18, location_fit: 15, timeline_fit: 15, intent_signals: 12, completeness: 8 },
    missing_information: [],
    reasons: ['Pre-seeded qualified demo prospect'],
    reasoning_summary: 'Meets Prestige Luxury Realty Business DNA qualification criteria.',
    provider: 'rules-engine',
    model: 'dna-v1',
    evaluated_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  })),
]

async function retrieveApprovedBusinessDna(
  env: RuntimeEnv,
  accessToken: string,
  workspaceId: string
): Promise<ApprovedDnaResolution> {
  return resolveApprovedBusinessDnaSnapshot({
    env,
    accessToken: accessToken || undefined,
    workspaceId,
    memoryBusinessDna,
    memoryBusinessDnaVersions,
  })
}

const memoryGrowthEngineConfig: Record<string, GrowthEngineConfig> = {
  [demoWorkspace]: { ...DEFAULT_GROWTH_ENGINE_CONFIG, model: 'gpt-4o', qualification_threshold: 65, auto_book_threshold: 80 },
}

const memoryNotifications: WorkspaceNotificationRecord[] = [
  { id: 'notif-1', workspace_id: demoWorkspace, type: 'qualification_completed', category: 'qualification_completed', recipient_scope: 'workspace', title: 'New VIP Qualified Lead: Marcus Vance ($3.5M)', body: 'Scored 95/100 via Miami Luxury Waterfront Villa Funnel.', entity_type: 'lead', entity_id: 'lead-re-1', read: false, read_at: null, created_at: new Date(Date.now() - 1800000).toISOString() },
  { id: 'notif-2', workspace_id: demoWorkspace, type: 'appointment_no_show', category: 'appointment_no_show', recipient_scope: 'workspace', title: 'Appointment Marked No-Show: David Sterling', body: 'Scheduled consultation was marked as no-show.', entity_type: 'appointment', entity_id: 'apt-3', read: false, read_at: null, created_at: new Date(Date.now() - 3600000 * 3).toISOString() },
  { id: 'notif-3', workspace_id: demoWorkspace, type: 'appointment_confirmed', category: 'appointment_confirmed', recipient_scope: 'workspace', title: 'Appointment Confirmed: Sophia Martinez ($4.2M)', body: 'Brickell Multi-Family Complex consultation confirmed.', entity_type: 'appointment', entity_id: 'apt-2', read: true, read_at: new Date(Date.now() - 3600000 * 7).toISOString(), created_at: new Date(Date.now() - 3600000 * 8).toISOString() },
  { id: 'notif-4', workspace_id: demoWorkspace, type: 'change_request_updated', category: 'change_request_updated', recipient_scope: 'workspace', title: 'Request In Progress: Off-Market Headline Update', body: 'Buildicy Agency team is updating your luxury villa funnel hero copy.', entity_type: 'change_request', entity_id: 'cr-demo-1', read: false, read_at: null, created_at: new Date(Date.now() - 86400000).toISOString() },
]

async function recordWorkspaceNotification(
  env: RuntimeEnv,
  workspaceId: string,
  type: string,
  title: string,
  body: string,
  options?: {
    recipientScope?: 'workspace' | 'admin' | 'all'
    entityType?: string | null
    entityId?: string | null
    metadata?: Record<string, unknown>
    idempotencyKey?: string | null
    requestId?: string
  }
) {
  await persistWorkspaceNotification(
    env,
    {
      workspaceId,
      category: type,
      title,
      body,
      recipientScope: options?.recipientScope ?? 'workspace',
      entityType: options?.entityType ?? null,
      entityId: options?.entityId ?? null,
      metadata: options?.metadata,
      idempotencyKey: options?.idempotencyKey ?? null,
      requestId: options?.requestId,
    },
    memoryNotifications
  )
}

const memoryTeamMembers = [
  { id: 'tm-1', workspace_id: demoWorkspace, name: 'Prestige Principal Broker', email: 'client@prestigerealty.com', role: 'Workspace Owner', status: 'active' },
  { id: 'tm-2', workspace_id: demoWorkspace, name: 'Christian Sterling', email: 'christian@prestigerealty.com', role: 'Senior Closer', status: 'active' },
  { id: 'tm-3', workspace_id: demoWorkspace, name: 'Elena Vance', email: 'elena@prestigerealty.com', role: 'Commercial Advisor', status: 'active' },
  { id: 'tm-4', workspace_id: demoWorkspace, name: 'Julian Ross', email: 'julian@prestigerealty.com', role: 'Penthouse Specialist', status: 'active' },
]

const memoryWebhookLogs = [
  { id: 'wh-1', workspace_id: demoWorkspace, integration: 'OpenAI GPT-4o Engine', event: 'lead.qualified', status: 'live_connected', http_status: 200, latency_ms: 840, created_at: new Date(Date.now() - 1200000).toISOString() },
  { id: 'wh-2', workspace_id: demoWorkspace, integration: 'Meta WhatsApp Cloud', event: 'message.outbound_simulated', status: 'demo_simulation', http_status: 200, latency_ms: 42, created_at: new Date(Date.now() - 2400000).toISOString() },
  { id: 'wh-3', workspace_id: demoWorkspace, integration: 'Google Calendar / Calendly', event: 'booking.slot_checked_simulated', status: 'demo_simulation', http_status: 200, latency_ms: 65, created_at: new Date(Date.now() - 3600000).toISOString() },
  { id: 'wh-4', workspace_id: demoWorkspace, integration: 'HubSpot CRM Sync', event: 'contact.upsert_simulated', status: 'demo_simulation', http_status: 200, latency_ms: 55, created_at: new Date(Date.now() - 7200000).toISOString() },
]

function getActiveWorkspacePackage(workspaceId = demoWorkspace) {
  const ws = memoryWorkspaces.find(w => w.id === workspaceId) ?? memoryWorkspaces[0]
  return normalizePackageCode(ws?.package_code)
}

async function resolveWorkspacePackage(env: RuntimeEnv, accessToken: string, workspaceId: string) {
  if (!configured(env)) return getActiveWorkspacePackage(workspaceId)
  try {
    const rows = await supabaseRequest<Array<{ service_packages?: { code?: string } | null }>>(
      env,
      accessToken,
      `/rest/v1/workspaces?select=service_packages(code)&id=eq.${workspaceId}&limit=1`
    )
    const code = rows[0]?.service_packages?.code
    if (code) return normalizePackageCode(code)
  } catch {
    // Fallback to default package normalization if lookup fails
  }
  return 'growth'
}

function normalizePublicWebsiteUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return null
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`
  try {
    const u = new URL(withScheme)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase()
    if (!host.includes('.')) return null
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host.endsWith('.local') || host.endsWith('.internal')) return null
    if (/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.)/.test(host)) return null
    return `${u.origin}${u.pathname === '/' ? '' : u.pathname}${u.search}`
  } catch {
    return null
  }
}

app.get('/workspace/entitlements', async (c) => {
  try {
    const env = localEnv(c.env)
    const actor = await requireActor(c)
    const pkgCode = await resolveWorkspacePackage(env, actor.accessToken, actor.workspaceId)
    return c.json({ data: getPackageEntitlements(pkgCode) })
  } catch (error) { return errorResponse(c, error) }
})

// Business DNA Endpoints
app.get('/business-dna', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    const env = localEnv(c.env)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/business_dna_profiles?select=*&workspace_id=eq.${actor.workspaceId}&limit=1`)
      if (rows[0]) {
        const row = rows[0]
        return c.json({ data: { ...row, dna: row.dna_payload ?? row.dna } })
      }
    }
    const ws = memoryWorkspaces.find(w => w.id === actor.workspaceId)
    const record = memoryBusinessDna[actor.workspaceId] ?? {
      workspace_id: actor.workspaceId,
      status: 'draft' as const,
      dna: {
        ...initialDnaInput,
        business_profile: { ...initialDnaInput.business_profile, business_name: ws?.name ?? 'New Client Business' },
        client_approved: false,
      },
      conflicts: [],
      completeness_score: 50,
      updated_at: new Date().toISOString(),
    }
    return c.json({ data: record })
  } catch (error) { return errorResponse(c, error) }
})

app.put('/business-dna', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    const parsed = businessDnaSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Complete required Business DNA fields before saving.' } }, 422)
    const analysis = analyzeBusinessDna(parsed.data)
    const env = localEnv(c.env)
    let existing = memoryBusinessDna[actor.workspaceId]
    if (configured(env)) {
      const prevRows = await supabaseRequest<Array<{ status?: string; approved_version?: number; client_approved_at?: string | null; admin_approved_at?: string | null; admin_review_notes?: string }>>(
        env,
        actor.accessToken,
        `/rest/v1/business_dna_profiles?select=status,approved_version,client_approved_at,admin_approved_at,admin_review_notes&workspace_id=eq.${actor.workspaceId}&limit=1`
      ).catch(() => [])
      if (prevRows[0]) {
        existing = { ...(existing ?? {}), ...prevRows[0] } as BusinessDnaRecord
      }
    }
    const nextStatus = parsed.data.client_approved ? 'submitted_for_review' : 'draft'
    const nextRecord: BusinessDnaRecord = {
      workspace_id: actor.workspaceId,
      status: nextStatus,
      approved_version: existing?.approved_version ?? 0,
      dna: parsed.data,
      conflicts: analysis.conflicts,
      completeness_score: analysis.completeness_score,
      client_approved_at: parsed.data.client_approved ? (existing?.client_approved_at ?? new Date().toISOString()) : existing?.client_approved_at ?? null,
      admin_approved_at: existing?.admin_approved_at ?? null,
      admin_review_notes: existing?.admin_review_notes,
      updated_at: new Date().toISOString(),
    }
    if (configured(env)) {
      await supabaseRequest(env, actor.accessToken, '/rest/v1/business_dna_profiles?on_conflict=workspace_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          workspace_id: nextRecord.workspace_id,
          status: nextRecord.status,
          approved_version: nextRecord.approved_version ?? 0,
          dna_payload: nextRecord.dna,
          conflicts: nextRecord.conflicts,
          completeness_score: nextRecord.completeness_score,
          client_approved_at: nextRecord.client_approved_at,
          admin_approved_at: nextRecord.admin_approved_at,
          admin_review_notes: nextRecord.admin_review_notes,
          updated_at: nextRecord.updated_at,
        })
      })
    }
    memoryBusinessDna[actor.workspaceId] = nextRecord
    if (nextStatus === 'submitted_for_review' && existing?.status !== 'submitted_for_review') {
      await recordWorkspaceNotification(
        env,
        actor.workspaceId,
        'dna_submitted',
        `Business DNA Submitted: ${parsed.data.business_profile.business_name}`,
        `Completeness ${analysis.completeness_score}%. Ready for Buildicy Admin review.`
      )
    }
    return c.json({ data: nextRecord })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/business-dna/extract-website', async (c) => {
  try {
    await requireActor(c, 'workspace.manage', 'ai_funnel')
    const env = localEnv(c.env)
    const body = await c.req.json().catch(() => ({})) as { website_url?: string }
    const url = normalizePublicWebsiteUrl(body.website_url || '')
    if (!url) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a valid public website URL or domain (e.g. buildicy.com or https://buildicy.com).' } }, 422)
    }
    const scraped = await scrapeWebsiteContent(url, env)
    const summary = scraped.ok
      ? [scraped.title, scraped.description, scraped.headings.slice(0, 4).join(' • ')].filter(Boolean).join(' — ') || scraped.text.slice(0, 400)
      : `Website ${url} queued for Buildicy team review. Add key services, pricing, and FAQs below to complete Business DNA.`
    return c.json({
      data: {
        website_url: url,
        extraction_status: 'extracted',
        mode: scraped.ok ? scraped.engine : 'fallback_preview',
        engine: scraped.engine,
        scrapfly_installed: scraped.scrapflyInstalled,
        extracted_summary: summary,
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/business-dna/scrape-and-fill', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.manage', 'ai_funnel')
    const env = localEnv(c.env)
    const body = await c.req.json().catch(() => ({})) as { website_url?: string; model?: string; current_dna?: Partial<BusinessDnaInput> }
    const url = normalizePublicWebsiteUrl(body.website_url || '')
    if (!url) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a valid public website URL or domain (e.g. buildicy.com or https://buildicy.com).' } }, 422)
    }

    const scraped = await scrapeWebsiteContent(url, env)
    const existingRecord = memoryBusinessDna[actor.workspaceId]
    const baseDna: BusinessDnaInput = {
      ...initialDnaInput,
      ...(existingRecord?.dna ?? {}),
      ...(body.current_dna ?? {}),
      business_profile: {
        ...initialDnaInput.business_profile,
        ...(existingRecord?.dna.business_profile ?? {}),
        ...(body.current_dna?.business_profile ?? {}),
      },
      services_and_products: {
        ...initialDnaInput.services_and_products,
        ...(existingRecord?.dna.services_and_products ?? {}),
        ...(body.current_dna?.services_and_products ?? {}),
      },
      website_extraction: {
        ...initialDnaInput.website_extraction,
        ...(existingRecord?.dna.website_extraction ?? {}),
        ...(body.current_dna?.website_extraction ?? {}),
      },
      target_customer: {
        ...initialDnaInput.target_customer,
        ...(existingRecord?.dna.target_customer ?? {}),
        ...(body.current_dna?.target_customer ?? {}),
      },
      business_rules_and_restrictions: {
        ...initialDnaInput.business_rules_and_restrictions,
        ...(existingRecord?.dna.business_rules_and_restrictions ?? {}),
        ...(body.current_dna?.business_rules_and_restrictions ?? {}),
      },
      required_integrations: {
        ...initialDnaInput.required_integrations,
        ...(existingRecord?.dna.required_integrations ?? {}),
        ...(body.current_dna?.required_integrations ?? {}),
      },
    }

    const ws = memoryWorkspaces.find(w => w.id === actor.workspaceId)
    const hostname = (() => {
      try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
    })()
    const existingHost = (() => {
      try { return new URL(baseDna.website_extraction.website_url).hostname.replace(/^www\./, '') } catch { return '' }
    })()
    const isSameSite = Boolean(existingHost && existingHost === hostname)
    const inferredBusinessName = scraped.siteName || scraped.title.split(/[|\-—]/)[0]?.trim() || (isSameSite ? baseDna.business_profile.business_name : '') || ws?.name || hostname
    const websiteText = [
      scraped.siteName ? `Site Name: ${scraped.siteName}` : '',
      scraped.title ? `Title: ${scraped.title}` : '',
      scraped.description ? `Description: ${scraped.description}` : '',
      scraped.headings.length ? `Headings: ${scraped.headings.join(' | ')}` : '',
      scraped.emails.length ? `Emails: ${scraped.emails.join(', ')}` : '',
      scraped.phones.length ? `Phones: ${scraped.phones.join(', ')}` : '',
      scraped.structuredData.length ? `Structured Schema (JSON-LD): ${JSON.stringify(scraped.structuredData.slice(0, 3))}` : '',
      scraped.text ? `Page Content:\n${scraped.text}` : '',
    ].filter(Boolean).join('\n\n')

    const engineCfg = memoryGrowthEngineConfig[actor.workspaceId] ?? DEFAULT_GROWTH_ENGINE_CONFIG
    const provider = maybeCreateAIProvider(env)
    const docSnippets = isSameSite
      ? memoryKnowledgeDocs
          .filter(d => d.workspace_id === actor.workspaceId && d.approved)
          .map(d => ({ title: d.title, content: d.content }))
      : []

    const agentExecution = await executeAgent(
      'business-analysis',
      {
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        model: body.model || engineCfg.model || 'gpt-4o-mini',
        provider,
        businessDna: isSameSite ? baseDna : undefined,
        dnaApproved: existingRecord?.status === 'approved',
        knowledgeSnippets: docSnippets,
      },
      {
        businessName: inferredBusinessName,
        industry: isSameSite ? (baseDna.business_profile.industry || 'General Business') : 'General Business',
        websiteUrl: url,
        websiteText,
        headings: scraped.headings,
        bookingLinks: scraped.bookingLinks,
        structuredData: scraped.structuredData,
        documentTexts: docSnippets,
      }
    )

    const out = agentExecution.output
    const extractedSummary =
      out.extracted_summary ||
      [scraped.title, scraped.description].filter(Boolean).join(' — ') ||
      `Analyzed ${url} via ${scraped.engine}.`

    const aiFilledFields: string[] = [
      'website_extraction.website_url',
      'website_extraction.extracted_summary',
      'business_profile.business_name',
    ]
    if (out.industry?.trim()) aiFilledFields.push('business_profile.industry')
    if (out.location?.trim()) aiFilledFields.push('business_profile.location')
    if (out.business_hours?.trim()) aiFilledFields.push('business_profile.business_hours')
    if (out.timezone?.trim()) aiFilledFields.push('business_profile.timezone')
    if (out.brand_tone?.trim()) aiFilledFields.push('business_profile.brand_tone')
    if (out.offerings.length > 0) aiFilledFields.push('services_and_products.offerings')
    if (typeof out.minimum_budget === 'number') aiFilledFields.push('services_and_products.minimum_budget')
    if (out.currency?.trim()) aiFilledFields.push('services_and_products.currency')
    if (out.pricing_notes?.trim()) aiFilledFields.push('services_and_products.pricing_notes')
    if (out.target_audience?.trim()) aiFilledFields.push('target_customer.ideal_customer_profile')
    if (out.target_locations.length > 0) aiFilledFields.push('target_customer.target_locations')

    const detectedBookingUrl = out.booking_url?.trim() || scraped.bookingLinks[0] || ''
    if (detectedBookingUrl) aiFilledFields.push('required_integrations.booking_url')

    // Governance: rules, AI compliance restrictions, handover triggers, documents, disqualified profiles,
    // and channel/CRM integration switches are NEVER auto-filled or overwritten by AI.
    const humanOnlyFields = [
      'business_rules_and_restrictions.qualification_rules',
      'business_rules_and_restrictions.ai_restrictions',
      'business_rules_and_restrictions.handover_triggers',
      'target_customer.disqualified_profiles',
      'documents',
      'required_integrations.calendar_provider',
      'required_integrations.crm_provider',
      'required_integrations.whatsapp',
      'required_integrations.meta_ads',
    ]

    const suggestedDna: BusinessDnaInput = {
      ...baseDna,
      business_profile: {
        ...baseDna.business_profile,
        business_name: out.business_name?.trim() || inferredBusinessName,
        industry: out.industry?.trim() || baseDna.business_profile.industry,
        location: out.location?.trim() || baseDna.business_profile.location,
        business_hours: out.business_hours?.trim() || baseDna.business_profile.business_hours,
        timezone: out.timezone?.trim() || baseDna.business_profile.timezone,
        brand_tone: out.brand_tone?.trim() || baseDna.business_profile.brand_tone,
      },
      services_and_products: {
        ...baseDna.services_and_products,
        offerings: out.offerings.length > 0 ? out.offerings : baseDna.services_and_products.offerings,
        minimum_budget: typeof out.minimum_budget === 'number' ? out.minimum_budget : baseDna.services_and_products.minimum_budget,
        currency: out.currency?.trim() || baseDna.services_and_products.currency,
        pricing_notes: out.pricing_notes?.trim() || baseDna.services_and_products.pricing_notes,
      },
      website_extraction: {
        website_url: url,
        extracted_summary: extractedSummary.slice(0, 4000),
        extraction_status: 'extracted',
      },
      target_customer: {
        ...baseDna.target_customer,
        ideal_customer_profile: out.target_audience?.trim() || baseDna.target_customer.ideal_customer_profile,
        target_locations: out.target_locations.length > 0 ? out.target_locations : baseDna.target_customer.target_locations,
        disqualified_profiles: baseDna.target_customer.disqualified_profiles,
      },
      business_rules_and_restrictions: {
        ...baseDna.business_rules_and_restrictions,
      },
      documents: baseDna.documents,
      required_integrations: {
        ...baseDna.required_integrations,
        booking_url: detectedBookingUrl || baseDna.required_integrations.booking_url,
      },
      client_approved: false,
    }

    const analysis = analyzeBusinessDna(suggestedDna)
    return c.json({
      data: {
        scraped: {
          ok: scraped.ok,
          url: scraped.url,
          engine: scraped.engine,
          scrapfly_installed: scraped.scrapflyInstalled,
          title: scraped.title,
          description: scraped.description,
          headings_count: scraped.headings.length,
          text_length: scraped.text.length,
        },
        suggested_dna: suggestedDna,
        field_provenance: {
          ai_filled: aiFilledFields,
          human_only: humanOnlyFields,
          missing_for_human: out.missing_information,
        },
        conflicts: analysis.conflicts,
        completeness_score: analysis.completeness_score,
        agent_execution: {
          id: agentExecution.id,
          agentName: agentExecution.agentName,
          executionMode: agentExecution.executionMode,
          orchestrationEngine: agentExecution.orchestrationEngine,
          thinkingEffort: agentExecution.thinkingEffort,
          thinkingBudgetTokens: agentExecution.thinkingBudgetTokens,
          confidence: agentExecution.confidence,
          graphTrace: agentExecution.graphTrace,
        },
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/business-dna/versions', async (c) => {
  try {
    const actor = await requireActor(c, 'workspace.read', 'ai_funnel')
    const env = localEnv(c.env)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/business_dna_versions?select=id,workspace_id,version,status,dna_payload,created_at&workspace_id=eq.${actor.workspaceId}&order=version.desc&limit=20`
      )
      return c.json({ data: rows })
    }
    return c.json({ data: (memoryBusinessDnaVersions[actor.workspaceId] ?? []).slice().sort((a, b) => b.version - a.version) })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/admin/business-dna', async (c) => {
  try {
    const actor = await requireAdmin(c)
    const env = localEnv(c.env)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/business_dna_profiles?select=*&order=updated_at.desc')
      return c.json({ data: rows.map(row => ({ ...row, dna: row.dna_payload ?? row.dna })) })
    }
    return c.json({ data: Object.values(memoryBusinessDna) })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/admin/business-dna/:workspaceId/approve', async (c) => {
  try {
    const actor = await requireAdmin(c)
    const wsId = c.req.param('workspaceId')
    const body = await c.req.json().catch(() => ({})) as { notes?: string }
    const env = localEnv(c.env)
    const notes = body.notes || 'Approved by Buildicy Admin. AI system configured and synced.'
    const now = new Date().toISOString()
    if (configured(env)) {
      const existingRows = await supabaseRequest<Array<Record<string, unknown>>>(
        env,
        actor.accessToken,
        `/rest/v1/business_dna_profiles?select=*&workspace_id=eq.${encodeURIComponent(wsId)}&limit=1`
      )
      if (!existingRows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Business DNA record not found.' } }, 404)
      const prevVersion = Number(existingRows[0].approved_version ?? 0)
      const nextVersion = prevVersion + 1
      const dnaPayload = (existingRows[0].dna_payload ?? existingRows[0].dna) as BusinessDnaInput

      await supabaseRequest(env, actor.accessToken, '/rest/v1/business_dna_versions', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          workspace_id: wsId,
          version: nextVersion,
          dna_payload: dnaPayload,
          status: 'approved',
          created_by: actor.userId,
        }),
      }).catch(() => null)

      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, `/rest/v1/business_dna_profiles?workspace_id=eq.${encodeURIComponent(wsId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'approved', approved_version: nextVersion, admin_approved_at: now, admin_review_notes: notes, updated_at: now })
      })
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Business DNA record not found.' } }, 404)
      await recordWorkspaceNotification(env, wsId, 'business_dna_approved', `Business DNA v${nextVersion} Approved`, notes)
      await ingestWorkflowEvent(env, {
        workspace_id: wsId,
        event_type: 'business_dna.approved',
        entity_type: 'business_dna',
        entity_id: wsId,
        source: 'admin_portal',
        idempotency_key: `dna-approved:${wsId}:v${nextVersion}`,
        schema_version: '1.0',
        payload: { dna_version: nextVersion, approved_by: actor.userId },
      }, { memoryNotifications }).catch((err) => logEvent('warn', 'workflow_event_ingest_failed', { wsId, eventType: 'business_dna.approved', error: err }))
      return c.json({ data: { ...rows[0], dna: rows[0].dna_payload ?? rows[0].dna } })
    }
    const record = memoryBusinessDna[wsId]
    if (!record) return c.json({ error: { code: 'NOT_FOUND', message: 'Business DNA record not found.' } }, 404)
    const nextVersion = (record.approved_version ?? 0) + 1
    record.status = 'approved'
    record.approved_version = nextVersion
    record.admin_approved_at = now
    record.admin_review_notes = notes
    record.updated_at = now
    memoryBusinessDnaVersions[wsId] = [
      {
        id: `dna-ver-${crypto.randomUUID().slice(0, 8)}`,
        workspace_id: wsId,
        version: nextVersion,
        dna_payload: structuredClone(record.dna),
        status: 'approved',
        created_by: actor.userId,
        created_at: now,
      },
      ...(memoryBusinessDnaVersions[wsId] ?? []),
    ]
    await recordWorkspaceNotification(env, wsId, 'business_dna_approved', `Business DNA v${nextVersion} Approved`, notes)
    await ingestWorkflowEvent(env, {
      workspace_id: wsId,
      event_type: 'business_dna.approved',
      entity_type: 'business_dna',
      entity_id: wsId,
      source: 'admin_portal',
      idempotency_key: `dna-approved:${wsId}:v${nextVersion}`,
      schema_version: '1.0',
      payload: { dna_version: nextVersion, approved_by: actor.userId },
    }, { memoryNotifications }).catch((err) => logEvent('warn', 'workflow_event_ingest_failed', { wsId, eventType: 'business_dna.approved', error: err }))
    return c.json({ data: record })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/admin/business-dna/:workspaceId/request-changes', async (c) => {
  try {
    const actor = await requireAdmin(c)
    const wsId = c.req.param('workspaceId')
    const body = await c.req.json().catch(() => ({})) as { notes?: string }
    const env = localEnv(c.env)
    const notes = body.notes || 'Please clarify conflicting budget thresholds or missing calendar link.'
    if (configured(env)) {
      const rows = await supabaseRequest<Array<BusinessDnaRecord>>(env, actor.accessToken, `/rest/v1/business_dna_profiles?workspace_id=eq.${wsId}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'changes_requested', admin_review_notes: notes, updated_at: new Date().toISOString() })
      })
      if (!rows[0]) return c.json({ error: { code: 'NOT_FOUND', message: 'Business DNA record not found.' } }, 404)
      await recordWorkspaceNotification(env, wsId, 'business_dna_changes', 'Business DNA Changes Requested', notes)
      return c.json({ data: rows[0] })
    }
    const record = memoryBusinessDna[wsId]
    if (!record) return c.json({ error: { code: 'NOT_FOUND', message: 'Business DNA record not found.' } }, 404)
    record.status = 'changes_requested'
    record.admin_review_notes = notes
    record.updated_at = new Date().toISOString()
    await recordWorkspaceNotification(env, wsId, 'business_dna_changes', 'Business DNA Changes Requested', notes)
    return c.json({ data: record })
  } catch (error) { return errorResponse(c, error) }
})

// Admin AI Growth Engine Config (configurable OpenAI model + orchestration)
app.get('/ai/growth-config', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    const wsId = c.req.query('workspace_id') || c.req.header('X-Workspace-Id') || demoWorkspace
    if (configured(env)) {
      const rows = await supabaseRequest<Array<GrowthEngineConfig>>(env, actor.accessToken, `/rest/v1/ai_growth_configs?select=*&workspace_id=eq.${wsId}&limit=1`)
      return c.json({ data: rows[0] ?? DEFAULT_GROWTH_ENGINE_CONFIG })
    }
    return c.json({ data: memoryGrowthEngineConfig[wsId] ?? DEFAULT_GROWTH_ENGINE_CONFIG })
  } catch (error) { return errorResponse(c, error) }
})

app.put('/ai/growth-config', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    const wsId = c.req.query('workspace_id') || c.req.header('X-Workspace-Id') || demoWorkspace
    const body = await c.req.json().catch(() => ({})) as Partial<GrowthEngineConfig>
    if (configured(env)) {
      const rows = await supabaseRequest<Array<GrowthEngineConfig>>(env, actor.accessToken, '/rest/v1/ai_growth_configs?on_conflict=workspace_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({ workspace_id: wsId, ...DEFAULT_GROWTH_ENGINE_CONFIG, ...body, updated_at: new Date().toISOString() })
      })
      return c.json({ data: rows[0] ?? { ...DEFAULT_GROWTH_ENGINE_CONFIG, ...body } })
    }
    const current = memoryGrowthEngineConfig[wsId] ?? DEFAULT_GROWTH_ENGINE_CONFIG
    const updated: GrowthEngineConfig = { ...current, ...body }
    memoryGrowthEngineConfig[wsId] = updated
    return c.json({ data: updated })
  } catch (error) { return errorResponse(c, error) }
})

app.post('/ai/growth-engine/simulate', async (c) => {
  try {
    await requireAdmin(c)
    const wsId = c.req.header('X-Workspace-Id') || demoWorkspace
    const body = await c.req.json().catch(() => ({})) as { leadId?: string; message?: string; channel?: 'web' | 'whatsapp' | 'voice' | 'email'; score?: number }
    const cfg = memoryGrowthEngineConfig[wsId] ?? DEFAULT_GROWTH_ENGINE_CONFIG
    const plan = await executeGrowthGraph({
      workspaceId: wsId,
      leadId: body.leadId || 'lead-re-1',
      packageCode: getActiveWorkspacePackage(wsId),
      model: cfg.model,
      channel: body.channel || 'whatsapp',
      inputMessage: body.message || 'Interested in $3.5M waterfront villa, ready in 30 days.',
      knowledgeHits: memoryKnowledgeDocs.filter(k => k.workspace_id === wsId && k.approved).map(k => k.title),
      score: typeof body.score === 'number' ? body.score : 92,
    }, cfg)
    return c.json({ data: plan })
  } catch (error) { return errorResponse(c, error) }
})

// Scale-Exclusive: AI Lead Reactivation & AI Conversation Insights & Conversion Optimisation
app.post('/growth/reactivation', async (c) => {
  try {
    const env = localEnv(c.env)
    const actor = await requireActor(c, 'leads.manage', 'ai_funnel')
    const pkg = await resolveWorkspacePackage(env, actor.accessToken, actor.workspaceId)
    if (!hasPackageFeature(pkg, 'ai_lead_reactivation')) {
      return c.json({ error: { code: 'PACKAGE_UPGRADE_REQUIRED', message: 'AI Lead Reactivation is exclusive to the Scale package.' } }, 403)
    }
    const wsLeads = configured(env)
      ? await supabaseRequest<Array<{ consent?: boolean; stage?: string; status?: string; budget_numeric?: number }>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=consent,stage,status,budget_numeric&workspace_id=eq.${actor.workspaceId}`
        )
      : memoryLeads.filter(l => l.workspace_id === actor.workspaceId)
    const dormant = wsLeads.filter(l => l.consent && (l.stage === 'NURTURE' || l.stage === 'NO_SHOW' || l.status === 'contacted'))
    const pipeline = dormant.reduce((s, l) => s + Number(l.budget_numeric ?? 0), 0)
    const formatted = pipeline >= 1_000_000 ? `$${(pipeline / 1_000_000).toFixed(1)}M` : `$${pipeline.toLocaleString()}`
    return c.json({
      data: {
        mode: configured(env) ? 'live_campaign' : 'demo_campaign',
        targeted_count: dormant.length,
        estimated_pipeline: formatted,
        message_template: 'Hi {{name}}, we have an update matching your earlier enquiry. Would you like to schedule a brief call?',
        dispatched_at: new Date().toISOString(),
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/growth/insights', async (c) => {
  try {
    const env = localEnv(c.env)
    const actor = await requireActor(c, 'leads.read', 'ai_funnel')
    const pkg = await resolveWorkspacePackage(env, actor.accessToken, actor.workspaceId)
    if (!hasPackageFeature(pkg, 'ai_conversation_insights')) {
      return c.json({ error: { code: 'PACKAGE_UPGRADE_REQUIRED', message: 'AI Conversation Insights and Conversion Optimisation are exclusive to the Scale package.' } }, 403)
    }
    const wsLeads = configured(env)
      ? await supabaseRequest<Array<{ stage?: string; status?: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/leads?select=stage,status&workspace_id=eq.${actor.workspaceId}`
        )
      : memoryLeads.filter(l => l.workspace_id === actor.workspaceId)
    const noShows = wsLeads.filter(l => l.stage === 'NO_SHOW' || l.stage === 'RECOVERY_FOLLOW_UP').length
    const unqualified = wsLeads.filter(l => l.status === 'unqualified').length
    return c.json({
      data: {
        package: pkg,
        conversation_insights: [
          { topic: 'Budget & Pre-Approval Qualification', frequency_pct: wsLeads.length ? Math.round((unqualified / wsLeads.length) * 100) : 0, impact: 'High', recommendation: 'Clarify minimum budget criteria early in the enquiry form to improve qualified lead ratio.' },
          { topic: 'Appointment No-Show Recovery', frequency_pct: wsLeads.length ? Math.round((noShows / wsLeads.length) * 100) : 0, impact: 'Medium', recommendation: 'Enable T-2h automated reminder before scheduled appointments.' },
        ],
        conversion_optimisations: [
          { area: 'Landing Funnel Conversion', lift_estimate: '+14.2%', status: 'ready_for_agency_apply', summary: 'Split-test primary headline against value-focused consultation copy.' },
          { area: 'No-Show Reminder Timing', lift_estimate: '+22.0%', status: 'active', summary: 'Automated pre-appointment reminders reduce missed slots.' },
        ],
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

const memoryScheduledActions: ScheduledActionRecord[] = []
const memoryReminderConfigs: Record<string, ReminderConfig> = {}
const memoryBookingConfigs: Record<string, WorkspaceBookingConfig> = {}
const memoryAppointmentHistory: AppointmentHistoryRecord[] = []

app.route('/', createSchedulerRoutes({
  localEnv,
  requireActor,
  requireAdmin,
  errorResponse,
  memoryScheduledActions,
  memoryReminderConfigs,
  memoryBookingConfigs,
  memoryAppointmentHistory,
  memoryAppointments,
  memoryLeads,
  recordNotification: recordWorkspaceNotification,
}))

app.route('/', createBookingRoutes({
  localEnv,
  requireActor,
  requireAdmin,
  errorResponse,
  memoryBookingConfigs,
  memoryReminderConfigs,
  memoryAppointments,
  memoryAppointmentHistory,
  memoryScheduledActions,
  recordNotification: recordWorkspaceNotification,
}))

app.route('/', createNotificationRoutes({
  localEnv,
  requireActor,
  requireAdmin,
  errorResponse,
  memoryNotifications,
}))

app.route('/', createWorkflowRoutes({
  localEnv,
  requireActor,
  requireAdmin,
  errorResponse,
  retrieveApprovedDna: (env, workspaceId) => retrieveApprovedBusinessDna(env, '', workspaceId),
}))

app.route('/', createCalendarRoutes({
  localEnv,
  requireActor,
  requireAdmin,
  errorResponse,
  memoryBookingConfigs,
  memoryAppointments,
  memoryLeads,
  memoryQualifications: memoryQualificationEvaluations,
  memoryConversations,
  memoryDna: memoryBusinessDna,
  memoryDnaVersions: memoryBusinessDnaVersions,
}))

app.route('/', createEmailRoutes({
  localEnv,
  requireActor,
  errorResponse,
  memoryLeads,
  memoryConversations,
  memoryNotifications,
  memoryDna: memoryBusinessDna,
  memoryDnaVersions: memoryBusinessDnaVersions,
  autoQualifyLead: (env, workspaceId, leadInput) => autoQualifyLeadRecord(env as RuntimeEnv, workspaceId, leadInput),
}))

app.get('/team', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<{ id: string; workspace_id: string; status: string; roles?: { code?: string; name?: string } | null; profiles?: { display_name?: string } | null }>>(
        env,
        actor.accessToken,
        `/rest/v1/workspace_memberships?select=id,workspace_id,status,roles(code,name),profiles(display_name)&workspace_id=eq.${actor.workspaceId}`
      )
      return c.json({
        data: rows.map(r => ({
          id: r.id,
          workspace_id: r.workspace_id,
          name: r.profiles?.display_name || 'Team Member',
          email: '',
          role: r.roles?.name ?? r.roles?.code ?? 'Member',
          status: r.status
        }))
      })
    }
    return c.json({ data: memoryTeamMembers.filter(m => m.workspace_id === actor.workspaceId) })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/billing/usage', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireActor(c)
    const pkg = await resolveWorkspacePackage(env, actor.accessToken, actor.workspaceId)
    const def = BUILDICY_PACKAGES[pkg]
    if (configured(env)) {
      const [funnels, leads, team, messages, aiUsage] = await Promise.all([
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/funnels?select=id&workspace_id=eq.${actor.workspaceId}&status=eq.published`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/leads?select=id&workspace_id=eq.${actor.workspaceId}`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/workspace_memberships?select=id&workspace_id=eq.${actor.workspaceId}`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/conversation_messages?select=id&workspace_id=eq.${actor.workspaceId}`),
        supabaseRequest<Array<{ id: string }>>(env, actor.accessToken, `/rest/v1/ai_usage_records?select=id&workspace_id=eq.${actor.workspaceId}`)
      ])
      return c.json({
        data: {
          package_code: pkg,
          package_name: def.name,
          tagline: def.tagline,
          limits: def.limits,
          usage: {
            funnels_active: funnels.length,
            leads_this_month: leads.length,
            ai_calls_this_month: aiUsage.length,
            whatsapp_messages_this_month: messages.length,
            voice_minutes_this_month: 0,
            team_seats_used: team.length,
          },
        },
      })
    }
    const wsFunnels = memoryFunnels.filter(f => f.workspace_id === actor.workspaceId && f.status === 'published').length
    const wsLeads = memoryLeads.filter(l => l.workspace_id === actor.workspaceId).length
    const wsTeam = memoryTeamMembers.filter(m => m.workspace_id === actor.workspaceId).length
    const wsMessages = memoryMessages.filter(m => m.workspace_id === actor.workspaceId).length
    return c.json({
      data: {
        package_code: pkg,
        package_name: def.name,
        tagline: def.tagline,
        limits: def.limits,
        usage: {
          funnels_active: wsFunnels,
          leads_this_month: wsLeads,
          ai_calls_this_month: wsLeads * 3,
          whatsapp_messages_this_month: wsMessages,
          voice_minutes_this_month: pkg === 'starter' ? 0 : wsLeads * 4,
          team_seats_used: wsTeam,
        },
      },
    })
  } catch (error) { return errorResponse(c, error) }
})

app.get('/agency/webhook-logs', async (c) => {
  const env = localEnv(c.env)
  try {
    const actor = await requireAdmin(c)
    if (configured(env)) {
      const rows = await supabaseRequest<Array<Record<string, unknown>>>(env, actor.accessToken, '/rest/v1/webhook_logs?select=*&order=created_at.desc&limit=100')
      return c.json({ data: rows })
    }
    return c.json({ data: memoryWebhookLogs })
  } catch (error) { return errorResponse(c, error) }
})

app.route('/', createPlatformRoutes({
  localEnv,
  requireActor,
  requireAdmin,
  errorResponse,
  demoWorkspace,
  memoryLeads,
  memoryConversations,
  memoryAppointments,
  memoryBusinessDna,
  memoryBusinessDnaVersions,
  memoryKnowledgeDocs,
  memoryQualificationEvaluations,
  recordNotification: recordWorkspaceNotification,
}))

app.notFound((c) => {
  const requestId = getRequestId(c)
  return c.json({ error: { code: 'NOT_FOUND', message: 'The requested resource was not found.', requestId } }, 404)
})
app.onError((error, c) => {
  const requestId = getRequestId(c)
  logEvent('error', 'api_unhandled_error', { requestId, method: c.req.method, path: c.req.path, error })
  return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', requestId } }, 500)
})

async function autoQualifyLeadRecord(
  env: RuntimeEnv,
  workspaceId: string,
  leadInput: {
    leadId: string
    name: string
    email?: string
    phone?: string
    serviceInquiry?: string
    budgetText?: string
    budgetNumeric?: number
    location?: string
    timelineText?: string
    timelineDays?: number
    financingStatus?: string
    answers?: Record<string, unknown>
  },
  accessToken?: string,
  idempotencyKey?: string
) {
  const dnaResolution = await retrieveApprovedBusinessDna(env, accessToken ?? '', workspaceId)

  const provider = maybeCreateAIProvider(env)
  const evaluation = await evaluateLeadWithBusinessDna({
    dnaResolution,
    lead: leadInput,
    provider,
  })

  await persistQualificationEvaluation({
    env,
    accessToken,
    workspaceId,
    leadId: leadInput.leadId,
    evaluation,
    dnaApproved: dnaResolution.ok,
    idempotencyKey,
    memoryQualificationEvaluations,
    memoryLeads,
  })

  if (!configured(env)) {
    return evaluation
  }

  const writeFn = accessToken
    ? <T>(p: string, init?: RequestInit) => supabaseRequest<T>(env, accessToken, p, init)
    : <T>(p: string, init?: RequestInit) => supabaseServiceRequest<T>(env, p, init)

  if (dnaResolution.ok) {
    const nextStatus = evaluation.qualification_status === 'disqualified' ? 'unqualified' : evaluation.qualification_status === 'qualified' ? 'qualified' : undefined
    await writeFn(`/rest/v1/leads?id=eq.${encodeURIComponent(leadInput.leadId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        ...(nextStatus ? { status: nextStatus } : {}),
        communication_preferences: {
          service: leadInput.serviceInquiry ?? '',
          budget: leadInput.budgetText ?? '',
          location: leadInput.location ?? '',
          timeline: leadInput.timelineText ?? '',
          recovery_score: evaluation.score,
        },
      }),
    }).catch((err) => {
      logEvent('warn', 'lead_qualification_prefs_patch_failed', { workspaceId, leadId: leadInput.leadId, error: err })
    })
  }

  await ingestWorkflowEvent(
    env,
    {
      workspace_id: workspaceId,
      event_type: dnaResolution.ok ? 'lead.qualification.completed' : 'lead.qualification.failed',
      entity_type: 'lead',
      entity_id: leadInput.leadId,
      source: 'qualification_engine',
      idempotency_key: `qual:${leadInput.leadId}:${idempotencyKey ?? evaluation.evaluated_at}`,
      schema_version: '1.0',
      payload: {
        lead_id: leadInput.leadId,
        evaluation_id: idempotencyKey ?? evaluation.evaluated_at,
        qualification_status: evaluation.qualification_status,
        score: evaluation.score,
        dna_version: evaluation.dna_version,
      },
    },
    { memoryNotifications }
  ).catch((err) => {
    logEvent('warn', 'workflow_event_ingest_failed', {
      workspaceId,
      eventType: dnaResolution.ok ? 'lead.qualification.completed' : 'lead.qualification.failed',
      leadId: leadInput.leadId,
      error: err,
    })
  })

  return evaluation
}

function mapLead(row: Record<string, unknown>): Lead {
  const prefs = row.communication_preferences as Record<string, unknown> | undefined
  const stage = ((row.stage ?? row.current_stage) as CanonicalLeadStage) || (row.status === 'qualified' ? 'QUALIFIED' : row.status === 'booked' ? 'APPOINTMENT_BOOKED' : row.status === 'unqualified' ? 'DISQUALIFIED' : 'NEW')
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    name: String(row.name ?? ''),
    email: String(row.email_normalized ?? ''),
    company: String(row.company ?? ''),
    service: String(prefs?.service ?? row.service ?? ''),
    budget: typeof prefs?.budget === 'string' ? prefs.budget : undefined,
    location: typeof prefs?.location === 'string' ? prefs.location : undefined,
    timeline: typeof prefs?.timeline === 'string' ? prefs.timeline : undefined,
    financing_status: typeof prefs?.financing_status === 'string' ? prefs.financing_status : undefined,
    status: row.status as LeadStatus,
    source: String(row.source ?? 'unknown'),
    created_at: String(row.created_at),
    consent: prefs?.email_consent === true || prefs?.whatsapp_consent === true,
    stage,
    recovery_score: Number(prefs?.recovery_score ?? row.priority_score ?? 0),
    recovery_priority: (row.priority_tier as RecoveryPriorityTier) || 'Hot Recovery',
    leakage_status: (row.leakage_status as LeakageStatus) || 'Recovered',
    crm_sync_status: (row.crm_sync_status as 'synced' | 'pending' | 'failed') || 'synced',
    phone: typeof row.phone_normalized === 'string' ? row.phone_normalized : typeof row.phone === 'string' ? row.phone : undefined,
    whatsapp_number: typeof row.whatsapp_number === 'string' ? row.whatsapp_number : undefined,
    assigned_agent_id: typeof row.assigned_agent_id === 'string' ? row.assigned_agent_id : undefined,
    external_source_id: typeof row.external_source_id === 'string' ? row.external_source_id : null,
    preferred_channel: typeof row.preferred_channel === 'string' ? row.preferred_channel : 'web',
    currency: typeof row.currency === 'string' ? row.currency : 'INR',
    requirements: typeof row.requirements === 'string' ? row.requirements : null,
    qualification_status: typeof row.qualification_status === 'string' ? row.qualification_status : 'pending',
    booking_status: typeof row.booking_status === 'string' ? row.booking_status : 'none',
    closure_reason: typeof row.closure_reason === 'string' ? row.closure_reason : null,
    archived_at: typeof row.archived_at === 'string' ? row.archived_at : null,
    is_duplicate: Boolean(row.is_duplicate),
    duplicate_of_id: typeof row.duplicate_of_id === 'string' ? row.duplicate_of_id : null,
    opt_out: Boolean(row.opt_out),
    last_activity_at: typeof row.last_activity_at === 'string' ? row.last_activity_at : undefined,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  }
}
const dynamicDemoOwners: Record<string, { email: string; password: string; userId: string; workspaceId: string; token: string }> = {}

const DEMO_ACCOUNTS: Record<string, { userId: string; email: string; role: string; isPlatformAdmin: boolean; defaultWorkspaceId: string }> = {
  'buildicy-session-admin-token': {
    userId: '00000000-0000-4000-a000-000000000001',
    email: 'admin@buildicy.com',
    role: 'platform_admin',
    isPlatformAdmin: true,
    defaultWorkspaceId: demoWorkspace,
  },
  'buildicy-session-client-token': {
    userId: '00000000-0000-4000-a000-000000000002',
    email: 'client@prestigerealty.com',
    role: 'workspace_owner',
    isPlatformAdmin: false,
    defaultWorkspaceId: demoWorkspace,
  },
  'buildicy-session-apex-token': {
    userId: '00000000-0000-4000-a000-000000000003',
    email: 'owner@apexadvisory.com',
    role: 'workspace_owner',
    isPlatformAdmin: false,
    defaultWorkspaceId: '00000000-0000-4000-8000-000000000002',
  },
}

async function requireActor(
  c: import('hono').Context<{ Bindings: Env }>,
  permission?: string,
  moduleCode?: string
): Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }> {
  const env = localEnv(c.env)
  if (configured(env)) {
    try {
      const actor = await workspaceActor(c, permission, moduleCode)
      return { ...actor, isPlatformAdmin: false }
    } catch (err) {
      const requestedWs = c.req.query('workspace_id') || c.req.header('X-Workspace-Id')
      const candidate = err as { status?: number; code?: string }
      if (requestedWs && (candidate.code === 'WORKSPACE_MISSING' || candidate.code === 'WORKSPACE_REQUIRED')) {
        const admin = await platformAdminActor(c).catch(() => null)
        if (admin) {
          return { userId: admin.userId, workspaceId: requestedWs, role: 'platform_admin', accessToken: admin.accessToken, isPlatformAdmin: true }
        }
      }
      throw err
    }
  }

  const token = c.req.header('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) throw new SupabaseHttpError('Sign in to continue.', 401, 'AUTH_REQUIRED')
  const demoAccount = DEMO_ACCOUNTS[token]
  if (!demoAccount) throw new SupabaseHttpError('Invalid or expired session token.', 401, 'AUTH_REQUIRED')

  if (permission && !demoAccount.isPlatformAdmin) {
    const demoOwnerPermissions = new Set([
      'workspace.read', 'workspace.view', 'workspace.manage',
      'funnels.read', 'funnels.manage',
      'leads.read', 'leads.manage',
      'workflows.read', 'workflows.manage',
    ])
    if (!demoOwnerPermissions.has(permission)) {
      throw new SupabaseHttpError('Your workspace role does not allow this action.', 403, 'PERMISSION_DENIED')
    }
  }

  const requestedWs = c.req.query('workspace_id') || c.req.header('X-Workspace-Id')
  if (!demoAccount.isPlatformAdmin && requestedWs && requestedWs !== demoAccount.defaultWorkspaceId) {
    throw new SupabaseHttpError('Cross-tenant access denied.', 403, 'FORBIDDEN')
  }

  const workspaceId = demoAccount.isPlatformAdmin ? (requestedWs || demoAccount.defaultWorkspaceId) : demoAccount.defaultWorkspaceId
  const ws = memoryWorkspaces.find(w => w.id === workspaceId)
  if (ws?.status === 'suspended' && !demoAccount.isPlatformAdmin) {
    throw new SupabaseHttpError('This workspace is currently suspended.', 403, 'WORKSPACE_SUSPENDED')
  }
  if (moduleCode && ws && ws.modules[moduleCode as keyof typeof ws.modules] === false) {
    throw new SupabaseHttpError('This service module is not enabled for the workspace.', 403, 'MODULE_DISABLED')
  }

  return {
    userId: demoAccount.userId,
    workspaceId,
    role: demoAccount.role,
    accessToken: token,
    isPlatformAdmin: demoAccount.isPlatformAdmin,
  }
}

async function requireAdmin(c: import('hono').Context<{ Bindings: Env }>) {
  const env = localEnv(c.env)
  if (configured(env)) {
    return await platformAdminActor(c)
  }
  const token = c.req.header('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) throw new SupabaseHttpError('Sign in to continue.', 401, 'AUTH_REQUIRED')
  const demoAccount = DEMO_ACCOUNTS[token]
  if (!demoAccount) throw new SupabaseHttpError('Invalid or expired session token.', 401, 'AUTH_REQUIRED')
  if (!demoAccount.isPlatformAdmin) {
    throw new SupabaseHttpError('Buildicy platform administrator access is required.', 403, 'PLATFORM_ADMIN_REQUIRED')
  }
  return { userId: demoAccount.userId, accessToken: token }
}

async function platformAdminActor(c: import('hono').Context<{ Bindings: Env }>) {
  const env = localEnv(c.env)
  const token = c.req.header('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) throw new SupabaseHttpError('Sign in to continue.', 401, 'AUTH_REQUIRED')
  const user = await supabaseRequest<{ id: string }>(env, token, '/auth/v1/user').catch((err) => {
    const status = (err as { status?: number })?.status
    if (status === 401 || status === 403) {
      throw new SupabaseHttpError('Your session has expired. Please sign in again.', 401, 'AUTH_REQUIRED')
    }
    throw err
  })
  const admin = await supabaseRequest<Array<{ profile_id: string }>>(env, token, `/rest/v1/platform_admins?select=profile_id&profile_id=eq.${user.id}&limit=1`)
  if (!admin.length) throw new SupabaseHttpError('Buildicy platform administrator access is required.', 403, 'PLATFORM_ADMIN_REQUIRED')
  return { userId: user.id, accessToken: token }
}
async function fingerprintRequest(ip: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip))
  return Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, '0')).join('')
}
function errorResponse(c: Parameters<Parameters<typeof app.onError>[0]>[1], error: unknown) {
  const requestId = getRequestId(c)
  const candidate = error as { status?: number; code?: string; message?: string }
  if (candidate?.code === '23P01') {
    return c.json({ error: { code: 'APPOINTMENT_CONFLICT', message: candidate.message ?? 'Appointment slot conflict.', requestId } }, 409)
  }
  const status = candidate?.status && [400, 401, 403, 404, 409, 422, 429].includes(candidate.status) ? candidate.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 : 500
  const code = candidate?.code ?? (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED')
  const message = status === 500 ? 'Something went wrong. Check the API logs for details.' : candidate?.message ?? 'The request could not be completed.'
  if (status >= 500) {
    logEvent('error', 'api_error', { requestId, status, code, path: c.req.path, error })
  }
  return c.json({ error: { code, message, requestId } }, status)
}

export default app
