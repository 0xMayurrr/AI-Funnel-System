import { useState } from 'react'
import {
  Command, ArrowRight, Check, Sparkles, ShieldCheck, Calendar,
  PhoneCall, RefreshCw, TrendingUp, Building2, GraduationCap,
  Briefcase, Users, ChevronDown, ChevronUp, MessageSquare,
  Layers, CheckCircle2, Lock, Send
} from 'lucide-react'
import { BUILDICY_PACKAGES } from '../../../packages/platform/src/packages'

const INDUSTRIES = [
  {
    id: 'real_estate',
    label: 'Real Estate',
    icon: Building2,
    headline: 'Convert luxury property & off-market enquiries into booked private viewings.',
    metrics: '+42% faster speed-to-lead · 88% tour show-up rate',
    example: 'Qualifies buyer budget ($1M+), cash vs mortgage pre-approval, and closing timeline before booking senior closers.',
  },
  {
    id: 'coaching',
    label: 'Coaching',
    icon: Users,
    headline: 'Fill high-ticket discovery calls with pre-qualified coaching applicants.',
    metrics: '3.2x qualified calendar density · Zero tire-kickers',
    example: 'Reviews application goals, readiness, and investment tier before routing directly to your calendar.',
  },
  {
    id: 'consulting',
    label: 'Consulting',
    icon: Briefcase,
    headline: 'Turn inbound advisory enquiries into scoped retainer consultations.',
    metrics: '19 hrs/wk saved on manual discovery screening',
    example: 'Captures project scope, urgency, and decision-maker authority while handling pricing objections.',
  },
  {
    id: 'education',
    label: 'Education Consulting',
    icon: GraduationCap,
    headline: 'Guide prospective students & parents from enquiry to enrollment counseling.',
    metrics: '+31% recovered missed-intake applications',
    example: 'Collects academic background, intake year, destination preferences, and books counselor sessions automatically.',
  },
  {
    id: 'b2b',
    label: 'B2B Services',
    icon: Layers,
    headline: 'Capture multi-channel B2B demand and eliminate lead leakage across teams.',
    metrics: '100% CRM attribution · Automated no-show recovery',
    example: 'Syncs Meta Ads, web forms, and inbound calls into unified qualification & instant calendar scheduling.',
  },
] as const

const FAQS = [
  {
    q: 'Do we have to build funnels or configure AI prompts ourselves?',
    a: 'No. Buildicy is a Done-For-You (DFY) AI Growth Systems platform. You complete a guided Business DNA onboarding once, and our engineering team builds, tests, and maintains your funnels, AI qualification rules, and calendar integrations.',
  },
  {
    q: 'How is Buildicy different from a generic chatbot or DIY funnel builder?',
    a: 'Generic chatbots only answer basic questions and DIY builders leave you to wire everything yourself. Buildicy operates a complete, agency-managed revenue engine: intake, Business DNA qualification, live calendar booking, AI No-show Recovery, Lead Reactivation, and Conversion Optimisation.',
  },
  {
    q: 'What can our team see and control in the Client Portal?',
    a: 'Your portal is built for business owners and sales leaders: track enquiries, lead scores, AI conversations, booked appointments, no-show recovery, and funnel conversion performance. You can request any funnel or AI rule change in one click without touching technical settings.',
  },
  {
    q: 'Which packages include AI No-show Recovery, WhatsApp AI, and Lead Reactivation?',
    a: 'AI No-show Recovery is included in all packages (Starter, Growth, Scale). AI Voice Receptionist and WhatsApp AI are included in Growth and Scale. AI Lead Reactivation, AI Conversation Insights, and AI Conversion Optimisation are exclusive to Scale.',
  },
]

export function PublicWebsite({
  onNavigateLogin,
  onNavigateFunnel,
}: {
  onNavigateLogin: () => void
  onNavigateFunnel: (slug: string) => void
}) {
  const [activeIndustry, setActiveIndustry] = useState<(typeof INDUSTRIES)[number]['id']>('real_estate')
  const [openFaq, setOpenFaq] = useState<number | null>(0)
  const [contactSent, setContactSent] = useState(false)
  const [contactForm, setContactForm] = useState({ name: '', email: '', company: '', message: '' })

  const industry = INDUSTRIES.find(i => i.id === activeIndustry) ?? INDUSTRIES[0]

  return (
    <div className="site-shell">
      {/* Top Navigation */}
      <header className="site-nav">
        <div className="site-container site-nav-inner">
          <a href="#top" className="site-brand">
            <span className="brand-mark"><Command size={17} strokeWidth={2.5} /></span>
            <span>buildicy</span>
            <span className="site-tag">AI GROWTH SYSTEMS</span>
          </a>

          <nav className="site-links">
            <a href="#how-it-works">How It Works</a>
            <a href="#capabilities">Capabilities</a>
            <a href="#packages">Packages</a>
            <a href="#industries">Industries</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="site-nav-actions">
            <button type="button" className="site-btn-ghost" onClick={onNavigateLogin}>
              Portal Login
            </button>
            <button type="button" className="site-btn-primary" onClick={() => onNavigateFunnel('luxury-villa-inquiry')}>
              Try Live Funnel <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section id="top" className="site-hero">
        <div className="site-container site-hero-grid">
          <div className="site-hero-copy">
            <div className="site-pill">
              <Sparkles size={13} />
              <span>DONE-FOR-YOU AI GROWTH SYSTEMS</span>
            </div>
            <h1>
              Stop Losing Leads.<br />
              <span>Start Converting Enquiries.</span>
            </h1>
            <p className="site-hero-lead">
              Buildicy builds, configures, and operates your complete AI lead capture, qualification, booking, and recovery system. Your team simply logs in to close pre-qualified appointments.
            </p>
            <div className="site-hero-ctas">
              <button type="button" className="site-btn-primary lg" onClick={onNavigateLogin}>
                Explore Interactive Demo <ArrowRight size={16} />
              </button>
              <button type="button" className="site-btn-outline lg" onClick={() => onNavigateFunnel('luxury-villa-inquiry')}>
                Test Public Funnel
              </button>
            </div>
            <div className="site-hero-trust">
              <span><CheckCircle2 size={14} /> Agency-configured from your Business DNA</span>
              <span><CheckCircle2 size={14} /> AI No-show Recovery included in every plan</span>
            </div>
          </div>

          {/* Clean Dashboard Preview matching Swift Purple/White Theme */}
          <div className="site-preview-frame">
            <div className="site-preview-header">
              <div className="preview-dots"><span /><span /><span /></div>
              <span className="preview-url">app.buildicy.com · Prestige Luxury Realty (Scale)</span>
              <span className="preview-live">Live Demo</span>
            </div>
            <div className="site-preview-body">
              <div className="preview-kpi-row">
                <div className="preview-kpi">
                  <small>Qualified Leads</small>
                  <strong>129</strong>
                  <span className="kpi-pill green">+24% vs last week</span>
                </div>
                <div className="preview-kpi">
                  <small>Conversion Rate</small>
                  <strong>24%</strong>
                  <span className="kpi-pill green">+8% vs last week</span>
                </div>
                <div className="preview-kpi">
                  <small>Recovered Value</small>
                  <strong>$9.7M</strong>
                  <span className="kpi-pill purple">Scale AI</span>
                </div>
              </div>

              <div className="preview-chart-card">
                <div className="preview-chart-head">
                  <div>
                    <small>Pipeline & Conversion Trend</small>
                    <strong>$32,209 <span className="kpi-pill green">+22%</span></strong>
                  </div>
                  <span className="preview-chip">1Y</span>
                </div>
                <div className="preview-stepped-bars">
                  {[34, 48, 56, 78, 72, 86, 68, 94, 88, 76].map((h, idx) => (
                    <div key={idx} className="preview-bar-col">
                      <div className={`preview-bar ${idx === 7 ? 'active' : ''}`} style={{ height: `${h}%` }} />
                    </div>
                  ))}
                </div>
              </div>

              <div className="preview-leads-mini">
                <div className="preview-lead-row">
                  <div>
                    <strong>Marcus Vance</strong>
                    <small>$3.5M Waterfront Villa · Biscayne Island</small>
                  </div>
                  <span className="preview-status booked">Booked · 95</span>
                </div>
                <div className="preview-lead-row">
                  <div>
                    <strong>Sophia Martinez</strong>
                    <small>$4.2M 1031 Multi-Family · Brickell</small>
                  </div>
                  <span className="preview-status booked">Booked · 92</span>
                </div>
                <div className="preview-lead-row">
                  <div>
                    <strong>David Sterling</strong>
                    <small>$2.0M Penthouse · No-Show Recovery Active</small>
                  </div>
                  <span className="preview-status recovery">Recovering · 84</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Business Problems We Solve */}
      <section className="site-section alt">
        <div className="site-container">
          <div className="site-section-head">
            <span className="site-eyebrow">THE REVENUE LEAKAGE PROBLEM</span>
            <h2>Most businesses don’t have a lead problem. They have a conversion & follow-up problem.</h2>
          </div>
          <div className="site-grid-3">
            <div className="site-card">
              <h3>Slow Speed-to-Lead</h3>
              <p>Enquiries from ads and forms wait hours for a manual callback—by then, high-intent buyers have already booked a competitor.</p>
            </div>
            <div className="site-card">
              <h3>Unqualified Sales Calls</h3>
              <p>Senior closers waste hours screening low-budget browsers instead of speaking with verified, decision-ready prospects.</p>
            </div>
            <div className="site-card">
              <h3>No-Shows & Dormant Leads</h3>
              <p>Missed appointments are rarely systematically recovered, and thousands in past CRM enquiries sit untouched.</p>
            </div>
          </div>
        </div>
      </section>

      {/* How the AI Growth System Works */}
      <section id="how-it-works" className="site-section">
        <div className="site-container">
          <div className="site-section-head">
            <span className="site-eyebrow">HOW THE AI GROWTH SYSTEM WORKS</span>
            <h2>From raw enquiry to confirmed appointment—operated end-to-end by Buildicy.</h2>
          </div>
          <div className="site-grid-4">
            {[
              { step: '01', title: 'Capture Every Enquiry', desc: 'DFY landing funnels, Meta lead forms, WhatsApp messages, and inbound calls feed into one isolated workspace.' },
              { step: '02', title: 'Qualify With Business DNA', desc: 'Our AI engine scores budget, timeline, and fit strictly against your approved business rules and restrictions.' },
              { step: '03', title: 'Book Live Calendar Slots', desc: 'Qualified prospects receive instant booking links, confirmations, and automated pre-meeting reminders.' },
              { step: '04', title: 'Recover & Optimise', desc: 'Missed appointments trigger automated recovery, while dormant leads and funnel drop-offs are continuously optimised.' },
            ].map(item => (
              <div key={item.step} className="site-step-card">
                <span className="step-num">{item.step}</span>
                <h3>{item.title}</h3>
                <p>{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Three Standout Capabilities */}
      <section id="capabilities" className="site-section dark">
        <div className="site-container">
          <div className="site-section-head light">
            <span className="site-eyebrow purple">CORE GROWTH CAPABILITIES</span>
            <h2>Built to recover lost revenue at every stage of your pipeline.</h2>
          </div>
          <div className="site-grid-3">
            <div className="site-cap-card">
              <div className="cap-icon"><Calendar size={20} /></div>
              <span className="cap-badge">Included in All Packages</span>
              <h3>AI No-show Recovery</h3>
              <p>When a prospect misses a scheduled call or site visit, Buildicy automatically detects the no-show, initiates empathetic multi-step follow-up, and re-books them without manual chasing.</p>
            </div>
            <div className="site-cap-card">
              <div className="cap-icon"><RefreshCw size={20} /></div>
              <span className="cap-badge scale">Scale Exclusive</span>
              <h3>AI Lead Reactivation</h3>
              <p>Turn dead or stalled CRM databases back into active pipeline. Context-aware outreach re-engages past enquiries when new inventory, offers, or windows open.</p>
            </div>
            <div className="site-cap-card">
              <div className="cap-icon"><TrendingUp size={20} /></div>
              <span className="cap-badge scale">Scale Exclusive</span>
              <h3>AI Conversion Optimisation</h3>
              <p>AI analyzes thousands of qualification conversations to pinpoint objection friction, form drop-off points, and high-converting messaging—so your funnels improve every month.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Starter, Growth & Scale Packages */}
      <section id="packages" className="site-section">
        <div className="site-container">
          <div className="site-section-head">
            <span className="site-eyebrow">BUILDICY PACKAGES</span>
            <h2>Three clear Done-For-You tiers designed for every growth stage.</h2>
            <p>We handle configuration, deployment, and ongoing optimization. Choose the capabilities your business needs.</p>
          </div>

          <div className="site-packages-grid">
            {(['starter', 'growth', 'scale'] as const).map(code => {
              const pkg = BUILDICY_PACKAGES[code]
              const isPopular = code === 'growth'
              return (
                <div key={code} className={`site-pkg-card ${isPopular ? 'popular' : ''}`}>
                  {isPopular && <span className="pkg-popular-tag">MOST POPULAR</span>}
                  <div className="pkg-head">
                    <span className="pkg-code">{pkg.name}</span>
                    <h3>{pkg.tagline}</h3>
                    <p className="pkg-limits">
                      {pkg.limits.funnels === -1 ? 'Unlimited' : pkg.limits.funnels} DFY Funnels · Up to {pkg.limits.leads_per_month.toLocaleString()} leads/mo
                    </p>
                  </div>
                  <ul className="pkg-features">
                    {pkg.highlights.map(item => (
                      <li key={item}>
                        <Check size={15} />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className={isPopular ? 'site-btn-primary full' : 'site-btn-outline full'}
                    onClick={onNavigateLogin}
                  >
                    Explore {pkg.name} in Demo <ArrowRight size={15} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Industry Use Cases */}
      <section id="industries" className="site-section alt">
        <div className="site-container">
          <div className="site-section-head">
            <span className="site-eyebrow">INDUSTRY USE CASES</span>
            <h2>Tailored to high-consideration businesses where every enquiry counts.</h2>
          </div>

          <div className="industry-tabs">
            {INDUSTRIES.map(ind => {
              const Icon = ind.icon
              return (
                <button
                  key={ind.id}
                  type="button"
                  className={`industry-tab ${activeIndustry === ind.id ? 'active' : ''}`}
                  onClick={() => setActiveIndustry(ind.id)}
                >
                  <Icon size={16} />
                  <span>{ind.label}</span>
                </button>
              )
            })}
          </div>

          <div className="industry-detail-card">
            <div>
              <span className="industry-metric">{industry.metrics}</span>
              <h3>{industry.headline}</h3>
              <p>{industry.example}</p>
            </div>
            <button type="button" className="site-btn-primary" onClick={() => onNavigateFunnel('luxury-villa-inquiry')}>
              View Live Demo Funnel <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </section>

      {/* How Onboarding & Business DNA Work */}
      <section className="site-section">
        <div className="site-container">
          <div className="site-section-head">
            <span className="site-eyebrow">DONE-FOR-YOU ONBOARDING</span>
            <h2>You share your Business DNA. Buildicy builds and runs the system.</h2>
          </div>
          <div className="site-grid-4">
            {[
              { title: '1. Guided Business DNA', desc: 'Share services, pricing, target buyer criteria, documents, and AI restrictions in an 8-step guided flow.' },
              { title: '2. Conflict & Gap Detection', desc: 'Our system flags conflicting budget rules or missing calendar links before launch.' },
              { title: '3. Agency Build & QA', desc: 'Buildicy engineers configure your funnels, OpenAI qualification policies, and integrations.' },
              { title: '4. Monitor & Request Changes', desc: 'Track qualified leads and bookings in your Client Portal and request edits in one click.' },
            ].map(item => (
              <div key={item.title} className="site-card">
                <h3>{item.title}</h3>
                <p>{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Why Buildicy */}
      <section className="site-section alt">
        <div className="site-container">
          <div className="site-section-head">
            <span className="site-eyebrow">WHY BUILDICY</span>
            <h2>Built like enterprise infrastructure, operated as a dedicated growth partner.</h2>
          </div>
          <div className="site-grid-3">
            <div className="site-card">
              <ShieldCheck size={20} className="site-icon-purple" />
              <h3>Zero Technical Burden</h3>
              <p>Clients never touch prompts, webhooks, or workflow graphs. Your team focuses strictly on closing.</p>
            </div>
            <div className="site-card">
              <Lock size={20} className="site-icon-purple" />
              <h3>Multi-Tenant Security</h3>
              <p>Row-level tenant isolation, consent verification, and audited human handover protect every customer record.</p>
            </div>
            <div className="site-card">
              <PhoneCall size={20} className="site-icon-purple" />
              <h3>Honest Integration Telemetry</h3>
              <p>Clear separation between live connected channels and sandbox simulations, with full webhook visibility for agency operators.</p>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="site-section">
        <div className="site-container narrow">
          <div className="site-section-head">
            <span className="site-eyebrow">FREQUENTLY ASKED QUESTIONS</span>
            <h2>Everything you need to know about partnering with Buildicy.</h2>
          </div>
          <div className="faq-list">
            {FAQS.map((item, idx) => (
              <div key={idx} className="faq-item">
                <button type="button" className="faq-trigger" onClick={() => setOpenFaq(openFaq === idx ? null : idx)}>
                  <span>{item.q}</span>
                  {openFaq === idx ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </button>
                {openFaq === idx && <p className="faq-answer">{item.a}</p>}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Demo / Consultation CTA & Contact */}
      <section id="contact" className="site-section dark">
        <div className="site-container site-contact-grid">
          <div>
            <span className="site-eyebrow purple">START CONVERTING ENQUIRIES</span>
            <h2 style={{ color: '#fff', fontSize: '32px', margin: '10px 0 14px' }}>Ready to deploy your Done-For-You AI Growth System?</h2>
            <p style={{ color: '#cbd5e1', lineHeight: 1.6, marginBottom: '24px' }}>
              Explore the interactive agency & client demo immediately, or request a tailored architecture walkthrough for your business.
            </p>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button type="button" className="site-btn-primary lg" onClick={onNavigateLogin}>
                Open Live Platform Demo <ArrowRight size={16} />
              </button>
              <button type="button" className="site-btn-outline-light lg" onClick={() => onNavigateFunnel('luxury-villa-inquiry')}>
                <MessageSquare size={16} /> Try Real Estate Funnel
              </button>
            </div>
          </div>

          <div className="site-contact-card">
            {contactSent ? (
              <div style={{ textAlign: 'center', padding: '24px 12px' }}>
                <CheckCircle2 size={34} style={{ color: '#7c3aed', margin: '0 auto 12px' }} />
                <h3>Consultation Request Received</h3>
                <p style={{ color: '#475569', fontSize: '14px' }}>
                  Our Buildicy solutions architect will follow up with a tailored Growth System blueprint.
                </p>
              </div>
            ) : (
              <form
                onSubmit={async e => {
                  e.preventDefault()
                  try {
                    const res = await fetch('/api/v1/public/contact', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(contactForm)
                    })
                    if (!res.ok) throw new Error('Submission failed')
                    setContactSent(true)
                  } catch {
                    alert('Unable to submit consultation request right now. Please try again.')
                  }
                }}
              >
                <h3 style={{ margin: '0 0 14px' }}>Book a Growth Consultation</h3>
                <label>Full Name
                  <input required value={contactForm.name} onChange={e => setContactForm(p => ({ ...p, name: e.target.value }))} placeholder="Alex Morgan" />
                </label>
                <label>Work Email
                  <input type="email" required value={contactForm.email} onChange={e => setContactForm(p => ({ ...p, email: e.target.value }))} placeholder="alex@company.com" />
                </label>
                <label>Business / Industry
                  <input required value={contactForm.company} onChange={e => setContactForm(p => ({ ...p, company: e.target.value }))} placeholder="Prestige Realty / Real Estate" />
                </label>
                <label>Monthly Enquiry Volume & Goals
                  <textarea rows={3} required value={contactForm.message} onChange={e => setContactForm(p => ({ ...p, message: e.target.value }))} placeholder="Tell us where leads are dropping off today..." />
                </label>
                <button type="submit" className="site-btn-primary full">
                  <Send size={15} /> Request Consultation
                </button>
              </form>
            )}
          </div>
        </div>
      </section>

      <footer className="site-footer">
        <div className="site-container site-footer-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="brand-mark"><Command size={15} /></span>
            <strong>buildicy</strong>
            <span style={{ color: '#64748b', fontSize: '12px' }}>· Done-For-You AI Growth Systems</span>
          </div>
          <div style={{ display: 'flex', gap: '18px', fontSize: '13px', color: '#64748b' }}>
            <button type="button" className="link-btn" onClick={onNavigateLogin}>Client & Admin Login</button>
            <button type="button" className="link-btn" onClick={() => onNavigateFunnel('luxury-villa-inquiry')}>Sample Public Funnel</button>
          </div>
        </div>
      </footer>
    </div>
  )
}
