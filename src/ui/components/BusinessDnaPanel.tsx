import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Building2, Briefcase, Globe, FileText, Users, ShieldAlert,
  Plug, CheckCircle2, AlertTriangle, Sparkles, Check, Plus, Trash2,
  LoaderCircle, Lock, UserCheck, X
} from 'lucide-react'
import type { BusinessDnaInput } from '../../../packages/contracts/src/index'
import type { BusinessDnaRecord } from '../../../packages/platform/src/business-dna'
import { PanelSkeleton } from './SkeletonLoader'
import { api } from '../App'

type FieldOrigin = 'ai' | 'human'
type ProvenanceMap = Record<string, FieldOrigin>

const STEPS = [
  { id: 1, label: 'Business Profile', icon: Building2 },
  { id: 2, label: 'Services & Pricing', icon: Briefcase },
  { id: 3, label: 'Website Extraction', icon: Globe },
  { id: 4, label: 'Documents & Policies', icon: FileText },
  { id: 5, label: 'Target Customer', icon: Users },
  { id: 6, label: 'Rules & AI Restrictions', icon: ShieldAlert },
  { id: 7, label: 'Required Integrations', icon: Plug },
  { id: 8, label: 'Review & Approval', icon: CheckCircle2 },
] as const

const SCRAPE_PROGRESS_STAGES = [
  'Connecting to website & scraping raw pages…',
  'Extracting offerings, positioning & pricing signals…',
  'Generating structured Business DNA fields…',
]

function OriginBadge({ origin }: { origin?: FieldOrigin }) {
  if (origin === 'ai') {
    return (
      <span className="origin-badge origin-ai">
        <Sparkles size={10} /> AI Extracted
      </span>
    )
  }
  if (origin === 'human') {
    return (
      <span className="origin-badge origin-human">
        <UserCheck size={10} /> Filled by You
      </span>
    )
  }
  return null
}

function HumanOnlyBadge() {
  return (
    <span className="origin-badge origin-human-only">
      <Lock size={10} /> Human &amp; Compliance Only
    </span>
  )
}

function normalizeWebsiteInput(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`
}

function readStoredProvenance(workspaceId: string): ProvenanceMap {
  try {
    const raw = localStorage.getItem(`buildicy_dna_provenance_${workspaceId}`)
    return raw ? (JSON.parse(raw) as ProvenanceMap) : {}
  } catch {
    return {}
  }
}

export function BusinessDnaPanel({
  mode,
  workspaceId = '00000000-0000-4000-8000-000000000001',
}: {
  mode: 'client' | 'admin'
  workspaceId?: string
}) {
  const qc = useQueryClient()
  const [step, setStep] = useState<number>(1)
  const [draft, setDraft] = useState<BusinessDnaInput | null>(null)
  const [provenance, setProvenance] = useState<ProvenanceMap>(() => readStoredProvenance(workspaceId))
  const [newOffering, setNewOffering] = useState('')
  const [newRule, setNewRule] = useState('')
  const [newRestriction, setNewRestriction] = useState('')
  const [newDocName, setNewDocName] = useState('')
  const [newDocCategory, setNewDocCategory] = useState<'pdf' | 'brochure' | 'faq' | 'price_list' | 'policy'>('pdf')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [adminNotes, setAdminNotes] = useState('')
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [scrapeUrl, setScrapeUrl] = useState('')
  const [scrapeStageIdx, setScrapeStageIdx] = useState(0)

  const persistProvenance = (next: ProvenanceMap) => {
    setProvenance(next)
    try {
      localStorage.setItem(`buildicy_dna_provenance_${workspaceId}`, JSON.stringify(next))
    } catch {
      // ignore storage quota errors
    }
  }

  const markHuman = (fieldKey: string) => {
    if (provenance[fieldKey] === 'human') return
    persistProvenance({ ...provenance, [fieldKey]: 'human' })
  }

  useEffect(() => {
    setProvenance(readStoredProvenance(workspaceId))
  }, [workspaceId])

  const dnaQuery = useQuery({
    queryKey: ['business-dna', workspaceId],
    enabled: Boolean(workspaceId),
    queryFn: () =>
      api<BusinessDnaRecord>(
        mode === 'admin'
          ? `/business-dna?workspace_id=${encodeURIComponent(workspaceId)}`
          : '/business-dna',
        mode === 'admin' ? { headers: { 'X-Workspace-Id': workspaceId } } : undefined
      ),
  })

  useEffect(() => {
    if (dnaQuery.data?.dna) {
      setDraft(dnaQuery.data.dna)
      if (dnaQuery.data.dna.website_extraction?.website_url && !scrapeUrl) {
        setScrapeUrl(dnaQuery.data.dna.website_extraction.website_url)
      }
    }
  }, [dnaQuery.data])

  const saveMutation = useMutation({
    mutationFn: ({ payload }: { payload: BusinessDnaInput; silent?: boolean }) =>
      api<BusinessDnaRecord>(
        mode === 'admin'
          ? `/business-dna?workspace_id=${encodeURIComponent(workspaceId)}`
          : '/business-dna',
        {
          method: 'PUT',
          headers: mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : undefined,
          body: JSON.stringify(payload),
        }
      ),
    onSuccess: (_res, variables) => {
      qc.invalidateQueries({ queryKey: ['business-dna', workspaceId] })
      qc.invalidateQueries({ queryKey: ['admin-business-dna'] })
      if (!variables.silent) {
        setNotice({ type: 'success', text: 'Business DNA saved and conflict check updated.' })
      }
    },
    onError: (err: Error) => {
      setNotice({ type: 'error', text: err.message || 'Unable to save Business DNA.' })
    },
  })

  const extractMutation = useMutation({
    mutationFn: (website_url: string) =>
      api<{ extracted_summary?: string; extraction_status?: 'extracted' }>(
        '/business-dna/extract-website',
        {
          method: 'POST',
          headers: mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : undefined,
          body: JSON.stringify({ website_url }),
        }
      ),
    onSuccess: (res) => {
      if (draft && res?.extracted_summary) {
        const next: BusinessDnaInput = {
          ...draft,
          website_extraction: {
            ...draft.website_extraction,
            extracted_summary: res.extracted_summary,
            extraction_status: 'extracted',
          },
        }
        setDraft(next)
        persistProvenance({
          ...provenance,
          'website_extraction.website_url': 'ai',
          'website_extraction.extracted_summary': 'ai',
        })
        saveMutation.mutate({ payload: next, silent: true })
        setNotice({ type: 'success', text: 'Website summary extracted successfully and saved to Business DNA.' })
      }
    },
    onError: (err: Error) => {
      setNotice({ type: 'error', text: err.message || 'Website extraction failed.' })
    },
  })

  const scrapeAndFillMutation = useMutation({
    mutationFn: (website_url: string) =>
      api<{
        scraped: { ok: boolean; url: string; engine: string; scrapfly_installed: boolean; text_length: number }
        suggested_dna: BusinessDnaInput
        field_provenance?: { ai_filled: string[]; human_only: string[]; missing_for_human: string[] }
        completeness_score: number
        agent_execution: { executionMode: string; thinkingEffort?: string; confidence?: number }
      }>('/business-dna/scrape-and-fill', {
        method: 'POST',
        headers: mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : undefined,
        body: JSON.stringify({ website_url, current_dna: draft ?? undefined }),
      }),
    onMutate: () => {
      setScrapeStageIdx(0)
    },
    onSuccess: (res) => {
      if (res?.suggested_dna) {
        setDraft(res.suggested_dna)
        setScrapeUrl(res.suggested_dna.website_extraction.website_url)
        const nextProv: ProvenanceMap = { ...provenance }
        for (const path of res.field_provenance?.ai_filled ?? []) {
          nextProv[path] = 'ai'
        }
        persistProvenance(nextProv)
        saveMutation.mutate({ payload: res.suggested_dna, silent: true })
        const count = res.field_provenance?.ai_filled.length ?? 0
        setNotice({
          type: 'success',
          text: `Success! Website analyzed and ${count} Business DNA fields filled (${res.agent_execution.executionMode === 'live_ai' ? 'AI Verified' : 'Smart Extract'}). Rules & AI Restrictions remain human-only.`,
        })
      }
    },
    onError: (err: Error) => {
      setNotice({ type: 'error', text: err.message || 'Website scrape & AI auto-fill failed.' })
    },
  })

  useEffect(() => {
    if (!scrapeAndFillMutation.isPending) return
    const timer = setInterval(() => {
      setScrapeStageIdx(prev => (prev < SCRAPE_PROGRESS_STAGES.length - 1 ? prev + 1 : prev))
    }, 1100)
    return () => clearInterval(timer)
  }, [scrapeAndFillMutation.isPending])

  const adminApproveMutation = useMutation({
    mutationFn: (action: 'approve' | 'request-changes') =>
      api(`/admin/business-dna/${encodeURIComponent(workspaceId)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ notes: adminNotes }),
      }),
    onSuccess: (_res, action) => {
      qc.invalidateQueries({ queryKey: ['business-dna', workspaceId] })
      qc.invalidateQueries({ queryKey: ['admin-business-dna'] })
      setNotice({
        type: 'success',
        text: action === 'approve'
          ? 'Business DNA approved & synced to AI Growth Engine.'
          : 'Requested client updates on Business DNA.',
      })
    },
    onError: (err: Error) => {
      setNotice({ type: 'error', text: err.message || 'Action failed.' })
    },
  })

  if (dnaQuery.isError) {
    return (
      <div className="panel" style={{ padding: '24px' }}>
        <strong style={{ color: '#be123c' }}>Unable to load Business DNA profile</strong>
        <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#64748b' }}>
          {dnaQuery.error instanceof Error ? dnaQuery.error.message : 'Please verify your session and try again.'}
        </p>
      </div>
    )
  }

  if (!draft || !dnaQuery.data) {
    return (
      <div className="dna-wrapper">
        <PanelSkeleton rows={2} title="Loading Business DNA header" />
        <div className="dna-grid">
          <PanelSkeleton rows={4} title="Loading steps" />
          <PanelSkeleton rows={6} title="Loading Business DNA fields" />
        </div>
      </div>
    )
  }

  const record = dnaQuery.data
  const statusLabels: Record<BusinessDnaRecord['status'], { label: string; cls: string }> = {
    draft: { label: 'Draft in Progress', cls: 'pill-neutral' },
    submitted_for_review: { label: 'Awaiting Buildicy Admin Approval', cls: 'pill-amber' },
    changes_requested: { label: 'Corrections Requested', cls: 'pill-rose' },
    approved: { label: 'Approved & Live in AI Engine', cls: 'pill-green' },
  }
  const st = statusLabels[record.status]

  const aiFieldCount = Object.values(provenance).filter(v => v === 'ai').length
  const humanFieldCount = Object.values(provenance).filter(v => v === 'human').length

  return (
    <div className="dna-wrapper">
      {/* Header Banner */}
      <div className="panel dna-header-card">
        <div className="dna-header-top">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#0f172a' }}>
                {mode === 'admin' ? 'Business DNA Review & Approval' : 'Business DNA Onboarding'}
              </h2>
              <span className={`status-pill ${st.cls}`}>{st.label}</span>
              <span className="status-pill pill-purple">{record.completeness_score}% Complete</span>
            </div>
            <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#64748b' }}>
              {mode === 'admin'
                ? 'Review website-extracted details and client-authored rules before activating AI qualification.'
                : 'Pre-fill business details from your website link, then review and define your rules and integrations.'}
            </p>
          </div>
          {mode === 'client' && (
            <button
              type="button"
              className="site-btn-primary"
              onClick={() => saveMutation.mutate({ payload: { ...draft, client_approved: true } })}
              disabled={saveMutation.isPending}
            >
              <CheckCircle2 size={15} /> {draft.client_approved ? 'Re-submit Approved DNA' : 'Approve & Submit to Buildicy'}
            </button>
          )}
        </div>

        {/* Clean Website Auto-Fill Bar */}
        <div className="dna-import-bar">
          <span className="dna-import-label">
            <Globe size={14} /> Website Auto-Fill
          </span>
          <input
            className="dna-import-input"
            value={scrapeUrl}
            onChange={e => setScrapeUrl(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && scrapeUrl.trim() && !scrapeAndFillMutation.isPending) {
                e.preventDefault()
                const normalized = normalizeWebsiteInput(scrapeUrl)
                setScrapeUrl(normalized)
                scrapeAndFillMutation.mutate(normalized)
              }
            }}
            placeholder="Paste your website URL or domain (e.g. buildicy.com or https://buildicy.com)"
            disabled={scrapeAndFillMutation.isPending}
          />
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              const normalized = normalizeWebsiteInput(scrapeUrl)
              setScrapeUrl(normalized)
              scrapeAndFillMutation.mutate(normalized)
            }}
            disabled={scrapeAndFillMutation.isPending || !scrapeUrl.trim()}
          >
            {scrapeAndFillMutation.isPending ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
            {scrapeAndFillMutation.isPending ? 'Analyzing Website…' : 'Auto-Fill from Website'}
          </button>
        </div>

        {(aiFieldCount > 0 || humanFieldCount > 0) && (
          <div className="dna-provenance-row">
            {aiFieldCount > 0 && (
              <span className="origin-badge origin-ai">
                <Sparkles size={10} /> {aiFieldCount} field{aiFieldCount === 1 ? '' : 's'} extracted from website
              </span>
            )}
            {humanFieldCount > 0 && (
              <span className="origin-badge origin-human">
                <UserCheck size={10} /> {humanFieldCount} field{humanFieldCount === 1 ? '' : 's'} filled by you
              </span>
            )}
            <span className="origin-badge origin-human-only">
              <Lock size={10} /> Rules &amp; AI Restrictions: Human-owned
            </span>
          </div>
        )}

        {scrapeAndFillMutation.isPending && (
          <div className="dna-scrape-progress" role="status">
            <LoaderCircle className="spin" size={16} />
            <span>{SCRAPE_PROGRESS_STAGES[scrapeStageIdx]}</span>
          </div>
        )}

        {notice && (
          <div className={`dna-notice ${notice.type === 'error' ? 'is-error' : ''}`} role="status">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              {notice.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
              {notice.text}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              style={{ background: 'none', border: 0, cursor: 'pointer', color: 'inherit', padding: '2px' }}
              aria-label="Dismiss notification"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Conflict & Completeness Alerts */}
        {record.conflicts.length > 0 && (
          <div className="dna-conflicts-box">
            <strong><AlertTriangle size={15} /> Detected Conflicts &amp; Incomplete Details ({record.conflicts.length})</strong>
            <ul>
              {record.conflicts.map(c => (
                <li key={c.id} className={c.severity}>
                  <span>{c.message}</span>
                  <small>{c.suggestion}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 8-Step Guided Stepper */}
      <div className="dna-grid">
        <aside className="panel dna-stepper">
          {STEPS.map(s => {
            const Icon = s.icon
            return (
              <button
                key={s.id}
                type="button"
                className={`dna-step-btn ${step === s.id ? 'active' : ''}`}
                onClick={() => setStep(s.id)}
              >
                <span className="dna-step-num">{s.id}</span>
                <Icon size={15} />
                <span>{s.label}</span>
              </button>
            )
          })}
        </aside>

        <div className="panel dna-step-body">
          {step === 1 && (
            <div className="dna-form-section">
              <h3>1. Business Profile</h3>
              <div className="dna-fields-2">
                <label>
                  <span className="dna-label-row">
                    <span>Business Name</span>
                    <OriginBadge origin={provenance['business_profile.business_name']} />
                  </span>
                  <input
                    value={draft.business_profile.business_name}
                    onChange={e => {
                      markHuman('business_profile.business_name')
                      setDraft({ ...draft, business_profile: { ...draft.business_profile, business_name: e.target.value } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Industry / Vertical</span>
                    <OriginBadge origin={provenance['business_profile.industry']} />
                  </span>
                  <input
                    value={draft.business_profile.industry}
                    onChange={e => {
                      markHuman('business_profile.industry')
                      setDraft({ ...draft, business_profile: { ...draft.business_profile, industry: e.target.value } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Primary Service Locations</span>
                    <OriginBadge origin={provenance['business_profile.location']} />
                  </span>
                  <input
                    value={draft.business_profile.location}
                    onChange={e => {
                      markHuman('business_profile.location')
                      setDraft({ ...draft, business_profile: { ...draft.business_profile, location: e.target.value } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Business Hours</span>
                    <OriginBadge origin={provenance['business_profile.business_hours']} />
                  </span>
                  <input
                    value={draft.business_profile.business_hours}
                    onChange={e => {
                      markHuman('business_profile.business_hours')
                      setDraft({ ...draft, business_profile: { ...draft.business_profile, business_hours: e.target.value } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Brand Communication Tone</span>
                    <OriginBadge origin={provenance['business_profile.brand_tone']} />
                  </span>
                  <input
                    value={draft.business_profile.brand_tone}
                    onChange={e => {
                      markHuman('business_profile.brand_tone')
                      setDraft({ ...draft, business_profile: { ...draft.business_profile, brand_tone: e.target.value } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Timezone</span>
                    <OriginBadge origin={provenance['business_profile.timezone']} />
                  </span>
                  <input
                    value={draft.business_profile.timezone}
                    onChange={e => {
                      markHuman('business_profile.timezone')
                      setDraft({ ...draft, business_profile: { ...draft.business_profile, timezone: e.target.value } })
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="dna-form-section">
              <h3>2. Services, Products &amp; Pricing</h3>
              <div className="dna-fields-2">
                <label>
                  <span className="dna-label-row">
                    <span>Minimum Qualified Budget ({draft.services_and_products.currency})</span>
                    <OriginBadge origin={provenance['services_and_products.minimum_budget']} />
                  </span>
                  <input
                    type="number"
                    value={draft.services_and_products.minimum_budget}
                    onChange={e => {
                      markHuman('services_and_products.minimum_budget')
                      setDraft({ ...draft, services_and_products: { ...draft.services_and_products, minimum_budget: Number(e.target.value || 0) } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Currency</span>
                    <OriginBadge origin={provenance['services_and_products.currency']} />
                  </span>
                  <input
                    value={draft.services_and_products.currency}
                    onChange={e => {
                      markHuman('services_and_products.currency')
                      setDraft({ ...draft, services_and_products: { ...draft.services_and_products, currency: e.target.value } })
                    }}
                  />
                </label>
              </div>
              <label style={{ marginTop: '12px', display: 'block' }}>
                <span className="dna-label-row">
                  <span>Core Offerings</span>
                  <OriginBadge origin={provenance['services_and_products.offerings']} />
                </span>
                <div className="dna-chip-list">
                  {draft.services_and_products.offerings.map((o, idx) => (
                    <span key={idx} className="dna-chip">
                      {o}
                      <button
                        type="button"
                        onClick={() => {
                          markHuman('services_and_products.offerings')
                          setDraft({ ...draft, services_and_products: { ...draft.services_and_products, offerings: draft.services_and_products.offerings.filter((_, i) => i !== idx) } })
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </span>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                  <input value={newOffering} onChange={e => setNewOffering(e.target.value)} placeholder="Add service or property tier..." />
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      if (!newOffering.trim()) return
                      markHuman('services_and_products.offerings')
                      setDraft({ ...draft, services_and_products: { ...draft.services_and_products, offerings: [...draft.services_and_products.offerings, newOffering.trim()] } })
                      setNewOffering('')
                    }}
                  >
                    <Plus size={14} /> Add
                  </button>
                </div>
              </label>
              <label style={{ marginTop: '12px', display: 'block' }}>
                <span className="dna-label-row">
                  <span>Pricing &amp; Qualification Notes</span>
                  <OriginBadge origin={provenance['services_and_products.pricing_notes']} />
                </span>
                <textarea
                  rows={3}
                  value={draft.services_and_products.pricing_notes}
                  onChange={e => {
                    markHuman('services_and_products.pricing_notes')
                    setDraft({ ...draft, services_and_products: { ...draft.services_and_products, pricing_notes: e.target.value } })
                  }}
                />
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="dna-form-section">
              <h3>3. Website URL &amp; Information Extraction</h3>
              <p style={{ fontSize: '13px', color: '#64748b', marginTop: 0 }}>
                Provide your website URL to extract a summary or auto-fill your Business Profile, Services, and Ideal Customer Profile.
              </p>
              <div style={{ display: 'flex', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <input
                  style={{ flex: 1, minWidth: '220px' }}
                  value={draft.website_extraction.website_url}
                  onChange={e => {
                    markHuman('website_extraction.website_url')
                    setDraft({ ...draft, website_extraction: { ...draft.website_extraction, website_url: e.target.value } })
                  }}
                  placeholder="buildicy.com or https://yourcompany.com"
                />
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => extractMutation.mutate(normalizeWebsiteInput(draft.website_extraction.website_url))}
                  disabled={extractMutation.isPending}
                >
                  {extractMutation.isPending ? <LoaderCircle className="spin" size={14} /> : <Globe size={14} />}
                  {extractMutation.isPending ? 'Extracting...' : 'Extract Summary'}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => scrapeAndFillMutation.mutate(normalizeWebsiteInput(draft.website_extraction.website_url))}
                  disabled={scrapeAndFillMutation.isPending || !draft.website_extraction.website_url.trim()}
                >
                  {scrapeAndFillMutation.isPending ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
                  {scrapeAndFillMutation.isPending ? 'Auto-Filling...' : 'Auto-Fill All Steps'}
                </button>
              </div>
              <label>
                <span className="dna-label-row">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                    Extracted Business Summary
                    <span className="status-pill pill-purple">{draft.website_extraction.extraction_status}</span>
                  </span>
                  <OriginBadge origin={provenance['website_extraction.extracted_summary']} />
                </span>
                <textarea
                  rows={4}
                  value={draft.website_extraction.extracted_summary}
                  onChange={e => {
                    markHuman('website_extraction.extracted_summary')
                    setDraft({ ...draft, website_extraction: { ...draft.website_extraction, extracted_summary: e.target.value } })
                  }}
                />
              </label>
            </div>
          )}

          {step === 4 && (
            <div className="dna-form-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>4. Document Uploads (PDFs, Brochures, FAQs, Price Lists, Policies)</h3>
                <HumanOnlyBadge />
              </div>
              <div className="dna-doc-list">
                {draft.documents.map(doc => (
                  <div key={doc.id} className="dna-doc-row">
                    <div>
                      <strong>{doc.name}</strong>
                      <small>{doc.category.toUpperCase()} · {doc.summary || 'Uploaded for AI knowledge indexing'}</small>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span className={`status-pill ${doc.status === 'approved' ? 'pill-green' : 'pill-purple'}`}>{doc.status}</span>
                      {doc.url && (
                        <button
                          type="button"
                          className="secondary-button"
                          style={{ padding: '4px 8px', fontSize: '12px' }}
                          onClick={async () => {
                            try {
                              const token = sessionStorage.getItem('buildicy_access_token') ?? localStorage.getItem('buildicy_access_token')
                              const res = await fetch(doc.url!, {
                                headers: {
                                  ...(token ? { Authorization: `Bearer ${token}` } : {}),
                                  ...(mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : {}),
                                },
                              })
                              if (!res.ok) throw new Error('Unable to download document.')
                              const blob = await res.blob()
                              const blobUrl = URL.createObjectURL(blob)
                              window.open(blobUrl, '_blank', 'noopener,noreferrer')
                            } catch (err) {
                              setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Download failed.' })
                            }
                          }}
                        >
                          Download
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={async () => {
                          markHuman('documents')
                          if (doc.url) {
                            await api(`/documents/${encodeURIComponent(doc.id)}`, {
                              method: 'DELETE',
                              headers: mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : undefined,
                            }).catch(() => undefined)
                          }
                          const nextDraft = { ...draft, documents: draft.documents.filter(d => d.id !== doc.id) }
                          setDraft(nextDraft)
                          saveMutation.mutate({ payload: nextDraft, silent: true })
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="file"
                  accept=".pdf,.txt,.md,.csv,.doc,.docx"
                  onChange={e => {
                    const file = e.target.files?.[0] ?? null
                    setSelectedFile(file)
                    if (file && !newDocName.trim()) setNewDocName(file.name)
                  }}
                  style={{ maxWidth: '240px' }}
                />
                <input value={newDocName} onChange={e => setNewDocName(e.target.value)} placeholder="Document title or filename (e.g. 2026_Price_Sheet.pdf)" style={{ flex: 1 }} />
                <select value={newDocCategory} onChange={e => setNewDocCategory(e.target.value as typeof newDocCategory)}>
                  <option value="pdf">PDF</option>
                  <option value="brochure">Brochure</option>
                  <option value="faq">FAQ</option>
                  <option value="price_list">Price List</option>
                  <option value="policy">Policy</option>
                </select>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={uploadingDoc || (!selectedFile && !newDocName.trim())}
                  onClick={async () => {
                    if (!selectedFile && !newDocName.trim()) return
                    setUploadingDoc(true)
                    try {
                      markHuman('documents')
                      let uploaded: { id: string; title: string; download_url?: string; file_size?: number }
                      if (selectedFile) {
                        const fd = new FormData()
                        fd.append('file', selectedFile)
                        fd.append('title', newDocName.trim() || selectedFile.name)
                        fd.append('category', newDocCategory)
                        uploaded = await api<{ id: string; title: string; download_url?: string; file_size?: number }>('/documents/upload', {
                          method: 'POST',
                          headers: mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : undefined,
                          body: fd,
                        })
                      } else {
                        uploaded = await api<{ id: string; title: string; download_url?: string; file_size?: number }>('/documents/upload', {
                          method: 'POST',
                          headers: mode === 'admin' ? { 'X-Workspace-Id': workspaceId } : undefined,
                          body: JSON.stringify({
                            title: newDocName.trim(),
                            filename: newDocName.trim(),
                            category: newDocCategory,
                            content: `Business DNA document (${newDocCategory}): ${newDocName.trim()}`,
                          }),
                        })
                      }
                      const nextDraft = {
                        ...draft,
                        documents: [
                          ...draft.documents,
                          {
                            id: uploaded.id,
                            name: uploaded.title || newDocName.trim(),
                            category: newDocCategory,
                            status: 'uploaded' as const,
                            url: uploaded.download_url || `/api/v1/documents/${uploaded.id}/download`,
                            summary: uploaded.file_size ? `Stored (${Math.max(1, Math.round(uploaded.file_size / 1024))} KB) & indexed for AI.` : 'Submitted during Business DNA onboarding.',
                          },
                        ],
                      }
                      setDraft(nextDraft)
                      saveMutation.mutate({ payload: nextDraft, silent: true })
                      setNewDocName('')
                      setSelectedFile(null)
                      setNotice({ type: 'success', text: 'Document uploaded to workspace storage and linked to Business DNA.' })
                    } catch (err) {
                      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Document upload failed.' })
                    } finally {
                      setUploadingDoc(false)
                    }
                  }}
                >
                  {uploadingDoc ? <LoaderCircle className="spin" size={14} /> : <Plus size={14} />} Upload Document
                </button>
              </div>
            </div>
          )}

          {step === 5 && (
            <div className="dna-form-section">
              <h3>5. Target Customer Information</h3>
              <label>
                <span className="dna-label-row">
                  <span>Ideal Customer Profile (ICP)</span>
                  <OriginBadge origin={provenance['target_customer.ideal_customer_profile']} />
                </span>
                <textarea
                  rows={3}
                  value={draft.target_customer.ideal_customer_profile}
                  onChange={e => {
                    markHuman('target_customer.ideal_customer_profile')
                    setDraft({ ...draft, target_customer: { ...draft.target_customer, ideal_customer_profile: e.target.value } })
                  }}
                />
              </label>
              <label style={{ marginTop: '12px', display: 'block' }}>
                <span className="dna-label-row">
                  <span>Disqualified Profiles (Who AI should filter out)</span>
                  {provenance['target_customer.disqualified_profiles'] === 'human'
                    ? <OriginBadge origin="human" />
                    : <HumanOnlyBadge />}
                </span>
                <textarea
                  rows={3}
                  value={draft.target_customer.disqualified_profiles}
                  onChange={e => {
                    markHuman('target_customer.disqualified_profiles')
                    setDraft({ ...draft, target_customer: { ...draft.target_customer, disqualified_profiles: e.target.value } })
                  }}
                />
              </label>
            </div>
          )}

          {step === 6 && (
            <div className="dna-form-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>6. Business Rules &amp; AI Restrictions</h3>
                <HumanOnlyBadge />
              </div>

              <div className="dna-human-guard-banner">
                <Lock size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <strong>Human &amp; Compliance Controlled — Never Auto-Filled by AI:</strong> Qualification rules and strict AI restrictions define legal and operational boundaries, so they must always be entered or verified directly by you.
                </div>
              </div>

              <label>
                <span className="dna-label-row">
                  <span>Qualification Rules</span>
                  <OriginBadge origin={provenance['business_rules_and_restrictions.qualification_rules']} />
                </span>
                <ul className="dna-bullet-list">
                  {draft.business_rules_and_restrictions.qualification_rules.map((r, i) => (
                    <li key={i}>
                      <span>{r}</span>
                      <button
                        type="button"
                        onClick={() => {
                          markHuman('business_rules_and_restrictions.qualification_rules')
                          setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, qualification_rules: draft.business_rules_and_restrictions.qualification_rules.filter((_, idx) => idx !== i) } })
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input value={newRule} onChange={e => setNewRule(e.target.value)} placeholder="Add business qualification rule..." />
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      if (!newRule.trim()) return
                      markHuman('business_rules_and_restrictions.qualification_rules')
                      setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, qualification_rules: [...draft.business_rules_and_restrictions.qualification_rules, newRule.trim()] } })
                      setNewRule('')
                    }}
                  >
                    <Plus size={14} /> Add
                  </button>
                </div>
              </label>

              <label style={{ marginTop: '14px', display: 'block' }}>
                <span className="dna-label-row">
                  <span>Strict AI Restrictions (What AI must NEVER do)</span>
                  <OriginBadge origin={provenance['business_rules_and_restrictions.ai_restrictions']} />
                </span>
                <ul className="dna-bullet-list">
                  {draft.business_rules_and_restrictions.ai_restrictions.map((r, i) => (
                    <li key={i}>
                      <span>{r}</span>
                      <button
                        type="button"
                        onClick={() => {
                          markHuman('business_rules_and_restrictions.ai_restrictions')
                          setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, ai_restrictions: draft.business_rules_and_restrictions.ai_restrictions.filter((_, idx) => idx !== i) } })
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input value={newRestriction} onChange={e => setNewRestriction(e.target.value)} placeholder="Add AI guardrail or restriction..." />
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      if (!newRestriction.trim()) return
                      markHuman('business_rules_and_restrictions.ai_restrictions')
                      setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, ai_restrictions: [...draft.business_rules_and_restrictions.ai_restrictions, newRestriction.trim()] } })
                      setNewRestriction('')
                    }}
                  >
                    <Plus size={14} /> Add
                  </button>
                </div>
              </label>
            </div>
          )}

          {step === 7 && (
            <div className="dna-form-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>7. Required Integrations</h3>
                <HumanOnlyBadge />
              </div>
              <p style={{ fontSize: '13px', color: '#64748b', marginTop: 0 }}>
                Select the channels and calendar you want Buildicy engineers to connect for your workspace.
              </p>
              <div className="dna-fields-2">
                <label>
                  <span className="dna-label-row">
                    <span>Calendar Booking URL</span>
                    <OriginBadge origin={provenance['required_integrations.booking_url']} />
                  </span>
                  <input
                    value={draft.required_integrations.booking_url}
                    onChange={e => {
                      markHuman('required_integrations.booking_url')
                      setDraft({ ...draft, required_integrations: { ...draft.required_integrations, booking_url: e.target.value } })
                    }}
                    placeholder="https://calendly.com/..."
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>Calendar Provider</span>
                    <OriginBadge origin={provenance['required_integrations.calendar_provider']} />
                  </span>
                  <input
                    value={draft.required_integrations.calendar_provider}
                    onChange={e => {
                      markHuman('required_integrations.calendar_provider')
                      setDraft({ ...draft, required_integrations: { ...draft.required_integrations, calendar_provider: e.target.value } })
                    }}
                  />
                </label>
                <label>
                  <span className="dna-label-row">
                    <span>CRM Destination</span>
                    <OriginBadge origin={provenance['required_integrations.crm_provider']} />
                  </span>
                  <input
                    value={draft.required_integrations.crm_provider}
                    onChange={e => {
                      markHuman('required_integrations.crm_provider')
                      setDraft({ ...draft, required_integrations: { ...draft.required_integrations, crm_provider: e.target.value } })
                    }}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', gap: '18px', marginTop: '14px' }}>
                <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', display: 'flex' }}>
                  <input
                    type="checkbox"
                    checked={draft.required_integrations.whatsapp}
                    onChange={e => {
                      markHuman('required_integrations.whatsapp')
                      setDraft({ ...draft, required_integrations: { ...draft.required_integrations, whatsapp: e.target.checked } })
                    }}
                  />
                  <span>WhatsApp Business AI</span>
                </label>
                <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', display: 'flex' }}>
                  <input
                    type="checkbox"
                    checked={draft.required_integrations.meta_ads}
                    onChange={e => {
                      markHuman('required_integrations.meta_ads')
                      setDraft({ ...draft, required_integrations: { ...draft.required_integrations, meta_ads: e.target.checked } })
                    }}
                  />
                  <span>Meta / Instagram Lead Ads</span>
                </label>
              </div>
            </div>
          )}

          {step === 8 && (
            <div className="dna-form-section">
              <h3>8. Knowledge Review &amp; Approval</h3>
              <div className="dna-summary-grid">
                <div><small>Business</small><strong>{draft.business_profile.business_name}</strong></div>
                <div><small>Minimum Budget</small><strong>{draft.services_and_products.currency} {draft.services_and_products.minimum_budget.toLocaleString()}</strong></div>
                <div><small>Documents</small><strong>{draft.documents.length} attached</strong></div>
                <div><small>Booking Link</small><strong>{draft.required_integrations.booking_url || 'Missing'}</strong></div>
                <div><small>Qualification Rules (Human)</small><strong>{draft.business_rules_and_restrictions.qualification_rules.length} defined</strong></div>
                <div><small>AI Restrictions (Human)</small><strong>{draft.business_rules_and_restrictions.ai_restrictions.length} defined</strong></div>
              </div>
              {record.admin_review_notes && (
                <div className="dna-admin-note">
                  <strong>Buildicy Agency Review Note:</strong> {record.admin_review_notes}
                </div>
              )}

              {mode === 'admin' && (
                <div className="dna-admin-actions">
                  <label>Agency Review Notes
                    <textarea rows={2} value={adminNotes} onChange={e => setAdminNotes(e.target.value)} placeholder="Notes for client or internal AI deployment confirmation..." />
                  </label>
                  <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                    <button type="button" className="site-btn-primary" onClick={() => adminApproveMutation.mutate('approve')}>
                      <CheckCircle2 size={15} /> Approve Business DNA &amp; Activate AI
                    </button>
                    <button type="button" className="secondary-button" onClick={() => adminApproveMutation.mutate('request-changes')}>
                      Request Client Corrections
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="dna-footer-actions">
            <button type="button" className="secondary-button" disabled={step === 1} onClick={() => setStep(s => Math.max(1, s - 1))}>
              Previous
            </button>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                className="secondary-button"
                onClick={() => saveMutation.mutate({ payload: draft })}
                disabled={saveMutation.isPending}
              >
                {saveMutation.isPending ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
                {saveMutation.isPending ? 'Saving…' : 'Save Progress'}
              </button>
              {step < 8 && (
                <button type="button" className="site-btn-primary" onClick={() => setStep(s => Math.min(8, s + 1))}>
                  Next Step
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
