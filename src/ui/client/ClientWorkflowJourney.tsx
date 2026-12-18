import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Globe, Zap, Search, Calendar, MessageSquare, CheckCircle2,
  UserCheck, RefreshCw, ZoomIn, ZoomOut, Maximize2, ArrowRight,
  SlidersHorizontal, Activity
} from 'lucide-react'
import { api } from '../App'

type CampaignItem = {
  id: string
  name: string
  direction: 'inbound' | 'outbound'
  channel: string
  status: string
  approval_status?: string
  enrolled_count?: number
  objective?: string
}

type LeadItem = {
  id: string
  name: string
  email?: string
  phone?: string
  stage?: string
  status?: string
  source?: string
  recovery_score?: number
  human_handover_state?: string
  crm_sync_status?: string
  created_at?: string
}

type AppointmentItem = {
  id: string
  lead_id: string
  lead_name?: string
  status: string
  scheduled_at?: string
  start_time?: string
  booking_mode?: string
}

type TaskItem = {
  id: string
  lead_id: string
  title?: string
  status?: string
  due_at?: string
}

type WorkflowNodeId =
  | 'capture'
  | 'instant_response'
  | 'qualification'
  | 'booking'
  | 'followup'
  | 'recovery'
  | 'handoff'

type WorkflowNode = {
  id: WorkflowNodeId
  step: string
  title: string
  subtitle: string
  category: string
  status: 'Active' | 'Idle'
  count: number
  metricLabel: string
  icon: typeof Globe
  accent: string
  targetTab: 'funnels' | 'conversations' | 'leads' | 'appointments' | 'recovery' | 'campaigns' | 'business_profile'
  actionLabel: string
  details: string
  bullets: string[]
}

export function ClientWorkflowJourney({
  workspaceId,
  workspaceName,
  onRequestChange,
  onNavigateTab,
}: {
  workspaceId?: string
  workspaceName?: string
  onRequestChange?: () => void
  onNavigateTab?: (tab: 'funnels' | 'conversations' | 'leads' | 'appointments' | 'recovery' | 'campaigns' | 'business_profile') => void
}) {
  const isAdminScoped = Boolean(workspaceId)
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('all')
  const [selectedNodeId, setSelectedNodeId] = useState<WorkflowNodeId>('capture')
  const [zoom, setZoom] = useState<number>(100)

  const liveJourneyQuery = useQuery({
    queryKey: ['wf-live-journey', workspaceId ?? 'self'],
    queryFn: () =>
      api<{
        workspace_id: string
        workflow_executions: Array<{ id: string; event_type?: string | null; entity_type?: string | null; entity_id?: string | null; state: string; created_at: string }>
        agent_executions: Array<{ id: string; agent_name?: string; model?: string; execution_mode?: string; validation_status?: string; confidence?: number; latency_ms?: number; created_at: string }>
        leads?: LeadItem[]
        appointments?: AppointmentItem[]
        campaigns?: CampaignItem[]
        funnels?: Array<{ id: string; name: string; status: string }>
        tasks?: TaskItem[]
        summary: { active_workflows: number; completed_workflows: number; failed_workflows: number; agent_runs: number }
      }>(isAdminScoped ? `/admin/workspaces/${workspaceId}/ai-journey` : '/ai-journey/live'),
  })

  const entitlementsQuery = useQuery({
    queryKey: ['wf-entitlements'],
    enabled: !isAdminScoped,
    queryFn: () => api<{ code: string; name: string }>('/workspace/entitlements'),
  })

  const dnaQuery = useQuery({
    queryKey: ['wf-business-dna'],
    enabled: !isAdminScoped,
    queryFn: () =>
      api<{
        status?: string
        dna?: {
          business_profile?: { business_name?: string; industry?: string }
          business_rules_and_restrictions?: { qualification_rules?: string[] }
        }
      }>('/business-dna'),
  })

  const campaignsQuery = useQuery({
    queryKey: ['wf-campaigns'],
    enabled: !isAdminScoped,
    queryFn: () => api<CampaignItem[]>('/campaigns'),
  })

  const funnelsQuery = useQuery({
    queryKey: ['wf-funnels'],
    enabled: !isAdminScoped,
    queryFn: () => api<Array<{ id: string; name: string; status: string }>>('/funnels'),
  })

  const leadsQuery = useQuery({
    queryKey: ['wf-leads'],
    enabled: !isAdminScoped,
    queryFn: () => api<LeadItem[]>('/leads'),
  })

  const appointmentsQuery = useQuery({
    queryKey: ['wf-appointments'],
    enabled: !isAdminScoped,
    queryFn: () => api<AppointmentItem[]>('/appointments'),
  })

  const tasksQuery = useQuery({
    queryKey: ['wf-tasks'],
    enabled: !isAdminScoped,
    queryFn: () => api<TaskItem[]>('/tasks'),
  })

  const campaigns = isAdminScoped ? (liveJourneyQuery.data?.campaigns ?? []) : (campaignsQuery.data ?? [])
  const selectedCampaign = campaigns.find(c => c.id === selectedCampaignId) ?? null
  const allLeads = isAdminScoped ? (liveJourneyQuery.data?.leads ?? []) : (leadsQuery.data ?? [])
  const allAppointments = isAdminScoped ? (liveJourneyQuery.data?.appointments ?? []) : (appointmentsQuery.data ?? [])
  const allTasks = isAdminScoped ? (liveJourneyQuery.data?.tasks ?? []) : (tasksQuery.data ?? [])
  const publishedFunnels = (isAdminScoped ? (liveJourneyQuery.data?.funnels ?? []) : (funnelsQuery.data ?? [])).filter(f => f.status === 'published')

  const refreshAll = () => {
    void liveJourneyQuery.refetch()
    if (!isAdminScoped) {
      void Promise.all([
        campaignsQuery.refetch(),
        funnelsQuery.refetch(),
        leadsQuery.refetch(),
        appointmentsQuery.refetch(),
        tasksQuery.refetch(),
        dnaQuery.refetch(),
      ])
    }
  }

  const businessName = workspaceName || dnaQuery.data?.dna?.business_profile?.business_name || 'Client Workspace'
  const packageCode = (entitlementsQuery.data?.code ?? 'growth').toUpperCase()
  const packageName = entitlementsQuery.data?.name ?? 'Growth'

  // Filter metrics when a specific campaign is chosen
  const scopedLeads = useMemo(() => {
    if (!selectedCampaign) return allLeads
    const ch = (selectedCampaign.channel || '').toLowerCase()
    const matched = allLeads.filter(l => (l.source || '').toLowerCase().includes(ch))
    return matched.length > 0 ? matched : allLeads
  }, [allLeads, selectedCampaign])

  const scopedLeadIds = useMemo(() => new Set(scopedLeads.map(l => l.id)), [scopedLeads])

  const scopedAppointments = useMemo(
    () => (selectedCampaign ? allAppointments.filter(a => scopedLeadIds.has(a.lead_id)) : allAppointments),
    [allAppointments, selectedCampaign, scopedLeadIds]
  )

  const scopedTasks = useMemo(
    () => (selectedCampaign ? allTasks.filter(t => scopedLeadIds.has(t.lead_id)) : allTasks),
    [allTasks, selectedCampaign, scopedLeadIds]
  )

  const nodes: Record<WorkflowNodeId, WorkflowNode> = useMemo(() => {
    const capturedCount = selectedCampaign
      ? Math.max(selectedCampaign.enrolled_count ?? 0, scopedLeads.length)
      : scopedLeads.length
    const contactedCount = scopedLeads.filter(l => l.stage && l.stage !== 'NEW').length
    const qualifiedCount = scopedLeads.filter(
      l =>
        l.status === 'qualified' ||
        l.stage === 'QUALIFIED' ||
        l.stage === 'APPOINTMENT_BOOKED' ||
        l.stage === 'VISITED' ||
        l.stage === 'WON' ||
        Number(l.recovery_score ?? 0) >= 70
    ).length
    const bookingCount = scopedAppointments.length
    const pendingFollowups = scopedTasks.filter(t => t.status !== 'completed').length
    const recoveryCount = scopedAppointments.filter(
      a => a.status === 'missed' || a.status === 'no_show' || a.status === 'rescheduled'
    ).length
    const handoffCount = scopedLeads.filter(
      l => l.human_handover_state === 'waiting_human' || l.crm_sync_status === 'synced' || l.stage === 'WON'
    ).length

    const hasActiveIntake = publishedFunnels.length > 0 || campaigns.some(c => c.status === 'active') || capturedCount > 0
    const dnaApproved = dnaQuery.data?.status === 'approved'
    const qualRules = dnaQuery.data?.dna?.business_rules_and_restrictions?.qualification_rules ?? []

    return {
      capture: {
        id: 'capture',
        step: 'STEP 01',
        title: selectedCampaign ? `${selectedCampaign.channel.toUpperCase()} Intake` : 'Multi-Channel Capture',
        subtitle: selectedCampaign ? `${selectedCampaign.direction} campaign intake` : 'Web Forms, WhatsApp & Ads',
        category: 'Capture',
        status: hasActiveIntake ? 'Active' : 'Idle',
        count: capturedCount,
        metricLabel: `${capturedCount} Captured`,
        icon: Globe,
        accent: '#7c3aed',
        targetTab: selectedCampaign ? 'campaigns' : 'funnels',
        actionLabel: selectedCampaign ? 'Open Campaigns' : 'Manage Funnels',
        details: selectedCampaign
          ? `Live intake for "${selectedCampaign.name}" (${selectedCampaign.direction} via ${selectedCampaign.channel}).`
          : `${publishedFunnels.length} published funnel(s) and ${campaigns.filter(c => c.status === 'active').length} active campaign(s) feeding leads into your workspace.`,
        bullets: [
          `Published Funnels: ${publishedFunnels.length}`,
          `Active Campaigns: ${campaigns.filter(c => c.status === 'active').length} of ${campaigns.length}`,
          `Total Leads Captured: ${capturedCount}`,
        ],
      },
      instant_response: {
        id: 'instant_response',
        step: 'STEP 02',
        title: 'AI Instant Response',
        subtitle: 'Business DNA Concierge',
        category: 'Engage',
        status: contactedCount > 0 || dnaApproved ? 'Active' : 'Idle',
        count: contactedCount,
        metricLabel: `${contactedCount} Engaged`,
        icon: Zap,
        accent: '#f59e0b',
        targetTab: 'conversations',
        actionLabel: 'Open Conversations',
        details: dnaApproved
          ? 'Approved Business DNA is live and powering AI replies across connected messaging channels.'
          : 'Approve your Business DNA profile so AI responses use your verified services, pricing, and policies.',
        bullets: [
          `Business DNA Status: ${dnaQuery.data?.status ?? 'draft'}`,
          `Leads Contacted: ${contactedCount}`,
          `Channel: ${selectedCampaign?.channel ?? 'Multi-Channel (Web / WhatsApp / Email)'}`,
        ],
      },
      qualification: {
        id: 'qualification',
        step: 'STEP 03',
        title: 'Lead Qualification',
        subtitle: 'AI Scoring & Intent Filter',
        category: 'AI Agent',
        status: qualifiedCount > 0 || qualRules.length > 0 ? 'Active' : 'Idle',
        count: qualifiedCount,
        metricLabel: `${qualifiedCount} Qualified`,
        icon: Search,
        accent: '#3b82f6',
        targetTab: 'leads',
        actionLabel: 'Inspect Leads & Scores',
        details: `Evaluates each enquiry against ${qualRules.length} Business DNA qualification rule(s) with evidence-backed AI scoring.`,
        bullets: [
          `Qualification Rules Configured: ${qualRules.length}`,
          `Qualified Leads (Score >= 70): ${qualifiedCount}`,
          `Total Screened: ${scopedLeads.length}`,
        ],
      },
      booking: {
        id: 'booking',
        step: 'STEP 05',
        title: 'Appointment Booking',
        subtitle: 'Calendar & Mode B Requests',
        category: 'Booking',
        status: bookingCount > 0 ? 'Active' : 'Idle',
        count: bookingCount,
        metricLabel: `${bookingCount} Bookings`,
        icon: Calendar,
        accent: '#10b981',
        targetTab: 'appointments',
        actionLabel: 'Open Bookings',
        details: 'Qualified prospects move to confirmed calendar bookings (Mode A) or manual confirmation requests (Mode B).',
        bullets: [
          `Confirmed Bookings: ${scopedAppointments.filter(a => a.status === 'confirmed' || a.status === 'scheduled').length}`,
          `Pending Manual Confirmation: ${scopedAppointments.filter(a => a.status === 'pending').length}`,
          `Visited / Attended: ${scopedAppointments.filter(a => a.status === 'visited' || a.status === 'attended').length}`,
        ],
      },
      followup: {
        id: 'followup',
        step: 'STEP 04',
        title: 'Personalised Follow-up',
        subtitle: 'Automated Nurture Cadence',
        category: 'Nurture',
        status: pendingFollowups > 0 ? 'Active' : 'Idle',
        count: pendingFollowups,
        metricLabel: `${pendingFollowups} Scheduled`,
        icon: MessageSquare,
        accent: '#8b5cf6',
        targetTab: 'recovery',
        actionLabel: 'Open Follow-ups',
        details: 'Prospects who have not yet booked enter consent-checked follow-up tasks with quiet hours and frequency caps.',
        bullets: [
          `Open Follow-up Tasks: ${pendingFollowups}`,
          `Completed Tasks: ${scopedTasks.filter(t => t.status === 'completed').length}`,
          `Safeguards: Consent, Opt-out & Quiet Hours Enforced`,
        ],
      },
      recovery: {
        id: 'recovery',
        step: 'STEP 06',
        title: 'AI No-Show Recovery',
        subtitle: 'Missed Visit Re-engagement',
        category: 'Recovery',
        status: recoveryCount > 0 ? 'Active' : 'Idle',
        count: recoveryCount,
        metricLabel: `${recoveryCount} In Recovery`,
        icon: CheckCircle2,
        accent: '#6366f1',
        targetTab: 'recovery',
        actionLabel: 'Open Recovery',
        details: 'Automatically detects missed appointments and launches empathetic rescheduling outreach.',
        bullets: [
          `Missed / No-Show: ${scopedAppointments.filter(a => a.status === 'missed' || a.status === 'no_show').length}`,
          `Rescheduled: ${scopedAppointments.filter(a => a.status === 'rescheduled').length}`,
          `Engine: No-Show Recovery Agent`,
        ],
      },
      handoff: {
        id: 'handoff',
        step: 'STEP 07',
        title: 'Dashboard & Rep Handoff',
        subtitle: 'Human Takeover & CRM Sync',
        category: 'Handoff',
        status: handoffCount > 0 ? 'Active' : 'Idle',
        count: handoffCount,
        metricLabel: `${handoffCount} Handovers`,
        icon: UserCheck,
        accent: '#0f766e',
        targetTab: 'leads',
        actionLabel: 'View Sales Queue',
        details: 'Pauses AI when human takeover is triggered, alerts your sales team, and syncs canonical lead data.',
        bullets: [
          `Waiting Human Takeover: ${scopedLeads.filter(l => l.human_handover_state === 'waiting_human').length}`,
          `CRM Synced Leads: ${scopedLeads.filter(l => l.crm_sync_status === 'synced').length}`,
          `Won Deals: ${scopedLeads.filter(l => l.stage === 'WON').length}`,
        ],
      },
    }
  }, [selectedCampaign, scopedLeads, scopedAppointments, scopedTasks, publishedFunnels, campaigns, dnaQuery.data])

  const activeNode = nodes[selectedNodeId]
  const ActiveIcon = activeNode.icon

  const renderNodeCard = (node: WorkflowNode) => {
    const Icon = node.icon
    const isSelected = selectedNodeId === node.id
    return (
      <button
        key={node.id}
        type="button"
        onClick={() => setSelectedNodeId(node.id)}
        className={`wf-node-card ${isSelected ? 'selected' : ''} ${node.status === 'Active' ? 'is-active' : ''}`}
      >
        <div className="wf-node-top">
          <div className="wf-node-icon" style={{ background: `${node.accent}18`, color: node.accent }}>
            <Icon size={16} />
          </div>
          <div className="wf-node-titles">
            <span className="wf-node-step">{node.step}</span>
            <strong>{node.title}</strong>
            <small>{node.subtitle}</small>
          </div>
        </div>
        <div className="wf-node-footer">
          <span className="wf-node-cat">{node.category}</span>
          <span className={`wf-node-status ${node.status === 'Active' ? 'active' : 'idle'}`}>
            <span className="wf-status-dot" />
            {node.status} · {node.count}
          </span>
        </div>
      </button>
    )
  }

  return (
    <div className="wf-live-shell">
      {/* Top Toolbar */}
      <div className="wf-toolbar">
        <div className="wf-toolbar-left">
          <span className="live-pulse-dot" />
          <strong className="wf-filename">{businessName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_live_flow</strong>
          <span className="wf-pkg-pill">{packageName.toUpperCase()} · {packageCode}</span>
          {selectedCampaign && (
            <span className="wf-camp-pill">
              <Activity size={12} /> {selectedCampaign.name} ({selectedCampaign.status})
            </span>
          )}
        </div>

        <div className="wf-toolbar-right">
          <select
            aria-label="Filter workflow by campaign"
            className="wf-campaign-select"
            value={selectedCampaignId}
            onChange={e => setSelectedCampaignId(e.target.value)}
          >
            <option value="all">All Workspace Campaigns ({campaigns.length})</option>
            {campaigns.map(c => (
              <option key={c.id} value={c.id}>
                {c.name} [{c.direction} · {c.status}]
              </option>
            ))}
          </select>

          <button type="button" className="wf-tool-btn" onClick={refreshAll} title="Refresh live counts">
            <RefreshCw size={14} />
          </button>

          <div className="wf-zoom-group">
            <button type="button" className="wf-tool-btn" onClick={() => setZoom(z => Math.max(75, z - 10))} title="Zoom out">
              <ZoomOut size={13} />
            </button>
            <span>{zoom}%</span>
            <button type="button" className="wf-tool-btn" onClick={() => setZoom(z => Math.min(120, z + 10))} title="Zoom in">
              <ZoomIn size={13} />
            </button>
            <button type="button" className="wf-tool-btn" onClick={() => setZoom(100)} title="Fit">
              <Maximize2 size={13} /> Fit
            </button>
          </div>

          {onRequestChange && (
            <button type="button" className="site-btn-primary" onClick={onRequestChange} style={{ padding: '6px 12px', fontSize: '12px' }}>
              <SlidersHorizontal size={13} /> Request Change
            </button>
          )}
        </div>
      </div>

      {/* Dotted Live Node Canvas */}
      <div className="wf-canvas-viewport">
        <div className="wf-graph-row" style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'center center' }}>
          {renderNodeCard(nodes.capture)}
          <div className={`wf-connector ${nodes.capture.status === 'Active' ? 'lit' : ''}`} />

          {renderNodeCard(nodes.instant_response)}
          <div className={`wf-connector ${nodes.instant_response.status === 'Active' ? 'lit' : ''}`} />

          {renderNodeCard(nodes.qualification)}

          {/* Split Branch */}
          <div className="wf-branch-split">
            <div className="wf-branch-line top" />
            <div className="wf-branch-line bottom" />
          </div>

          <div className="wf-branch-stack">
            {renderNodeCard(nodes.booking)}
            {renderNodeCard(nodes.followup)}
          </div>

          {/* Merge Branch */}
          <div className="wf-branch-merge">
            <div className="wf-branch-line top" />
            <div className="wf-branch-line bottom" />
          </div>

          {renderNodeCard(nodes.recovery)}
          <div className={`wf-connector ${nodes.recovery.status === 'Active' ? 'lit' : ''}`} />

          {renderNodeCard(nodes.handoff)}
        </div>
      </div>

      {/* Selected Node Live Inspector */}
      <div className="wf-inspector-bar">
        <div className="wf-inspector-main">
          <div className="wf-inspector-meta">
            <span className="wf-inspector-step">{activeNode.step} · {activeNode.category.toUpperCase()}</span>
            <span className="wf-inspector-chip">{activeNode.metricLabel}</span>
            <span className="wf-inspector-chip">{activeNode.status}</span>
          </div>
          <div className="wf-inspector-title-row">
            <ActiveIcon size={18} style={{ color: activeNode.accent }} />
            <h3>{activeNode.title}</h3>
          </div>
          <p>{activeNode.details}</p>
          <div className="wf-inspector-bullets">
            {activeNode.bullets.map(b => (
              <span key={b} className="wf-bullet-pill">{b}</span>
            ))}
          </div>
        </div>

        <div className="wf-inspector-actions">
          {onNavigateTab && (
            <button
              type="button"
              className="site-btn-primary"
              onClick={() => onNavigateTab(activeNode.targetTab)}
            >
              {activeNode.actionLabel} <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Live AI & Workflow Execution Progress */}
      <div className="panel" style={{ padding: '16px', marginTop: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '10px' }}>
          <strong style={{ fontSize: '14px' }}>Live AI &amp; Workflow Progress ({businessName})</strong>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '12px' }}>
            <span className="status-pill pill-purple">Active Workflows: {liveJourneyQuery.data?.summary.active_workflows ?? 0}</span>
            <span className="status-pill pill-green">Completed: {liveJourneyQuery.data?.summary.completed_workflows ?? 0}</span>
            <span className="status-pill pill-rose">Failed: {liveJourneyQuery.data?.summary.failed_workflows ?? 0}</span>
            <span className="status-pill pill-amber">AI Agent Runs: {liveJourneyQuery.data?.summary.agent_runs ?? 0}</span>
          </div>
        </div>
        {(liveJourneyQuery.data?.workflow_executions ?? []).length === 0 && (liveJourneyQuery.data?.agent_executions ?? []).length === 0 ? (
          <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>No AI agent or workflow executions recorded yet for this workspace.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px', fontSize: '12px' }}>
            <div>
              <strong style={{ display: 'block', marginBottom: '6px', color: '#334155' }}>Recent Workflow Executions</strong>
              {(liveJourneyQuery.data?.workflow_executions ?? []).slice(0, 5).map((wf) => (
                <div key={wf.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
                  <span><code>{wf.event_type || 'workflow'}</code></span>
                  <span className="status-pill pill-purple">{wf.state}</span>
                </div>
              ))}
            </div>
            <div>
              <strong style={{ display: 'block', marginBottom: '6px', color: '#334155' }}>Recent AI Agent Activity</strong>
              {(liveJourneyQuery.data?.agent_executions ?? []).slice(0, 5).map((ag) => (
                <div key={ag.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
                  <span><code>{ag.agent_name || 'agent'}</code> ({ag.execution_mode || 'fallback'})</span>
                  <span className="status-pill pill-green">{ag.validation_status || 'validated'}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
