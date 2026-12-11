import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Building2, Briefcase, Globe, FileText, Users, ShieldAlert,
  Plug, CheckCircle2, AlertTriangle, Sparkles, Check, Plus, Trash2
} from 'lucide-react'
import type { BusinessDnaInput } from '../../../packages/contracts/src/index'
import type { BusinessDnaRecord } from '../../../packages/platform/src/business-dna'
import { api } from '../App'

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
  const [newOffering, setNewOffering] = useState('')
  const [newRule, setNewRule] = useState('')
  const [newRestriction, setNewRestriction] = useState('')
  const [newDocName, setNewDocName] = useState('')
  const [newDocCategory, setNewDocCategory] = useState<'pdf' | 'brochure' | 'faq' | 'price_list' | 'policy'>('pdf')
  const [adminNotes, setAdminNotes] = useState('')
  const [notice, setNotice] = useState('')

  const dnaQuery = useQuery({
    queryKey: ['business-dna', workspaceId],
    queryFn: () =>
      api<BusinessDnaRecord>(
        mode === 'admin'
          ? `/business-dna?workspace_id=${encodeURIComponent(workspaceId)}`
          : '/business-dna'
      ),
  })

  useEffect(() => {
    if (dnaQuery.data?.dna) {
      setDraft(dnaQuery.data.dna)
    }
  }, [dnaQuery.data])

  const saveMutation = useMutation({
    mutationFn: (payload: BusinessDnaInput) =>
      api<BusinessDnaRecord>(
        mode === 'admin'
          ? `/business-dna?workspace_id=${encodeURIComponent(workspaceId)}`
          : '/business-dna',
        { method: 'PUT', body: JSON.stringify(payload) }
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['business-dna', workspaceId] })
      qc.invalidateQueries({ queryKey: ['admin-business-dna'] })
      setNotice('Business DNA saved and conflict check updated.')
      setTimeout(() => setNotice(''), 3500)
    },
    onError: (err: Error) => {
      setNotice(err.message || 'Unable to save Business DNA.')
    },
  })

  const extractMutation = useMutation({
    mutationFn: (website_url: string) =>
      api<{ extracted_summary?: string; extraction_status?: 'extracted' }>(
        '/business-dna/extract-website',
        { method: 'POST', body: JSON.stringify({ website_url }) }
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
        saveMutation.mutate(next)
      }
    },
    onError: (err: Error) => {
      setNotice(err.message || 'Website extraction failed.')
    },
  })

  const adminApproveMutation = useMutation({
    mutationFn: (action: 'approve' | 'request-changes') =>
      api(`/admin/business-dna/${encodeURIComponent(workspaceId)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ notes: adminNotes }),
      }),
    onSuccess: (_res, action) => {
      qc.invalidateQueries({ queryKey: ['business-dna', workspaceId] })
      qc.invalidateQueries({ queryKey: ['admin-business-dna'] })
      setNotice(action === 'approve' ? 'Business DNA approved & synced to AI Growth Engine.' : 'Requested client updates on Business DNA.')
      setTimeout(() => setNotice(''), 4000)
    },
    onError: (err: Error) => {
      setNotice(err.message || 'Action failed.')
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
    return <div className="panel" style={{ padding: '24px' }}>Loading Business DNA profile…</div>
  }

  const record = dnaQuery.data
  const statusLabels: Record<BusinessDnaRecord['status'], { label: string; cls: string }> = {
    draft: { label: 'Draft in Progress', cls: 'pill-neutral' },
    submitted_for_review: { label: 'Awaiting Buildicy Admin Approval', cls: 'pill-amber' },
    changes_requested: { label: 'Corrections Requested', cls: 'pill-rose' },
    approved: { label: 'Approved & Live in AI Engine', cls: 'pill-green' },
  }
  const st = statusLabels[record.status]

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
                ? 'Review client-submitted business knowledge, verify conflict checks, and approve before activating AI qualification.'
                : 'Share your business details, offers, documents, and rules. Buildicy engineers handle all technical AI configuration.'}
            </p>
          </div>
          {mode === 'client' && (
            <button
              type="button"
              className="site-btn-primary"
              onClick={() => saveMutation.mutate({ ...draft, client_approved: true })}
              disabled={saveMutation.isPending}
            >
              <CheckCircle2 size={15} /> {draft.client_approved ? 'Re-submit Approved DNA' : 'Approve & Submit to Buildicy'}
            </button>
          )}
        </div>

        {/* Conflict & Completeness Alerts */}
        {record.conflicts.length > 0 && (
          <div className="dna-conflicts-box">
            <strong><AlertTriangle size={15} /> Detected Conflicts & Incomplete Details ({record.conflicts.length})</strong>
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

        {notice && (
          <div className="dna-notice">
            <Check size={15} /> {notice}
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
                <label>Business Name
                  <input value={draft.business_profile.business_name} onChange={e => setDraft({ ...draft, business_profile: { ...draft.business_profile, business_name: e.target.value } })} />
                </label>
                <label>Industry / Vertical
                  <input value={draft.business_profile.industry} onChange={e => setDraft({ ...draft, business_profile: { ...draft.business_profile, industry: e.target.value } })} />
                </label>
                <label>Primary Service Locations
                  <input value={draft.business_profile.location} onChange={e => setDraft({ ...draft, business_profile: { ...draft.business_profile, location: e.target.value } })} />
                </label>
                <label>Business Hours
                  <input value={draft.business_profile.business_hours} onChange={e => setDraft({ ...draft, business_profile: { ...draft.business_profile, business_hours: e.target.value } })} />
                </label>
                <label style={{ gridColumn: '1 / -1' }}>Brand Communication Tone
                  <input value={draft.business_profile.brand_tone} onChange={e => setDraft({ ...draft, business_profile: { ...draft.business_profile, brand_tone: e.target.value } })} />
                </label>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="dna-form-section">
              <h3>2. Services, Products & Pricing</h3>
              <div className="dna-fields-2">
                <label>Minimum Qualified Budget ({draft.services_and_products.currency})
                  <input
                    type="number"
                    value={draft.services_and_products.minimum_budget}
                    onChange={e => setDraft({ ...draft, services_and_products: { ...draft.services_and_products, minimum_budget: Number(e.target.value || 0) } })}
                  />
                </label>
                <label>Currency
                  <input value={draft.services_and_products.currency} onChange={e => setDraft({ ...draft, services_and_products: { ...draft.services_and_products, currency: e.target.value } })} />
                </label>
              </div>
              <label style={{ marginTop: '12px', display: 'block' }}>Core Offerings
                <div className="dna-chip-list">
                  {draft.services_and_products.offerings.map((o, idx) => (
                    <span key={idx} className="dna-chip">
                      {o}
                      <button type="button" onClick={() => setDraft({ ...draft, services_and_products: { ...draft.services_and_products, offerings: draft.services_and_products.offerings.filter((_, i) => i !== idx) } })}><Trash2 size={12} /></button>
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
                      setDraft({ ...draft, services_and_products: { ...draft.services_and_products, offerings: [...draft.services_and_products.offerings, newOffering.trim()] } })
                      setNewOffering('')
                    }}
                  >
                    <Plus size={14} /> Add
                  </button>
                </div>
              </label>
              <label style={{ marginTop: '12px', display: 'block' }}>Pricing & Qualification Notes
                <textarea rows={3} value={draft.services_and_products.pricing_notes} onChange={e => setDraft({ ...draft, services_and_products: { ...draft.services_and_products, pricing_notes: e.target.value } })} />
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="dna-form-section">
              <h3>3. Website URL & Information Extraction</h3>
              <p style={{ fontSize: '13px', color: '#64748b', marginTop: 0 }}>
                Provide your website URL so Buildicy can extract verified service descriptions and positioning.
              </p>
              <div style={{ display: 'flex', gap: '10px', marginBottom: '12px' }}>
                <input
                  value={draft.website_extraction.website_url}
                  onChange={e => setDraft({ ...draft, website_extraction: { ...draft.website_extraction, website_url: e.target.value } })}
                  placeholder="https://yourcompany.com"
                />
                <button
                  type="button"
                  className="site-btn-primary"
                  onClick={() => extractMutation.mutate(draft.website_extraction.website_url)}
                  disabled={extractMutation.isPending}
                >
                  <Sparkles size={14} /> {extractMutation.isPending ? 'Extracting...' : 'Extract Summary'}
                </button>
              </div>
              <label>Extracted Business Summary <span className="status-pill pill-purple">{draft.website_extraction.extraction_status}</span>
                <textarea
                  rows={4}
                  value={draft.website_extraction.extracted_summary}
                  onChange={e => setDraft({ ...draft, website_extraction: { ...draft.website_extraction, extracted_summary: e.target.value } })}
                />
              </label>
            </div>
          )}

          {step === 4 && (
            <div className="dna-form-section">
              <h3>4. Document Uploads (PDFs, Brochures, FAQs, Price Lists, Policies)</h3>
              <div className="dna-doc-list">
                {draft.documents.map(doc => (
                  <div key={doc.id} className="dna-doc-row">
                    <div>
                      <strong>{doc.name}</strong>
                      <small>{doc.category.toUpperCase()} · {doc.summary || 'Uploaded for AI knowledge indexing'}</small>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span className={`status-pill ${doc.status === 'approved' ? 'pill-green' : 'pill-purple'}`}>{doc.status}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setDraft({ ...draft, documents: draft.documents.filter(d => d.id !== doc.id) })}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
                <input value={newDocName} onChange={e => setNewDocName(e.target.value)} placeholder="Document filename (e.g. 2026_Price_Sheet.pdf)" style={{ flex: 1 }} />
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
                  onClick={() => {
                    if (!newDocName.trim()) return
                    setDraft({
                      ...draft,
                      documents: [
                        ...draft.documents,
                        { id: `doc-${Date.now()}`, name: newDocName.trim(), category: newDocCategory, status: 'uploaded', summary: 'Submitted during Business DNA onboarding.' },
                      ],
                    })
                    setNewDocName('')
                  }}
                >
                  <Plus size={14} /> Attach Document
                </button>
              </div>
            </div>
          )}

          {step === 5 && (
            <div className="dna-form-section">
              <h3>5. Target Customer Information</h3>
              <label>Ideal Customer Profile (ICP)
                <textarea rows={3} value={draft.target_customer.ideal_customer_profile} onChange={e => setDraft({ ...draft, target_customer: { ...draft.target_customer, ideal_customer_profile: e.target.value } })} />
              </label>
              <label style={{ marginTop: '12px', display: 'block' }}>Disqualified Profiles (Who AI should filter out)
                <textarea rows={3} value={draft.target_customer.disqualified_profiles} onChange={e => setDraft({ ...draft, target_customer: { ...draft.target_customer, disqualified_profiles: e.target.value } })} />
              </label>
            </div>
          )}

          {step === 6 && (
            <div className="dna-form-section">
              <h3>6. Business Rules & AI Restrictions</h3>
              <label>Qualification Rules
                <ul className="dna-bullet-list">
                  {draft.business_rules_and_restrictions.qualification_rules.map((r, i) => (
                    <li key={i}>
                      <span>{r}</span>
                      <button type="button" onClick={() => setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, qualification_rules: draft.business_rules_and_restrictions.qualification_rules.filter((_, idx) => idx !== i) } })}><Trash2 size={12} /></button>
                    </li>
                  ))}
                </ul>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input value={newRule} onChange={e => setNewRule(e.target.value)} placeholder="Add business qualification rule..." />
                  <button type="button" className="secondary-button" onClick={() => { if (!newRule.trim()) return; setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, qualification_rules: [...draft.business_rules_and_restrictions.qualification_rules, newRule.trim()] } }); setNewRule('') }}><Plus size={14} /> Add</button>
                </div>
              </label>

              <label style={{ marginTop: '14px', display: 'block' }}>Strict AI Restrictions (What AI must NEVER do)
                <ul className="dna-bullet-list">
                  {draft.business_rules_and_restrictions.ai_restrictions.map((r, i) => (
                    <li key={i}>
                      <span>{r}</span>
                      <button type="button" onClick={() => setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, ai_restrictions: draft.business_rules_and_restrictions.ai_restrictions.filter((_, idx) => idx !== i) } })}><Trash2 size={12} /></button>
                    </li>
                  ))}
                </ul>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input value={newRestriction} onChange={e => setNewRestriction(e.target.value)} placeholder="Add AI guardrail or restriction..." />
                  <button type="button" className="secondary-button" onClick={() => { if (!newRestriction.trim()) return; setDraft({ ...draft, business_rules_and_restrictions: { ...draft.business_rules_and_restrictions, ai_restrictions: [...draft.business_rules_and_restrictions.ai_restrictions, newRestriction.trim()] } }); setNewRestriction('') }}><Plus size={14} /> Add</button>
                </div>
              </label>
            </div>
          )}

          {step === 7 && (
            <div className="dna-form-section">
              <h3>7. Required Integrations</h3>
              <p style={{ fontSize: '13px', color: '#64748b', marginTop: 0 }}>
                Select the channels and calendar you want Buildicy engineers to connect for your workspace.
              </p>
              <div className="dna-fields-2">
                <label>Calendar Booking URL
                  <input value={draft.required_integrations.booking_url} onChange={e => setDraft({ ...draft, required_integrations: { ...draft.required_integrations, booking_url: e.target.value } })} placeholder="https://calendly.com/..." />
                </label>
                <label>Calendar Provider
                  <input value={draft.required_integrations.calendar_provider} onChange={e => setDraft({ ...draft, required_integrations: { ...draft.required_integrations, calendar_provider: e.target.value } })} />
                </label>
                <label>CRM Destination
                  <input value={draft.required_integrations.crm_provider} onChange={e => setDraft({ ...draft, required_integrations: { ...draft.required_integrations, crm_provider: e.target.value } })} />
                </label>
              </div>
              <div style={{ display: 'flex', gap: '18px', marginTop: '14px' }}>
                <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', display: 'flex' }}>
                  <input type="checkbox" checked={draft.required_integrations.whatsapp} onChange={e => setDraft({ ...draft, required_integrations: { ...draft.required_integrations, whatsapp: e.target.checked } })} />
                  <span>WhatsApp Business AI</span>
                </label>
                <label style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', display: 'flex' }}>
                  <input type="checkbox" checked={draft.required_integrations.meta_ads} onChange={e => setDraft({ ...draft, required_integrations: { ...draft.required_integrations, meta_ads: e.target.checked } })} />
                  <span>Meta / Instagram Lead Ads</span>
                </label>
              </div>
            </div>
          )}

          {step === 8 && (
            <div className="dna-form-section">
              <h3>8. Knowledge Review & Approval</h3>
              <div className="dna-summary-grid">
                <div><small>Business</small><strong>{draft.business_profile.business_name}</strong></div>
                <div><small>Minimum Budget</small><strong>{draft.services_and_products.currency} {draft.services_and_products.minimum_budget.toLocaleString()}</strong></div>
                <div><small>Documents</small><strong>{draft.documents.length} attached</strong></div>
                <div><small>Booking Link</small><strong>{draft.required_integrations.booking_url || 'Missing'}</strong></div>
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
                      <CheckCircle2 size={15} /> Approve Business DNA & Activate AI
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
              <button type="button" className="secondary-button" onClick={() => saveMutation.mutate(draft)} disabled={saveMutation.isPending}>
                Save Progress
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
