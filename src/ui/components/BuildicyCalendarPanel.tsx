import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Calendar, Sparkles, AlertTriangle, Clock, MessageSquare, Lock, CheckCircle2 } from 'lucide-react'
import { api } from '../App'

type Entitlement = {
  workspace_id: string
  enabled: boolean
  plan_tier: 'none' | 'pro' | 'enterprise'
  ai_enabled: boolean
  features: Record<string, boolean>
}

export function BuildicyCalendarPanel({
  leads,
  onOpenStandardBookings,
}: {
  leads: Array<{ id: string; name: string }>
  onOpenStandardBookings: () => void
}) {
  const [viewMode, setViewMode] = useState<'day' | 'week' | 'month'>('week')
  const [anchorDate, setAnchorDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [selectedAptId, setSelectedAptId] = useState<string | null>(null)
  const [smartLeadId, setSmartLeadId] = useState('')
  const [smartResult, setSmartResult] = useState<{
    lead_score: number
    timezone: string
    recommended_slots: Array<{ start_time: string; end_time: string; score: number; rationale: string }>
  } | null>(null)
  const [assistantQuestion, setAssistantQuestion] = useState('')
  const [assistantReply, setAssistantReply] = useState<{ answer: string; highlights: string[] } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const entQuery = useQuery({
    queryKey: ['b-calendar-entitlement'],
    queryFn: () => api<Entitlement>('/b-calendar/entitlement'),
  })

  const ent = entQuery.data
  const isEntitled = Boolean(ent?.enabled)

  const viewQuery = useQuery({
    queryKey: ['b-calendar-view', viewMode, anchorDate],
    enabled: isEntitled,
    queryFn: () =>
      api<{
        mode: string
        timezone: string
        google_calendar: { enabled_in_entitlement: boolean; connected: boolean; mode: string }
        appointments: Array<{
          id: string
          lead_id: string
          title?: string | null
          booking_reference?: string | null
          start_time?: string | null
          scheduled_at?: string | null
          status: string
        }>
        summary: { total: number; confirmed: number; pending: number; cancelled: number }
      }>(`/b-calendar/view?mode=${viewMode}&date=${anchorDate}`),
  })

  const briefingQuery = useQuery({
    queryKey: ['b-calendar-briefing', anchorDate],
    enabled: isEntitled && Boolean(ent?.ai_enabled && ent?.features?.daily_briefing),
    queryFn: () =>
      api<{
        date: string
        summary: string
        metrics: { total_appointments: number; confirmed: number; pending_confirmations: number; high_no_show_risk: number }
        recommended_actions: string[]
      }>(`/b-calendar/daily-briefing?date=${anchorDate}`),
  })

  const noShowQuery = useQuery({
    queryKey: ['b-calendar-noshow'],
    enabled: isEntitled && Boolean(ent?.ai_enabled && ent?.features?.no_show_intelligence),
    queryFn: () =>
      api<{
        high_risk_count: number
        medium_risk_count: number
        assessments: Array<{
          appointment_id: string
          title: string
          start_time: string
          status: string
          risk_level: string
          risk_score: number
          recommended_action: string
        }>
      }>('/b-calendar/no-show-intelligence'),
  })

  const optimisationQuery = useQuery({
    queryKey: ['b-calendar-optimisation', anchorDate],
    enabled: isEntitled && Boolean(ent?.features?.calendar_optimisation),
    queryFn: () =>
      api<{
        utilisation_percent: number
        booked_count: number
        open_slots_count: number
        conflicts: Array<{ first_id: string; second_id: string; reason: string }>
        recommendations: string[]
      }>(`/b-calendar/optimisation?date=${anchorDate}`),
  })

  const aptIntelQuery = useQuery({
    queryKey: ['b-calendar-apt-intel', selectedAptId],
    enabled: isEntitled && Boolean(selectedAptId && ent?.features?.appointment_intelligence),
    queryFn: () =>
      api<{
        lead: { name?: string; email_normalized?: string; phone?: string } | null
        qualification: { score?: number; qualification_status?: string } | null
        business_dna: { approved: boolean; version: number | null }
        no_show_risk: { risk_level: string; risk_score: number; recommended_action: string }
        recommended_next_action: string
      }>(`/b-calendar/appointments/${selectedAptId}/intelligence`),
  })

  if (entQuery.isLoading) {
    return <div className="panel" style={{ padding: '24px' }}>Loading Buildicy Calendar (B Calendar)…</div>
  }

  if (!isEntitled) {
    return (
      <div className="panel" style={{ padding: '28px', display: 'grid', gap: '14px', maxWidth: '720px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Lock size={20} color="#7c3aed" />
          <h2 style={{ margin: 0, fontSize: '18px' }}>Buildicy Calendar (B Calendar) — Premium Add-On</h2>
        </div>
        <p style={{ margin: 0, color: '#475569', fontSize: '14px', lineHeight: 1.55 }}>
          Buildicy Calendar is an AI-powered scheduling and appointment intelligence pillar (Smart Scheduling, AI Daily Briefing,
          No-Show Risk Intelligence, Calendar Optimisation, and Natural-Language Assistant). Ask your Buildicy platform administrator
          to activate B Calendar for this workspace.
        </p>
        <div>
          <button type="button" className="site-btn-primary" onClick={onOpenStandardBookings}>
            <Calendar size={15} /> Open Standard Bookings / Calendly
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'grid', gap: '18px' }}>
      {/* Header & Calendar Mode Controls */}
      <div className="panel" style={{ padding: '20px' }}>
        <div className="panel-head-row" style={{ flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Calendar size={18} color="#7c3aed" /> Buildicy Calendar (B Calendar)
              <span className="status-pill pill-purple">{ent?.plan_tier.toUpperCase()}</span>
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
              Timezone: {viewQuery.data?.timezone ?? 'UTC'} · Google Calendar:{' '}
              {viewQuery.data?.google_calendar.enabled_in_entitlement ? 'OAuth Ready' : 'Disabled'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            {(['day', 'week', 'month'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={viewMode === m ? 'site-btn-primary' : 'secondary-button'}
                onClick={() => setViewMode(m)}
                style={{ textTransform: 'capitalize' }}
              >
                {m}
              </button>
            ))}
            <input
              type="date"
              aria-label="Calendar anchor date"
              value={anchorDate}
              onChange={(e) => setAnchorDate(e.target.value)}
              style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }}
            />
          </div>
        </div>
        {actionError && <p style={{ color: '#dc2626', fontSize: '13px', marginTop: '10px' }}>{actionError}</p>}
      </div>

      {/* AI Daily Briefing & Calendar Optimisation */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
        {ent?.ai_enabled && ent?.features?.daily_briefing && (
          <div className="panel" style={{ padding: '18px' }}>
            <h3 style={{ margin: '0 0 8px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Sparkles size={16} color="#7c3aed" /> AI Daily Briefing ({anchorDate})
            </h3>
            <p style={{ margin: '0 0 10px', fontSize: '13px', color: '#334155' }}>
              {briefingQuery.data?.summary ?? 'Generating daily briefing…'}
            </p>
            <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#475569' }}>
              {(briefingQuery.data?.recommended_actions ?? []).map((act, i) => (
                <li key={i}>{act}</li>
              ))}
            </ul>
          </div>
        )}

        {ent?.features?.calendar_optimisation && (
          <div className="panel" style={{ padding: '18px' }}>
            <h3 style={{ margin: '0 0 8px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Clock size={16} color="#0ea5e9" /> Calendar Optimisation
            </h3>
            {optimisationQuery.data && (
              <>
                <p style={{ margin: '0 0 8px', fontSize: '13px' }}>
                  Utilisation: <strong>{optimisationQuery.data.utilisation_percent}%</strong> · Open Slots:{' '}
                  <strong>{optimisationQuery.data.open_slots_count}</strong> · Conflicts:{' '}
                  <strong>{optimisationQuery.data.conflicts.length}</strong>
                </p>
                <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#475569' }}>
                  {optimisationQuery.data.recommendations.map((rec, i) => (
                    <li key={i}>{rec}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      {/* Appointments List + Appointment Intelligence Inspector */}
      <div className="panel" style={{ padding: '20px' }}>
        <h3 style={{ margin: '0 0 12px', fontSize: '15px' }}>
          Scheduled Appointments ({viewMode.toUpperCase()} View — {viewQuery.data?.appointments.length ?? 0})
        </h3>
        {(viewQuery.data?.appointments ?? []).length === 0 ? (
          <p style={{ fontSize: '13px', color: '#64748b' }}>No appointments in this {viewMode} window.</p>
        ) : (
          <div className="table-wrap">
            <table className="swift-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Start</th>
                  <th>Status</th>
                  <th>Intelligence</th>
                </tr>
              </thead>
              <tbody>
                {(viewQuery.data?.appointments ?? []).map((apt) => (
                  <tr key={apt.id}>
                    <td><strong>{apt.title ?? 'Appointment'}</strong></td>
                    <td>{apt.start_time ? new Date(apt.start_time).toLocaleString() : '—'}</td>
                    <td><span className="status-pill pill-purple">{apt.status}</span></td>
                    <td>
                      <button
                        type="button"
                        className="secondary-button"
                        style={{ fontSize: '11px', padding: '4px 10px' }}
                        onClick={() => setSelectedAptId(selectedAptId === apt.id ? null : apt.id)}
                      >
                        {selectedAptId === apt.id ? 'Hide Brief' : 'Inspect Intelligence'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {selectedAptId && aptIntelQuery.data && (
          <div style={{ marginTop: '14px', padding: '14px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: '13px' }}>
            <strong>Appointment Intelligence</strong>
            <div style={{ marginTop: '6px', display: 'grid', gap: '4px' }}>
              <span>Lead: {aptIntelQuery.data.lead?.name ?? 'Unknown'} ({aptIntelQuery.data.lead?.email_normalized ?? 'no email'})</span>
              <span>Qualification Score: {aptIntelQuery.data.qualification?.score ?? '—'}/100 ({aptIntelQuery.data.qualification?.qualification_status ?? 'pending'})</span>
              <span>Business DNA: {aptIntelQuery.data.business_dna.approved ? `Approved v${aptIntelQuery.data.business_dna.version}` : 'Not approved'}</span>
              <span>No-Show Risk: <strong>{aptIntelQuery.data.no_show_risk.risk_level.toUpperCase()}</strong> ({aptIntelQuery.data.no_show_risk.risk_score}/100)</span>
              <span>Next Action: <CheckCircle2 size={13} style={{ verticalAlign: 'middle' }} /> {aptIntelQuery.data.recommended_next_action}</span>
            </div>
          </div>
        )}
      </div>

      {/* AI Smart Scheduling & AI Calendar Assistant */}
      {ent?.ai_enabled && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
          {ent?.features?.smart_scheduling && (
            <div className="panel" style={{ padding: '18px' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>AI Smart Scheduling</h3>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                <select
                  aria-label="Select lead for smart scheduling"
                  value={smartLeadId}
                  onChange={(e) => setSmartLeadId(e.target.value)}
                  style={{ flex: 1, height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px' }}
                >
                  <option value="">General slot recommendation</option>
                  {leads.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="site-btn-primary"
                  onClick={async () => {
                    setActionError(null)
                    try {
                      const res = await api<typeof smartResult>('/b-calendar/smart-scheduling', {
                        method: 'POST',
                        body: JSON.stringify({ lead_id: smartLeadId || undefined, from_date: anchorDate }),
                      })
                      setSmartResult(res)
                    } catch (err) {
                      setActionError(err instanceof Error ? err.message : 'Smart scheduling failed.')
                    }
                  }}
                >
                  Recommend Slots
                </button>
              </div>
              {smartResult && (
                <div style={{ display: 'grid', gap: '6px', fontSize: '12px' }}>
                  {smartResult.recommended_slots.map((s, i) => (
                    <div key={i} style={{ padding: '8px', borderRadius: '6px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                      <strong>{new Date(s.start_time).toLocaleString()}</strong> · Fit Score: {s.score}/100
                      <div style={{ color: '#64748b' }}>{s.rationale}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {ent?.features?.ai_assistant && (
            <div className="panel" style={{ padding: '18px' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <MessageSquare size={15} /> AI Calendar Assistant
              </h3>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                <input
                  type="text"
                  placeholder="Ask about pending confirmations, open slots, no-show risks…"
                  value={assistantQuestion}
                  onChange={(e) => setAssistantQuestion(e.target.value)}
                  style={{ flex: 1, height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                />
                <button
                  type="button"
                  className="site-btn-primary"
                  onClick={async () => {
                    if (!assistantQuestion.trim()) return
                    setActionError(null)
                    try {
                      const res = await api<{ answer: string; highlights: string[] }>('/b-calendar/assistant', {
                        method: 'POST',
                        body: JSON.stringify({ question: assistantQuestion, date: anchorDate }),
                      })
                      setAssistantReply(res)
                    } catch (err) {
                      setActionError(err instanceof Error ? err.message : 'Assistant request failed.')
                    }
                  }}
                >
                  Ask AI
                </button>
              </div>
              {assistantReply && (
                <div style={{ fontSize: '13px', background: '#f8fafc', padding: '10px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <p style={{ margin: '0 0 6px' }}>{assistantReply.answer}</p>
                  <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#475569' }}>
                    {assistantReply.highlights.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* AI No-Show Intelligence */}
      {ent?.ai_enabled && ent?.features?.no_show_intelligence && noShowQuery.data && (
        <div className="panel" style={{ padding: '18px' }}>
          <h3 style={{ margin: '0 0 10px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <AlertTriangle size={15} color="#f59e0b" /> AI No-Show Risk Intelligence
          </h3>
          {noShowQuery.data.assessments.length === 0 ? (
            <p style={{ fontSize: '13px', color: '#64748b' }}>No upcoming appointments to assess.</p>
          ) : (
            <div style={{ display: 'grid', gap: '6px', fontSize: '12px' }}>
              {noShowQuery.data.assessments.slice(0, 6).map((a) => (
                <div key={a.appointment_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f1f5f9' }}>
                  <span><strong>{a.title}</strong> ({a.status})</span>
                  <span>
                    <span className={`status-pill ${a.risk_level === 'high' ? 'pill-rose' : a.risk_level === 'medium' ? 'pill-amber' : 'pill-green'}`}>
                      {a.risk_level.toUpperCase()} ({a.risk_score})
                    </span>{' '}
                    {a.recommended_action}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
