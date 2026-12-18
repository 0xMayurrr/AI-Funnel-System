import { Suspense, lazy, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  LayoutDashboard, Users, Calendar, RefreshCw,
  GitBranch, TrendingUp, Building2, Edit3, Bell, Settings,
  Command, Search, CheckCircle2, Lock, Sparkles, ArrowRight,
  PhoneMissed, ExternalLink, X, Check, Plug, Layers, Activity, Plus
} from 'lucide-react'
import {
  RevenueTrendChart,
  RetentionSegmentedBars,
  LeadsBreakdownCard,
  AcquisitionSourcesDonut,
} from '../components/Charts'
import { PanelSkeleton } from '../components/SkeletonLoader'
import { api } from '../App'

const ClientWorkflowJourney = lazy(() => import('./ClientWorkflowJourney').then(m => ({ default: m.ClientWorkflowJourney })))
const BusinessDnaPanel = lazy(() => import('../components/BusinessDnaPanel').then(m => ({ default: m.BusinessDnaPanel })))
const IntegrationHub = lazy(() => import('../admin/IntegrationHub').then(m => ({ default: m.IntegrationHub })))
const BuildicyCalendarPanel = lazy(() => import('../components/BuildicyCalendarPanel').then(m => ({ default: m.BuildicyCalendarPanel })))
const EmailChannelPanel = lazy(() => import('../components/EmailChannelPanel').then(m => ({ default: m.EmailChannelPanel })))

type ClientTab =
  | 'overview'
  | 'b_calendar'
  | 'business_profile'
  | 'integrations'
  | 'funnels'
  | 'campaigns'
  | 'leads'
  | 'conversations'
  | 'appointments'
  | 'recovery'
  | 'journey'
  | 'performance'
  | 'request_changes'
  | 'notifications'
  | 'team_settings'

type ClientLead = {
  id: string
  name: string
  email: string
  phone: string
  company: string
  service: string
  budget: string
  location: string
  timeline: string
  financing_status: string
  status: string
  stage: string
  recovery_score: number
  recovery_priority: string
  leakage_status: string
  source: string
  assigned_agent_id?: string
  assigned_agent_name: string
  qualification_status?: string
  preferred_channel?: string
  archived_at?: string | null
  is_duplicate?: boolean
  created_at: string
  notes?: string
}

// Leads are loaded from the API — no hardcoded frontend arrays

export function ClientPortal({
  onSignOut,
  onViewWebsite,
}: {
  onSignOut: () => void
  onViewWebsite?: () => void
}) {
  const qc = useQueryClient()
  const [activeTab, setActiveTab] = useState<ClientTab>('overview')
  const [searchQuery, setSearchQuery] = useState('')
  const [leadStageFilter, setLeadStageFilter] = useState('')
  const [leadPage, setLeadPage] = useState(0)
  const [updatingLeadMeta, setUpdatingLeadMeta] = useState(false)
  const [notifCategoryFilter, setNotifCategoryFilter] = useState('')
  const [notifReadFilter, setNotifReadFilter] = useState<'' | 'false' | 'true'>('')
  const [notifPage, setNotifPage] = useState(0)
  const [selectedLeadId, setSelectedLeadId] = useState<string>('')
  const [aptFilter, setAptFilter] = useState<'all' | 'upcoming' | 'completed' | 'missed' | 'rescheduled' | 'cancelled'>('all')
  const [notice, setNotice] = useState('')

  // Change Request State
  const [crCategory, setCrCategory] = useState<'landing_page' | 'funnel_questions' | 'ai_channels' | 'qualification_criteria'>('landing_page')
  const [crTitle, setCrTitle] = useState('')
  const [crDesc, setCrDesc] = useState('')
  const [crPriority, setCrPriority] = useState<'medium' | 'high' | 'urgent'>('high')

  const entitlements = useQuery({
    queryKey: ['workspace-entitlements'],
    queryFn: () =>
      api<{ code: 'starter' | 'growth' | 'scale'; name: string; tagline: string; features: Record<string, boolean> }>('/workspace/entitlements'),
  })

  const leadsQuery = useQuery({
    queryKey: ['client-leads', leadPage, leadStageFilter, searchQuery],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '25', offset: String(leadPage * 25) })
      if (leadStageFilter) params.set('stage', leadStageFilter)
      if (searchQuery.trim()) params.set('q', searchQuery.trim())
      return api<ClientLead[]>(`/leads?${params.toString()}`)
    },
  })

  const appointmentsQuery = useQuery({
    queryKey: ['client-appointments'],
    queryFn: () =>
      api<Array<{ id: string; lead_id: string; lead_name: string; agent_name: string; property_title: string; scheduled_at: string; status: string; meeting_type: string }>>('/appointments'),
  })

  const [aptSearch, setAptSearch] = useState('')
  const [selectedAptId, setSelectedAptId] = useState<string | null>(null)
  const [cfgTimezone, setCfgTimezone] = useState('UTC')
  const [cfgDuration, setCfgDuration] = useState(30)
  const [cfgBuffer, setCfgBuffer] = useState(10)
  const [cfgRequireConfirm, setCfgRequireConfirm] = useState(true)
  const [cfgAllowCancel, setCfgAllowCancel] = useState(true)
  const [cfgAllowReschedule, setCfgAllowReschedule] = useState(true)
  const [cfgSaving, setCfgSaving] = useState(false)

  const bookingConfigQuery = useQuery({
    queryKey: ['client-booking-config'],
    queryFn: async () => {
      const cfg = await api<{
        timezone: string
        booking_url: string
        booking_settings: {
          appointment_duration_minutes: number
          buffer_minutes: number
          require_confirmation: boolean
          allow_cancellation: boolean
          allow_rescheduling: boolean
        }
      }>('/booking/config')
      if (cfg) {
        setCfgTimezone(cfg.timezone || 'UTC')
        setCfgDuration(cfg.booking_settings?.appointment_duration_minutes ?? 30)
        setCfgBuffer(cfg.booking_settings?.buffer_minutes ?? 10)
        setCfgRequireConfirm(cfg.booking_settings?.require_confirmation ?? true)
        setCfgAllowCancel(cfg.booking_settings?.allow_cancellation ?? true)
        setCfgAllowReschedule(cfg.booking_settings?.allow_rescheduling ?? true)
      }
      return cfg
    },
  })

  const availabilityQuery = useQuery({
    queryKey: ['client-booking-availability'],
    queryFn: () =>
      api<Array<{ start_time_utc: string; end_time_utc: string; local_date: string; local_start: string; local_end: string; timezone: string; remaining_capacity: number }>>('/booking/availability?days=5'),
  })

  const selectedAptHistoryQuery = useQuery({
    queryKey: ['client-appointment-history', selectedAptId],
    enabled: Boolean(selectedAptId),
    queryFn: () =>
      api<Array<{ id: string; event_type: string; previous_status?: string | null; new_status?: string | null; reason?: string | null; created_at: string }>>(`/appointments/${selectedAptId}/history`),
  })

  const appointmentRemindersQuery = useQuery({
    queryKey: ['client-appointment-reminders'],
    queryFn: () =>
      api<Array<{
        id: string
        entity_id?: string | null
        run_at: string
        state: string
        payload: Record<string, unknown>
      }>>('/appointments/reminders?limit=25'),
  })

  const overviewQuery = useQuery({
    queryKey: ['client-analytics-overview'],
    queryFn: () =>
      api<{ totalLeads: number; qualifiedLeads: number; unqualifiedLeads: number; confirmedBookings: number; totalPipelineValue?: number; showUpRatePct?: number }>('/analytics/overview'),
  })

  const roiQuery = useQuery({
    queryKey: ['client-recovery-roi'],
    queryFn: () =>
      api<{ recovered_pipeline_formatted: string; leads_recovered_from_leakage: number; no_shows_salvaged: number }>('/analytics/recovery-roi'),
  })

  const funnelsAnalyticsQuery = useQuery({
    queryKey: ['client-funnels-analytics'],
    queryFn: () =>
      api<Array<{ id: string; name: string; slug: string; status: string; views: number; submissions: number; conversionRate: number }>>('/analytics/funnels'),
  })

  const dnaSummaryQuery = useQuery({
    queryKey: ['business-dna', 'client-shell'],
    queryFn: () => api<{ dna?: { business_profile?: { business_name?: string } } }>('/business-dna'),
  })

  const notifications = useQuery({
    queryKey: ['client-notifications', notifPage, notifCategoryFilter, notifReadFilter],
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    queryFn: () => {
      const params = new URLSearchParams({ limit: '25', offset: String(notifPage * 25) })
      if (notifCategoryFilter) params.set('category', notifCategoryFilter)
      if (notifReadFilter) params.set('read', notifReadFilter)
      return api<Array<{
        id: string
        type: string
        category?: string
        title: string
        body: string
        entity_type?: string | null
        entity_id?: string | null
        read: boolean
        created_at: string
      }>>(`/notifications?${params.toString()}`)
    },
  })

  const unreadNotificationsQuery = useQuery({
    queryKey: ['client-notifications-unread-count'],
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    queryFn: () => api<{ unread_count: number }>('/notifications/unread-count'),
  })

  const changeRequests = useQuery({
    queryKey: ['client-change-requests'],
    queryFn: () => api<Array<{ id: string; category: string; title: string; description: string; status: string; priority: string; admin_notes?: string; resolved_at?: string | null; created_at: string }>>('/change-requests'),
  })

  const insightsQuery = useQuery({
    queryKey: ['scale-growth-insights'],
    queryFn: () => api<{ conversation_insights: Array<{ topic: string; frequency_pct: number; impact: string; recommendation: string }>; conversion_optimisations: Array<{ area: string; lift_estimate: string; status: string; summary: string }> }>('/growth/insights'),
    enabled: entitlements.data?.features?.ai_conversation_insights === true,
  })

  const teamQuery = useQuery({
    queryKey: ['client-team'],
    queryFn: () => api<Array<{ id: string; name: string; email: string; role: string; status: string }>>('/team'),
  })

  const billingQuery = useQuery({
    queryKey: ['client-billing'],
    queryFn: () => api<{ usage?: { leads_this_month?: number } }>('/billing/usage'),
  })

  const campaignsQuery = useQuery({
    queryKey: ['client-campaigns'],
    queryFn: () => api<Array<{ id: string; name: string; objective: string; direction: 'inbound' | 'outbound'; channel: string; client_approved: boolean; status: string }>>('/campaigns'),
  })

  const tasksQuery = useQuery({
    queryKey: ['client-tasks'],
    queryFn: () => api<Array<{ id: string; lead_id: string; task_type: string; title: string; description: string; priority: string; status: string; outcome?: string }>>('/tasks'),
  })

  const convIntelQuery = useQuery({
    queryKey: ['client-conversion-intelligence'],
    queryFn: () => api<{ funnel_counts: { enquiries_received: number; qualified: number; booked: number; attended: number; no_shows: number }; findings: Array<{ problem: string; evidence: string; likely_cause: string; impact: string; recommendation: string }> }>('/analytics/conversion-intelligence'),
  })

  const visitorSessionsQuery = useQuery({
    queryKey: ['client-visitor-sessions'],
    queryFn: () => api<Array<{ id: string; session_key: string; utm_source?: string; landing_url?: string; linked_lead_id?: string | null; events: Array<{ event_type: string }> }>>('/visitor-sessions'),
  })

  const [newCampName, setNewCampName] = useState('')
  const [newCampDir, setNewCampDir] = useState<'inbound' | 'outbound'>('outbound')
  const [newCampObj, setNewCampObj] = useState('')
  const [showCreateFunnel, setShowCreateFunnel] = useState(false)
  const [newFunnelName, setNewFunnelName] = useState('')
  const [newFunnelSlug, setNewFunnelSlug] = useState('')
  const [newFunnelHeadline, setNewFunnelHeadline] = useState('')
  const [newFunnelDesc, setNewFunnelDesc] = useState('')
  const [newFunnelFields, setNewFunnelFields] = useState([
    { key: 'name', label: 'Full Name', type: 'text', required: true },
    { key: 'email', label: 'Email', type: 'email', required: true },
    { key: 'phone', label: 'Phone / WhatsApp', type: 'phone', required: false },
    { key: 'service', label: 'How can we help?', type: 'textarea', required: true },
    { key: 'consent', label: 'I consent to be contacted.', type: 'checkbox', required: true },
  ])
  const [showBookModal, setShowBookModal] = useState(false)
  const [bookLeadId, setBookLeadId] = useState('')
  const [bookStart, setBookStart] = useState('')
  const [bookLocation, setBookLocation] = useState('Consultation Call / Office')
  const [leadScoreExplain, setLeadScoreExplain] = useState<Record<string, { score: number; category: string; positive_signals: string[]; risk_signals: string[]; missing_information: string[]; recommended_next_action: string }>>({})
  const [qualifyingLead, setQualifyingLead] = useState(false)

  const funnelsListQuery = useQuery({
    queryKey: ['client-funnels-list'],
    queryFn: () => api<Array<{ id: string; name: string; slug: string; status: string; headline: string; description: string }>>('/funnels'),
  })

  const pkgCode = entitlements.data?.code ?? 'scale'
  const features = entitlements.data?.features ?? {}
  const canWhatsApp = features.whatsapp_ai_conversations ?? true
  const canReactivate = features.ai_lead_reactivation ?? true
  const canInsights = features.ai_conversation_insights ?? true
  const unreadNotifs = unreadNotificationsQuery.data?.unread_count ?? (notifications.data ?? []).filter(n => !n.read).length

  const liveLeads = leadsQuery.data ?? []
  const selectedLead = liveLeads.find(l => l.id === selectedLeadId) ?? liveLeads[0]
  const leadEvaluationsQuery = useQuery({
    queryKey: ['lead-evaluations', selectedLead?.id],
    enabled: Boolean(selectedLead?.id),
    queryFn: () =>
      api<Array<{
        id: string
        qualification_status: string
        classification: string
        score: number
        confidence: number
        score_breakdown: Record<string, number>
        reasons: string[]
        missing_information: string[]
        reasoning_summary: string
        dna_version: number | null
        created_at: string
      }>>(`/leads/${selectedLead!.id}/evaluations`),
  })

  const leadActivitiesQuery = useQuery({
    queryKey: ['lead-activities', selectedLead?.id],
    enabled: Boolean(selectedLead?.id) && activeTab === 'leads',
    queryFn: () =>
      api<Array<{
        id: string
        activity_type?: string
        action?: string
        details: unknown
        actor_type?: string
        actor?: string
        created_at: string
      }>>(`/leads/${selectedLead!.id}/activities?limit=25`),
  })
  const filteredLeads = liveLeads.filter(
    l =>
      l.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (l.company ?? '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (l.service ?? '').toLowerCase().includes(searchQuery.toLowerCase())
  )

  const appointments = (appointmentsQuery.data ?? []).map(a => {
    const rawStatus = (a.status || '').toUpperCase()
    const mappedStatus: 'upcoming' | 'completed' | 'missed' | 'rescheduled' | 'cancelled' =
      rawStatus === 'COMPLETED' || rawStatus === 'VISITED' ? 'completed'
        : rawStatus === 'NO_SHOW' ? 'missed'
        : rawStatus === 'RESCHEDULED' ? 'rescheduled'
        : rawStatus === 'CANCELLED' ? 'cancelled'
        : 'upcoming'
    const dt = new Date(a.scheduled_at)
    const timeLabel = isNaN(dt.getTime()) ? a.scheduled_at : dt.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    return {
      id: a.id,
      leadName: a.lead_name || 'Prospect',
      property: a.property_title || 'Consultation',
      advisor: a.agent_name || 'Assigned Advisor',
      time: timeLabel,
      rawStatus,
      status: mappedStatus,
      channel: a.meeting_type || 'Consultation',
    }
  })

  const filteredAppointments = appointments.filter(a => (aptFilter === 'all' ? true : a.status === aptFilter))

  const triggerNoShowRecovery = async (aptId: string, leadName: string) => {
    try {
      await api(`/appointments/${aptId}/no-show`, { method: 'POST' })
      qc.invalidateQueries({ queryKey: ['client-appointments'] })
      qc.invalidateQueries({ queryKey: ['client-leads'] })
      qc.invalidateQueries({ queryKey: ['client-analytics-overview'] })
      setNotice(`No-show recovery triggered for ${leadName}. Follow-up sequence scheduled.`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to trigger no-show recovery.')
    }
    setTimeout(() => setNotice(''), 4500)
  }

  const triggerReactivation = async () => {
    try {
      const data = await api<{ targeted_count: number; estimated_pipeline: string }>('/growth/reactivation', { method: 'POST' })
      setNotice(`Lead reactivation queued for ${data.targeted_count} dormant leads (${data.estimated_pipeline} pipeline).`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Reactivation requires Scale package.')
    }
    setTimeout(() => setNotice(''), 4500)
  }

  const submitChangeRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await api('/change-requests', {
        method: 'POST',
        body: JSON.stringify({ category: crCategory, title: crTitle, description: crDesc, priority: crPriority }),
      })
      qc.invalidateQueries({ queryKey: ['client-change-requests'] })
      setCrTitle('')
      setCrDesc('')
      setNotice('Change request sent to your Buildicy Growth Engineer.')
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to submit change request.')
    }
    setTimeout(() => setNotice(''), 4000)
  }

  const navItems: Array<{ id: ClientTab; label: string; icon: typeof Command; badge?: string | number }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'business_profile', label: 'Business DNA', icon: Building2 },
    { id: 'integrations', label: 'Connections', icon: Plug },
    { id: 'funnels', label: 'Funnels', icon: Layers, badge: funnelsListQuery.data?.length ?? 0 },
    { id: 'campaigns', label: 'Campaigns', icon: Activity, badge: campaignsQuery.data?.length ?? 0 },
    { id: 'leads', label: 'Leads', icon: Users, badge: liveLeads.length },
    { id: 'appointments', label: 'Bookings', icon: Calendar, badge: appointments.length },
    { id: 'b_calendar', label: 'B Calendar', icon: Sparkles },
    { id: 'recovery', label: 'Follow-ups & Recovery', icon: RefreshCw },
    { id: 'journey', label: 'AI Journey', icon: GitBranch },
    { id: 'performance', label: 'Analytics', icon: TrendingUp },
    { id: 'request_changes', label: 'Request Changes', icon: Edit3 },
    { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadNotifs || undefined },
    { id: 'team_settings', label: 'Team & Settings', icon: Settings },
  ]

  return (
    <div className="swift-shell">
      {/* Left Sidebar matching Swift CRM Purple/White Theme */}
      <aside className="swift-sidebar">
        <div className="swift-brand">
          <span className="brand-mark"><Command size={17} strokeWidth={2.5} /></span>
          <div>
            <strong>buildicy</strong>
            <small>Client Growth Portal</small>
          </div>
        </div>

        <div className="swift-ws-pill">
          <span className="ws-dot">{(dnaSummaryQuery.data?.dna?.business_profile?.business_name ?? 'B').slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{dnaSummaryQuery.data?.dna?.business_profile?.business_name ?? 'Client Workspace'}</strong>
            <small>{entitlements.data?.name ?? 'Scale'} Package</small>
          </div>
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
          <div className="swift-plan-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', marginBottom: '4px' }}>
              <strong>{entitlements.data?.name ?? 'Scale'} Plan</strong>
              <span>{billingQuery.data?.usage?.leads_this_month ?? liveLeads.length} leads</span>
            </div>
            <div className="plan-meter"><span style={{ width: `${Math.min(100, Math.max(10, liveLeads.length * 10))}%` }} /></div>
            <small style={{ color: '#64748b', fontSize: '11px' }}>Operated DFY by Buildicy</small>
          </div>

          <div className="swift-user-pill">
            <span className="swift-avatar">{(sessionStorage.getItem('buildicy_user_email') ?? localStorage.getItem('buildicy_user_email') ?? 'CL').slice(0, 2).toUpperCase()}</span>
            <div>
              <strong>Client Portal</strong>
              <small>{sessionStorage.getItem('buildicy_user_email') ?? localStorage.getItem('buildicy_user_email') ?? 'client@prestigerealty.com'}</small>
            </div>
          </div>
          {onViewWebsite && (
            <button type="button" className="secondary-button full" onClick={onViewWebsite} style={{ fontSize: '12px' }}>
              Buildicy Website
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
            <h1 className="swift-page-title">
              {navItems.find(n => n.id === activeTab)?.label ?? 'Overview'}
            </h1>
            <p className="swift-page-sub">
              Done-For-You AI Growth System · Simulated & live telemetry clearly labeled
            </p>
          </div>
          <div className="swift-topbar-actions">
            <div className="swift-search-box">
              <Search size={14} />
              <input
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search leads or properties..."
              />
            </div>
            <button type="button" className="icon-bell-btn" onClick={() => setActiveTab('notifications')}>
              <Bell size={16} />
              {unreadNotifs > 0 && <span className="bell-dot">{unreadNotifs}</span>}
            </button>
            <button type="button" className="site-btn-primary" onClick={() => setActiveTab('request_changes')}>
              <Edit3 size={14} /> Request Change
            </button>
          </div>
        </header>

        {notice && (
          <div className="dna-notice" style={{ marginBottom: '16px', display: 'flex', justifyContent: 'space-between' }}>
            <span><Check size={15} /> {notice}</span>
            <button type="button" onClick={() => setNotice('')} style={{ background: 'none', border: 0, cursor: 'pointer' }}><X size={14} /></button>
          </div>
        )}

        {/* 1. OVERVIEW */}
        {activeTab === 'overview' && (() => {
          const totalLeads = overviewQuery.data?.totalLeads ?? liveLeads.length
          const qualifiedLeads = overviewQuery.data?.qualifiedLeads ?? liveLeads.filter(l => l.status === 'qualified' || l.status === 'booked').length
          const qualPct = totalLeads > 0 ? Math.round((qualifiedLeads / totalLeads) * 100) : 0
          const confirmedBookings = overviewQuery.data?.confirmedBookings ?? appointments.filter(a => a.status === 'upcoming' || a.status === 'rescheduled').length
          const showUpPct = overviewQuery.data?.showUpRatePct ?? 100
          const pipelineFormatted = roiQuery.data?.recovered_pipeline_formatted ?? '$0'
          const bookedCount = liveLeads.filter(l => l.status === 'booked').length
          const qualOnlyCount = liveLeads.filter(l => l.status === 'qualified').length
          const noShowCount = liveLeads.filter(l => l.stage === 'NO_SHOW' || l.stage === 'RECOVERY_FOLLOW_UP').length
          const disqCount = liveLeads.filter(l => l.status === 'unqualified').length
          const denom = Math.max(liveLeads.length, 1)
          return (
          <div className="swift-stack">
            <div className="swift-kpi-grid">
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Enquiries Captured</span><Users size={16} /></div>
                <strong>{totalLeads}</strong>
                <span className="kpi-pill green">Live workspace total</span>
              </div>
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Qualification Rate</span><Sparkles size={16} /></div>
                <strong>{qualPct}%</strong>
                <span className="kpi-pill green">{qualifiedLeads} qualified</span>
              </div>
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Bookings Confirmed</span><Calendar size={16} /></div>
                <strong>{confirmedBookings}</strong>
                <span className="kpi-pill purple">{showUpPct}% show-up rate</span>
              </div>
              <div className="swift-kpi-card">
                <div className="kpi-head"><span>Active Pipeline</span><RefreshCw size={16} /></div>
                <strong>{pipelineFormatted}</strong>
                <span className="kpi-pill green">Qualified + Recovery</span>
              </div>
            </div>

            {/* Middle Grid: Revenue Chart + Leads Management Breakdown */}
            <div className="swift-overview-mid">
              <RevenueTrendChart title="Qualified Pipeline Value" total={pipelineFormatted} growth="Based on active leads" />
              <LeadsBreakdownCard
                items={[
                  { label: 'Booked', count: bookedCount, pct: Math.round((bookedCount / denom) * 100), color: '#5b21b6' },
                  { label: 'Qualified', count: qualOnlyCount, pct: Math.round((qualOnlyCount / denom) * 100), color: '#7c3aed' },
                  { label: 'Recovering (No-Show)', count: noShowCount, pct: Math.round((noShowCount / denom) * 100), color: '#a78bfa' },
                  { label: 'Disqualified', count: disqCount, pct: Math.round((disqCount / denom) * 100), color: '#ddd6fe' },
                ]}
              />
            </div>

            {/* Bottom Grid: Calendar Strip + Segmented Retention/Recovery Bars */}
            <div className="swift-2col">
              <div className="panel" style={{ padding: '20px' }}>
                <div className="chart-header" style={{ marginBottom: '12px' }}>
                  <h3 className="chart-title">Upcoming Appointments</h3>
                  <button type="button" className="link-btn" onClick={() => setActiveTab('appointments')} style={{ fontSize: '12px' }}>
                    View all <ArrowRight size={12} />
                  </button>
                </div>
                <div className="calendar-week-strip">
                  {[
                    { d: 'Sun', n: 24 },
                    { d: 'Mon', n: 25 },
                    { d: 'Tue', n: 26 },
                    { d: 'Wed', n: 27, active: true },
                    { d: 'Thu', n: 28 },
                    { d: 'Fri', n: 29 },
                    { d: 'Sat', n: 30 },
                  ].map(day => (
                    <div key={day.d} className={`cal-day ${day.active ? 'active' : ''}`}>
                      <small>{day.d}</small>
                      <strong>{day.n}</strong>
                    </div>
                  ))}
                </div>
                <div className="apt-mini-list">
                  {appointments.slice(0, 3).map(a => (
                    <div key={a.id} className="apt-mini-row">
                      <div>
                        <strong>{a.leadName} · {a.property}</strong>
                        <small>{a.time} · Advisor: {a.advisor}</small>
                      </div>
                      <span className={`status-pill ${a.status === 'missed' ? 'pill-rose' : 'pill-purple'}`}>{a.status}</span>
                    </div>
                  ))}
                </div>
              </div>

              <RetentionSegmentedBars title="Show-Up & No-Show Recovery Rate" headline={`${showUpPct}%`} delta="Live appointment tracking" />
            </div>
          </div>
          )
        })()}

        {/* 2. LEADS */}
        {activeTab === 'leads' && (
          <div className="swift-2col-wide">
            <div className="panel" style={{ padding: '18px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Qualified &amp; Captured Leads</h2>
                <select
                  aria-label="Filter leads by stage"
                  value={leadStageFilter}
                  onChange={e => {
                    setLeadStageFilter(e.target.value)
                    setLeadPage(0)
                  }}
                  style={{ fontSize: '12px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value="">All Stages</option>
                  <option value="NEW">New</option>
                  <option value="CONTACTED">Contacted</option>
                  <option value="QUALIFYING">In Progress</option>
                  <option value="QUALIFIED">Qualified</option>
                  <option value="DISQUALIFIED">Disqualified</option>
                  <option value="APPOINTMENT_BOOKED">Booked</option>
                  <option value="VISITED">Attended</option>
                  <option value="NO_SHOW">No Show</option>
                  <option value="RECOVERY_FOLLOW_UP">Follow-up Required</option>
                  <option value="WON">Converted</option>
                  <option value="LOST">Lost</option>
                  <option value="ARCHIVED">Archived</option>
                </select>
              </div>
              {leadsQuery.isLoading && <p style={{ fontSize: '12px', color: '#64748b' }}>Loading persisted leads…</p>}
              {leadsQuery.isError && (
                <p style={{ fontSize: '12px', color: '#dc2626' }}>
                  Unable to load leads: {leadsQuery.error instanceof Error ? leadsQuery.error.message : 'Request failed.'}
                </p>
              )}
              <div className="ws-cards-list">
                {!leadsQuery.isLoading && !leadsQuery.isError && filteredLeads.length === 0 && (
                  <p style={{ fontSize: '12px', color: '#64748b', margin: '8px 0' }}>
                    No leads captured yet. Incoming leads stored in your leads database are automatically evaluated and scored against your approved Business DNA.
                  </p>
                )}
                {filteredLeads.map(l => (
                  <div
                    key={l.id}
                    className={`lead-select-row ${selectedLead?.id === l.id ? 'active' : ''}`}
                    onClick={() => setSelectedLeadId(l.id)}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <strong>{l.name}</strong>
                        <span className="status-pill pill-purple">{l.recovery_score}/100</span>
                      </div>
                      <small>{l.company} · {l.budget} · {l.location}</small>
                    </div>
                    <span className={`status-pill ${l.stage === 'DISQUALIFIED' ? 'pill-rose' : l.stage === 'NO_SHOW' ? 'pill-amber' : 'pill-green'}`}>
                      {l.stage}
                    </span>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px' }}>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={leadPage === 0}
                  onClick={() => setLeadPage(p => Math.max(0, p - 1))}
                >
                  Previous
                </button>
                <small style={{ color: '#64748b' }}>Page {leadPage + 1}</small>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={liveLeads.length < 25}
                  onClick={() => setLeadPage(p => p + 1)}
                >
                  Next
                </button>
              </div>
            </div>

            {selectedLead ? (
            <div className="panel" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '18px' }}>{selectedLead.name}</h2>
                  <small style={{ color: '#64748b' }}>{selectedLead.email} · {selectedLead.phone}</small>
                </div>
                <span className="status-pill pill-purple">Score: {selectedLead.recovery_score}/100</span>
              </div>
              <div className="dna-summary-grid" style={{ marginBottom: '14px' }}>
                <div><small>Budget</small><strong>{selectedLead.budget}</strong></div>
                <div><small>Timeline</small><strong>{selectedLead.timeline}</strong></div>
                <div><small>Financing</small><strong>{selectedLead.financing_status}</strong></div>
              </div>
              <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 8px' }}>
                Source: <strong>{selectedLead.source}</strong> · Created: <strong>{new Date(selectedLead.created_at).toLocaleString()}</strong>
              </p>
              <p style={{ fontSize: '13px', color: '#334155', lineHeight: 1.55 }}>
                <strong>Enquiry &amp; Summary:</strong> {selectedLead.service}
              </p>
              {selectedLead.notes && (
                <p style={{ fontSize: '13px', color: '#475569', background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                  <strong>Advisor Notes:</strong> {selectedLead.notes}
                </p>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '14px', flexWrap: 'wrap' }}>
                <button type="button" className="site-btn-primary" onClick={() => setActiveTab('conversations')}>
                  Open AI Conversation
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={async () => {
                    try {
                      const res = await api<{ output: { score: number; category: string; positive_signals: string[]; risk_signals: string[]; missing_information: string[]; recommended_next_action: string } }>('/ai-agents/lead-scoring/run', {
                        method: 'POST',
                        body: JSON.stringify({
                          leadId: selectedLead.id,
                          input: {
                            budgetNumeric: Number(String(selectedLead.budget || '').replace(/\D/g, '')) || undefined,
                            minimumBudget: 1000000,
                            timelineDays: 30,
                            messagesExchanged: 3,
                            buyingSignals: selectedLead.service ? [selectedLead.service.slice(0, 80)] : [],
                          },
                        }),
                      })
                      setLeadScoreExplain(prev => ({ ...prev, [selectedLead.id]: res.output }))
                      setNotice(`AI Lead Score: ${res.output.score}/100 (${res.output.category})`)
                    } catch (err) {
                      setNotice(err instanceof Error ? err.message : 'Failed to score lead.')
                    }
                  }}
                >
                  Run AI Score
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={qualifyingLead}
                  title="Optional: re-evaluate this lead against your latest approved Business DNA after updating lead info or rules"
                  onClick={async () => {
                    setQualifyingLead(true)
                    try {
                      const res = await api<{ qualification_status?: string; classification: string; score: number; dna_version?: number | null }>(`/leads/${selectedLead.id}/qualify`, { method: 'POST' })
                      qc.invalidateQueries({ queryKey: ['client-leads'] })
                      qc.invalidateQueries({ queryKey: ['lead-evaluations', selectedLead.id] })
                      const statusLabel = (res.qualification_status ?? res.classification).replace(/_/g, ' ')
                      setNotice(`AI Re-evaluation: ${statusLabel} (${res.score}/100)${res.dna_version ? ` · DNA v${res.dna_version}` : ''}`)
                    } catch (err) {
                      setNotice(err instanceof Error ? err.message : 'Failed to re-evaluate lead.')
                    } finally {
                      setQualifyingLead(false)
                    }
                  }}
                >
                  {qualifyingLead ? 'Re-evaluating…' : 'Re-evaluate'}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={async () => {
                    try {
                      await api(`/leads/${selectedLead.id}/conversation/handover`, {
                        method: 'POST',
                        body: JSON.stringify({ reason: `Client requested human handover for ${selectedLead.name}` }),
                      })
                      qc.invalidateQueries({ queryKey: ['client-tasks'] })
                      setNotice(`AI paused for ${selectedLead.name}. Human handover task created.`)
                    } catch (err) {
                      setNotice(err instanceof Error ? err.message : 'Failed to hand over conversation.')
                    }
                  }}
                >
                  Human Handover
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={async () => {
                    try {
                      await api(`/leads/${selectedLead.id}/conversation/resume-ai`, { method: 'POST' })
                      setNotice(`AI assistance resumed for ${selectedLead.name}.`)
                    } catch (err) {
                      setNotice(err instanceof Error ? err.message : 'Failed to resume AI.')
                    }
                  }}
                >
                  Resume AI
                </button>
              </div>

              {/* Business DNA Qualification & Evaluation History */}
              <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <strong style={{ fontSize: '13px' }}>Business DNA Qualification &amp; Score Breakdown</strong>
                  {leadEvaluationsQuery.data?.[0] && (
                    <span className="status-pill pill-purple">
                      {leadEvaluationsQuery.data[0].dna_version ? `DNA v${leadEvaluationsQuery.data[0].dna_version}` : 'No Approved DNA'}
                    </span>
                  )}
                </div>

                {leadEvaluationsQuery.isLoading ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>Loading evaluation history…</p>
                ) : leadEvaluationsQuery.isError ? (
                  <p style={{ fontSize: '12px', color: '#dc2626' }}>Unable to load qualification history.</p>
                ) : !leadEvaluationsQuery.data?.length ? (
                  <p style={{ fontSize: '12px', color: '#64748b', background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                    Automatic AI evaluation is pending or awaiting an approved Business DNA. New enquiries are evaluated automatically; use <strong>Re-evaluate</strong> only after updating lead details or Business DNA.
                  </p>
                ) : (() => {
                  const latest = leadEvaluationsQuery.data[0]
                  const statusTone =
                    latest.qualification_status === 'qualified'
                      ? 'pill-green'
                      : latest.qualification_status === 'disqualified'
                        ? 'pill-rose'
                        : 'pill-amber'
                  const suggestedNextAction =
                    latest.qualification_status === 'qualified'
                      ? 'Ready for booking'
                      : latest.qualification_status === 'needs_more_info'
                        ? 'Collect missing details'
                        : latest.qualification_status === 'disqualified'
                          ? 'Not eligible for normal booking'
                          : 'Review manually'
                  const breakdownEntries: Array<[string, number, number]> = [
                    ['Budget Fit', Number(latest.score_breakdown?.budget_fit ?? 0), 25],
                    ['Service Fit', Number(latest.score_breakdown?.service_fit ?? 0), 20],
                    ['Location Fit', Number(latest.score_breakdown?.location_fit ?? 0), 15],
                    ['Timeline Fit', Number(latest.score_breakdown?.timeline_fit ?? 0), 15],
                    ['Intent Signals', Number(latest.score_breakdown?.intent_signals ?? 0), 15],
                    ['Completeness', Number(latest.score_breakdown?.completeness ?? 0), 10],
                  ]
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className={`status-pill ${statusTone}`}>
                          {latest.qualification_status.replace(/_/g, ' ').toUpperCase()}
                        </span>
                        <span className="status-pill pill-purple">Score: {latest.score}/100</span>
                        <span className="status-pill pill-purple">Next: {suggestedNextAction}</span>
                        <span style={{ fontSize: '12px', color: '#64748b' }}>
                          Confidence: {Math.round((latest.confidence ?? 0) * 100)}%
                          {latest.created_at ? ` · Evaluated ${new Date(latest.created_at).toLocaleString()}` : ''}
                        </span>
                      </div>
                      {latest.reasoning_summary && (
                        <p style={{ margin: 0, fontSize: '12px', color: '#334155', background: '#f8fafc', padding: '8px 10px', borderRadius: '6px' }}>
                          <strong>AI Assessment Summary:</strong> {latest.reasoning_summary}
                        </p>
                      )}

                      <div className="dna-summary-grid">
                        {breakdownEntries.map(([label, val, max]) => (
                          <div key={label}>
                            <small>{label}</small>
                            <strong>{val} / {max}</strong>
                          </div>
                        ))}
                      </div>

                      {latest.reasons?.length > 0 && (
                        <div style={{ fontSize: '12px', color: '#334155', background: '#f8fafc', padding: '10px 12px', borderRadius: '8px' }}>
                          <strong>Qualification Reasons:</strong>
                          <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>
                            {latest.reasons.map((r, i) => <li key={i}>{r}</li>)}
                          </ul>
                        </div>
                      )}

                      {latest.missing_information?.length > 0 && (
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12px' }}>
                          <strong style={{ color: '#b45309' }}>Missing Info:</strong>
                          {latest.missing_information.map(m => (
                            <span key={m} className="status-pill pill-amber">{m}</span>
                          ))}
                        </div>
                      )}

                      {leadEvaluationsQuery.data.length > 1 && (
                        <div style={{ fontSize: '12px', color: '#475569' }}>
                          <strong>Evaluation History ({leadEvaluationsQuery.data.length}):</strong>
                          <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            {leadEvaluationsQuery.data.map(ev => (
                              <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 8px', background: '#f8fafc', borderRadius: '6px' }}>
                                <span>
                                  {ev.qualification_status.replace(/_/g, ' ')} · {ev.score}/100 {ev.dna_version ? `(DNA v${ev.dna_version})` : '(No DNA)'}
                                </span>
                                <small style={{ color: '#64748b' }}>{new Date(ev.created_at).toLocaleString()}</small>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>

              {/* Lifecycle Controls */}
              <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
                <strong style={{ fontSize: '13px', display: 'block', marginBottom: '10px' }}>Lifecycle</strong>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <label style={{ fontSize: '12px', color: '#475569' }}>
                    Stage{' '}
                    <select
                      aria-label="Update lead lifecycle stage"
                      disabled={updatingLeadMeta}
                      value={selectedLead.stage}
                      onChange={async e => {
                        const targetStage = e.target.value
                        setUpdatingLeadMeta(true)
                        try {
                          await api(`/leads/${selectedLead.id}/lifecycle`, {
                            method: 'POST',
                            body: JSON.stringify({ stage: targetStage, reason: 'Updated in Client Portal' }),
                          })
                          qc.invalidateQueries({ queryKey: ['client-leads'] })
                          qc.invalidateQueries({ queryKey: ['lead-activities', selectedLead.id] })
                          qc.invalidateQueries({ queryKey: ['client-analytics-overview'] })
                          setNotice(`Lead stage updated to ${targetStage}`)
                        } catch (err) {
                          setNotice(err instanceof Error ? err.message : 'Unable to update lifecycle stage.')
                        } finally {
                          setUpdatingLeadMeta(false)
                        }
                      }}
                      style={{ fontSize: '12px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginLeft: '4px' }}
                    >
                      <option value="NEW">NEW</option>
                      <option value="CONTACTED">CONTACTED</option>
                      <option value="QUALIFYING">QUALIFYING</option>
                      <option value="QUALIFIED">QUALIFIED</option>
                      <option value="DISQUALIFIED">DISQUALIFIED</option>
                      <option value="NURTURE">NURTURE</option>
                      <option value="APPOINTMENT_BOOKED">APPOINTMENT_BOOKED</option>
                      <option value="VISITED">VISITED</option>
                      <option value="NO_SHOW">NO_SHOW</option>
                      <option value="RECOVERY_FOLLOW_UP">RECOVERY_FOLLOW_UP</option>
                      <option value="RESCHEDULED">RESCHEDULED</option>
                      <option value="WON">WON</option>
                      <option value="LOST">LOST</option>
                      <option value="ARCHIVED">ARCHIVED</option>
                    </select>
                  </label>

                  {selectedLead.stage !== 'ARCHIVED' && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={updatingLeadMeta}
                      onClick={async () => {
                        setUpdatingLeadMeta(true)
                        try {
                          await api(`/leads/${selectedLead.id}/archive`, {
                            method: 'POST',
                            body: JSON.stringify({ reason: 'Archived from Client Portal' }),
                          })
                          qc.invalidateQueries({ queryKey: ['client-leads'] })
                          qc.invalidateQueries({ queryKey: ['lead-activities', selectedLead.id] })
                          setNotice(`Archived ${selectedLead.name}.`)
                        } catch (err) {
                          setNotice(err instanceof Error ? err.message : 'Unable to archive lead.')
                        } finally {
                          setUpdatingLeadMeta(false)
                        }
                      }}
                    >
                      Archive Lead
                    </button>
                  )}
                </div>
              </div>

              {/* Activity History */}
              <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
                <strong style={{ fontSize: '13px', display: 'block', marginBottom: '8px' }}>Activity History</strong>
                {leadActivitiesQuery.isLoading ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>Loading activity history…</p>
                ) : leadActivitiesQuery.isError ? (
                  <p style={{ fontSize: '12px', color: '#dc2626' }}>Unable to load activity history.</p>
                ) : !(leadActivitiesQuery.data?.length) ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>No activity history recorded yet.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                    {leadActivitiesQuery.data.slice(0, 8).map(act => (
                      <div key={act.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 8px', background: '#f8fafc', borderRadius: '6px', gap: '8px' }}>
                        <span>
                          <strong>{act.activity_type ?? act.action ?? 'event'}</strong>
                          {typeof act.details === 'string'
                            ? ` · ${act.details}`
                            : act.details && typeof act.details === 'object' && 'reason' in (act.details as Record<string, unknown>) && (act.details as Record<string, unknown>).reason
                              ? ` · ${String((act.details as Record<string, unknown>).reason)}`
                              : ''}
                        </span>
                        <small style={{ color: '#64748b', whiteSpace: 'nowrap' }}>{new Date(act.created_at).toLocaleString()}</small>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(tasksQuery.data ?? []).filter(t => t.lead_id === selectedLead.id).length > 0 && (
                <div style={{ marginTop: '16px', paddingTop: '12px', borderTop: '1px solid #e2e8f0' }}>
                  <strong style={{ fontSize: '13px', display: 'block', marginBottom: '8px' }}>Follow-Up & Call Outcome Tasks</strong>
                  {(tasksQuery.data ?? []).filter(t => t.lead_id === selectedLead.id).map(task => (
                    <div key={task.id} className="ws-manage-card" style={{ marginBottom: '6px' }}>
                      <div>
                        <strong style={{ fontSize: '12px' }}>{task.title}</strong>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>Status: {task.status} {task.outcome ? `· Outcome: ${task.outcome}` : ''}</div>
                      </div>
                      {task.status !== 'completed' && (
                        <select
                          defaultValue=""
                          onChange={async e => {
                            if (!e.target.value) return
                            try {
                              await api(`/tasks/${task.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ status: 'completed', outcome: e.target.value }),
                              })
                              qc.invalidateQueries({ queryKey: ['client-tasks'] })
                              setNotice(`Task outcome logged: ${e.target.value}`)
                            } catch (err) {
                              setNotice(err instanceof Error ? err.message : 'Failed to log outcome.')
                            }
                          }}
                          style={{ fontSize: '11px', height: '28px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                        >
                          <option value="" disabled>Log call outcome...</option>
                          <option value="contacted">Contacted</option>
                          <option value="interested">Interested</option>
                          <option value="appointment_scheduled">Appointment Scheduled</option>
                          <option value="follow_up_required">Follow-Up Required</option>
                          <option value="not_interested">Not Interested</option>
                          <option value="unreachable">Unreachable</option>
                        </select>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            ) : (
              <div className="panel" style={{ padding: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                <span>Select a lead to view details</span>
              </div>
            )}
          </div>
        )}

        {/* 4A. BUILDICY CALENDAR (B CALENDAR) */}
        {activeTab === 'b_calendar' && (
          <Suspense fallback={<PanelSkeleton />}>
            <BuildicyCalendarPanel
              leads={liveLeads.map((l) => ({ id: l.id, name: l.name }))}
              onOpenStandardBookings={() => setActiveTab('appointments')}
            />
          </Suspense>
        )}

        {/* 4. APPOINTMENTS */}
        {activeTab === 'appointments' && (
          <div className="panel" style={{ padding: '20px' }}>
            <div className="panel-head-row" style={{ marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <h2 style={{ margin: 0, fontSize: '16px' }}>Appointments & Booking Requests</h2>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="search"
                  placeholder="Search bookings…"
                  value={aptSearch}
                  onChange={e => setAptSearch(e.target.value)}
                  style={{ fontSize: '12px', padding: '5px 10px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
                <div className="seg-tabs" style={{ marginBottom: 0 }}>
                  {(['all', 'upcoming', 'completed', 'missed', 'rescheduled', 'cancelled'] as const).map(f => (
                    <button key={f} type="button" className={`seg-tab ${aptFilter === f ? 'active' : ''}`} onClick={() => setAptFilter(f)}>
                      {f.charAt(0).toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="site-btn-primary"
                  style={{ fontSize: '12px', padding: '6px 12px' }}
                  onClick={() => {
                    setBookLeadId(selectedLead?.id ?? liveLeads[0]?.id ?? '')
                    setShowBookModal(true)
                  }}
                >
                  <Plus size={14} /> Request Manual Booking
                </button>
              </div>
            </div>
            <table className="swift-table">
              <thead>
                <tr><th>Prospect</th><th>Property / Service</th><th>Advisor</th><th>Scheduled Time</th><th>Status</th><th>Action</th></tr>
              </thead>
              <tbody>
                {filteredAppointments
                  .filter(a => !aptSearch.trim() || [a.leadName, a.property, a.rawStatus].some(v => String(v).toLowerCase().includes(aptSearch.trim().toLowerCase())))
                  .map(a => (
                  <tr key={a.id}>
                    <td><strong>{a.leadName}</strong></td>
                    <td>{a.property}</td>
                    <td>{a.advisor}</td>
                    <td>{a.time}</td>
                    <td><span className={`status-pill ${a.status === 'missed' ? 'pill-rose' : a.rawStatus === 'PENDING' ? 'pill-amber' : a.status === 'completed' ? 'pill-green' : 'pill-purple'}`}>{a.rawStatus}</span></td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        {a.rawStatus === 'PENDING' && (
                          <button
                            type="button"
                            className="site-btn-primary"
                            style={{ fontSize: '11px', padding: '4px 8px' }}
                            onClick={async () => {
                              await api(`/appointments/${a.id}/confirm`, { method: 'POST' })
                              qc.invalidateQueries({ queryKey: ['client-appointments'] })
                              setNotice(`Confirmed appointment for ${a.leadName}.`)
                            }}
                          >
                            Confirm
                          </button>
                        )}
                        {a.status === 'upcoming' && (
                          <button
                            type="button"
                            className="secondary-button"
                            style={{ fontSize: '11px', padding: '4px 8px' }}
                            onClick={async () => {
                              await api(`/appointments/${a.id}/visited`, { method: 'POST' })
                              qc.invalidateQueries({ queryKey: ['client-appointments'] })
                              qc.invalidateQueries({ queryKey: ['client-appointment-reminders'] })
                              setNotice(`Marked ${a.leadName} as attended.`)
                            }}
                          >
                            Attended
                          </button>
                        )}
                        {a.status === 'missed' && (
                          <button type="button" className="site-btn-primary" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => triggerNoShowRecovery(a.id, a.leadName)}>
                            Recover No-Show
                          </button>
                        )}
                        {a.status === 'upcoming' && (
                          <button
                            type="button"
                            className="secondary-button"
                            style={{ fontSize: '11px', padding: '4px 8px' }}
                            onClick={async () => {
                              await api(`/appointments/${a.id}/no-show`, { method: 'POST' })
                              qc.invalidateQueries({ queryKey: ['client-appointments'] })
                              qc.invalidateQueries({ queryKey: ['client-appointment-reminders'] })
                              setNotice(`Marked ${a.leadName} as no-show.`)
                            }}
                          >
                            No-Show
                          </button>
                        )}
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ fontSize: '11px', padding: '4px 8px' }}
                          onClick={() => setSelectedAptId(selectedAptId === a.id ? null : a.id)}
                        >
                          History
                        </button>
                        {a.status === 'upcoming' && (
                          <button
                            type="button"
                            className="secondary-button"
                            style={{ fontSize: '11px', padding: '4px 8px' }}
                            onClick={async () => {
                              await api(`/appointments/${a.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: 'Cancelled by client' }) })
                              qc.invalidateQueries({ queryKey: ['client-appointments'] })
                              qc.invalidateQueries({ queryKey: ['client-appointment-reminders'] })
                              qc.invalidateQueries({ queryKey: ['client-booking-availability'] })
                              setNotice(`Cancelled appointment for ${a.leadName}.`)
                            }}
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ marginTop: '18px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
              <strong style={{ fontSize: '13px', display: 'block', marginBottom: '8px' }}>Scheduled Appointment Reminders</strong>
              {appointmentRemindersQuery.isLoading ? (
                <p style={{ fontSize: '12px', color: '#64748b' }}>Loading scheduled reminders…</p>
              ) : !(appointmentRemindersQuery.data?.length) ? (
                <p style={{ fontSize: '12px', color: '#64748b' }}>No upcoming reminders scheduled.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
                  {appointmentRemindersQuery.data.slice(0, 10).map(rem => (
                    <div key={rem.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: '#f8fafc', borderRadius: '6px', gap: '8px' }}>
                      <span>
                        <strong>{String(rem.payload?.reminder_kind ?? 'reminder').replace(/_/g, ' ')}</strong>
                        {rem.payload?.lead_name ? ` · ${String(rem.payload.lead_name)}` : ''}
                        {rem.payload?.appointment_timezone ? ` (${String(rem.payload.appointment_timezone)})` : ''}
                      </span>
                      <span style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <small style={{ color: '#64748b' }}>{new Date(rem.run_at).toLocaleString()}</small>
                        <span className={`status-pill ${rem.state === 'cancelled' || rem.state === 'failed' ? 'pill-rose' : rem.state === 'succeeded' ? 'pill-green' : 'pill-purple'}`}>
                          {rem.state}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {selectedAptId && (
              <div style={{ marginTop: '18px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <strong style={{ fontSize: '13px' }}>Appointment History ({selectedAptId})</strong>
                  <button type="button" className="secondary-button" style={{ fontSize: '11px', padding: '3px 8px' }} onClick={() => setSelectedAptId(null)}>Close</button>
                </div>
                {selectedAptHistoryQuery.isLoading ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>Loading appointment history…</p>
                ) : !(selectedAptHistoryQuery.data?.length) ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>No history entries recorded yet.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
                    {selectedAptHistoryQuery.data.map(h => (
                      <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: '#f8fafc', borderRadius: '6px' }}>
                        <span><strong>{h.event_type}</strong> {h.previous_status ? `(${h.previous_status} → ${h.new_status})` : h.new_status ? `(${h.new_status})` : ''} {h.reason ? `· ${h.reason}` : ''}</span>
                        <small style={{ color: '#64748b' }}>{new Date(h.created_at).toLocaleString()}</small>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div style={{ marginTop: '18px', paddingTop: '14px', borderTop: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
              <div>
                <strong style={{ fontSize: '13px', display: 'block', marginBottom: '8px' }}>Available Time Slots (Next 5 Days)</strong>
                {availabilityQuery.isLoading ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>Calculating available slots…</p>
                ) : !(availabilityQuery.data?.length) ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>No open slots in the next 5 days.</p>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {availabilityQuery.data.slice(0, 12).map(slot => (
                      <span key={slot.start_time_utc} style={{ fontSize: '11px', padding: '4px 8px', background: '#f1f5f9', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                        {slot.local_date} {slot.local_start}–{slot.local_end} ({slot.timezone})
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <strong style={{ fontSize: '13px', display: 'block', marginBottom: '8px' }}>Booking Configuration</strong>
                {bookingConfigQuery.isLoading ? (
                  <p style={{ fontSize: '12px', color: '#64748b' }}>Loading booking settings…</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
                      <label>Timezone
                        <input type="text" value={cfgTimezone} onChange={e => setCfgTimezone(e.target.value)} style={{ width: '100%', padding: '4px 6px', borderRadius: '6px', border: '1px solid #cbd5e1' }} />
                      </label>
                      <label>Duration (min)
                        <input type="number" min={5} max={480} value={cfgDuration} onChange={e => setCfgDuration(Number(e.target.value))} style={{ width: '100%', padding: '4px 6px', borderRadius: '6px', border: '1px solid #cbd5e1' }} />
                      </label>
                      <label>Buffer (min)
                        <input type="number" min={0} max={180} value={cfgBuffer} onChange={e => setCfgBuffer(Number(e.target.value))} style={{ width: '100%', padding: '4px 6px', borderRadius: '6px', border: '1px solid #cbd5e1' }} />
                      </label>
                    </div>
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <input type="checkbox" checked={cfgRequireConfirm} onChange={e => setCfgRequireConfirm(e.target.checked)} /> Require confirmation
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <input type="checkbox" checked={cfgAllowCancel} onChange={e => setCfgAllowCancel(e.target.checked)} /> Allow cancellation
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <input type="checkbox" checked={cfgAllowReschedule} onChange={e => setCfgAllowReschedule(e.target.checked)} /> Allow rescheduling
                      </label>
                    </div>
                    <div>
                      <button
                        type="button"
                        className="site-btn-primary"
                        disabled={cfgSaving}
                        style={{ fontSize: '12px', padding: '5px 12px' }}
                        onClick={async () => {
                          setCfgSaving(true)
                          try {
                            await api('/booking/config', {
                              method: 'PUT',
                              body: JSON.stringify({
                                timezone: cfgTimezone,
                                booking_settings: {
                                  appointment_duration_minutes: cfgDuration,
                                  buffer_minutes: cfgBuffer,
                                  require_confirmation: cfgRequireConfirm,
                                  allow_cancellation: cfgAllowCancel,
                                  allow_rescheduling: cfgAllowReschedule,
                                },
                              }),
                            })
                            qc.invalidateQueries({ queryKey: ['client-booking-config'] })
                            qc.invalidateQueries({ queryKey: ['client-booking-availability'] })
                            setNotice('Booking configuration saved.')
                          } catch (err) {
                            setNotice(err instanceof Error ? err.message : 'Unable to save booking configuration.')
                          } finally {
                            setCfgSaving(false)
                          }
                        }}
                      >
                        {cfgSaving ? 'Saving…' : 'Save Booking Settings'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 5. FOLLOW-UPS & RECOVERY */}
        {activeTab === 'recovery' && (
          <div className="swift-2col">
            <div className="panel" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <h2 style={{ margin: 0, fontSize: '16px' }}><PhoneMissed size={16} style={{ verticalAlign: '-3px' }} /> AI No-show Recovery</h2>
                <span className="status-pill pill-green">Included in {pkgCode.toUpperCase()}</span>
              </div>
              <p style={{ fontSize: '13px', color: '#64748b' }}>
                Automatically follows up when a prospect misses a booked slot and dispatches fresh calendar availability.
              </p>
              <div className="ws-cards-list">
                {appointments.filter(a => a.status === 'missed' || a.status === 'rescheduled').map(a => (
                  <div key={a.id} className="ws-manage-card">
                    <div>
                      <strong>{a.leadName}</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>{a.property} · {a.time}</small>
                    </div>
                    {a.status === 'missed' ? (
                      <button type="button" className="site-btn-primary" onClick={() => triggerNoShowRecovery(a.id, a.leadName)}>
                        Send Recovery Follow-up
                      </button>
                    ) : (
                      <span className="status-pill pill-green">Recovered & Rescheduled</span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <h2 style={{ margin: 0, fontSize: '16px' }}><RefreshCw size={16} style={{ verticalAlign: '-3px' }} /> AI Lead Reactivation</h2>
                <span className={`status-pill ${canReactivate ? 'pill-purple' : 'pill-amber'}`}>
                  {canReactivate ? 'Scale Active' : 'Scale Exclusive'}
                </span>
              </div>
              {canReactivate ? (
                <>
                  <p style={{ fontSize: '13px', color: '#64748b' }}>
                    Re-engage dormant or stalled buyers in your database with personalized off-market updates.
                  </p>
                  <div className="dna-summary-grid" style={{ marginBottom: '14px' }}>
                    <div><small>Dormant Pool</small><strong>14 High-Intent Leads</strong></div>
                    <div><small>Est. Pipeline</small><strong>$6.4M</strong></div>
                  </div>
                  <button type="button" className="site-btn-primary" onClick={triggerReactivation}>
                    Launch Reactivation Wave (Demo Simulation)
                  </button>
                </>
              ) : (
                <div className="entitlement-lock">
                  <Lock size={18} />
                  <div>
                    <strong>Available on Scale Package</strong>
                    <p>AI Lead Reactivation is exclusive to Scale. Ask your Buildicy account manager to upgrade.</p>
                  </div>
                </div>
              )}
              {selectedLead && leadScoreExplain[selectedLead.id] && (
                <div style={{ marginTop: '14px', padding: '12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '12px' }}>
                  <strong>AI Score Breakdown: {leadScoreExplain[selectedLead.id].score}/100 ({leadScoreExplain[selectedLead.id].category})</strong>
                  <div style={{ marginTop: '4px', color: '#15803d' }}>Positive: {leadScoreExplain[selectedLead.id].positive_signals.join(', ') || 'None'}</div>
                  <div style={{ color: '#b45309' }}>Risks: {leadScoreExplain[selectedLead.id].risk_signals.join(', ') || 'None'}</div>
                  <div style={{ color: '#475569' }}>Missing: {leadScoreExplain[selectedLead.id].missing_information.join(', ') || 'None'}</div>
                  <div style={{ marginTop: '4px', color: '#0f172a' }}>Next Action: {leadScoreExplain[selectedLead.id].recommended_next_action}</div>
                </div>
              )}
            </div>

            <div className="panel" style={{ padding: '20px', gridColumn: '1 / -1' }}>
              <h2 style={{ margin: '0 0 10px', fontSize: '16px' }}>Inbound & Outbound Campaigns (Approval Controlled)</h2>
              <form
                onSubmit={async e => {
                  e.preventDefault()
                  if (!newCampName.trim()) return
                  try {
                    await api('/campaigns', {
                      method: 'POST',
                      body: JSON.stringify({ name: newCampName, direction: newCampDir, objective: newCampObj || 'Lead conversion campaign', channel: 'whatsapp' }),
                    })
                    qc.invalidateQueries({ queryKey: ['client-campaigns'] })
                    setNewCampName('')
                    setNewCampObj('')
                    setNotice('Campaign created as draft.')
                  } catch (err) {
                    setNotice(err instanceof Error ? err.message : 'Failed to create campaign.')
                  }
                }}
                style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}
              >
                <input required value={newCampName} onChange={e => setNewCampName(e.target.value)} placeholder="Campaign name..." style={{ flex: 1, minWidth: '180px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
                <select value={newCampDir} onChange={e => setNewCampDir(e.target.value as 'inbound' | 'outbound')} style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                  <option value="inbound">Inbound</option>
                  <option value="outbound">Outbound (Requires Approval)</option>
                </select>
                <input value={newCampObj} onChange={e => setNewCampObj(e.target.value)} placeholder="Objective..." style={{ flex: 1, minWidth: '180px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
                <button type="submit" className="site-btn-primary">Create Campaign</button>
              </form>
              <div className="ws-cards-list">
                {(campaignsQuery.data ?? []).map(cm => (
                  <div key={cm.id} className="ws-manage-card">
                    <div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <span className="status-pill pill-purple">{cm.direction}</span>
                        <strong>{cm.name}</strong>
                        <span className={`status-pill ${cm.status === 'active' ? 'pill-green' : 'pill-amber'}`}>{cm.status}</span>
                      </div>
                      <small style={{ color: '#64748b' }}>{cm.objective} · {cm.channel} · {cm.client_approved ? 'Client Approved' : 'Awaiting Approval'}</small>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      {!cm.client_approved && (
                        <button
                          type="button"
                          className="site-btn-primary"
                          style={{ fontSize: '11px', padding: '5px 10px' }}
                          onClick={async () => {
                            await api(`/campaigns/${cm.id}/approve`, { method: 'POST' })
                            qc.invalidateQueries({ queryKey: ['client-campaigns'] })
                            setNotice(`Approved & activated ${cm.name}.`)
                          }}
                        >
                          Approve & Start
                        </button>
                      )}
                      {cm.client_approved && (
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ fontSize: '11px', padding: '5px 10px' }}
                          onClick={async () => {
                            await api(`/campaigns/${cm.id}/status`, { method: 'POST', body: JSON.stringify({ status: cm.status === 'active' ? 'paused' : 'active' }) })
                            qc.invalidateQueries({ queryKey: ['client-campaigns'] })
                          }}
                        >
                          {cm.status === 'active' ? 'Pause' : 'Resume'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 6. AI JOURNEY */}
        {activeTab === 'journey' && (
          <Suspense fallback={<PanelSkeleton rows={4} title="Loading AI Journey" />}>
            <ClientWorkflowJourney
              onRequestChange={() => setActiveTab('request_changes')}
              onNavigateTab={tab => setActiveTab(tab)}
            />
          </Suspense>
        )}

        {/* 7. PERFORMANCE */}
        {activeTab === 'performance' && (
          <div className="swift-stack">
            <div className="swift-2col">
              {(() => {
                const perfTotalLeads = overviewQuery.data?.totalLeads ?? liveLeads.length
                const perfQualLeads = overviewQuery.data?.qualifiedLeads ?? liveLeads.filter(l => l.status === 'qualified' || l.status === 'booked').length
                const perfQualPct = perfTotalLeads > 0 ? Math.round((perfQualLeads / perfTotalLeads) * 100) : 0
                const perfPipelineVal = overviewQuery.data?.totalPipelineValue ?? 0
                const perfPipelineFormatted = perfPipelineVal >= 1_000_000 ? `$${(perfPipelineVal / 1_000_000).toFixed(1)}M` : perfPipelineVal > 0 ? `$${(perfPipelineVal / 1000).toFixed(0)}K` : `${perfTotalLeads} leads`
                return (
                  <RevenueTrendChart
                    title="Funnel Conversion & Revenue Trend"
                    total={perfPipelineFormatted}
                    growth={`${perfTotalLeads} leads · ${perfQualPct}% qualification rate`}
                  />
                )
              })()}
              <AcquisitionSourcesDonut />
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '16px' }}>AI Conversation Insights & Conversion Optimisation</h2>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                    Deep objection pattern mining and funnel lift recommendations.
                  </p>
                </div>
                <span className={`status-pill ${canInsights ? 'pill-purple' : 'pill-amber'}`}>
                  {canInsights ? 'Scale Exclusive Active' : 'Scale Package Required'}
                </span>
              </div>

              {canInsights && insightsQuery.data ? (
                <div className="swift-2col">
                  <div>
                    <h4 style={{ margin: '0 0 8px' }}>Conversation Insights</h4>
                    {(insightsQuery.data.conversation_insights as Array<{ topic: string; frequency_pct: number; recommendation: string }>).map(item => (
                      <div key={item.topic} className="ws-manage-card" style={{ marginBottom: '8px' }}>
                        <div>
                          <strong>{item.topic} ({item.frequency_pct}%)</strong>
                          <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#475569' }}>{item.recommendation}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div>
                    <h4 style={{ margin: '0 0 8px' }}>Conversion Optimisation</h4>
                    {(insightsQuery.data.conversion_optimisations as Array<{ area: string; lift_estimate: string; summary: string }>).map(opt => (
                      <div key={opt.area} className="ws-manage-card" style={{ marginBottom: '8px' }}>
                        <div>
                          <strong>{opt.area} <span className="status-pill pill-green">{opt.lift_estimate}</span></strong>
                          <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#475569' }}>{opt.summary}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="entitlement-lock">
                  <Lock size={18} />
                  <div>
                    <strong>Scale Package Exclusive</strong>
                    <p>AI Conversation Insights and Conversion Optimisation are unlocked on the Scale package.</p>
                  </div>
                </div>
              )}
              {selectedLead && leadScoreExplain[selectedLead.id] && (
                <div style={{ marginTop: '14px', padding: '12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '12px' }}>
                  <strong>AI Score Breakdown: {leadScoreExplain[selectedLead.id].score}/100 ({leadScoreExplain[selectedLead.id].category})</strong>
                  <div style={{ marginTop: '4px', color: '#15803d' }}>Positive: {leadScoreExplain[selectedLead.id].positive_signals.join(', ') || 'None'}</div>
                  <div style={{ color: '#b45309' }}>Risks: {leadScoreExplain[selectedLead.id].risk_signals.join(', ') || 'None'}</div>
                  <div style={{ color: '#475569' }}>Missing: {leadScoreExplain[selectedLead.id].missing_information.join(', ') || 'None'}</div>
                  <div style={{ marginTop: '4px', color: '#0f172a' }}>Next Action: {leadScoreExplain[selectedLead.id].recommended_next_action}</div>
                </div>
              )}
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>Persisted Funnel Diagnostics (Conversion Intelligence)</h3>
              {convIntelQuery.data && (
                <>
                  <div className="dna-summary-grid" style={{ marginBottom: '12px' }}>
                    <div><small>Enquiries</small><strong>{convIntelQuery.data.funnel_counts.enquiries_received}</strong></div>
                    <div><small>Qualified</small><strong>{convIntelQuery.data.funnel_counts.qualified}</strong></div>
                    <div><small>Booked</small><strong>{convIntelQuery.data.funnel_counts.booked}</strong></div>
                    <div><small>No-Shows</small><strong>{convIntelQuery.data.funnel_counts.no_shows}</strong></div>
                  </div>
                  {convIntelQuery.data.findings.map((f, idx) => (
                    <div key={idx} className="ws-manage-card" style={{ marginBottom: '8px' }}>
                      <div>
                        <strong>{f.problem}</strong>
                        <p style={{ margin: '4px 0', fontSize: '12px', color: '#475569' }}>Evidence: {f.evidence} · Likely cause: {f.likely_cause}</p>
                        <small style={{ color: '#0f766e' }}>Recommendation: {f.recommendation}</small>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <h3 style={{ margin: '0 0 12px', fontSize: '15px' }}>Active DFY Public Funnels</h3>
              <div className="ws-cards-list">
                {(funnelsAnalyticsQuery.data ?? []).map(f => (
                  <div key={f.slug} className="ws-manage-card">
                    <div>
                      <strong>{f.name}</strong>
                      <small style={{ display: 'block', color: '#64748b' }}>/public/{f.slug} · {f.views} views · {f.conversionRate}% conversion</small>
                    </div>
                    <a href={`/public/${f.slug}`} target="_blank" rel="noreferrer" className="secondary-button" style={{ textDecoration: 'none', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      Preview Funnel <ExternalLink size={12} />
                    </a>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 8. BUSINESS PROFILE (Business DNA) */}
        {activeTab === 'business_profile' && (
          <Suspense fallback={<PanelSkeleton rows={6} title="Loading Business DNA" />}>
            <BusinessDnaPanel
              mode="client"
              workspaceId={sessionStorage.getItem('buildicy_workspace_id') ?? localStorage.getItem('buildicy_workspace_id') ?? undefined}
            />
          </Suspense>
        )}

        {/* 8B. CONNECTIONS & INTEGRATIONS */}
        {activeTab === 'integrations' && (
          <div className="swift-stack">
            <Suspense fallback={<PanelSkeleton rows={4} title="Loading Integrations" />}>
              <IntegrationHub workspaceId={sessionStorage.getItem('buildicy_workspace_id') ?? localStorage.getItem('buildicy_workspace_id') ?? '00000000-0000-4000-8000-000000000001'} />
              <EmailChannelPanel />
            </Suspense>
            <div className="panel" style={{ padding: '20px' }}>
              <h3 style={{ margin: '0 0 8px', fontSize: '15px' }}>Calendar & Email Provider Status</h3>
              <div className="dna-summary-grid">
                <div><small>Google Calendar (Mode A)</small><strong>Not Connected (Manual Mode B Active)</strong></div>
                <div><small>Transactional Email (Resend)</small><strong>Configured via Server Env</strong></div>
                <div><small>Anonymous Visitor Sessions</small><strong>{(visitorSessionsQuery.data ?? []).length} recorded</strong></div>
              </div>
            </div>
          </div>
        )}

        {/* 8C. FUNNELS */}
        {activeTab === 'funnels' && (
          <div className="panel" style={{ padding: '20px' }}>
            <div className="panel-head-row" style={{ marginBottom: '14px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '16px' }}>Inbound & Outbound Funnels</h2>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>Create, publish, pause, and preview lead capture funnels.</p>
              </div>
              <button type="button" className="site-btn-primary" onClick={() => setShowCreateFunnel(true)}>
                <Plus size={14} /> Create Funnel
              </button>
            </div>
            <div className="table-wrap">
              <table className="swift-table">
                <thead>
                  <tr><th>Funnel</th><th>Slug</th><th>Views / Conv</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {(funnelsListQuery.data ?? []).map(f => {
                    const m = (funnelsAnalyticsQuery.data ?? []).find(x => x.id === f.id)
                    const analyticsRow = (funnelsAnalyticsQuery.data ?? []).find(x => x.slug === f.slug)
                    return (
                      <tr key={f.id}>
                        <td><strong>{f.name}</strong><div style={{ fontSize: '11px', color: '#64748b' }}>{f.headline || analyticsRow?.name || <span style={{ color: '#94a3b8' }}>No headline set</span>}</div></td>
                        <td><code>/public/{f.slug}</code></td>
                        <td style={{ fontSize: '12px' }}>{analyticsRow ? `${analyticsRow.views} views · ${analyticsRow.submissions} leads (${analyticsRow.conversionRate}%)` : m ? `${m.views} views · ${m.submissions} leads (${m.conversionRate}%)` : '—'}</td>
                        <td><span className={`status-pill ${f.status === 'published' ? 'pill-green' : 'pill-amber'}`}>{f.status}</span></td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="secondary-button"
                              style={{ fontSize: '11px', padding: '4px 8px' }}
                              onClick={async () => {
                                await api(`/funnels/${f.id}/${f.status === 'published' ? 'deactivate' : 'publish'}`, { method: 'POST' })
                                qc.invalidateQueries({ queryKey: ['client-funnels-list'] })
                                qc.invalidateQueries({ queryKey: ['client-funnels-analytics'] })
                                setNotice(`Funnel ${f.status === 'published' ? 'deactivated' : 'published'}.`)
                              }}
                            >
                              {f.status === 'published' ? 'Deactivate' : 'Publish'}
                            </button>
                            <a href={`/public/${f.slug}`} target="_blank" rel="noreferrer" className="secondary-button" style={{ fontSize: '11px', padding: '4px 8px', textDecoration: 'none' }}>
                              Preview
                            </a>
                            <button
                              type="button"
                              className="secondary-button"
                              style={{ fontSize: '11px', padding: '4px 8px', color: '#ef4444', borderColor: '#ef4444' }}
                              onClick={async () => {
                                if (!confirm(`Delete "${f.name}"? This cannot be undone.`)) return
                                await api(`/funnels/${f.id}`, { method: 'DELETE' })
                                qc.invalidateQueries({ queryKey: ['client-funnels-list'] })
                                qc.invalidateQueries({ queryKey: ['client-funnels-analytics'] })
                                setNotice('Funnel deleted.')
                              }}
                            >
                              Delete
                            </button>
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

        {/* 8D. CAMPAIGNS */}
        {activeTab === 'campaigns' && (
          <div className="panel" style={{ padding: '20px' }}>
            <h2 style={{ margin: '0 0 6px', fontSize: '16px' }}>Inbound & Outbound Campaigns</h2>
            <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#64748b' }}>
              Outbound campaigns require explicit client approval before activation or dispatch.
            </p>
            <form
              onSubmit={async e => {
                e.preventDefault()
                if (!newCampName.trim()) return
                try {
                  await api('/campaigns', {
                    method: 'POST',
                    body: JSON.stringify({ name: newCampName, direction: newCampDir, objective: newCampObj || 'Lead conversion campaign', channel: 'whatsapp' }),
                  })
                  qc.invalidateQueries({ queryKey: ['client-campaigns'] })
                  setNewCampName('')
                  setNewCampObj('')
                  setNotice('Campaign created as draft.')
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to create campaign.')
                }
              }}
              style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}
            >
              <input required value={newCampName} onChange={e => setNewCampName(e.target.value)} placeholder="Campaign name..." style={{ flex: 1, minWidth: '180px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
              <select value={newCampDir} onChange={e => setNewCampDir(e.target.value as 'inbound' | 'outbound')} style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                <option value="inbound">Inbound</option>
                <option value="outbound">Outbound (Requires Approval)</option>
              </select>
              <input value={newCampObj} onChange={e => setNewCampObj(e.target.value)} placeholder="Objective..." style={{ flex: 1, minWidth: '180px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
              <button type="submit" className="site-btn-primary">Create Campaign</button>
            </form>
            <div className="ws-cards-list">
              {(campaignsQuery.data ?? []).map(cm => (
                <div key={cm.id} className="ws-manage-card">
                  <div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className="status-pill pill-purple">{cm.direction}</span>
                      <strong>{cm.name}</strong>
                      <span className={`status-pill ${cm.status === 'active' ? 'pill-green' : 'pill-amber'}`}>{cm.status}</span>
                    </div>
                    <small style={{ color: '#64748b' }}>{cm.objective} · {cm.channel} · {cm.client_approved ? 'Client Approved' : 'Awaiting Approval'}</small>
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {!cm.client_approved && (
                      <button
                        type="button"
                        className="site-btn-primary"
                        style={{ fontSize: '11px', padding: '5px 10px' }}
                        onClick={async () => {
                          await api(`/campaigns/${cm.id}/approve`, { method: 'POST' })
                          qc.invalidateQueries({ queryKey: ['client-campaigns'] })
                          setNotice(`Approved & activated ${cm.name}.`)
                        }}
                      >
                        Approve & Start
                      </button>
                    )}
                    {cm.client_approved && (
                      <>
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ fontSize: '11px', padding: '5px 10px' }}
                          onClick={async () => {
                            await api(`/campaigns/${cm.id}/status`, { method: 'POST', body: JSON.stringify({ status: cm.status === 'active' ? 'paused' : 'active' }) })
                            qc.invalidateQueries({ queryKey: ['client-campaigns'] })
                          }}
                        >
                          {cm.status === 'active' ? 'Pause' : 'Resume'}
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ fontSize: '11px', padding: '5px 10px' }}
                          onClick={async () => {
                            const res = await api<{ delivery_mode: string; dispatched_count: number }>(`/campaigns/${cm.id}/dispatch`, { method: 'POST' })
                            setNotice(`Dispatched (${res.delivery_mode}): ${res.dispatched_count} eligible leads.`)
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

        {/* 9. REQUEST CHANGES */}
        {activeTab === 'request_changes' && (
          <div className="swift-2col">
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 6px', fontSize: '16px' }}>Request a System or Funnel Change</h2>
              <p style={{ margin: '0 0 16px', fontSize: '13px', color: '#64748b' }}>
                Need a new headline, updated qualifying question, or AI behavior adjustment? Tell our team—we handle the technical implementation.
              </p>
              <form onSubmit={submitChangeRequest} className="dna-form-section">
                <label>Category
                  <select value={crCategory} onChange={e => setCrCategory(e.target.value as typeof crCategory)}>
                    <option value="landing_page">Landing Page & Copy</option>
                    <option value="funnel_questions">Funnel Questions</option>
                    <option value="ai_channels">AI Behaviour & Channels</option>
                    <option value="qualification_criteria">Business Rules & Criteria</option>
                  </select>
                </label>
                <label style={{ marginTop: '10px', display: 'block' }}>Priority
                  <select value={crPriority} onChange={e => setCrPriority(e.target.value as typeof crPriority)}>
                    <option value="medium">Standard (24h)</option>
                    <option value="high">High Priority</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </label>
                <label style={{ marginTop: '10px', display: 'block' }}>Request Title
                  <input required value={crTitle} onChange={e => setCrTitle(e.target.value)} placeholder="e.g. Highlight Palm Beach off-market villas" />
                </label>
                <label style={{ marginTop: '10px', display: 'block' }}>Details
                  <textarea rows={4} required value={crDesc} onChange={e => setCrDesc(e.target.value)} placeholder="Describe what you would like updated..." />
                </label>
                <button type="submit" className="site-btn-primary" style={{ marginTop: '12px' }}>
                  Submit Request to Buildicy
                </button>
              </form>
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}>Submitted Requests</h2>
              <div className="ws-cards-list">
                {(changeRequests.data ?? []).map(cr => (
                  <div key={cr.id} className="ws-manage-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                      <div>
                        <strong>{cr.title}</strong>
                        <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#475569' }}>{cr.description}</p>
                      </div>
                      <span className={`status-pill ${cr.status === 'completed' ? 'pill-green' : cr.status === 'declined' ? 'pill-rose' : 'pill-amber'}`}>{cr.status}</span>
                    </div>
                    {cr.admin_notes && (
                      <div style={{ fontSize: '12px', color: '#0f172a', background: '#f8fafc', padding: '8px 10px', borderRadius: '8px', borderLeft: '3px solid #6366f1' }}>
                        <strong>Buildicy Response:</strong> {cr.admin_notes}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 10. NOTIFICATIONS */}
        {activeTab === 'notifications' && (
          <div className="panel" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '14px' }}>
              <h2 style={{ margin: 0, fontSize: '16px' }}>Notifications &amp; Alerts ({unreadNotifs} unread)</h2>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  aria-label="Filter notifications by category"
                  value={notifCategoryFilter}
                  onChange={e => { setNotifCategoryFilter(e.target.value); setNotifPage(0) }}
                  style={{ fontSize: '12px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value="">All Categories</option>
                  <option value="enquiry_received">New Enquiry</option>
                  <option value="qualification_completed">Qualification</option>
                  <option value="appointment_booked">Appointment Booked</option>
                  <option value="appointment_confirmed">Appointment Confirmed</option>
                  <option value="appointment_rescheduled">Appointment Rescheduled</option>
                  <option value="appointment_no_show">No-Show</option>
                  <option value="change_request_updated">Change Request Update</option>
                  <option value="business_dna_approved">DNA Approved</option>
                  <option value="business_dna_changes">DNA Changes Requested</option>
                  <option value="integration_failed">Integration Issue</option>
                  <option value="workflow_failed">Workflow Failure</option>
                </select>
                <select
                  aria-label="Filter notifications by read status"
                  value={notifReadFilter}
                  onChange={e => { setNotifReadFilter(e.target.value as '' | 'false' | 'true'); setNotifPage(0) }}
                  style={{ fontSize: '12px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value="">All Status</option>
                  <option value="false">Unread Only</option>
                  <option value="true">Read Only</option>
                </select>
                {unreadNotifs > 0 && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={async () => {
                      try {
                        await api('/notifications/read-all', { method: 'POST' })
                        qc.invalidateQueries({ queryKey: ['client-notifications'] })
                        qc.invalidateQueries({ queryKey: ['client-notifications-unread-count'] })
                      } catch {
                        setNotice('Unable to mark all notifications as read.')
                      }
                    }}
                  >
                    <CheckCircle2 size={14} /> Mark All Read
                  </button>
                )}
              </div>
            </div>
            {notifications.isLoading && <p style={{ fontSize: '13px', color: '#64748b' }}>Loading notifications…</p>}
            {notifications.isError && (
              <p style={{ fontSize: '13px', color: '#dc2626' }}>
                Unable to load notifications: {notifications.error instanceof Error ? notifications.error.message : 'Request failed.'}
              </p>
            )}
            <div className="ws-cards-list">
              {!notifications.isLoading && !notifications.isError && (notifications.data ?? []).length === 0 && (
                <p style={{ fontSize: '13px', color: '#64748b' }}>No notifications match your current filters.</p>
              )}
              {(notifications.data ?? []).map(n => (
                <div key={n.id} className="ws-manage-card">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {!n.read && <span className="status-pill pill-purple">NEW</span>}
                      <strong>{n.title}</strong>
                      <small style={{ color: '#64748b' }}>· {new Date(n.created_at).toLocaleString()}</small>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#475569' }}>{n.body}</p>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    {n.entity_type === 'lead' && n.entity_id && (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                          setSelectedLeadId(n.entity_id!)
                          setActiveTab('leads')
                        }}
                      >
                        View Lead
                      </button>
                    )}
                    {n.entity_type === 'appointment' && (
                      <button type="button" className="secondary-button" onClick={() => setActiveTab('appointments')}>
                        View Bookings
                      </button>
                    )}
                    {n.entity_type === 'change_request' && (
                      <button type="button" className="secondary-button" onClick={() => setActiveTab('request_changes')}>
                        View Requests
                      </button>
                    )}
                    {n.entity_type === 'business_dna' && (
                      <button type="button" className="secondary-button" onClick={() => setActiveTab('business_profile')}>
                        View Business DNA
                      </button>
                    )}
                    {!n.read && (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={async () => {
                          try {
                            await api(`/notifications/${n.id}/read`, { method: 'POST' })
                            qc.invalidateQueries({ queryKey: ['client-notifications'] })
                            qc.invalidateQueries({ queryKey: ['client-notifications-unread-count'] })
                          } catch {
                            setNotice('Unable to mark notification as read.')
                          }
                        }}
                      >
                        <CheckCircle2 size={14} /> Mark Read
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px' }}>
              <button type="button" className="secondary-button" disabled={notifPage === 0} onClick={() => setNotifPage(p => Math.max(0, p - 1))}>
                Previous
              </button>
              <small style={{ color: '#64748b' }}>Page {notifPage + 1}</small>
              <button type="button" className="secondary-button" disabled={(notifications.data ?? []).length < 25} onClick={() => setNotifPage(p => p + 1)}>
                Next
              </button>
            </div>
          </div>
        )}

        {/* 11. TEAM & SETTINGS */}
        {activeTab === 'team_settings' && (
          <div className="swift-2col">
            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}>Team Access</h2>
              <table className="swift-table">
                <thead><tr><th>Member</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
                <tbody>
                  {(teamQuery.data ?? []).map(m => (
                    <tr key={m.id}>
                      <td><strong>{m.name}</strong></td>
                      <td>{m.email}</td>
                      <td>{m.role}</td>
                      <td><span className="status-pill pill-green">{m.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="panel" style={{ padding: '20px' }}>
              <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}>Account & Package Summary</h2>
              <p style={{ fontSize: '13px', color: '#475569' }}>
                Your AI system, qualification policies, and integrations are fully managed by Buildicy. Need to adjust team permissions or upgrade your package? Submit a request anytime.
              </p>
              <div className="dna-summary-grid">
                <div><small>Active Package</small><strong>{entitlements.data?.name ?? 'Scale'}</strong></div>
                <div><small>AI No-Show Recovery</small><strong>Enabled</strong></div>
                <div><small>WhatsApp AI</small><strong>{canWhatsApp ? 'Enabled (Demo Sim)' : 'Growth / Scale'}</strong></div>
                <div><small>Lead Reactivation</small><strong>{canReactivate ? 'Enabled' : 'Scale Only'}</strong></div>
              </div>
            </div>

            <div className="panel" style={{ padding: '20px', gridColumn: '1 / -1' }}>
              <div className="panel-head-row" style={{ marginBottom: '10px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '16px' }}>Website Visitor Tracking Pixel</h2>
                  <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#64748b' }}>
                    Captures anonymous page/session events and links identity only upon consented form or chat submission.
                  </p>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={async () => {
                    await api('/public/visitor-events', {
                      method: 'POST',
                      body: JSON.stringify({ workspace_slug: 'prestige-realty', session_key: `sess-${Date.now()}`, event_type: 'page_view', page_url: window.location.origin + '/public/luxury-villa-inquiry', consent_granted: true }),
                    })
                    qc.invalidateQueries({ queryKey: ['client-visitor-sessions'] })
                    setNotice('Test anonymous visitor event recorded.')
                  }}
                >
                  Send Test Visitor Event
                </button>
              </div>
              <div style={{ fontSize: '12px', color: '#475569' }}>
                Recorded Anonymous Sessions: <strong>{(visitorSessionsQuery.data ?? []).length}</strong>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Create Funnel Modal */}
      {showCreateFunnel && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Create Lead Capture Funnel</h3>
            <form
              onSubmit={async e => {
                e.preventDefault()
                try {
                  await api('/funnels', {
                    method: 'POST',
                    body: JSON.stringify({
                      name: newFunnelName,
                      slug: newFunnelSlug || newFunnelName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                      headline: newFunnelHeadline || newFunnelName,
                      description: newFunnelDesc || 'Submit your details and our AI assistant will qualify and schedule your consultation.',
                      fields: newFunnelFields.map((f, i) => ({ ...f, position: i })),
                    }),
                  })
                  qc.invalidateQueries({ queryKey: ['client-funnels-list'] })
                  qc.invalidateQueries({ queryKey: ['client-funnels-analytics'] })
                  setShowCreateFunnel(false)
                  setNewFunnelName('')
                  setNewFunnelSlug('')
                  setNewFunnelHeadline('')
                  setNewFunnelDesc('')
                  setNewFunnelFields([
                    { key: 'name', label: 'Full Name', type: 'text', required: true },
                    { key: 'email', label: 'Email', type: 'email', required: true },
                    { key: 'phone', label: 'Phone / WhatsApp', type: 'phone', required: false },
                    { key: 'service', label: 'How can we help?', type: 'textarea', required: true },
                    { key: 'consent', label: 'I consent to be contacted.', type: 'checkbox', required: true },
                  ])
                  setNotice('Funnel created as draft. Click Publish to make it live.')
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to create funnel.')
                }
              }}
            >
              <label>Funnel Name
                <input required value={newFunnelName} onChange={e => setNewFunnelName(e.target.value)} placeholder="e.g. Consultation Intake" />
              </label>
              <label>URL Slug (/public/[slug])
                <input value={newFunnelSlug} onChange={e => setNewFunnelSlug(e.target.value)} placeholder="consultation-intake" />
              </label>
              <label>Headline
                <input value={newFunnelHeadline} onChange={e => setNewFunnelHeadline(e.target.value)} placeholder="Book your free consultation" />
              </label>
              <label>Description
                <textarea rows={2} value={newFunnelDesc} onChange={e => setNewFunnelDesc(e.target.value)} placeholder="Tell us what you need and we'll get back to you." />
              </label>
              <div style={{ marginTop: '12px' }}>
                <strong style={{ fontSize: '13px' }}>Form Fields</strong>
                <p style={{ fontSize: '12px', color: '#64748b', margin: '4px 0 8px' }}>These are the questions prospects will fill in on your public form.</p>
                {newFunnelFields.map((f, i) => (
                  <div key={i} style={{ display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap' }}>
                    <input
                      value={f.label}
                      onChange={e => setNewFunnelFields(prev => prev.map((x, idx) => idx === i ? { ...x, label: e.target.value } : x))}
                      placeholder="Field label"
                      style={{ flex: 2, minWidth: '120px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                    />
                    <select
                      value={f.type}
                      onChange={e => setNewFunnelFields(prev => prev.map((x, idx) => idx === i ? { ...x, type: e.target.value } : x))}
                      style={{ padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                    >
                      <option value="text">Text</option>
                      <option value="email">Email</option>
                      <option value="phone">Phone</option>
                      <option value="textarea">Long Text</option>
                      <option value="select">Dropdown</option>
                      <option value="checkbox">Checkbox</option>
                    </select>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', cursor: 'pointer' }}>
                      <input type="checkbox" checked={f.required} onChange={e => setNewFunnelFields(prev => prev.map((x, idx) => idx === i ? { ...x, required: e.target.checked } : x))} />
                      Required
                    </label>
                    <button
                      type="button"
                      onClick={() => setNewFunnelFields(prev => prev.filter((_, idx) => idx !== i))}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', fontSize: '16px', lineHeight: 1 }}
                    >×</button>
                  </div>
                ))}
                <button
                  type="button"
                  className="secondary-button"
                  style={{ fontSize: '12px', marginTop: '4px' }}
                  onClick={() => setNewFunnelFields(prev => [...prev, { key: `field_${prev.length}`, label: '', type: 'text', required: false }])}
                >
                  + Add Field
                </button>
              </div>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setShowCreateFunnel(false)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Create Draft Funnel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual Booking Request Modal (Mode B) */}
      {showBookModal && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Request Manual Booking (Mode B)</h3>
            <p style={{ fontSize: '12px', color: '#64748b', marginTop: 0 }}>Creates a PENDING booking request requiring human confirmation.</p>
            <form
              onSubmit={async e => {
                e.preventDefault()
                try {
                  const startIso = new Date(bookStart).toISOString()
                  const endIso = new Date(new Date(bookStart).getTime() + 60 * 60000).toISOString()
                  await api('/appointments', {
                    method: 'POST',
                    body: JSON.stringify({
                      lead_id: bookLeadId,
                      booking_mode: 'manual',
                      appointment_type: 'consultation',
                      start_time: startIso,
                      end_time: endIso,
                      location: bookLocation,
                    }),
                  })
                  qc.invalidateQueries({ queryKey: ['client-appointments'] })
                  setShowBookModal(false)
                  setBookStart('')
                  setNotice('Pending booking request created. Confirm once scheduled with prospect.')
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to create booking request.')
                }
              }}
            >
              <label>Lead
                <select required value={bookLeadId} onChange={e => setBookLeadId(e.target.value)}>
                  {liveLeads.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
              <label>Preferred Date & Time
                <input required type="datetime-local" value={bookStart} onChange={e => setBookStart(e.target.value)} />
              </label>
              <label>Location / Channel
                <input required value={bookLocation} onChange={e => setBookLocation(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setShowBookModal(false)}>Cancel</button>
                <button type="submit" className="site-btn-primary">Create Pending Request</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
