import { Suspense, lazy, useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Command, Check, LockKeyhole, ArrowRight, LoaderCircle, Sparkles } from 'lucide-react'
import { PageShellSkeleton } from './components/SkeletonLoader'

const LoginPage = lazy(() => import('./login/LoginPage').then(m => ({ default: m.LoginPage })))
const ClientPortal = lazy(() => import('./client/ClientPortal').then(m => ({ default: m.ClientPortal })))
const BackOfficeView = lazy(() => import('./admin/BackOffice').then(m => ({ default: m.BackOffice })))
const PublicWebsite = lazy(() => import('./website/PublicWebsite').then(m => ({ default: m.PublicWebsite })))

type FunnelField = {
  key: string
  label: string
  type: 'text' | 'email' | 'phone' | 'select' | 'textarea' | 'checkbox'
  required: boolean
  position: number
  validation?: Record<string, unknown>
}

const getToken = () =>
  sessionStorage.getItem('buildicy_access_token') ?? localStorage.getItem('buildicy_access_token')
const getRefreshToken = () =>
  sessionStorage.getItem('buildicy_refresh_token') ?? localStorage.getItem('buildicy_refresh_token')
const getWorkspaceId = () =>
  sessionStorage.getItem('buildicy_workspace_id') ?? localStorage.getItem('buildicy_workspace_id')

const persistTokens = (accessToken: string, refreshToken?: string) => {
  sessionStorage.setItem('buildicy_access_token', accessToken)
  localStorage.setItem('buildicy_access_token', accessToken)
  if (refreshToken) {
    sessionStorage.setItem('buildicy_refresh_token', refreshToken)
    localStorage.setItem('buildicy_refresh_token', refreshToken)
  }
}

export const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const token = getToken()
  const request = (authToken: string | null) =>
    fetch(`/api/v1${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...(getWorkspaceId() ? { 'X-Workspace-Id': getWorkspaceId()! } : {}),
        ...init?.headers,
      },
    })
  let response = await request(token)
  if (response.status === 401 && getRefreshToken() && path !== '/auth/refresh') {
    const refreshed = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: getRefreshToken() }),
    })
    if (refreshed.ok) {
      const data = (await refreshed.json()).data
      persistTokens(data.access_token, data.refresh_token)
      response = await request(data.access_token)
    } else {
      // Refresh failed — clear all auth state so UI redirects to login
      sessionStorage.clear()
      localStorage.removeItem('buildicy_access_token')
      localStorage.removeItem('buildicy_refresh_token')
      localStorage.removeItem('buildicy_workspace_id')
      window.location.href = '/login'
      return undefined as T
    }
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(payload.error?.message ?? 'The request could not be completed.') as Error & {
      code?: string
      status?: number
    }
    error.code = payload.error?.code
    error.status = response.status
    throw error
  }
  return payload.data as T
}

export default function App() {
  const [routePath, setRoutePath] = useState(() => window.location.pathname)
  const [isLoggedIn, setIsLoggedIn] = useState(() => {
    const inSession = sessionStorage.getItem('buildicy_logged_in') === 'true'
    const hasToken = Boolean(
      sessionStorage.getItem('buildicy_access_token') ?? localStorage.getItem('buildicy_access_token')
    )
    if (!inSession && hasToken) {
      // Restore session from localStorage after page refresh
      const role = localStorage.getItem('buildicy_role') as 'client' | 'admin' | null
      if (role) {
        sessionStorage.setItem('buildicy_logged_in', 'true')
        sessionStorage.setItem('buildicy_role', role)
      }
    }
    return inSession || hasToken
  })
  const [currentRole, setCurrentRole] = useState<'client' | 'admin'>(() => {
    const stored = sessionStorage.getItem('buildicy_role') as 'client' | 'admin' | null
    if (stored) return stored
    if (window.location.pathname === '/admin' || window.location.search.includes('view=admin')) return 'admin'
    return 'client'
  })

  const navigate = (path: string) => {
    window.history.pushState(null, '', path)
    setRoutePath(path)
  }

  useEffect(() => {
    const onPop = () => setRoutePath(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  if (routePath.startsWith('/public/')) {
    return <PublicFunnel slug={routePath.split('/')[2] ?? ''} onNavigateHome={() => navigate('/')} />
  }

  const handleLoginSuccess = (role: 'admin' | 'client', _email?: string) => {
    setCurrentRole(role)
    setIsLoggedIn(true)
    navigate(role === 'admin' ? '/admin' : '/')
  }

  const handleSignOut = () => {
    sessionStorage.removeItem('buildicy_logged_in')
    sessionStorage.removeItem('buildicy_role')
    sessionStorage.removeItem('buildicy_user_email')
    sessionStorage.removeItem('buildicy_access_token')
    sessionStorage.removeItem('buildicy_refresh_token')
    sessionStorage.removeItem('buildicy_workspace_id')
    localStorage.removeItem('buildicy_access_token')
    localStorage.removeItem('buildicy_refresh_token')
    localStorage.removeItem('buildicy_workspace_id')
    localStorage.removeItem('buildicy_role')
    setIsLoggedIn(false)
    navigate('/')
  }

  if (routePath === '/website') {
    return (
      <Suspense fallback={<PageShellSkeleton />}>
        <PublicWebsite
          onNavigateLogin={() => navigate('/login')}
          onNavigateFunnel={slug => navigate(`/public/${slug}`)}
        />
      </Suspense>
    )
  }

  if (routePath === '/login' || (routePath === '/admin' && !isLoggedIn)) {
    return (
      <Suspense fallback={<PageShellSkeleton />}>
        <LoginPage onLoginSuccess={handleLoginSuccess} onBackToWebsite={() => navigate('/')} />
      </Suspense>
    )
  }

  if (!isLoggedIn) {
    return (
      <Suspense fallback={<PageShellSkeleton />}>
        <PublicWebsite
          onNavigateLogin={() => navigate('/login')}
          onNavigateFunnel={slug => navigate(`/public/${slug}`)}
        />
      </Suspense>
    )
  }

  if (currentRole === 'admin') {
    return (
      <Suspense fallback={<PageShellSkeleton />}>
        <BackOfficeView onSignOut={handleSignOut} onViewWebsite={() => navigate('/website')} />
      </Suspense>
    )
  }

  return (
    <Suspense fallback={<PageShellSkeleton />}>
      <ClientPortal onSignOut={handleSignOut} onViewWebsite={() => navigate('/website')} />
    </Suspense>
  )
}

function PublicFunnel({ slug, onNavigateHome }: { slug: string; onNavigateHome: () => void }) {
  const funnel = useQuery({
    queryKey: ['public-funnel', slug],
    queryFn: () =>
      api<{ name: string; slug: string; headline: string; description: string; fields: FunnelField[] }>(
        `/public/funnels/${encodeURIComponent(slug)}`
      ),
    enabled: Boolean(slug),
  })
  const [form, setForm] = useState<Record<string, string | boolean>>({})
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (slug) {
      fetch(`/api/v1/public/funnels/${encodeURIComponent(slug)}/views`, { method: 'POST' }).catch(() => {})
    }
  }, [slug])

  const send = useMutation({
    mutationFn: () =>
      api('/public/funnels/' + encodeURIComponent(slug) + '/submissions', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ answers: form, consent: form.consent === true }),
      }),
    onSuccess: () => setSubmitted(true),
    onError: (reason: Error) => setError(reason.message),
  })

  if (funnel.isLoading) {
    return (
      <div className="public-loading">
        <LoaderCircle className="spin" size={22} />
        <span>Loading enquiry page…</span>
      </div>
    )
  }

  if (funnel.isError || !funnel.data) {
    return (
      <div className="public-loading">
        <span>This enquiry page is unavailable.</span>
        <button type="button" className="secondary-button" onClick={onNavigateHome}>
          Return to Buildicy
        </button>
      </div>
    )
  }

  const fields = funnel.data.fields.slice().sort((a, b) => a.position - b.position)
  const setValue = (key: string, value: string | boolean) => setForm(previous => ({ ...previous, [key]: value }))

  return (
    <div className="public-shell">
      <header className="public-header">
        <button type="button" className="brand public-brand" onClick={onNavigateHome} style={{ background: 'none', border: 0, cursor: 'pointer' }}>
          <span className="brand-mark"><Command size={17} /></span>
          <span>buildicy</span>
        </button>
        <span style={{ fontSize: '12px', color: '#64748b' }}>Verified Client Enquiry Funnel · {funnel.data.name}</span>
      </header>

      <main className="public-main">
        <div className="public-copy">
          <span className="public-overline"><Sparkles size={14} /> POWERED BY BUILDICY AI GROWTH SYSTEMS</span>
          <h1>{funnel.data.headline}</h1>
          <p>{funnel.data.description}</p>
          <div className="public-assurance">
            <span><Check size={15} /> Instant AI qualification & concierge follow-up</span>
            <span><Check size={15} /> Direct calendar booking for qualified enquiries</span>
            <span><Check size={15} /> Your contact details stay private & encrypted</span>
          </div>
        </div>

        <section className="public-form-card">
          {submitted ? (
            <div className="public-success">
              <span><Check size={22} /></span>
              <h2>Enquiry Received</h2>
              <p>
                Thank you. Our AI Growth Concierge is reviewing your criteria against our advisory guidelines and will follow up shortly.
              </p>
              <button
                type="button"
                className="secondary-button"
                style={{ marginTop: '14px' }}
                onClick={() => {
                  setSubmitted(false)
                  setForm({})
                }}
              >
                Submit another enquiry
              </button>
            </div>
          ) : (
            <>
              <div className="public-form-heading">
                <h2>Tell us your requirements</h2>
                <p>Share your budget, timeline, and contact details below.</p>
              </div>
              <form
                onSubmit={event => {
                  event.preventDefault()
                  setError('')
                  send.mutate()
                }}
              >
                {fields.map(field =>
                  field.type === 'checkbox' ? (
                    <label className="consent-label" key={field.key}>
                      <input
                        type="checkbox"
                        required={field.required}
                        checked={form[field.key] === true}
                        onChange={event => setValue(field.key, event.target.checked)}
                      />
                      <span>{field.label}</span>
                    </label>
                  ) : (
                    <label key={field.key}>
                      {field.label}
                      {!field.required && <span className="optional-label"> OPTIONAL</span>}
                      {field.type === 'textarea' ? (
                        <textarea
                          required={field.required}
                          maxLength={Number(field.validation?.maxLength ?? 1200)}
                          rows={3}
                          value={String(form[field.key] ?? '')}
                          onChange={event => setValue(field.key, event.target.value)}
                        />
                      ) : (
                        <input
                          autoComplete={
                            field.key === 'name'
                              ? 'name'
                              : field.key === 'email'
                                ? 'email'
                                : field.key === 'company'
                                  ? 'organization'
                                  : 'off'
                          }
                          type={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
                          required={field.required}
                          maxLength={Number(field.validation?.maxLength ?? (field.key === 'email' ? 254 : 300))}
                          value={String(form[field.key] ?? '')}
                          onChange={event => setValue(field.key, event.target.value)}
                        />
                      )}
                    </label>
                  )
                )}
                {error && <div className="form-error">{error}</div>}
                <button className="primary-button public-submit" disabled={send.isPending}>
                  {send.isPending && <LoaderCircle className="spin" size={15} />} Send enquiry <ArrowRight size={15} />
                </button>
                <span className="privacy-note">
                  <LockKeyhole size={12} /> Protected by Buildicy multi-tenant privacy & consent controls.
                </span>
              </form>
            </>
          )}
        </section>
      </main>
      <footer className="public-footer">© Buildicy · Done-For-You AI Growth Systems</footer>
    </div>
  )
}
