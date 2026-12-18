import { Suspense, lazy, useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Command, Plus, Check, X, Building2, Rocket, Inbox, Brain,
  TrendingUp, Activity, Layers, Calendar, Plug,
  CreditCard, Shield, Server, MessageSquare, Users, RefreshCw, ExternalLink, Bell
} from 'lucide-react'
import { RevenueTrendChart, RetentionSegmentedBars } from '../components/Charts'
import { PanelSkeleton } from '../components/SkeletonLoader'
import { api } from '../App'

const BusinessDnaPanel = lazy(() => import('../components/BusinessDnaPanel').then(m => ({ default: m.BusinessDnaPanel })))
const IntegrationHub = lazy(() => import('./IntegrationHub').then(m => ({ default: m.IntegrationHub })))
const ClientWorkflowJourney = lazy(() => import('../client/ClientWorkflowJourney').then(m => ({ default: m.ClientWorkflowJourney })))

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

type ClientHealthItem = {
  workspace_id: string
  client_name: string
  health_score: number
  churn_risk: string
  open_tickets: number
  failed_automations: number
  monthly_recovered: string
  active_leads: number
  last_active: string
}

type FunnelMetricItem = {
  id: string
  name: string
  slug: string
  status: string
  views: number
  submissions: number
  qualified: number
  conversionRate: number
}

type AgentItem = {
  id: string
  name: string
  role: string
  active_leads: number
}

type BillingUsageData = {
  package_name?: string
  tagline?: string
  limits?: {
    leads_per_month?: number
    ai_calls_per_month?: number
    funnels_max?: number
    team_seats?: number
  }
  usage?: {
    funnels_active?: number
    leads_this_month?: number
    ai_calls_this_month?: number
    whatsapp_messages_this_month?: number
    team_seats_used?: number
  }
}

type SimulationTrace = {
  classification: string
  nextNode: string
  trace: Array<{ node: string; status: string; detail: string }>
}

type AdminOverview = {
  workspaces: number
  active_workspaces: number
  leads: number
  pending_actions: number
  failed_actions: number
  ai_calls_24h: number
}

type ChangeRequest = {
  id: string
  workspace_id: string
  category: string
  title: string
  description: string
  priority: string
  status: 'pending' | 'in_progress' | 'completed' | 'declined'
  admin_notes?: string
  created_at: string
}

type GrowthConfig = {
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

type AdminTab =
  | 'overview'
  | 'workspaces'
  | 'business_dna'
  | 'funnels'
  | 'campaigns'
  | 'ai_agents'
  | 'automations'
  | 'ai_config'
  | 'leads_convos'
  | 'appointments_recovery'
  | 'integrations'
  | 'change_requests'
  | 'admin_notifications'
  | 'billing_team'
  | 'system_health'

export function BackOffice({
  onSignOut,
  onViewWebsite,
}: {
  onSignOut: () => void
  onViewWebsite?: () => void
}) {
  const qc = useQueryClient()
  const [activeTab, setActiveTab] = useState<AdminTab>('overview')
  const [selectedWsId, setSelectedWsId] = useState('')
  const [showCreateWs, setShowCreateWs] = useState(false)
  const [wsName, setWsName] = useState('')
  const [wsSlug, setWsSlug] = useState('')
  const [wsIsDemo, setWsIsDemo] = useState(false)
  const [wsPackage, setWsPackage] = useState<'starter' | 'growth' | 'scale'>('growth')
  const [createOwnerWs, setCreateOwnerWs] = useState<WorkspaceItem | null>(null)
  const [ownerName, setOwnerName] = useState('')
  const [ownerEmail, setOwnerEmail] = useState('')
  const [ownerPassword, setOwnerPassword] = useState('')
  const [deleteWs, setDeleteWs] = useState<WorkspaceItem | null>(null)
  const [editWs, setEditWs] = useState<WorkspaceItem | null>(null)
  const [editWsName, setEditWsName] = useState('')
  const [editWsSlug, setEditWsSlug] = useState('')
  const [editWsIsDemo, setEditWsIsDemo] = useState(false)
  const [setupFunnelWs, setSetupFunnelWs] = useState<WorkspaceItem | null>(null)
  const [funnelName, setFunnelName] = useState('Miami Luxury Waterfront Villa Funnel')
  const [funnelSlug, setFunnelSlug] = useState('luxury-villa-inquiry')
  const [funnelHeadline, setFunnelHeadline] = useState('Exclusive Waterfront & Off-Market Luxury Properties')
  const [funnelDesc, setFunnelDesc] = useState('Tell us your acquisition criteria. Our AI Growth Concierge will qualify your fit and book a private VIP tour.')
  const [notice, setNotice] = useState('')
  const [inviteWs, setInviteWs] = useState<WorkspaceItem | null>(null)
  const [inviteName, setInviteName] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const [simResult, setSimResult] = useState<SimulationTrace | null>(null)
  const [crNotes, setCrNotes] = useState<Record<string, string>>({})
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null)
  const [overrideReason, setOverrideReason] = useState('Verified by agency operator')
  const [rescheduleAptId, setRescheduleAptId] = useState<string | null>(null)
  const [rescheduleTime, setRescheduleTime] = useState('')

  const overview = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => api<AdminOverview>('/admin/overview'),
  })

  const workspaces = useQuery({
    queryKey: ['admin-workspaces'],
    queryFn: () => api<WorkspaceItem[]>('/admin/workspaces'),
  })

  const funnels = useQuery({
    queryKey: ['admin-funnels', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<Array<{ id: string; name: string; slug: string; status: string; headline: string }>>('/funnels', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const funnelAnalytics = useQuery({
    queryKey: ['admin-funnel-analytics', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<FunnelMetricItem[]>('/analytics/funnels', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const leads = useQuery({
    queryKey: ['admin-leads', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<Array<{ id: string; name: string; company: string; status: string; stage?: string; recovery_score?: number; source: string; budget?: string; assigned_agent_name?: string }>>('/leads', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const agents = useQuery({
    queryKey: ['admin-agents', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<AgentItem[]>('/agents', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const appointments = useQuery({
    queryKey: ['admin-appointments', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<Array<{ id: string; lead_id: string; lead_name?: string; agent_id: string; agent_name?: string; property_id?: string; start_time?: string; scheduled_at?: string; status: string; location?: string }>>('/appointments', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const clientHealth = useQuery({
    queryKey: ['admin-client-health'],
    queryFn: () => api<ClientHealthItem[]>('/agency/client-health'),
  })

  const onboardingStatus = useQuery({
    queryKey: ['admin-onboarding-status', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<{ completion_pct: number; steps: Array<{ id: string; name: string; completed: boolean; required: boolean }> }>('/onboarding/status', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const changeRequests = useQuery({
    queryKey: ['admin-change-requests'],
    queryFn: () => api<ChangeRequest[]>('/admin/change-requests'),
  })

  const adminNotifications = useQuery({
    queryKey: ['admin-notifications'],
    queryFn: () => api<Array<{ id: string; workspace_id: string; type: string; title: string; body: string; read: boolean; created_at: string }>>('/admin/notifications'),
  })
  const unreadAdminNotifs = (adminNotifications.data ?? []).filter(n => !n.read).length

  const growthConfigQuery = useQuery({
    queryKey: ['ai-growth-config', selectedWsId],
    queryFn: () => api<GrowthConfig>(`/ai/growth-config?workspace_id=${selectedWsId}`),
  })

  const [aiDraft, setAiDraft] = useState<GrowthConfig | null>(null)
  useEffect(() => {
    if (growthConfigQuery.data) setAiDraft(growthConfigQuery.data)
  }, [growthConfigQuery.data])

  useEffect(() => {
    if (!selectedWsId && workspaces.data && workspaces.data.length > 0) {
      const prod = workspaces.data.find(w => !w.is_demo) ?? workspaces.data[0]
      setSelectedWsId(prod.id)
    }
  }, [workspaces.data, selectedWsId])

  const [jobStateFilter, setJobStateFilter] = useState('')
  const adminScheduledJobs = useQuery({
    queryKey: ['admin-scheduled-jobs', jobStateFilter],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50' })
      if (jobStateFilter) params.set('state', jobStateFilter)
      return api<Array<{
        id: string
        workspace_id: string
        action_type: string
        entity_type?: string | null
        entity_id?: string | null
        run_at: string
        state: string
        attempts: number
        max_attempts: number
        last_error?: string | null
        next_retry_at?: string | null
      }>>(`/admin/scheduled-jobs?${params.toString()}`)
    },
  })

  const [wfStateFilter, setWfStateFilter] = useState('')
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null)
  const adminWorkflowExecutions = useQuery({
    queryKey: ['admin-workflow-executions', wfStateFilter],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50' })
      if (wfStateFilter) params.set('state', wfStateFilter)
      return api<Array<{
        id: string
        workspace_id: string
        event_type?: string | null
        definition_version?: number | null
        entity_type?: string | null
        entity_id?: string | null
        state: string
        attempt: number
        max_attempts: number
        last_error?: string | null
        created_at: string
      }>>(`/admin/workflows/executions?${params.toString()}`)
    },
  })
  const adminWorkflowDetail = useQuery({
    queryKey: ['admin-workflow-detail', selectedWorkflowId],
    enabled: Boolean(selectedWorkflowId),
    queryFn: () => api<{
      execution: Record<string, unknown>
      steps: Array<{
        id: string
        step_index: number
        step_key: string
        step_name: string
        step_type: string
        status: string
        attempt: number
        error_message?: string | null
      }>
    }>(`/admin/workflows/executions/${selectedWorkflowId}`),
  })

  const [adminAptStatusFilter, setAdminAptStatusFilter] = useState('')
  const [selectedAdminAptId, setSelectedAdminAptId] = useState<string | null>(null)
  const [overrideStatus, setOverrideStatus] = useState<'pending' | 'confirmed' | 'rescheduled' | 'cancelled' | 'completed' | 'no_show'>('confirmed')
  const [aptOverrideReason, setAptOverrideReason] = useState('')

  const adminAppointmentsQuery = useQuery({
    queryKey: ['admin-appointments', selectedWsId, adminAptStatusFilter],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50' })
      if (selectedWsId) params.set('workspace_id', selectedWsId)
      if (adminAptStatusFilter) params.set('status', adminAptStatusFilter)
      return api<Array<{ id: string; workspace_id: string; lead_id: string; title?: string; booking_reference?: string; start_time?: string; scheduled_at?: string; timezone?: string; status: string; location?: string }>>(`/admin/appointments?${params.toString()}`)
    },
  })

  const adminAptHistoryQuery = useQuery({
    queryKey: ['admin-appointment-history', selectedAdminAptId],
    enabled: Boolean(selectedAdminAptId),
    queryFn: () =>
      api<Array<{ id: string; event_type: string; previous_status?: string | null; new_status?: string | null; actor_type: string; reason?: string | null; created_at: string }>>(`/admin/appointments/${selectedAdminAptId}/history`),
  })

  const adminBookingConfigQuery = useQuery({
    queryKey: ['admin-booking-config', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () =>
      api<{ timezone?: string; booking_url?: string; booking_settings?: { appointment_duration_minutes?: number; buffer_minutes?: number; require_confirmation?: boolean } } | null>(`/admin/workspaces/${selectedWsId}/booking-config`),
  })
  const adminBCalendarQuery = useQuery({
    queryKey: ['admin-b-calendar-entitlement', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () =>
      api<{
        entitlement: {
          workspace_id: string
          enabled: boolean
          plan_tier: 'none' | 'pro' | 'enterprise'
          ai_enabled: boolean
          features: Record<string, boolean>
          activated_at: string | null
          revoked_at: string | null
        }
        recent_usage_count: number
      }>(`/admin/b-calendar/entitlements/${selectedWsId}`),
  })
  const saveBCalendarEntitlement = async (patch: {
    enabled: boolean
    plan_tier: 'none' | 'pro' | 'enterprise'
    ai_enabled: boolean
    features: Record<string, boolean>
  }) => {
    try {
      await api(`/admin/b-calendar/entitlements/${selectedWsId}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
      qc.invalidateQueries({ queryKey: ['admin-b-calendar-entitlement', selectedWsId] })
      setNotice('Buildicy Calendar (B Calendar) entitlement updated.')
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to update B Calendar entitlement.')
    }
  }

  const billingUsage = useQuery({
    queryKey: ['admin-billing-usage', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<BillingUsageData>(`/billing/usage?workspace_id=${selectedWsId}`, { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const teamMembers = useQuery({
    queryKey: ['admin-team-members', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<Array<{ id: string; name: string; email: string; role: string }>>('/team', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const webhookLogs = useQuery({
    queryKey: ['admin-webhook-logs'],
    queryFn: () => api<Array<{ id: string; integration: string; event: string; status: string; http_status: number; latency_ms: number; created_at: string }>>('/agency/webhook-logs'),
  })

  const failedJobs = useQuery({
    queryKey: ['admin-failed-jobs'],
    queryFn: () => api<Array<{ id: string; job_type?: string; action_type?: string; lead_name: string; error_message: string; status: string; retry_count: number }>>('/agency/failed-jobs'),
  })

  const agentRegistry = useQuery({
    queryKey: ['admin-agent-registry', selectedWsId],
    queryFn: () => api<Array<{ name: string; displayName: string; version: string; promptVersion: string; responsibility: string; allowedTools: string[]; requiresApprovedDna: boolean }>>('/ai-agents/registry', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const agentExecutions = useQuery({
    queryKey: ['admin-agent-executions', selectedWsId],
    queryFn: () => api<Array<{ id: string; agentName?: string; agent_name?: string; model: string; promptVersion?: string; prompt_version?: string; confidence?: number; latencyMs?: number; latency_ms?: number; validationStatus?: string; validation_status?: string; executionMode?: string; createdAt?: string; created_at?: string }>>('/ai-agents/executions', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const automationRegistry = useQuery({
    queryKey: ['admin-automation-registry', selectedWsId],
    queryFn: () => api<Array<{ trigger: string; name: string; description: string; agentsInvolved: string[]; stopConditions: string[] }>>('/automations/registry', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const campaignsQuery = useQuery({
    queryKey: ['admin-campaigns', selectedWsId],
    queryFn: () => api<Array<{ id: string; name: string; objective: string; direction: 'inbound' | 'outbound'; channel: string; client_approved: boolean; status: string; created_at: string }>>('/campaigns', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const workflowExecutionsQuery = useQuery({
    queryKey: ['admin-workflow-executions', selectedWsId],
    queryFn: () => api<Array<{ id: string; lead_id: string; sequence_id: string; state: string; attempt: number; error_code?: string; created_at: string }>>('/workflow-executions', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const [selectedAgentTrace, setSelectedAgentTrace] = useState<Record<string, unknown> | null>(null)

  const waStatus = useQuery({
    queryKey: ['wa-status', selectedWsId],
    enabled: Boolean(selectedWsId),
    queryFn: () => api<{ configured: boolean; status: string; provider: string }>('/integrations/whatsapp/status', { headers: { 'X-Workspace-Id': selectedWsId } }),
  })

  const createWsMutation = useMutation({
    mutationFn: () =>
      api('/admin/workspaces', {
        method: 'POST',
        body: JSON.stringify({
          name: wsName,
          slug: wsSlug || wsName.toLowerCase().replace(/[^a-z0-9]/g, '-'),
          is_demo: wsIsDemo,
          package_code: wsPackage,
        }),
      }),
    onSuccess: (created: any) => {
      qc.invalidateQueries({ queryKey: ['admin-workspaces'] })
      qc.invalidateQueries({ queryKey: ['admin-overview'] })
      setShowCreateWs(false)
      setWsName('')
      setWsSlug('')
      if (created?.id) setSelectedWsId(created.id)
      setNotice(`${wsIsDemo ? 'Demo' : 'Production'} client workspace created and selected.`)
    },
    onError: (err: Error) => setNotice(err.message || 'Failed to create workspace.'),
  })

  const setupFunnelMutation = useMutation({
    mutationFn: (wsId: string) =>
      api(`/admin/workspaces/${wsId}/funnels`, {
        method: 'POST',
        body: JSON.stringify({
          name: funnelName,
          slug: funnelSlug,
          headline: funnelHeadline,
          description: funnelDesc,
          publishImmediately: true,
          fields: [
            { key: 'name', label: 'Full Legal Name', type: 'text', required: true, position: 0 },
            { key: 'email', label: 'Direct Email', type: 'email', required: true, position: 1 },
            { key: 'phone', label: 'WhatsApp / Mobile Number', type: 'phone', required: true, position: 2 },
            { key: 'budget', label: 'Verified Purchasing / Investment Budget', type: 'text', required: true, position: 3 },
            { key: 'service', label: 'Requirements, Location & Timeline', type: 'textarea', required: true, position: 4 },
            { key: 'consent', label: 'I consent to WhatsApp & phone qualification follow-ups.', type: 'checkbox', required: true, position: 5 },
          ],
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-funnels', selectedWsId] })
      setSetupFunnelWs(null)
      setNotice(`DFY Funnel published live at /public/${funnelSlug}`)
    },
    onError: (err: Error) => setNotice(err.message || 'Failed to publish funnel.'),
  })

  const handlePackageChange = async (wsId: string, code: string) => {
    try {
      await api(`/admin/workspaces/${wsId}/package`, {
        method: 'PATCH',
        body: JSON.stringify({ code }),
      })
      qc.invalidateQueries({ queryKey: ['admin-workspaces'] })
      qc.invalidateQueries({ queryKey: ['admin-billing-usage'] })
      qc.invalidateQueries({ queryKey: ['workspace-entitlements'] })
      setNotice(`Assigned ${code.toUpperCase()} package entitlements to workspace.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update package.')
    }
  }

  const updateCrStatus = async (id: string, status: ChangeRequest['status']) => {
    try {
      await api(`/admin/change-requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, admin_notes: crNotes[id] || undefined }),
      })
      qc.invalidateQueries({ queryKey: ['admin-change-requests'] })
      setNotice(`Change request marked as ${status.replace('_', ' ')}.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update change request.')
    }
  }

  const handleModuleToggle = async (wsId: string, moduleCode: keyof WorkspaceItem['modules'], enabled: boolean) => {
    try {
      await api(`/admin/workspaces/${wsId}/modules/${moduleCode}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      })
      qc.invalidateQueries({ queryKey: ['admin-workspaces'] })
      qc.invalidateQueries({ queryKey: ['workspace-entitlements'] })
      setNotice(`Module ${moduleCode} ${enabled ? 'enabled' : 'disabled'} for workspace.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to toggle module.')
    }
  }

  const handleStatusToggle = async (ws: WorkspaceItem) => {
    const nextStatus = ws.status === 'active' ? 'suspended' : 'active'
    try {
      await api(`/admin/workspaces/${ws.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      })
      qc.invalidateQueries({ queryKey: ['admin-workspaces'] })
      qc.invalidateQueries({ queryKey: ['admin-client-health'] })
      setNotice(`Workspace ${ws.name} ${nextStatus}.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update workspace status.')
    }
  }

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inviteWs) return
    try {
      await api(`/admin/workspaces/${inviteWs.id}/invite`, {
        method: 'POST',
        body: JSON.stringify({ name: inviteName, email: inviteEmail }),
      })
      setInviteWs(null)
      setInviteName('')
      setInviteEmail('')
      setNotice(`Invitation sent to ${inviteEmail}.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to send invitation.')
    }
  }

  const handleFunnelToggle = async (funnelId: string, shouldPublish: boolean) => {
    try {
      await api(`/funnels/${funnelId}/${shouldPublish ? 'publish' : 'deactivate'}`, {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
      })
      qc.invalidateQueries({ queryKey: ['admin-funnels', selectedWsId] })
      qc.invalidateQueries({ queryKey: ['admin-funnel-analytics', selectedWsId] })
      setNotice(`Funnel ${shouldPublish ? 'published live' : 'deactivated'}.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update funnel status.')
    }
  }

  const runAiSimulation = async () => {
    try {
      const res = await api<SimulationTrace>('/ai/growth-engine/simulate', {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
        body: JSON.stringify({ channel: 'whatsapp' }),
      })
      setSimResult(res)
      setNotice(`AI Engine simulation complete: ${res.classification} -> ${res.nextNode}`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'AI simulation failed.')
    }
  }

  const handleQualifyLead = async (leadId: string) => {
    try {
      const res = await api<{ classification: string; score: number }>(`/leads/${leadId}/qualify`, {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
      })
      qc.invalidateQueries({ queryKey: ['admin-leads', selectedWsId] })
      setNotice(`Lead qualified: ${res.classification} (${res.score}/100).`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to qualify lead.')
    }
  }

  const handleOverrideLead = async (leadId: string, status: 'qualified' | 'disqualified' | 'nurture') => {
    try {
      await api(`/leads/${leadId}/override`, {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
        body: JSON.stringify({ status, reason: overrideReason || 'Admin review override', operator: 'Buildicy Admin' }),
      })
      qc.invalidateQueries({ queryKey: ['admin-leads', selectedWsId] })
      setSelectedLeadId(null)
      setNotice(`Lead manually overridden to ${status}.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to override lead.')
    }
  }

  const handleAssignAgent = async (leadId: string, agentId: string) => {
    if (!agentId) return
    try {
      await api(`/leads/${leadId}/assign`, {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
        body: JSON.stringify({ agent_id: agentId }),
      })
      qc.invalidateQueries({ queryKey: ['admin-leads', selectedWsId] })
      setNotice('Lead assigned to sales representative.')
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to assign lead.')
    }
  }

  const handleAppointmentAction = async (aptId: string, action: 'visited' | 'no-show') => {
    try {
      await api(`/appointments/${aptId}/${action}`, {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
      })
      qc.invalidateQueries({ queryKey: ['admin-appointments', selectedWsId] })
      qc.invalidateQueries({ queryKey: ['admin-leads', selectedWsId] })
      setNotice(`Appointment marked as ${action}.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update appointment.')
    }
  }

  const handleRescheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!rescheduleAptId || !rescheduleTime) return
    try {
      await api(`/appointments/${rescheduleAptId}/reschedule`, {
        method: 'POST',
        headers: { 'X-Workspace-Id': selectedWsId },
        body: JSON.stringify({ scheduled_at: new Date(rescheduleTime).toISOString(), reason: 'Rescheduled by Buildicy Admin' }),
      })
      qc.invalidateQueries({ queryKey: ['admin-appointments', selectedWsId] })
      setRescheduleAptId(null)
      setRescheduleTime('')
      setNotice('Appointment rescheduled.')
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to reschedule appointment.')
    }
  }

  const saveAiConfig = async () => {
    if (!aiDraft) return
    try {
      await api(`/ai/growth-config?workspace_id=${selectedWsId}`, {
        method: 'PUT',
        body: JSON.stringify(aiDraft),
      })
      qc.invalidateQueries({ queryKey: ['ai-growth-config', selectedWsId] })
      setNotice(`AI Growth Engine updated (Model: ${aiDraft.model}, Mode: ${aiDraft.orchestration_mode}).`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to save AI configuration.')
    }
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: typeof Command; badge?: string | number }> = [
    { id: 'overview', label: 'Admin Overview', icon: TrendingUp },
    { id: 'workspaces', label: 'Workspaces & Packages', icon: Building2, badge: workspaces.data?.length ?? 0 },
    { id: 'business_dna', label: 'Business DNA Approval', icon: Rocket },
    { id: 'funnels', label: 'DFY Funnel Publisher', icon: Layers, badge: funnels.data?.length ?? 0 },
    { id: 'campaigns', label: 'Campaigns', icon: Activity, badge: campaignsQuery.data?.length ?? 0 },
    { id: 'ai_agents', label: 'AI Agents Center', icon: Brain, badge: agentRegistry.data?.length ?? 8 },
    { id: 'automations', label: 'Automation Center', icon: RefreshCw, badge: automationRegistry.data?.length ?? 14 },
    { id: 'ai_config', label: 'AI Model & Rules', icon: Command },
    { id: 'leads_convos', label: 'Leads & Handover', icon: MessageSquare, badge: leads.data?.length ?? 0 },
    { id: 'appointments_recovery', label: 'B Calendar', icon: Calendar, badge: appointments.data?.length ?? 0 },
    { id: 'integrations', label: 'Integrations Status', icon: Plug },
    { id: 'change_requests', label: 'Client Change Queue', icon: Inbox, badge: changeRequests.data?.filter(c => c.status === 'pending').length ?? 0 },
    { id: 'admin_notifications', label: 'Notifications', icon: Bell, badge: unreadAdminNotifs || undefined },
    { id: 'billing_team', label: 'Usage, Billing & Roles', icon: CreditCard },
    { id: 'system_health', label: 'System & Webhook Logs', icon: Server },
  ]

  return (
    <div className="swift-shell">
      {/* Left Sidebar (Swift Purple/White Theme) */}
      <aside className="swift-sidebar">
        <div className="swift-brand">
          <span className="brand-mark"><Command size={17} strokeWidth={2.5} /></span>
          <div>
            <strong>buildicy</strong>
            <small>Agency Back Office</small>
          </div>
        </div>

        <div className="swift-ws-select">
          <label>ACTIVE CLIENT TENANT</label>
          <select value={selectedWsId} onChange={e => setSelectedWsId(e.target.value)}>
            {(workspaces.data ?? []).map(w => (
              <option key={w.id} value={w.id}>{w.name} ({w.package_name})</option>
            ))}
          </select>
        </div>

        <nav className="swift-nav">
          {navItems.map(item => {
            const Icon = item.icon
            return (
              <button
                key={item.id}
                type="button"
                className={`swift-nav-btn ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
                {item.badge !== undefined && <span className="swift-badge">{item.badge}</span>}
              </button>
            )
          })}
        </nav>

        <div className="swift-sidebar-footer">
          <div className="swift-user-pill">
            <span className="swift-avatar purple">SA</span>
            <div>
              <strong>Buildicy Admin</strong>
              <small>admin@buildicy.com</small>
            </div>
          </div>
          {onViewWebsite && (
            <button type="button" className="secondary-button full" onClick={onViewWebsite} style={{ fontSize: '12px' }}>
              Public Website
            </button>
          )}
          <button type="button" className="link-btn" onClick={onSignOut} style={{ fontSize: '12px', color: '#64748b' }}>
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="swift-main">
        <header className="swift-topbar">
          <div>
            <h1 className="swift-page-title">Agency Operations & DFY Control</h1>
            <p className="swift-page-sub">Configure client Business DNA, publish funnels, manage packages, and monitor AI Growth Systems.</p>
          </div>
          <div className="swift-topbar-actions">
            <button type="button" className="icon-bell-btn" onClick={() => setActiveTab('admin_notifications')} title="Admin Notifications">
              <Bell size={16} />
              {unreadAdminNotifs > 0 && <span className="notif-dot">{unreadAdminNotifs}</span>}
            </button>
            <span className="status-pill pill-purple">SuperAdmin Mode</span>
            <button type="button" className="site-btn-primary" onClick={() => setShowCreateWs(true)}>
              <Plus size={15} /> New Client Workspace
            </button>
          </div>
        </header>

        {notice && (
          <div className="dna-notice" style={{ marginBottom: '16px', justifyContent: 'space-between', display: 'flex' }}>
            <span><Check size={15} /> {notice}</span>
            <button type="button" onClick={() => setNotice('')} style={{ background: 'none', border: 0, cursor: 'pointer' }}><X size={14} /></button>
          </div>
        )}

        {/* 1. OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="swift-stack">
            <div className="swift-kpi-grid">
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Client Workspaces</span><Building2 size={16} /></div>
                <strong>{overview.data?.workspaces ?? 3}</strong>
                <span className="kpi-pill green">Multi-tenant RLS isolated</span>
              </div>
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Total Active Leads</span><Users size={16} /></div>
                <strong>{overview.data?.leads ?? 5}</strong>
                <span className="kpi-pill purple">Cross-workspace intake</span>
              </div>
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Pending Change Tickets</span><Inbox size={16} /></div>
                <strong>{overview.data?.pending_actions ?? 2}</strong>
                <span className="kpi-pill amber">DFY Agency Queue</span>
              </div>
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>AI Executions / Jobs</span><Activity size={16} /></div>
                <strong>{(agentExecutions.data ?? []).length} / {(workflowExecutionsQuery.data ?? []).length}</strong>
                <span className="kpi-pill green">{funnels.data?.filter(f => f.status === 'published').length ?? 0} funnels · {campaignsQuery.data?.filter(c => c.status === 'active').length ?? 0} campaigns</span>
              </div>
            </div>

            <div className="swift-2col">
              <RevenueTrendChart
                title="Cross-Workspace Pipeline Recovered"
                total={(() => {
                  const total = (leads.data ?? []).reduce((sum, l) => sum + (Number(String(l.budget ?? '').replace(/[^0-9.]/g, '')) || 0), 0)
                  if (total === 0) return `${(leads.data ?? []).length} leads`
                  return total >= 1_000_000 ? `$${(total / 1_000_000).toFixed(1)}M` : `$${(total / 1000).toFixed(0)}K`
                })()}
                growth={`${(leads.data ?? []).length} active leads across ${(workspaces.data ?? []).filter(w => w.status === 'active').length} workspaces`}
              />
              <RetentionSegmentedBars
                title="Agency Show-Up & Recovery Performance"
                headline={(() => {
                  const apts = appointments.data ?? []
                  if (apts.length === 0) return '—'
                  const attended = apts.filter(a => a.status === 'COMPLETED' || a.status === 'CONFIRMED').length
                  return `${Math.round((attended / apts.length) * 100)}%`
                })()}
                delta={`${(appointments.data ?? []).length} total bookings · ${(appointments.data ?? []).filter(a => a.status === 'NO_SHOW').length} no-shows`}
              />
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <div className="panel-head-row" style={{ marginBottom: '12px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '16px' }}>Client Health & Onboarding Monitor</h2>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                    Selected Tenant Onboarding: <strong>{onboardingStatus.data?.completion_pct ?? 0}% complete</strong>
                  </p>
                </div>
              </div>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Client</th><th>Health Score</th><th>Churn Risk</th><th>Active Leads</th><th>Open Tickets</th><th>Failed Jobs</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {(clientHealth.data ?? []).map(ch => (
                      <tr key={ch.workspace_id}>
                        <td><strong>{ch.client_name}</strong></td>
                        <td><strong>{ch.health_score}/100</strong></td>
                        <td><span className={`status-pill ${ch.churn_risk === 'Low' ? 'pill-green' : ch.churn_risk === 'Medium' ? 'pill-amber' : 'pill-rose'}`}>{ch.churn_risk}</span></td>
                        <td>{ch.active_leads}</td>
                        <td>{ch.open_tickets}</td>
                        <td>{ch.failed_automations}</td>
                        <td><span className={`status-pill ${ch.last_active === 'Active' ? 'pill-green' : 'pill-rose'}`}>{ch.last_active}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="panel" style={{ padding: '20px', gridColumn: '1 / -1' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Scheduled Jobs &amp; Reminder Queue</h2>
                <select
                  aria-label="Filter scheduled jobs by state"
                  value={jobStateFilter}
                  onChange={e => setJobStateFilter(e.target.value)}
                  style={{ fontSize: '12px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value="">All States</option>
                  <option value="pending">Pending</option>
                  <option value="running">Processing</option>
                  <option value="succeeded">Completed</option>
                  <option value="retry">Retry Scheduled</option>
                  <option value="failed">Failed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              {adminScheduledJobs.isLoading && <p style={{ fontSize: '13px', color: '#64748b' }}>Loading scheduled jobs…</p>}
              {adminScheduledJobs.isError && <p style={{ fontSize: '13px', color: '#dc2626' }}>Unable to load scheduled jobs.</p>}
              {!adminScheduledJobs.isLoading && !adminScheduledJobs.isError && (adminScheduledJobs.data ?? []).length === 0 && (
                <p style={{ fontSize: '13px', color: '#64748b' }}>No scheduled jobs in this state.</p>
              )}
              {(adminScheduledJobs.data ?? []).length > 0 && (
                <div className="table-wrap">
                  <table className="swift-table">
                    <thead>
                      <tr><th>Action</th><th>Run At</th><th>State</th><th>Attempts</th><th>Last Error</th><th>Control</th></tr>
                    </thead>
                    <tbody>
                      {(adminScheduledJobs.data ?? []).map(job => (
                        <tr key={job.id}>
                          <td><code>{job.action_type}</code></td>
                          <td>{new Date(job.run_at).toLocaleString()}</td>
                          <td><span className={`status-pill ${job.state === 'failed' || job.state === 'cancelled' ? 'pill-rose' : job.state === 'succeeded' ? 'pill-green' : 'pill-purple'}`}>{job.state}</span></td>
                          <td>{job.attempts}/{job.max_attempts}</td>
                          <td style={{ fontSize: '12px', color: '#64748b', maxWidth: '260px' }}>{job.last_error || '—'}</td>
                          <td>
                            {(job.state === 'failed' || job.state === 'cancelled' || job.state === 'retry') && (
                              <button
                                type="button"
                                className="secondary-button"
                                style={{ fontSize: '11px', padding: '4px 8px' }}
                                onClick={async () => {
                                  try {
                                    await api(`/admin/scheduled-jobs/${job.id}/retry`, { method: 'POST' })
                                    qc.invalidateQueries({ queryKey: ['admin-scheduled-jobs'] })
                                    setNotice('Scheduled job queued for retry.')
                                  } catch {
                                    setNotice('Unable to retry scheduled job.')
                                  }
                                }}
                              >
                                Retry
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel" style={{ padding: '20px', gridColumn: '1 / -1' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Workflow Executions &amp; Routing Monitor</h2>
                <select
                  aria-label="Filter workflow executions by state"
                  value={wfStateFilter}
                  onChange={e => setWfStateFilter(e.target.value)}
                  style={{ fontSize: '12px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value="">All States</option>
                  <option value="queued">Queued</option>
                  <option value="running">Running</option>
                  <option value="completed">Completed</option>
                  <option value="retrying">Retrying</option>
                  <option value="waiting_for_approval">Waiting Approval</option>
                  <option value="failed">Failed</option>
                  <option value="timed_out">Timed Out</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              {adminWorkflowExecutions.isLoading && <p style={{ fontSize: '13px', color: '#64748b' }}>Loading workflow executions…</p>}
              {adminWorkflowExecutions.isError && <p style={{ fontSize: '13px', color: '#dc2626' }}>Unable to load workflow executions.</p>}
              {!adminWorkflowExecutions.isLoading && !adminWorkflowExecutions.isError && (adminWorkflowExecutions.data ?? []).length === 0 && (
                <p style={{ fontSize: '13px', color: '#64748b' }}>No workflow executions in this state.</p>
              )}
              {(adminWorkflowExecutions.data ?? []).length > 0 && (
                <div className="table-wrap">
                  <table className="swift-table">
                    <thead>
                      <tr><th>Event</th><th>Entity</th><th>Version</th><th>State</th><th>Attempts</th><th>Last Error</th><th>Control</th></tr>
                    </thead>
                    <tbody>
                      {(adminWorkflowExecutions.data ?? []).map(wf => (
                        <tr key={wf.id}>
                          <td><code>{wf.event_type || 'followup_sequence'}</code></td>
                          <td style={{ fontSize: '12px' }}>{wf.entity_type ? `${wf.entity_type}:${wf.entity_id ?? ''}` : wf.id.slice(0, 8)}</td>
                          <td>v{wf.definition_version ?? 1}</td>
                          <td><span className={`status-pill ${wf.state === 'failed' || wf.state === 'timed_out' || wf.state === 'cancelled' ? 'pill-rose' : wf.state === 'completed' || wf.state === 'succeeded' ? 'pill-green' : 'pill-purple'}`}>{wf.state}</span></td>
                          <td>{wf.attempt}/{wf.max_attempts}</td>
                          <td style={{ fontSize: '12px', color: '#64748b', maxWidth: '240px' }}>{wf.last_error || '—'}</td>
                          <td style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="secondary-button"
                              style={{ fontSize: '11px', padding: '4px 8px' }}
                              onClick={() => setSelectedWorkflowId(selectedWorkflowId === wf.id ? null : wf.id)}
                            >
                              {selectedWorkflowId === wf.id ? 'Hide Steps' : 'Inspect'}
                            </button>
                            {(wf.state === 'failed' || wf.state === 'timed_out' || wf.state === 'partially_completed') && (
                              <button
                                type="button"
                                className="secondary-button"
                                style={{ fontSize: '11px', padding: '4px 8px' }}
                                onClick={async () => {
                                  try {
                                    await api(`/admin/workflows/executions/${wf.id}/retry`, { method: 'POST' })
                                    qc.invalidateQueries({ queryKey: ['admin-workflow-executions'] })
                                    qc.invalidateQueries({ queryKey: ['admin-workflow-detail', wf.id] })
                                    setNotice('Workflow execution retried.')
                                  } catch {
                                    setNotice('Unable to retry workflow execution.')
                                  }
                                }}
                              >
                                Retry
                              </button>
                            )}
                            {(wf.state === 'pending' || wf.state === 'queued' || wf.state === 'retrying' || wf.state === 'waiting_for_approval') && (
                              <button
                                type="button"
                                className="secondary-button"
                                style={{ fontSize: '11px', padding: '4px 8px' }}
                                onClick={async () => {
                                  try {
                                    await api(`/admin/workflows/executions/${wf.id}/cancel`, { method: 'POST' })
                                    qc.invalidateQueries({ queryKey: ['admin-workflow-executions'] })
                                    qc.invalidateQueries({ queryKey: ['admin-workflow-detail', wf.id] })
                                    setNotice('Workflow execution cancelled.')
                                  } catch {
                                    setNotice('Unable to cancel workflow execution.')
                                  }
                                }}
                              >
                                Cancel
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {selectedWorkflowId && (
                <div style={{ marginTop: '14px', padding: '12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <h3 style={{ margin: '0 0 8px', fontSize: '13px' }}>Step Execution History ({selectedWorkflowId.slice(0, 8)})</h3>
                  {adminWorkflowDetail.isLoading && <p style={{ fontSize: '12px', color: '#64748b' }}>Loading steps…</p>}
                  {(adminWorkflowDetail.data?.steps ?? []).length === 0 && !adminWorkflowDetail.isLoading && (
                    <p style={{ fontSize: '12px', color: '#64748b' }}>No persisted steps recorded.</p>
                  )}
                  {(adminWorkflowDetail.data?.steps ?? []).map(step => (
                    <div key={step.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', padding: '6px 0', borderBottom: '1px solid #e2e8f0' }}>
                      <span><strong>{step.step_index + 1}. {step.step_name}</strong> (<code>{step.step_type}</code>)</span>
                      <span>
                        <span className={`status-pill ${step.status === 'failed' || step.status === 'timed_out' ? 'pill-rose' : step.status === 'completed' ? 'pill-green' : 'pill-purple'}`}>{step.status}</span>
                        {step.error_message ? ` — ${step.error_message}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        )}

        {/* 2. WORKSPACES & PACKAGES */}
        {activeTab === 'workspaces' && (
          <div className="panel" style={{ padding: '20px' }}>
            <div className="panel-head-row">
              <div>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Client Workspaces, Feature Toggles & Package Entitlements</h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                  Assign packages, toggle modules per workspace, invite client owners, or suspend/reactivate tenants.
                </p>
              </div>
            </div>

            <div className="ws-cards-list">
              {(workspaces.data ?? []).map(ws => (
                <div key={ws.id} className="ws-manage-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '15px' }}>{ws.name}</strong>
                        <span className="status-pill pill-purple">{ws.package_name}</span>
                        <span className={`status-pill ${ws.status === 'active' ? 'pill-green' : 'pill-rose'}`}>{ws.status}</span>
                        <span className={`status-pill ${ws.is_demo ? 'pill-amber' : 'pill-green'}`}>{ws.is_demo ? 'Demo Tenant' : 'Production'}</span>
                      </div>
                      <small style={{ color: '#64748b' }}>Slug: /{ws.slug} · {ws.member_count} team seats</small>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <select
                        value={ws.package_code}
                        onChange={e => handlePackageChange(ws.id, e.target.value)}
                        style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                      >
                        <option value="starter">Starter — AI Funnel & Booking</option>
                        <option value="growth">Growth — Funnel + AI Concierge</option>
                        <option value="scale">Scale — AI Growth Intelligence</option>
                      </select>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                          setEditWs(ws)
                          setEditWsName(ws.name)
                          setEditWsSlug(ws.slug)
                          setEditWsIsDemo(Boolean(ws.is_demo))
                        }}
                      >
                        Edit
                      </button>
                      <button type="button" className="secondary-button" onClick={() => setCreateOwnerWs(ws)}>
                        <Users size={14} /> Create Client Login
                      </button>
                      <button type="button" className="secondary-button" onClick={() => setInviteWs(ws)}>
                        Invite Email
                      </button>
                      <button type="button" className="secondary-button" onClick={() => handleStatusToggle(ws)}>
                        {ws.status === 'active' ? 'Suspend' : 'Reactivate'}
                      </button>
                      <button type="button" className="site-btn-primary" onClick={() => setSetupFunnelWs(ws)}>
                        <Plus size={14} /> Build DFY Funnel
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        style={{ color: '#dc2626', borderColor: '#fecaca' }}
                        onClick={() => setDeleteWs(ws)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid #f1f5f9', fontSize: '12px' }}>
                    <span style={{ color: '#64748b', fontWeight: 600 }}>Module Overrides:</span>
                    {(['ai_funnel', 'lead_concierge', 'growth_engine'] as const).map(mod => (
                      <label key={mod} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(ws.modules?.[mod])}
                          onChange={e => handleModuleToggle(ws.id, mod, e.target.checked)}
                        />
                        <code>{mod}</code>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>

          </div>
        )}

        {/* 3. BUSINESS DNA APPROVAL */}
        {activeTab === 'business_dna' && (
          <Suspense fallback={<PanelSkeleton rows={6} title="Loading Business DNA" />}>
            <BusinessDnaPanel mode="admin" workspaceId={selectedWsId} />
          </Suspense>
        )}

        {/* 4. DFY FUNNEL PUBLISHER */}
        {activeTab === 'funnels' && (
          <div className="panel" style={{ padding: '20px' }}>
            <div className="panel-head-row" style={{ marginBottom: '16px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Published Client Funnels & Conversion</h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>All public /public/[slug] pages are authored and controlled by Buildicy Admin.</p>
              </div>
              <button
                type="button"
                className="site-btn-primary"
                onClick={() => setSetupFunnelWs((workspaces.data ?? []).find(w => w.id === selectedWsId) ?? (workspaces.data ?? [])[0] ?? null)}
              >
                <Plus size={14} /> Create & Publish Funnel
              </button>
            </div>
            <div className="table-wrap">
              <table className="swift-table">
                <thead>
                  <tr><th>Funnel Name</th><th>Public URL</th><th>Views / Leads (Conv %)</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {(funnels.data ?? []).map(f => {
                    const metric = (funnelAnalytics.data ?? []).find(m => m.id === f.id)
                    return (
                      <tr key={f.id}>
                        <td>
                          <strong>{f.name}</strong>
                          <div style={{ fontSize: '12px', color: '#64748b', maxWidth: '260px' }}>{f.headline}</div>
                        </td>
                        <td><code>/public/{f.slug}</code></td>
                        <td style={{ fontSize: '12px' }}>
                          {metric ? `${metric.views} views · ${metric.submissions} leads (${metric.conversionRate}%)` : '—'}
                        </td>
                        <td><span className={`status-pill ${f.status === 'published' ? 'pill-green' : 'pill-amber'}`}>{f.status}</span></td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="secondary-button"
                              style={{ fontSize: '12px', padding: '4px 10px' }}
                              onClick={() => handleFunnelToggle(f.id, f.status !== 'published')}
                            >
                              {f.status === 'published' ? 'Deactivate' : 'Publish'}
                            </button>
                            <a href={`/public/${f.slug}`} target="_blank" rel="noreferrer" className="secondary-button" style={{ fontSize: '12px', padding: '4px 10px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              Open <ExternalLink size={12} />
                            </a>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

          </div>
        )}

        {/* 4B. CAMPAIGN MANAGEMENT */}
        {activeTab === 'campaigns' && (
          <div className="panel" style={{ padding: '20px' }}>
            <div className="panel-head-row" style={{ marginBottom: '14px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Inbound & Outbound Campaign Administration</h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                  Inspect tenant campaigns, verify outbound approval status, pause/resume, or trigger controlled dispatch.
                </p>
              </div>
            </div>
            <div className="ws-cards-list">
              {(campaignsQuery.data ?? []).map(cm => (
                <div key={cm.id} className="ws-manage-card">
                  <div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className="status-pill pill-purple">{cm.direction}</span>
                      <strong>{cm.name}</strong>
                      <span className={`status-pill ${cm.status === 'active' ? 'pill-green' : cm.status === 'stopped' ? 'pill-rose' : 'pill-amber'}`}>{cm.status}</span>
                      <span className={`status-pill ${cm.client_approved ? 'pill-green' : 'pill-amber'}`}>{cm.client_approved ? 'Approved' : 'Unapproved'}</span>
                    </div>
                    <small style={{ color: '#64748b' }}>{cm.objective} · Channel: {cm.channel}</small>
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {!cm.client_approved && (
                      <button
                        type="button"
                        className="site-btn-primary"
                        style={{ fontSize: '12px', padding: '5px 10px' }}
                        onClick={async () => {
                          await api(`/campaigns/${cm.id}/approve`, { method: 'POST', headers: { 'X-Workspace-Id': selectedWsId } })
                          qc.invalidateQueries({ queryKey: ['admin-campaigns', selectedWsId] })
                          setNotice(`Approved & activated ${cm.name}.`)
                        }}
                      >
                        Approve & Activate
                      </button>
                    )}
                    {cm.client_approved && (
                      <>
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ fontSize: '12px', padding: '5px 10px' }}
                          onClick={async () => {
                            await api(`/campaigns/${cm.id}/status`, { method: 'POST', headers: { 'X-Workspace-Id': selectedWsId }, body: JSON.stringify({ status: cm.status === 'active' ? 'paused' : 'active' }) })
                            qc.invalidateQueries({ queryKey: ['admin-campaigns', selectedWsId] })
                          }}
                        >
                          {cm.status === 'active' ? 'Pause' : 'Resume'}
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ fontSize: '12px', padding: '5px 10px' }}
                          onClick={async () => {
                            const res = await api<{ delivery_mode: string; dispatched_count: number }>(`/campaigns/${cm.id}/dispatch`, { method: 'POST', headers: { 'X-Workspace-Id': selectedWsId } })
                            setNotice(`Campaign dispatched (${res.delivery_mode}): ${res.dispatched_count} eligible leads.`)
                          }}
                        >
                          Run Dispatch
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

          </div>
        )}

        {/* 4C. AI AGENTS CENTER */}
        {activeTab === 'ai_agents' && (
          <div className="swift-stack">
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 6px', fontSize: '16px' }}>
                Workspace AI Journey &amp; Live Progress ({workspaces.data?.find(w => w.id === selectedWsId)?.name || 'Selected Workspace'})
              </h2>
              <p style={{ margin: '0 0 12px', fontSize: '13px', color: '#64748b' }}>
                Real-time pipeline view showing what AI agents and workflows are currently executing for the selected client workspace.
              </p>
              <Suspense fallback={<PanelSkeleton />}>
                <ClientWorkflowJourney
                  workspaceId={selectedWsId}
                  workspaceName={workspaces.data?.find(w => w.id === selectedWsId)?.name}
                />
              </Suspense>
            </div>
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 6px', fontSize: '16px' }}>Independent AI Agents Center (8 Specialized Agents)</h2>
              <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#64748b' }}>
                Inspect agent responsibilities, prompt versions, live vs deterministic fallback execution mode, and run live/demo diagnostics.
              </p>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Agent</th><th>Prompt</th><th>Model</th><th>Runs</th><th>Last Mode</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {(agentRegistry.data ?? []).map(ag => {
                      const runs = (agentExecutions.data ?? []).filter(e => (e.agentName || e.agent_name) === ag.name)
                      const lastRun = runs[0]
                      return (
                        <tr key={ag.name}>
                          <td>
                            <strong>{ag.displayName}</strong>
                            <div style={{ fontSize: '11px', color: '#64748b' }}>{ag.responsibility}</div>
                          </td>
                          <td><span className="status-pill pill-purple">{ag.promptVersion}</span></td>
                          <td><code>{lastRun?.model || aiDraft?.model || 'gpt-4o-mini'}</code></td>
                          <td><strong>{runs.length}</strong></td>
                          <td>
                            {lastRun ? (
                              <span className={`status-pill ${lastRun.executionMode === 'live_ai' ? 'pill-green' : 'pill-amber'}`}>
                                {lastRun.executionMode || 'deterministic_fallback'}
                              </span>
                            ) : <span style={{ fontSize: '11px', color: '#94a3b8' }}>Not run yet</span>}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="secondary-button"
                              style={{ fontSize: '11px', padding: '4px 10px' }}
                              onClick={async () => {
                                try {
                                  const sampleInputs: Record<string, Record<string, unknown>> = {
                                    'business-analysis': { businessName: 'Selected Tenant', industry: 'General', websiteText: 'Diagnostic test run' },
                                    'funnel-strategy': { objective: 'Capture and qualify enquiries', direction: 'inbound', channel: 'whatsapp' },
                                    'lead-qualification': { leadName: 'Diagnostic Lead', serviceInquiry: 'Looking for consultation', budgetNumeric: 2500000, timelineDays: 20 },
                                    'lead-scoring': { budgetNumeric: 2500000, minimumBudget: 1000000, timelineDays: 20, messagesExchanged: 3 },
                                    'conversation-assistant': { leadName: 'Diagnostic Lead', latestMessage: 'What is your availability this week?' },
                                    'follow-up-strategy': { leadName: 'Diagnostic Lead', stage: 'QUALIFYING', hoursSinceLastReply: 24, channel: 'whatsapp' },
                                    'booking-assistant': { leadName: 'Diagnostic Lead', bookingMode: 'manual', requestedSlot: 'Friday 2 PM', timezone: 'America/New_York' },
                                    'no-show-recovery': { leadName: 'Diagnostic Lead', missedAt: new Date().toISOString(), verifiedNoShow: true },
                                  }
                                  const trace = await api<Record<string, unknown>>(`/ai-agents/${ag.name}/run`, {
                                    method: 'POST',
                                    headers: { 'X-Workspace-Id': selectedWsId },
                                    body: JSON.stringify({ input: sampleInputs[ag.name] ?? {} }),
                                  })
                                  setSelectedAgentTrace(trace)
                                  qc.invalidateQueries({ queryKey: ['admin-agent-executions', selectedWsId] })
                                  setNotice(`Executed ${ag.displayName} (${String(trace.executionMode ?? 'deterministic_fallback')}).`)
                                } catch (err) {
                                  setNotice(err instanceof Error ? err.message : 'Agent execution failed.')
                                }
                              }}
                            >
                              Run Diagnostic
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedAgentTrace && (
              <div className="panel" style={{ padding: '18px', background: '#f8fafc' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <strong>Latest Agent Trace: {String(selectedAgentTrace.agentName)} ({String(selectedAgentTrace.executionMode)})</strong>
                  <button type="button" className="secondary-button" style={{ fontSize: '11px' }} onClick={() => setSelectedAgentTrace(null)}>Close</button>
                </div>
                <pre style={{ margin: 0, fontSize: '11px', overflow: 'auto', maxHeight: '220px' }}>
                  {JSON.stringify(selectedAgentTrace, null, 2)}
                </pre>
              </div>
            )}

            <div className="panel" style={{ padding: '20px' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>Persisted Agent Execution History</h3>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Agent</th><th>Model</th><th>Mode</th><th>Prompt</th><th>Confidence</th><th>Latency</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {(agentExecutions.data ?? []).map(ex => (
                      <tr key={ex.id}>
                        <td><code>{ex.agentName || ex.agent_name}</code></td>
                        <td>{ex.model}</td>
                        <td><span className={`status-pill ${ex.executionMode === 'live_ai' ? 'pill-green' : 'pill-amber'}`}>{ex.executionMode || 'deterministic_fallback'}</span></td>
                        <td>{ex.promptVersion || ex.prompt_version}</td>
                        <td>{ex.confidence !== undefined ? `${Math.round(ex.confidence * 100)}%` : '—'}</td>
                        <td>{ex.latencyMs ?? ex.latency_ms ?? 0}ms</td>
                        <td><span className="status-pill pill-green">{ex.validationStatus || ex.validation_status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

          </div>
        )}

        {/* 4D. AUTOMATION CENTER */}
        {activeTab === 'automations' && (
          <div className="swift-stack">
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 6px', fontSize: '16px' }}>Automation Center (14 Registered Workflows)</h2>
              <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#64748b' }}>
                Persistent triggers, policy safeguards (opt-out, quiet hours, frequency caps, handover pause), and execution history.
              </p>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Workflow</th><th>Trigger</th><th>Agents Involved</th><th>Stop Conditions</th></tr>
                  </thead>
                  <tbody>
                    {(automationRegistry.data ?? []).map(wf => (
                      <tr key={wf.trigger}>
                        <td><strong>{wf.name}</strong><div style={{ fontSize: '11px', color: '#64748b' }}>{wf.description}</div></td>
                        <td><code>{wf.trigger}</code></td>
                        <td style={{ fontSize: '11px' }}>{wf.agentsInvolved.length ? wf.agentsInvolved.join(', ') : 'Deterministic'}</td>
                        <td style={{ fontSize: '11px' }}>{wf.stopConditions.length ? wf.stopConditions.join(', ') : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>Workflow Executions</h3>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Execution ID</th><th>Lead</th><th>State</th><th>Attempts</th><th>Created</th></tr>
                  </thead>
                  <tbody>
                    {(workflowExecutionsQuery.data ?? []).map(ex => (
                      <tr key={ex.id}>
                        <td><code>{ex.id}</code></td>
                        <td><code>{ex.lead_id}</code></td>
                        <td><span className={`status-pill ${ex.state === 'succeeded' ? 'pill-green' : ex.state === 'failed' ? 'pill-rose' : 'pill-amber'}`}>{ex.state}</span></td>
                        <td>{ex.attempt}</td>
                        <td style={{ fontSize: '12px' }}>{new Date(ex.created_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

          </div>
        )}

        {/* 5. AI ENGINE & LANGGRAPH CONFIG */}
        {activeTab === 'ai_config' && aiDraft && (
          <div className="panel" style={{ padding: '22px' }}>
            <h2 style={{ margin: '0 0 6px', fontSize: '16px' }}>AI Qualification & Funnel Orchestration (Admin Only)</h2>
            <p style={{ margin: '0 0 18px', fontSize: '13px', color: '#64748b' }}>
              Configure the AI model (OpenAI, Claude, Gemini, or OpenRouter), LangGraph orchestration mode, and thresholds. Never exposed to clients.
            </p>
            <div className="dna-fields-2">
              <label>AI Model (Plug &amp; Play Provider)
                <select value={aiDraft.model} onChange={e => setAiDraft({ ...aiDraft, model: e.target.value })}>
                  <option value="gpt-4o-mini">OpenAI — gpt-4o-mini (Fast Qualification)</option>
                  <option value="gpt-4o">OpenAI — gpt-4o (Executive Reasoning)</option>
                  <option value="gpt-4.1">OpenAI — gpt-4.1 (Policy Adherence)</option>
                  <option value="claude-sonnet-4-20250514">Anthropic — claude-sonnet-4 (Extended Thinking)</option>
                  <option value="claude-3-5-haiku-latest">Anthropic — claude-3-5-haiku (Fast)</option>
                  <option value="gemini-2.5-flash">Google — gemini-2.5-flash (Adaptive Thinking)</option>
                  <option value="gemini-2.5-pro">Google — gemini-2.5-pro (Deep Reasoning)</option>
                  <option value="openai/gpt-4o-mini">OpenRouter — openai/gpt-4o-mini</option>
                  <option value="anthropic/claude-sonnet-4">OpenRouter — anthropic/claude-sonnet-4</option>
                </select>
              </label>
              <label>Orchestration Architecture
                <select value={aiDraft.orchestration_mode} onChange={e => setAiDraft({ ...aiDraft, orchestration_mode: e.target.value as GrowthConfig['orchestration_mode'] })}>
                  <option value="langgraph_state_graph">Multi-Step StateGraph</option>
                  <option value="single_pass">Single-Pass Qualification</option>
                </select>
              </label>
              <label>Qualification Score Threshold ({aiDraft.qualification_threshold}/100)
                <input type="number" min={0} max={100} value={aiDraft.qualification_threshold} onChange={e => setAiDraft({ ...aiDraft, qualification_threshold: Number(e.target.value) })} />
              </label>
              <label>Auto-Booking Threshold ({aiDraft.auto_book_threshold}/100)
                <input type="number" min={0} max={100} value={aiDraft.auto_book_threshold} onChange={e => setAiDraft({ ...aiDraft, auto_book_threshold: Number(e.target.value) })} />
              </label>
              <label>Confidence Threshold ({aiDraft.confidence_threshold})
                <input type="number" min={0} max={1} step={0.05} value={aiDraft.confidence_threshold} onChange={e => setAiDraft({ ...aiDraft, confidence_threshold: Number(e.target.value) })} />
              </label>
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', gridColumn: '1 / -1', padding: '8px 0' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={aiDraft.noshow_recovery_enabled} onChange={e => setAiDraft({ ...aiDraft, noshow_recovery_enabled: e.target.checked })} />
                  No-Show Recovery Enabled
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={aiDraft.reactivation_enabled} onChange={e => setAiDraft({ ...aiDraft, reactivation_enabled: e.target.checked })} />
                  Outbound Lead Reactivation Enabled
                </label>
              </div>
              <label style={{ gridColumn: '1 / -1' }}>Agency System Instructions (Grounded in Business DNA)
                <textarea rows={4} value={aiDraft.system_instructions} onChange={e => setAiDraft({ ...aiDraft, system_instructions: e.target.value })} />
              </label>
            </div>
            <div style={{ marginTop: '16px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button type="button" className="site-btn-primary" onClick={saveAiConfig}>
                <Check size={15} /> Save AI Engine Configuration
              </button>
              <button type="button" className="secondary-button" onClick={runAiSimulation}>
                <Brain size={15} /> Test Execution Trace
              </button>
            </div>
            {simResult && (
              <div style={{ marginTop: '16px', padding: '14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px' }}>
                <strong style={{ fontSize: '13px' }}>Execution Plan: {simResult.classification} → {simResult.nextNode}</strong>
                <ul style={{ margin: '8px 0 0', paddingLeft: '18px', fontSize: '12px', color: '#475569' }}>
                  {simResult.trace.map((t, i) => (
                    <li key={i}><code>{t.node}</code> ({t.status}): {t.detail}</li>
                  ))}
                </ul>
              </div>
            )}

            <div style={{ marginTop: '22px', paddingTop: '18px', borderTop: '1px solid #e2e8f0' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>Independent AI Agents Registry (8 Specialized Agents)</h3>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Agent</th><th>Prompt</th><th>Responsibility</th><th>Tools</th></tr>
                  </thead>
                  <tbody>
                    {(agentRegistry.data ?? []).map(ag => (
                      <tr key={ag.name}>
                        <td><strong>{ag.displayName}</strong><div><code>{ag.name}</code></div></td>
                        <td><span className="status-pill pill-purple">{ag.promptVersion}</span></td>
                        <td style={{ fontSize: '12px', color: '#475569' }}>{ag.responsibility}</td>
                        <td style={{ fontSize: '11px' }}><code>{ag.allowedTools.join(', ')}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ marginTop: '20px', paddingTop: '18px', borderTop: '1px solid #e2e8f0' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>Recent AI Agent Execution Traces</h3>
              {(agentExecutions.data ?? []).length === 0 ? (
                <p style={{ fontSize: '12px', color: '#64748b', margin: 0 }}>No agent executions recorded yet for this workspace.</p>
              ) : (
                <div className="table-wrap">
                  <table className="swift-table">
                    <thead>
                      <tr><th>Agent</th><th>Model</th><th>Mode</th><th>Prompt</th><th>Confidence</th><th>Latency</th><th>Status</th></tr>
                    </thead>
                    <tbody>
                      {(agentExecutions.data ?? []).map(ex => (
                        <tr key={ex.id}>
                          <td><code>{ex.agentName || ex.agent_name}</code></td>
                          <td>{ex.model}</td>
                          <td><span className={`status-pill ${ex.executionMode === 'live_ai' ? 'pill-green' : 'pill-amber'}`}>{ex.executionMode || 'deterministic_fallback'}</span></td>
                          <td>{ex.promptVersion || ex.prompt_version}</td>
                          <td>{ex.confidence !== undefined ? `${Math.round(ex.confidence * 100)}%` : '—'}</td>
                          <td>{ex.latencyMs ?? ex.latency_ms ?? 0}ms</td>
                          <td><span className="status-pill pill-green">{ex.validationStatus || ex.validation_status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

          </div>
        )}

        {/* 6. LEADS & HANDOVER */}
        {activeTab === 'leads_convos' && (
          <div className="panel" style={{ padding: '20px' }}>
            <h2 style={{ margin: '0 0 14px', fontSize: '16px' }}>Cross-Workspace Leads, Qualification & Human Handover</h2>
            <div className="table-wrap">
              <table className="swift-table">
                <thead>
                  <tr><th>Lead</th><th>Company</th><th>Stage</th><th>Score</th><th>Assigned Closer</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {(leads.data ?? []).map(l => (
                    <tr key={l.id}>
                      <td>
                        <strong>{l.name}</strong>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>{l.budget || '—'} · <code>{l.source}</code></div>
                      </td>
                      <td>{l.company}</td>
                      <td><span className="status-pill pill-purple">{l.stage || l.status}</span></td>
                      <td><strong>{l.recovery_score ?? 80}/100</strong></td>
                      <td>
                        <select
                          defaultValue=""
                          onChange={e => handleAssignAgent(l.id, e.target.value)}
                          style={{ height: '30px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', padding: '0 6px' }}
                        >
                          <option value="" disabled>{l.assigned_agent_name || 'Assign closer...'}</option>
                          {(agents.data ?? []).map(ag => (
                            <option key={ag.id} value={ag.id}>{ag.name} ({ag.active_leads} active)</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => handleQualifyLead(l.id)}>
                            Run AI Qualify
                          </button>
                          <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => setSelectedLeadId(selectedLeadId === l.id ? null : l.id)}>
                            Override
                          </button>
                        </div>
                        {selectedLeadId === l.id && (
                          <div style={{ marginTop: '6px', display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>
                            <input
                              value={overrideReason}
                              onChange={e => setOverrideReason(e.target.value)}
                              placeholder="Override reason"
                              style={{ fontSize: '11px', padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: '6px', width: '130px' }}
                            />
                            <button type="button" className="site-btn-primary" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => handleOverrideLead(l.id, 'qualified')}>Qualify</button>
                            <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => handleOverrideLead(l.id, 'nurture')}>Nurture</button>
                            <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => handleOverrideLead(l.id, 'disqualified')}>Disqualify</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

          </div>
        )}

        {/* 7. B CALENDAR & APPOINTMENTS */}
        {activeTab === 'appointments_recovery' && (
          <div style={{ display: 'grid', gap: '18px' }}>
            <div className="panel" style={{ padding: '20px' }}>
              <div className="panel-head-row" style={{ marginBottom: '12px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '16px' }}>Buildicy Calendar (B Calendar) — Premium Entitlements &amp; Control</h2>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                    Enable or revoke paid B Calendar access, AI scheduling capabilities, and granular features per workspace without affecting existing bookings.
                  </p>
                </div>
                {adminBCalendarQuery.data && (
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <span className={`status-pill ${adminBCalendarQuery.data.entitlement.enabled ? 'pill-green' : 'pill-rose'}`}>
                      {adminBCalendarQuery.data.entitlement.enabled ? `Active (${adminBCalendarQuery.data.entitlement.plan_tier.toUpperCase()})` : 'Disabled'}
                    </span>
                    <span className="status-pill pill-purple">Usage: {adminBCalendarQuery.data.recent_usage_count} events</span>
                  </div>
                )}
              </div>
              {adminBCalendarQuery.data && (() => {
                const ent = adminBCalendarQuery.data.entitlement
                return (
                  <div style={{ display: 'grid', gap: '12px' }}>
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        type="button"
                        className={ent.enabled ? 'secondary-button' : 'site-btn-primary'}
                        onClick={() =>
                          saveBCalendarEntitlement({
                            enabled: !ent.enabled,
                            plan_tier: !ent.enabled ? (ent.plan_tier === 'none' ? 'pro' : ent.plan_tier) : 'none',
                            ai_enabled: !ent.enabled ? true : false,
                            features: ent.features,
                          })
                        }
                      >
                        {ent.enabled ? 'Revoke B Calendar Access' : 'Activate B Calendar'}
                      </button>
                      <select
                        aria-label="B Calendar plan tier"
                        value={ent.plan_tier}
                        disabled={!ent.enabled}
                        onChange={e =>
                          saveBCalendarEntitlement({
                            enabled: ent.enabled,
                            plan_tier: e.target.value as 'none' | 'pro' | 'enterprise',
                            ai_enabled: ent.ai_enabled,
                            features: ent.features,
                          })
                        }
                        style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                      >
                        <option value="none">None</option>
                        <option value="pro">Pro Add-on</option>
                        <option value="enterprise">Enterprise Add-on</option>
                      </select>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 600 }}>
                        <input
                          type="checkbox"
                          checked={ent.ai_enabled}
                          disabled={!ent.enabled}
                          onChange={e =>
                            saveBCalendarEntitlement({
                              enabled: ent.enabled,
                              plan_tier: ent.plan_tier,
                              ai_enabled: e.target.checked,
                              features: ent.features,
                            })
                          }
                        />
                        AI Capabilities Enabled
                      </label>
                    </div>
                    <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid #f1f5f9', fontSize: '12px' }}>
                      {[
                        ['smart_scheduling', 'AI Smart Scheduling'],
                        ['ai_assistant', 'AI Calendar Assistant'],
                        ['appointment_intelligence', 'Appointment Intelligence'],
                        ['no_show_intelligence', 'AI No-Show Intelligence'],
                        ['daily_briefing', 'AI Daily Briefing'],
                        ['calendar_optimisation', 'Calendar Optimisation'],
                        ['google_calendar_sync', 'Google Calendar Sync'],
                      ].map(([key, label]) => (
                        <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={Boolean(ent.features[key])}
                            disabled={!ent.enabled}
                            onChange={e =>
                              saveBCalendarEntitlement({
                                enabled: ent.enabled,
                                plan_tier: ent.plan_tier,
                                ai_enabled: ent.ai_enabled,
                                features: { ...ent.features, [key]: e.target.checked },
                              })
                            }
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                  </div>
                )
              })()}
            </div>

          <div className="panel" style={{ padding: '20px' }}>
            <div className="panel-head-row" style={{ marginBottom: '14px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Appointments, Attendance & No-Show Recovery</h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                  Manage pending and confirmed bookings, log attendance outcomes, or trigger AI no-show recovery.
                </p>
              </div>
              <button
                type="button"
                className="secondary-button"
                onClick={async () => {
                  try {
                    const res = await api<{ targeted_count: number; estimated_pipeline: string }>('/growth/reactivation', {
                      method: 'POST',
                      headers: { 'X-Workspace-Id': selectedWsId },
                    })
                    setNotice(`Reactivation evaluated for ${res.targeted_count} dormant leads (${res.estimated_pipeline} pipeline).`)
                  } catch (err) {
                    setNotice(err instanceof Error ? err.message : 'Reactivation failed.')
                  }
                }}
              >
                <RefreshCw size={14} /> Run Outbound Reactivation
              </button>
            </div>
            <div className="table-wrap">
              <table className="swift-table">
                <thead>
                  <tr><th>Lead</th><th>Location</th><th>Scheduled Time</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {(appointments.data ?? []).map(a => {
                    const rawTime = a.start_time || a.scheduled_at
                    return (
                      <tr key={a.id}>
                        <td><strong>{a.lead_name || a.lead_id}</strong></td>
                        <td>{a.location || 'Client Calendar'}</td>
                        <td>{rawTime ? new Date(rawTime).toLocaleString() : '—'}</td>
                        <td><span className={`status-pill ${a.status === 'NO_SHOW' ? 'pill-rose' : a.status === 'PENDING' ? 'pill-amber' : 'pill-green'}`}>{a.status}</span></td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => handleAppointmentAction(a.id, 'visited')}>
                              Attended
                            </button>
                            <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => handleAppointmentAction(a.id, 'no-show')}>
                              No-Show
                            </button>
                            <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => setRescheduleAptId(a.id)}>
                              Reschedule
                            </button>
                            <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => setSelectedAdminAptId(selectedAdminAptId === a.id ? null : a.id)}>
                              History / Override
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <strong style={{ fontSize: '13px' }}>Admin Cross-Workspace Booking Inspector</strong>
                <select
                  aria-label="Filter admin appointments by status"
                  value={adminAptStatusFilter}
                  onChange={e => setAdminAptStatusFilter(e.target.value)}
                  style={{ fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value="">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="rescheduled">Rescheduled</option>
                  <option value="completed">Completed</option>
                  <option value="no_show">No-Show</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              {adminBookingConfigQuery.data && (
                <div style={{ fontSize: '12px', padding: '8px 10px', background: '#f8fafc', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                  <strong>Workspace Booking Config:</strong> Timezone <code>{adminBookingConfigQuery.data.timezone ?? 'UTC'}</code> · Duration {adminBookingConfigQuery.data.booking_settings?.appointment_duration_minutes ?? 30}m · Buffer {adminBookingConfigQuery.data.booking_settings?.buffer_minutes ?? 10}m · Require Confirm: {String(adminBookingConfigQuery.data.booking_settings?.require_confirmation ?? true)}
                </div>
              )}
              {(adminAppointmentsQuery.data ?? []).length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                  {(adminAppointmentsQuery.data ?? []).slice(0, 8).map(aa => (
                    <div key={aa.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', background: '#f8fafc', borderRadius: '6px', gap: '8px' }}>
                      <span><strong>{aa.booking_reference || aa.id.slice(0, 8)}</strong> · {aa.title || 'Consultation'} · {(aa.start_time || aa.scheduled_at) ? new Date(aa.start_time || aa.scheduled_at || '').toLocaleString() : '—'}</span>
                      <span style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <span className="status-pill pill-purple">{aa.status}</span>
                        <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '2px 8px' }} onClick={() => setSelectedAdminAptId(aa.id)}>
                          Inspect
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {selectedAdminAptId && (
                <div style={{ padding: '12px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <strong style={{ fontSize: '13px' }}>Appointment Audit &amp; Override ({selectedAdminAptId})</strong>
                    <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '2px 8px' }} onClick={() => setSelectedAdminAptId(null)}>Close</button>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' }}>
                    <select value={overrideStatus} onChange={e => setOverrideStatus(e.target.value as typeof overrideStatus)} style={{ fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                      <option value="pending">pending</option>
                      <option value="confirmed">confirmed</option>
                      <option value="rescheduled">rescheduled</option>
                      <option value="completed">completed</option>
                      <option value="no_show">no_show</option>
                      <option value="cancelled">cancelled</option>
                    </select>
                    <input
                      type="text"
                      placeholder="Mandatory override reason…"
                      value={aptOverrideReason}
                      onChange={e => setAptOverrideReason(e.target.value)}
                      style={{ flex: 1, minWidth: '200px', fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                    />
                    <button
                      type="button"
                      className="site-btn-primary"
                      style={{ fontSize: '12px', padding: '5px 10px' }}
                      onClick={async () => {
                        try {
                          await api(`/admin/appointments/${selectedAdminAptId}/override`, {
                            method: 'POST',
                            body: JSON.stringify({ status: overrideStatus, reason: aptOverrideReason }),
                          })
                          setAptOverrideReason('')
                          qc.invalidateQueries({ queryKey: ['admin-appointments'] })
                          qc.invalidateQueries({ queryKey: ['admin-appointment-history', selectedAdminAptId] })
                          qc.invalidateQueries({ queryKey: ['admin-appointments-list'] })
                          setNotice('Administrative appointment override applied.')
                        } catch (err) {
                          setNotice(err instanceof Error ? err.message : 'Override failed.')
                        }
                      }}
                    >
                      Apply Override
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                    {(adminAptHistoryQuery.data ?? []).map(h => (
                      <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 8px', background: '#fff', borderRadius: '4px' }}>
                        <span><strong>{h.event_type}</strong> ({h.actor_type}) {h.previous_status ? `${h.previous_status} → ${h.new_status}` : h.new_status} {h.reason ? `· ${h.reason}` : ''}</span>
                        <small style={{ color: '#64748b' }}>{new Date(h.created_at).toLocaleString()}</small>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

          </div>
          </div>
        )}

        {/* 8. INTEGRATIONS STATUS */}
        {activeTab === 'integrations' && (
          <div className="swift-stack">
            <Suspense fallback={<PanelSkeleton rows={4} title="Loading Integrations" />}>
              <IntegrationHub workspaceId={selectedWsId} />
            </Suspense>
            <div className="swift-grid-2">
              {[
                { name: 'Plug-and-Play AI Engine', connected: true, mode: 'Auto-Detect Active', detail: 'Supports OpenAI, OpenRouter, Anthropic Claude, and Google Gemini keys with adaptive thinking efficiency.' },
                { name: 'Meta WhatsApp Cloud API', connected: waStatus.data?.configured ?? false, mode: waStatus.data?.configured ? 'Live Connected' : 'Demo Simulation', detail: waStatus.data?.configured ? 'Graph API v21.0 active.' : 'Set META_WHATSAPP_TOKEN & META_WHATSAPP_PHONE_ID for live delivery.' },
                { name: 'Calendar Availability (Calendly / Google)', connected: false, mode: 'Demo Simulation', detail: 'Conflict detection runs against workspace appointment store in demo mode.' },
                { name: 'CRM Sync (HubSpot / Google Sheets / Zoho)', connected: false, mode: 'Demo Simulation', detail: 'Executes live when HUBSPOT_ACCESS_TOKEN or webhook secrets are provided.' },
              ].map(int => (
                <div key={int.name} className="panel" style={{ padding: '18px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <strong>{int.name}</strong>
                    <span className={`status-pill ${int.connected ? 'pill-green' : 'pill-amber'}`}>{int.mode}</span>
                  </div>
                  <p style={{ margin: 0, fontSize: '13px', color: '#64748b' }}>{int.detail}</p>
                </div>
              ))}
            </div>

          </div>
        )}

        {/* 9. CHANGE REQUESTS */}
        {activeTab === 'change_requests' && (
          <div className="panel" style={{ padding: '20px' }}>
            <h2 style={{ margin: '0 0 14px', fontSize: '16px' }}>Client Change Request Queue</h2>
            <div className="ws-cards-list">
              {(changeRequests.data ?? []).map(cr => (
                <div key={cr.id} className="ws-manage-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '10px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className="status-pill pill-purple">{cr.category}</span>
                        <strong>{cr.title}</strong>
                        <span className={`status-pill ${cr.status === 'completed' ? 'pill-green' : cr.status === 'declined' ? 'pill-rose' : 'pill-amber'}`}>{cr.status}</span>
                      </div>
                      <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#475569' }}>{cr.description}</p>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {cr.status === 'pending' && (
                        <button type="button" className="secondary-button" onClick={() => updateCrStatus(cr.id, 'in_progress')}>Start Work</button>
                      )}
                      {cr.status !== 'completed' && cr.status !== 'declined' && (
                        <>
                          <button type="button" className="site-btn-primary" onClick={() => updateCrStatus(cr.id, 'completed')}>Mark Completed</button>
                          <button type="button" className="secondary-button" onClick={() => updateCrStatus(cr.id, 'declined')}>Decline</button>
                        </>
                      )}
                    </div>
                  </div>
                  <input
                    value={crNotes[cr.id] ?? cr.admin_notes ?? ''}
                    onChange={e => setCrNotes(prev => ({ ...prev, [cr.id]: e.target.value }))}
                    placeholder="Admin resolution notes (optional)..."
                    style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }}
                  />
                </div>
              ))}
            </div>

          </div>
        )}

        {/* 9B. ADMIN NOTIFICATIONS */}
        {activeTab === 'admin_notifications' && (
          <div className="panel" style={{ padding: '20px' }}>
            <h2 style={{ margin: '0 0 14px', fontSize: '16px' }}>Platform &amp; Client Notifications</h2>
            <div className="ws-cards-list">
              {(adminNotifications.data ?? []).length === 0 && (
                <p style={{ fontSize: '13px', color: '#64748b' }}>No notifications recorded yet.</p>
              )}
              {(adminNotifications.data ?? []).map(n => (
                <div key={n.id} className="ws-manage-card">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {!n.read && <span className="status-pill pill-purple">NEW</span>}
                      <strong>{n.title}</strong>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#475569' }}>{n.body}</p>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={async () => {
                        try {
                          await api(`/admin/notifications/${n.id}/read`, { method: 'POST' })
                          qc.invalidateQueries({ queryKey: ['admin-notifications'] })
                        } catch {
                          setNotice('Unable to mark notification as read.')
                        }
                      }}
                    >
                      <Check size={14} /> Mark Read
                    </button>
                  )}
                </div>
              ))}
            </div>

          </div>
        )}

        {/* 10. BILLING, USAGE & TEAM ROLES */}
        {activeTab === 'billing_team' && (
          <div className="swift-2col">
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}>Billing & Usage Telemetry</h2>
              <p style={{ fontSize: '13px', color: '#64748b' }}>
                Active Plan: <strong>{billingUsage.data?.package_name ?? 'Scale'}</strong> ({billingUsage.data?.tagline ?? 'AI Growth Intelligence'})
              </p>
              <div className="usage-bars">
                <div><span>Active Funnels</span><strong>{billingUsage.data?.usage?.funnels_active ?? 0} / {billingUsage.data?.limits?.funnels_max === -1 ? 'Unlimited' : (billingUsage.data?.limits?.funnels_max ?? 10)}</strong></div>
                <div><span>Leads this month</span><strong>{billingUsage.data?.usage?.leads_this_month ?? 0} / {billingUsage.data?.limits?.leads_per_month ?? 10000}</strong></div>
                <div><span>AI qualification calls</span><strong>{billingUsage.data?.usage?.ai_calls_this_month ?? 0} / {billingUsage.data?.limits?.ai_calls_per_month ?? 30000}</strong></div>
                <div><span>WhatsApp AI messages</span><strong>{billingUsage.data?.usage?.whatsapp_messages_this_month ?? 0}</strong></div>
                <div><span>Team seats used</span><strong>{billingUsage.data?.usage?.team_seats_used ?? 0} / {billingUsage.data?.limits?.team_seats ?? 25}</strong></div>
              </div>
            </div>
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}><Shield size={16} style={{ verticalAlign: '-3px' }} /> Workspace Team & RBAC Roles</h2>
              {(teamMembers.data ?? []).length > 0 && (
                <div style={{ marginBottom: '12px', fontSize: '12px' }}>
                  {(teamMembers.data ?? []).map(m => (
                    <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
                      <span><strong>{m.name}</strong> ({m.email})</span>
                      <span className="status-pill pill-purple">{m.role}</span>
                    </div>
                  ))}
                </div>
              )}
              <ul className="dna-bullet-list">
                <li><span><strong>Platform SuperAdmin</strong> — Full Back Office, AI Engine, Billing, Workspaces</span></li>
                <li><span><strong>Workspace Owner (Client)</strong> — Portal Overview, Business DNA, Change Requests</span></li>
                <li><span><strong>Workspace Closer</strong> — Leads, Conversations, Appointments, Handover</span></li>
                <li><span><strong>Read-Only Analyst</strong> — Overview & Performance Metrics only</span></li>
              </ul>
            </div>

          </div>
        )}

        {/* 11. SYSTEM HEALTH & WEBHOOK LOGS */}
        {activeTab === 'system_health' && (
          <div className="swift-stack">
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 14px', fontSize: '16px' }}>Webhook & Integration Telemetry Logs</h2>
              <table className="swift-table">
                <thead>
                  <tr><th>Integration</th><th>Event</th><th>Mode</th><th>HTTP</th><th>Latency</th></tr>
                </thead>
                <tbody>
                  {(webhookLogs.data ?? []).map(log => (
                    <tr key={log.id}>
                      <td><strong>{log.integration}</strong></td>
                      <td><code>{log.event}</code></td>
                      <td><span className={`status-pill ${log.status === 'live_connected' ? 'pill-green' : 'pill-amber'}`}>{log.status}</span></td>
                      <td>{log.http_status}</td>
                      <td>{log.latency_ms}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 14px', fontSize: '16px' }}>Automation Error Monitor & Retry Queue</h2>
              {(failedJobs.data ?? []).map(job => (
                <div key={job.id} className="ws-manage-card">
                  <div>
                    <strong>{job.job_type || job.action_type || 'automation_job'} · {job.lead_name}</strong>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>Retries: {job.retry_count} · Status: {job.status}</div>
                    <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#dc2626' }}>{job.error_message}</p>
                  </div>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={job.status === 'resolved'}
                    onClick={async () => {
                      try {
                        await api(`/agency/retry-job/${job.id}`, { method: 'POST' })
                        qc.invalidateQueries({ queryKey: ['admin-failed-jobs'] })
                        setNotice('Retry job dispatched.')
                      } catch (err) {
                        setNotice(err instanceof Error ? err.message : 'Retry failed.')
                      }
                    }}
                  >
                    <RefreshCw size={13} /> {job.status === 'resolved' ? 'Resolved' : 'Retry Job'}
                  </button>
                </div>
              ))}
            </div>
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 14px', fontSize: '16px' }}>Automation Engine Registry (14 Persistent Workflows)</h2>
              <div className="table-wrap">
                <table className="swift-table">
                  <thead>
                    <tr><th>Workflow</th><th>Trigger</th><th>Agents Involved</th><th>Stop Conditions</th></tr>
                  </thead>
                  <tbody>
                    {(automationRegistry.data ?? []).map(wf => (
                      <tr key={wf.trigger}>
                        <td><strong>{wf.name}</strong><div style={{ fontSize: '11px', color: '#64748b' }}>{wf.description}</div></td>
                        <td><code>{wf.trigger}</code></td>
                        <td style={{ fontSize: '11px' }}>{wf.agentsInvolved.length ? wf.agentsInvolved.join(', ') : 'Deterministic'}</td>
                        <td style={{ fontSize: '11px' }}>{wf.stopConditions.length ? wf.stopConditions.join(', ') : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

          </div>
        )}
      </main>

      {/* Create Workspace Modal */}
      {showCreateWs && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Create Client Workspace</h3>
            <form onSubmit={e => { e.preventDefault(); createWsMutation.mutate() }}>
              <label>Client Business Name
                <input required value={wsName} onChange={e => setWsName(e.target.value)} placeholder="e.g. Summit Dental Group" />
              </label>
              <label>Workspace Slug
                <input value={wsSlug} onChange={e => setWsSlug(e.target.value)} placeholder="summit-dental" />
              </label>
              <label>Workspace Environment Type
                <select value={wsIsDemo ? 'demo' : 'production'} onChange={e => setWsIsDemo(e.target.value === 'demo')}>
                  <option value="production">Production Workspace (Real DB & Live Sends)</option>
                  <option value="demo">Demo Workspace (Simulated & Isolated)</option>
                </select>
              </label>
              <label>Service Package
                <select value={wsPackage} onChange={e => setWsPackage(e.target.value as 'starter' | 'growth' | 'scale')}>
                  <option value="starter">Starter</option>
                  <option value="growth">Growth</option>
                  <option value="scale">Scale</option>
                </select>
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setShowCreateWs(false)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Create Workspace</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DFY Funnel Publisher Modal */}
      {setupFunnelWs && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Publish DFY Funnel for {setupFunnelWs.name}</h3>
            <form onSubmit={e => { e.preventDefault(); setupFunnelMutation.mutate(setupFunnelWs.id) }}>
              <label>Funnel Name
                <input required value={funnelName} onChange={e => setFunnelName(e.target.value)} />
              </label>
              <label>Public URL Slug (/public/[slug])
                <input required value={funnelSlug} onChange={e => setFunnelSlug(e.target.value)} />
              </label>
              <label>Headline
                <input required value={funnelHeadline} onChange={e => setFunnelHeadline(e.target.value)} />
              </label>
              <label>Description
                <textarea rows={3} required value={funnelDesc} onChange={e => setFunnelDesc(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setSetupFunnelWs(null)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Publish Live Funnel</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Invite Workspace Owner Modal */}
      {inviteWs && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Invite Owner to {inviteWs.name}</h3>
            <form onSubmit={handleInviteSubmit}>
              <label>Full Name
                <input required value={inviteName} onChange={e => setInviteName(e.target.value)} placeholder="e.g. Jordan Mercer" />
              </label>
              <label>Email Address
                <input required type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} placeholder="owner@clientcompany.com" />
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setInviteWs(null)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Send Invitation</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reschedule Appointment Modal */}
      {rescheduleAptId && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Reschedule Appointment</h3>
            <form onSubmit={handleRescheduleSubmit}>
              <label>New Date & Time
                <input required type="datetime-local" value={rescheduleTime} onChange={e => setRescheduleTime(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setRescheduleAptId(null)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Confirm Reschedule</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Create Client Login Modal */}
      {createOwnerWs && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Create Client Login for {createOwnerWs.name}</h3>
            <p style={{ fontSize: '12px', color: '#64748b', marginTop: 0 }}>
              Creates a workspace owner account so you can sign in at /login and test as this client immediately.
            </p>
            <form
              onSubmit={async e => {
                e.preventDefault()
                try {
                  await api(`/admin/workspaces/${createOwnerWs.id}/create-owner`, {
                    method: 'POST',
                    body: JSON.stringify({ name: ownerName, email: ownerEmail, password: ownerPassword }),
                  })
                  setNotice(`Client login created for ${ownerEmail} (${createOwnerWs.name}). You can now sign in at /login.`)
                  setCreateOwnerWs(null)
                  setOwnerName('')
                  setOwnerEmail('')
                  setOwnerPassword('')
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to create client login.')
                }
              }}
            >
              <label>Owner Name
                <input required value={ownerName} onChange={e => setOwnerName(e.target.value)} placeholder="e.g. Karthick" />
              </label>
              <label>Login Email
                <input required type="email" value={ownerEmail} onChange={e => setOwnerEmail(e.target.value)} placeholder="client@mybusiness.com" />
              </label>
              <label>Password (min 8 chars)
                <input required type="password" minLength={8} value={ownerPassword} onChange={e => setOwnerPassword(e.target.value)} placeholder="StrongPassword123!" />
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setCreateOwnerWs(null)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Create Client Login</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Workspace Modal */}
      {editWs && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Edit Workspace: {editWs.name}</h3>
            <form
              onSubmit={async e => {
                e.preventDefault()
                try {
                  await api(`/admin/workspaces/${editWs.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                      name: editWsName.trim(),
                      slug: editWsSlug.trim(),
                      is_demo: editWsIsDemo,
                    }),
                  })
                  qc.invalidateQueries({ queryKey: ['admin-workspaces'] })
                  qc.invalidateQueries({ queryKey: ['admin-client-health'] })
                  setNotice(`Workspace ${editWsName.trim()} updated.`)
                  setEditWs(null)
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to update workspace.')
                }
              }}
            >
              <label>Workspace Name
                <input required value={editWsName} onChange={e => setEditWsName(e.target.value)} />
              </label>
              <label>URL Slug
                <input required pattern="[a-z0-9]+(-[a-z0-9]+)*" value={editWsSlug} onChange={e => setEditWsSlug(e.target.value)} />
              </label>
              <label>Environment Type
                <select value={editWsIsDemo ? 'demo' : 'production'} onChange={e => setEditWsIsDemo(e.target.value === 'demo')}>
                  <option value="production">Production Client Workspace</option>
                  <option value="demo">Demo Workspace (Simulated &amp; Isolated)</option>
                </select>
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setEditWs(null)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Save Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Workspace Confirmation Modal */}
      {deleteWs && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Delete Workspace: {deleteWs.name}?</h3>
            <p style={{ fontSize: '13px', color: '#dc2626' }}>
              This permanently removes the workspace <code>/{deleteWs.slug}</code> and its tenant data. This cannot be undone.
            </p>
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setDeleteWs(null)}>Cancel</button>
              <button
                type="button"
                className="site-btn-primary"
                style={{ background: '#dc2626' }}
                onClick={async () => {
                  try {
                    await api(`/admin/workspaces/${deleteWs.id}`, { method: 'DELETE' })
                    qc.invalidateQueries({ queryKey: ['admin-workspaces'] })
                    qc.invalidateQueries({ queryKey: ['admin-overview'] })
                    qc.invalidateQueries({ queryKey: ['admin-client-health'] })
                    setNotice(`Workspace ${deleteWs.name} deleted.`)
                    setDeleteWs(null)
                  } catch (err) {
                    setNotice(err instanceof Error ? err.message : 'Failed to delete workspace.')
                  }
                }}
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
