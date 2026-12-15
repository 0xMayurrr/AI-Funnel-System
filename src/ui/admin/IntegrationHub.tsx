import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Globe, Phone, CheckCircle2, Copy, ExternalLink,
  AlertCircle, Zap, ArrowRight, RefreshCw, X, Check,
  Plug, Unlink, LoaderCircle
} from 'lucide-react'
import { api } from '../App'

type ChannelStatus = 'connected' | 'pending' | 'not_connected'

type ComposioAccount = {
  id: string
  toolkitSlug: string
  status: 'ACTIVE' | 'INITIATED' | 'INACTIVE' | 'EXPIRED' | 'FAILED'
  createdAt: string
  mode: 'composio_live' | 'demo_simulated'
}

type ComposioStatusPayload = {
  configured: boolean
  mode: 'composio_live' | 'demo_simulated'
  accounts: ComposioAccount[]
  configWarning?: string
}

type BrandId =
  | 'google_calendar'
  | 'hubspot'
  | 'googlesheets'
  | 'gmail'
  | 'calendly'
  | 'slack'
  | 'website'
  | 'whatsapp'
  | 'meta_ads'
  | 'instagram'
  | 'linkedin'
  | 'missed_call'
  | 'google_my_business'
  | 'gtm'

function BrandIcon({ id }: { id: BrandId }) {
  switch (id) {
    case 'google_calendar':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="17" rx="3" fill="#fff" stroke="#4285F4" strokeWidth="1.8" />
          <path d="M3 8.5h18" stroke="#4285F4" strokeWidth="1.8" />
          <path d="M8 2.5v3M16 2.5v3" stroke="#EA4335" strokeWidth="1.8" strokeLinecap="round" />
          <text x="12" y="17" textAnchor="middle" fontSize="8" fontWeight="700" fill="#1A73E8">31</text>
        </svg>
      )
    case 'hubspot':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="13.5" cy="12" r="4" fill="none" stroke="#FF7A59" strokeWidth="2.2" />
          <circle cx="13.5" cy="5.2" r="1.6" fill="#FF7A59" />
          <circle cx="19" cy="15.5" r="1.6" fill="#FF7A59" />
          <circle cx="6.2" cy="15.5" r="2.1" fill="none" stroke="#FF7A59" strokeWidth="2" />
          <path d="M13.5 6.8v1.2M16.8 14l1 .7M8 14.3l2.2-1.2" stroke="#FF7A59" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      )
    case 'googlesheets':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="#0F9D58" />
          <path d="M14 2v5h5" fill="#87CEAC" />
          <rect x="7" y="11" width="10" height="7" rx="0.8" fill="none" stroke="#fff" strokeWidth="1.4" />
          <path d="M7 14.5h10M11.5 11v7" stroke="#fff" strokeWidth="1.3" />
        </svg>
      )
    case 'gmail':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7.5v10a1.5 1.5 0 0 0 1.5 1.5H7v-7.5l5 3.8 5-3.8V19h2.5a1.5 1.5 0 0 0 1.5-1.5v-10L12 13.8 3 7.5z" fill="#EA4335" />
          <path d="M3 7.5a1.5 1.5 0 0 1 2.4-1.2L12 11.3l6.6-5a1.5 1.5 0 0 1 2.4 1.2L12 14.2 3 7.5z" fill="#C5221F" />
        </svg>
      )
    case 'calendly':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" fill="none" stroke="#006BFF" strokeWidth="2.4" />
          <path d="M15.3 9.2a4.3 4.3 0 1 0 0 5.6" fill="none" stroke="#006BFF" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      )
    case 'slack':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9.5 3.5a1.5 1.5 0 0 1 1.5 1.5v4.5H9.5a1.5 1.5 0 0 1 0-3H11V5a1.5 1.5 0 0 1-1.5-1.5z" fill="#36C5F0" />
          <rect x="3.5" y="9.5" width="6" height="2.8" rx="1.4" fill="#36C5F0" />
          <rect x="12.5" y="3.5" width="2.8" height="6" rx="1.4" fill="#2EB67D" />
          <rect x="14.5" y="9.5" width="6" height="2.8" rx="1.4" fill="#2EB67D" />
          <rect x="9.5" y="14.5" width="2.8" height="6" rx="1.4" fill="#E01E5A" />
          <rect x="3.5" y="12.5" width="6" height="2.8" rx="1.4" fill="#E01E5A" />
          <rect x="14.5" y="12.5" width="6" height="2.8" rx="1.4" fill="#ECB22E" />
          <rect x="12.5" y="14.5" width="2.8" height="6" rx="1.4" fill="#ECB22E" />
        </svg>
      )
    case 'whatsapp':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2.5a9.3 9.3 0 0 0-8 14.1L2.8 21l4.6-1.2A9.3 9.3 0 1 0 12 2.5z" fill="#25D366" />
          <path d="M9.2 7.8c-.3-.6-.6-.6-.9-.6h-.7c-.3 0-.7.1-1 .5-.4.4-1.3 1.3-1.3 3.1s1.3 3.6 1.5 3.8c.2.3 2.6 4.1 6.4 5.5 3.1 1.2 3.8 1 4.4.9.7-.1 2.2-.9 2.5-1.8.3-.9.3-1.6.2-1.8-.1-.2-.4-.3-.8-.5l-2.2-1.1c-.4-.2-.7-.2-1 .2-.3.4-1 1.2-1.2 1.4-.2.2-.5.3-.9.1-.4-.2-1.7-.6-3.2-2-1.2-1.1-2-2.4-2.2-2.8-.2-.4 0-.6.2-.8.2-.2.4-.5.6-.7.2-.2.3-.4.4-.7.1-.2 0-.5-.1-.7l-.9-2.2z" fill="#fff" transform="scale(0.82) translate(2.6, 2.5)" />
        </svg>
      )
    case 'meta_ads':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" fill="#1877F2" />
          <path d="M13.3 19.5v-6.8h2.3l.4-2.7h-2.7V8.3c0-.8.2-1.3 1.3-1.3H16V4.6c-.2 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5v2H8.3v2.7h2.3v6.8h2.7z" fill="#fff" />
        </svg>
      )
    case 'instagram':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <linearGradient id="igGrad" x1="0" y1="24" x2="24" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F58529" />
              <stop offset="50%" stopColor="#DD2A7B" />
              <stop offset="100%" stopColor="#515BD4" />
            </linearGradient>
          </defs>
          <rect x="3" y="3" width="18" height="18" rx="5" fill="url(#igGrad)" />
          <circle cx="12" cy="12" r="4" fill="none" stroke="#fff" strokeWidth="1.9" />
          <circle cx="17.2" cy="6.8" r="1.1" fill="#fff" />
        </svg>
      )
    case 'linkedin':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="3.5" fill="#0A66C2" />
          <circle cx="7.5" cy="8.2" r="1.3" fill="#fff" />
          <rect x="6.4" y="10.6" width="2.2" height="7.2" fill="#fff" />
          <path d="M11 10.6h2.1v1c.5-.8 1.4-1.2 2.5-1.2 1.9 0 3.1 1.2 3.1 3.4v4h-2.2v-3.5c0-1-.4-1.7-1.4-1.7-.9 0-1.9.7-1.9 1.8v3.4H11v-7.2z" fill="#fff" />
        </svg>
      )
    case 'google_my_business':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9l1.5-5h13L20 9v2a2 2 0 0 1-4 0 2 2 0 0 1-4 0 2 2 0 0 1-4 0 2 2 0 0 1-4 0V9z" fill="#4285F4" />
          <path d="M5.5 11.5h13V20a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-8.5z" fill="#1A73E8" />
          <circle cx="15" cy="15.8" r="2.3" fill="#fff" />
          <path d="M15 15.8h2.2" stroke="#1A73E8" strokeWidth="1.2" />
        </svg>
      )
    case 'gtm':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3l7.5 7.5-3 3L12 9l-4.5 4.5-3-3L12 3z" fill="#8AB4F8" />
          <path d="M12 21l-7.5-7.5 3-3L12 15l4.5-4.5 3 3L12 21z" fill="#246FDB" />
          <circle cx="12" cy="15.5" r="1.6" fill="#fff" />
        </svg>
      )
    case 'missed_call':
      return <Phone size={18} color="#7c3aed" />
    case 'website':
    default:
      return <Globe size={18} color="#2563eb" />
  }
}

type Channel = {
  id: BrandId
  name: string
  bgColor: string
  status: ChannelStatus
  description: string
  howToConnect: string
  copyValue?: string
  copyLabel?: string
  leadsFromSource: number
  actionLabel: string
  composioToolkit?: string
}

export function IntegrationHub({ workspaceId }: { workspaceId: string }) {
  const qc = useQueryClient()
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [connectingToolkit, setConnectingToolkit] = useState<string | null>(null)

  const composioQuery = useQuery({
    queryKey: ['composio-status', workspaceId],
    queryFn: () => api<ComposioStatusPayload>(
      '/integrations/composio/status',
      { headers: { 'X-Workspace-Id': workspaceId } }
    ),
  })

  useEffect(() => {
    const onFocus = () => {
      qc.invalidateQueries({ queryKey: ['composio-status', workspaceId] })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [qc, workspaceId])

  const waStatus = useQuery({
    queryKey: ['wa-status', workspaceId],
    queryFn: () => api<{ configured: boolean; status: string; webhook_url?: string; business_name?: string }>(
      '/integrations/whatsapp/status',
      { headers: { 'X-Workspace-Id': workspaceId } }
    ),
  })

  const funnelsQuery = useQuery({
    queryKey: ['admin-funnels', workspaceId],
    queryFn: () => api<Array<{ id: string; name: string; slug: string; status: string }>>(
      '/funnels',
      { headers: { 'X-Workspace-Id': workspaceId } }
    ),
  })

  const leadsQuery = useQuery({
    queryKey: ['admin-leads', workspaceId],
    queryFn: () => api<Array<{ id: string; source: string; created_at: string }>>(
      '/leads?limit=100',
      { headers: { 'X-Workspace-Id': workspaceId } }
    ),
  })

  const connectMutation = useMutation({
    mutationFn: (toolkitSlug: string) =>
      api<{
        mode: 'composio_live' | 'demo_simulated'
        toolkitSlug: string
        connectedAccountId: string
        redirectUrl?: string
        status: string
      }>('/integrations/composio/connect', {
        method: 'POST',
        headers: { 'X-Workspace-Id': workspaceId },
        body: JSON.stringify({ toolkitSlug, callbackUrl: window.location.href }),
      }),
    onMutate: (toolkitSlug) => {
      setConnectingToolkit(toolkitSlug)
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['composio-status', workspaceId] })
      if (res.redirectUrl) {
        window.open(res.redirectUrl, '_blank', 'noopener,noreferrer')
        setNotice({
          type: 'success',
          text: `Opened Composio authorization for ${res.toolkitSlug}. Complete sign-in in the new tab — status will refresh automatically.`,
        })
      } else {
        setNotice({
          type: 'success',
          text: `Connected ${res.toolkitSlug} (${res.mode === 'composio_live' ? 'Composio Live' : 'Demo Simulation'}).`,
        })
      }
    },
    onError: (err: Error) => {
      setNotice({ type: 'error', text: err.message || 'Unable to initiate Composio connection.' })
    },
    onSettled: () => {
      setConnectingToolkit(null)
    },
  })

  const disconnectMutation = useMutation({
    mutationFn: (accountId: string) =>
      api<{ disconnected: boolean }>(`/integrations/composio/accounts/${encodeURIComponent(accountId)}`, {
        method: 'DELETE',
        headers: { 'X-Workspace-Id': workspaceId },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['composio-status', workspaceId] })
      setNotice({ type: 'success', text: 'Tool connection removed.' })
    },
    onError: (err: Error) => {
      setNotice({ type: 'error', text: err.message || 'Unable to disconnect tool.' })
    },
  })

  const composioAccounts = composioQuery.data?.accounts ?? []
  const composioConfigured = composioQuery.data?.configured ?? false
  const findConnectedAccount = (slug?: string) =>
    slug ? composioAccounts.find(a => a.toolkitSlug === slug && a.status === 'ACTIVE') : undefined

  const leads = leadsQuery.data ?? []
  const funnels = funnelsQuery.data ?? []
  const firstFunnelSlug = funnels[0]?.slug ?? 'your-funnel-slug'
  const baseUrl = window.location.origin
  const funnelUrl = `${baseUrl}/public/${firstFunnelSlug}`
  const webhookUrl = `${baseUrl}/api/v1/webhooks/whatsapp`
  const embedCode = `<iframe src="${funnelUrl}?embed=true" width="100%" height="600px" frameborder="0" style="border-radius:12px"></iframe>`
  const gtmCode = `<!-- Buildicy Funnel Embed via GTM -->\n<script>\n  (function(){\n    var iframe = document.createElement('iframe');\n    iframe.src = '${funnelUrl}?embed=true';\n    iframe.style = 'width:100%;height:600px;border:none;border-radius:12px';\n    document.getElementById('buildicy-funnel').appendChild(iframe);\n  })();\n</script>`

  const countLeadsFrom = (source: string) =>
    leads.filter(l => l.source?.toLowerCase().includes(source)).length

  const businessTools: Array<{
    id: BrandId
    toolkitSlug: string
    name: string
    bgColor: string
    description: string
  }> = [
    {
      id: 'google_calendar',
      toolkitSlug: 'googlecalendar',
      name: 'Google Calendar',
      bgColor: '#eff6ff',
      description: 'Sync real-time advisor calendar slots for automated Mode A tour bookings.',
    },
    {
      id: 'hubspot',
      toolkitSlug: 'hubspot',
      name: 'HubSpot CRM',
      bgColor: '#fff7ed',
      description: 'Auto-sync qualified leads, scores, and deal stages directly to HubSpot.',
    },
    {
      id: 'googlesheets',
      toolkitSlug: 'googlesheets',
      name: 'Google Sheets',
      bgColor: '#f0fdf4',
      description: 'Append captured & qualified leads to a live shared tracking spreadsheet.',
    },
    {
      id: 'gmail',
      toolkitSlug: 'gmail',
      name: 'Gmail',
      bgColor: '#fef2f2',
      description: 'Send AI-drafted follow-up emails and calendar invites from your team inbox.',
    },
    {
      id: 'calendly',
      toolkitSlug: 'calendly',
      name: 'Calendly',
      bgColor: '#f0f9ff',
      description: 'Connect Calendly event links and reconcile scheduled appointments automatically.',
    },
    {
      id: 'slack',
      toolkitSlug: 'slack',
      name: 'Slack',
      bgColor: '#faf5ff',
      description: 'Send instant qualified lead alerts and human handover notifications to channels.',
    },
  ]

  const channels: Channel[] = [
    {
      id: 'website',
      name: 'Website Embed',
      bgColor: '#eff6ff',
      status: funnels.length > 0 ? 'connected' : 'not_connected',
      description: 'Embed your funnel directly inside the client\'s website using one iframe tag.',
      howToConnect: '1. Copy the iframe code below\n2. Paste into Wix, Squarespace, Webflow, or WordPress\n3. Or inject via Google Tag Manager',
      copyValue: embedCode,
      copyLabel: 'Copy Iframe Embed Code',
      leadsFromSource: countLeadsFrom('funnel') + countLeadsFrom('web'),
      actionLabel: 'Copy Embed Code',
    },
    {
      id: 'whatsapp',
      name: 'WhatsApp Business',
      bgColor: '#dcfce7',
      status: waStatus.data?.configured || findConnectedAccount('whatsapp') ? 'connected' : 'pending',
      description: 'Connect WhatsApp Business via Composio OAuth or Meta Cloud API for instant AI replies.',
      howToConnect: '1. Click Connect Account for 1-click Composio authorization, or\n2. Add META_WHATSAPP_TOKEN & META_WHATSAPP_PHONE_ID to .env and configure the webhook URL',
      copyValue: webhookUrl,
      copyLabel: 'Copy Webhook URL',
      leadsFromSource: countLeadsFrom('whatsapp'),
      actionLabel: 'Copy Webhook URL',
      composioToolkit: 'whatsapp',
    },
    {
      id: 'meta_ads',
      name: 'Facebook / Instagram Ads',
      bgColor: '#eff6ff',
      status: findConnectedAccount('facebook') || countLeadsFrom('luxury-villa') > 0 || countLeadsFrom('penthouse') > 0 ? 'connected' : 'pending',
      description: 'Connect Meta Ads via Composio or use your hosted funnel URL as the ad destination.',
      howToConnect: '1. Click Connect Account to authorize Meta via Composio\n2. Or paste the hosted funnel URL as your Meta Ad destination URL',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for Ads',
      leadsFromSource: countLeadsFrom('luxury-villa') + countLeadsFrom('penthouse'),
      actionLabel: 'Copy Funnel URL',
      composioToolkit: 'facebook',
    },
    {
      id: 'instagram',
      name: 'Instagram',
      bgColor: '#fdf2f8',
      status: findConnectedAccount('instagram') ? 'connected' : 'pending',
      description: 'Connect your Instagram business account via Composio or add the funnel link to your bio.',
      howToConnect: '1. Click Connect Account to link Instagram via Composio\n2. Or add the funnel URL to your Instagram Bio Website field',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for Instagram Bio',
      leadsFromSource: 0,
      actionLabel: 'Copy Funnel URL',
      composioToolkit: 'instagram',
    },
    {
      id: 'linkedin',
      name: 'LinkedIn',
      bgColor: '#eff6ff',
      status: findConnectedAccount('linkedin') ? 'connected' : 'pending',
      description: 'Connect LinkedIn via Composio or add the funnel URL to your LinkedIn Company Page CTA.',
      howToConnect: '1. Click Connect Account to authorize LinkedIn via Composio\n2. Or paste the funnel URL into your LinkedIn Company Page website button',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for LinkedIn',
      leadsFromSource: 0,
      actionLabel: 'Copy Funnel URL',
      composioToolkit: 'linkedin',
    },
    {
      id: 'missed_call',
      name: 'Missed Call Recovery',
      bgColor: '#f5f3ff',
      status: countLeadsFrom('missed_call') > 0 ? 'connected' : 'not_connected',
      description: 'When a prospect calls and nobody answers, instantly send a WhatsApp reply and log the lead.',
      howToConnect: '1. Configure Twilio / RingCentral missed-call webhook to POST to the URL below\n2. Include caller_number and workspace_id in the JSON payload',
      copyValue: `${baseUrl}/api/v1/webhooks/telephony/missed-call`,
      copyLabel: 'Copy Missed Call Webhook URL',
      leadsFromSource: countLeadsFrom('missed_call'),
      actionLabel: 'Copy Webhook URL',
    },
    {
      id: 'google_my_business',
      name: 'Google Business Profile',
      bgColor: '#fef2f2',
      status: findConnectedAccount('googlebusinessprofile') ? 'connected' : 'not_connected',
      description: 'Connect Google Business Profile via Composio or add your funnel URL as the listing website.',
      howToConnect: '1. Click Connect Account to authorize Google Business Profile via Composio\n2. Or set your funnel URL as the Google Business website link',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for GMB',
      leadsFromSource: 0,
      actionLabel: 'Copy Funnel URL',
      composioToolkit: 'googlebusinessprofile',
    },
    {
      id: 'gtm',
      name: 'Google Tag Manager',
      bgColor: '#fffbeb',
      status: 'not_connected',
      description: 'Inject the funnel embed via a Custom HTML tag in Google Tag Manager with zero code edits.',
      howToConnect: '1. Open gtm.google.com → New Tag → Custom HTML\n2. Paste the snippet below and trigger on All Pages\n3. Publish container',
      copyValue: gtmCode,
      copyLabel: 'Copy GTM Injection Code',
      leadsFromSource: 0,
      actionLabel: 'Copy GTM Code',
    },
  ]

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice({ type: 'success', text: 'Copied to clipboard!' })
    } catch {
      setNotice({ type: 'error', text: 'Copy failed — please copy manually.' })
    }
  }

  const testChannel = async (channelId: string, toolkitSlug?: string) => {
    setTestingId(channelId)
    try {
      const res = await api<{ ok: boolean; status: string; detail: string }>('/integrations/test', {
        method: 'POST',
        headers: { 'X-Workspace-Id': workspaceId },
        body: JSON.stringify({ channelId, toolkitSlug }),
      })
      qc.invalidateQueries({ queryKey: ['wa-status', workspaceId] })
      qc.invalidateQueries({ queryKey: ['composio-status', workspaceId] })
      setNotice({ type: res.ok ? 'success' : 'error', text: res.detail })
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Connection test failed.' })
    } finally {
      setTestingId(null)
    }
  }

  const connectedToolsCount = composioAccounts.filter(a => a.status === 'ACTIVE').length
  const connectedChannelsCount = channels.filter(c => c.status === 'connected').length
  const totalLeadsFromChannels = channels.reduce((s, c) => s + c.leadsFromSource, 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>

      {/* Header Summary */}
      <div className="panel" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800 }}>Connections &amp; Tool Integrations</h2>
              <span className={`status-pill ${composioConfigured ? 'pill-green' : 'pill-amber'}`}>
                {composioConfigured ? 'Composio OAuth Live' : 'Composio Demo Mode'}
              </span>
            </div>
            <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
              Connect calendar, CRM, email, and social channels via 1-click Composio OAuth or hosted funnel webhooks.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ textAlign: 'center', padding: '10px 14px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px' }}>
              <strong style={{ display: 'block', fontSize: '20px', fontWeight: 800, color: '#15803d' }}>{connectedToolsCount}</strong>
              <small style={{ fontSize: '11px', color: '#16a34a', fontWeight: 700 }}>Tools Connected</small>
            </div>
            <div style={{ textAlign: 'center', padding: '10px 14px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px' }}>
              <strong style={{ display: 'block', fontSize: '20px', fontWeight: 800, color: '#1d4ed8' }}>{connectedChannelsCount}</strong>
              <small style={{ fontSize: '11px', color: '#2563eb', fontWeight: 700 }}>Channels Live</small>
            </div>
            <div style={{ textAlign: 'center', padding: '10px 14px', background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '10px' }}>
              <strong style={{ display: 'block', fontSize: '20px', fontWeight: 800, color: '#7e22ce' }}>{totalLeadsFromChannels}</strong>
              <small style={{ fontSize: '11px', color: '#9333ea', fontWeight: 700 }}>Leads Captured</small>
            </div>
            <button
              type="button"
              className="secondary-button"
              onClick={() => qc.invalidateQueries({ queryKey: ['composio-status', workspaceId] })}
              title="Refresh connected accounts"
            >
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </div>

        {/* Active Funnel URL strip */}
        {funnels.length > 0 && (
          <div style={{ marginTop: '16px', padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            <div>
              <small style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>Active Funnel URL</small>
              <div style={{ fontFamily: 'monospace', fontSize: '13px', color: '#0f172a', marginTop: '3px' }}>{funnelUrl}</div>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="secondary-button" style={{ fontSize: '12px' }} onClick={() => copyToClipboard(funnelUrl)}>
                <Copy size={13} /> Copy URL
              </button>
              <a href={funnelUrl} target="_blank" rel="noreferrer" className="site-btn-primary" style={{ fontSize: '12px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <ExternalLink size={13} /> Preview Funnel
              </a>
            </div>
          </div>
        )}

        {composioQuery.data?.configWarning && (
          <div style={{ marginTop: '12px', padding: '10px 14px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '8px', color: '#92400e', fontSize: '12.5px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={15} style={{ flexShrink: 0 }} />
            <span>{composioQuery.data.configWarning}</span>
          </div>
        )}

        {notice && (
          <div className={`dna-notice ${notice.type === 'error' ? 'is-error' : ''}`} role="status">
            <span style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
              {notice.type === 'success' ? <Check size={14} /> : <AlertCircle size={14} />}
              {notice.text}
            </span>
            <button type="button" onClick={() => setNotice(null)} style={{ background: 'none', border: 0, cursor: 'pointer', color: 'inherit' }}>
              <X size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Section 1: 1-Click Business Tool Connections via Composio */}
      <div className="panel" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700 }}>1-Click Connected Tools (Composio OAuth)</h3>
            <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#64748b' }}>
              {composioConfigured
                ? 'Authorizes workspace tools directly via Composio Connect Link.'
                : 'Demo mode active — test connecting tools below or set COMPOSIO_API_KEY in .env for live OAuth.'}
            </p>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: '12px' }}>
          {businessTools.map(tool => {
            const connected = findConnectedAccount(tool.toolkitSlug)
            const isConnecting = connectingToolkit === tool.toolkitSlug
            const isTesting = testingId === tool.id
            return (
              <div
                key={tool.id}
                style={{
                  padding: '15px',
                  borderRadius: '10px',
                  border: connected ? '1px solid #10b981' : '1px solid #e2e8f0',
                  background: connected ? '#f0fdf4' : '#fff',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '12px',
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <div style={{ width: '36px', height: '36px', borderRadius: '9px', background: tool.bgColor, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                        <BrandIcon id={tool.id} />
                      </div>
                      <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{tool.name}</strong>
                    </div>
                    <span className={`status-pill ${connected ? 'pill-green' : 'pill-neutral'}`}>
                      {connected ? 'Connected' : 'Not Connected'}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: '12px', color: '#475569', lineHeight: 1.45 }}>{tool.description}</p>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {connected ? (
                    <>
                      <button
                        type="button"
                        className="secondary-button"
                        style={{ fontSize: '12px' }}
                        onClick={() => testChannel(tool.id, tool.toolkitSlug)}
                        disabled={isTesting}
                      >
                        {isTesting ? <LoaderCircle size={12} className="spin" /> : <Zap size={12} />} Verify
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        style={{ fontSize: '12px', color: '#be123c' }}
                        onClick={() => disconnectMutation.mutate(connected.id)}
                        disabled={disconnectMutation.isPending}
                      >
                        <Unlink size={12} /> Disconnect
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="site-btn-primary"
                      style={{ fontSize: '12px', padding: '7px 12px' }}
                      onClick={() => connectMutation.mutate(tool.toolkitSlug)}
                      disabled={isConnecting}
                    >
                      {isConnecting ? <LoaderCircle size={13} className="spin" /> : <Plug size={13} />}
                      {isConnecting ? 'Connecting…' : 'Connect via Composio'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* How It Works Flow */}
      <div className="panel" style={{ padding: '18px 20px' }}>
        <h3 style={{ margin: '0 0 14px', fontSize: '14px', fontWeight: 700 }}>How Every Channel Feeds Into Your Dashboard</h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12px' }}>
          {[
            { label: 'Instagram / Facebook Ad', color: '#e1306c' },
            { label: 'Website Embed', color: '#2563eb' },
            { label: 'WhatsApp Message', color: '#16a34a' },
            { label: 'LinkedIn / GMB Link', color: '#0a66c2' },
            { label: 'Missed Call', color: '#7c3aed' },
          ].map((src, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ padding: '4px 10px', borderRadius: '999px', background: src.color + '18', color: src.color, fontWeight: 700, fontSize: '11px', border: `1px solid ${src.color}30` }}>
                {src.label}
              </span>
              <ArrowRight size={12} color="#94a3b8" />
            </div>
          ))}
          <span style={{ padding: '4px 12px', borderRadius: '999px', background: '#f5f3ff', color: '#7c3aed', fontWeight: 800, fontSize: '11px', border: '1px solid #e9d5ff' }}>
            /public/funnel → AI Qualifies → WhatsApp Fires → Lead in Dashboard
          </span>
        </div>
      </div>

      {/* Section 2: Traffic & Lead Capture Channels */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '14px' }}>
        {channels.map(channel => {
          const isExpanded = expandedId === channel.id
          const isTesting = testingId === channel.id
          const connectedAcc = findConnectedAccount(channel.composioToolkit)
          const isConnecting = Boolean(channel.composioToolkit && connectingToolkit === channel.composioToolkit)

          return (
            <div
              key={channel.id}
              className="panel"
              style={{
                padding: '18px',
                border: channel.status === 'connected' ? '1px solid #bbf7d0' : '1px solid #e2e8f0',
                background: channel.status === 'connected' ? '#f0fdf4' : '#ffffff',
                transition: 'all 0.15s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: channel.bgColor, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                    <BrandIcon id={channel.id} />
                  </div>
                  <div>
                    <strong style={{ fontSize: '14px', color: '#0f172a', display: 'block' }}>{channel.name}</strong>
                    <span style={{ fontSize: '11px', color: '#64748b' }}>
                      {channel.leadsFromSource > 0 ? `${channel.leadsFromSource} leads captured` : 'No leads yet'}
                    </span>
                  </div>
                </div>

                <span style={{
                  fontSize: '10px', fontWeight: 800, padding: '3px 9px', borderRadius: '999px',
                  background: channel.status === 'connected' ? '#dcfce7' : channel.status === 'pending' ? '#fef3c7' : '#f1f5f9',
                  color: channel.status === 'connected' ? '#15803d' : channel.status === 'pending' ? '#b45309' : '#475569',
                  display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap',
                }}>
                  {channel.status === 'connected' ? <CheckCircle2 size={10} /> : channel.status === 'pending' ? <Zap size={10} /> : <AlertCircle size={10} />}
                  {channel.status === 'connected' ? 'Live' : channel.status === 'pending' ? 'Ready to Connect' : 'Not Connected'}
                </span>
              </div>

              <p style={{ fontSize: '12px', color: '#475569', lineHeight: 1.5, margin: '0 0 12px' }}>
                {channel.description}
              </p>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {channel.composioToolkit && !connectedAcc && (
                  <button
                    type="button"
                    className="site-btn-primary"
                    style={{ fontSize: '12px', padding: '7px 12px' }}
                    onClick={() => connectMutation.mutate(channel.composioToolkit!)}
                    disabled={isConnecting}
                  >
                    {isConnecting ? <LoaderCircle size={13} className="spin" /> : <Plug size={13} />}
                    {isConnecting ? 'Connecting…' : 'Connect Account'}
                  </button>
                )}
                {connectedAcc && (
                  <button
                    type="button"
                    className="secondary-button"
                    style={{ fontSize: '12px', color: '#be123c' }}
                    onClick={() => disconnectMutation.mutate(connectedAcc.id)}
                    disabled={disconnectMutation.isPending}
                  >
                    <Unlink size={12} /> Disconnect
                  </button>
                )}
                {channel.copyValue && (
                  <button
                    type="button"
                    className={channel.composioToolkit && !connectedAcc ? 'secondary-button' : 'site-btn-primary'}
                    style={{ fontSize: '12px', padding: '7px 12px' }}
                    onClick={() => copyToClipboard(channel.copyValue!)}
                  >
                    <Copy size={13} /> {channel.actionLabel}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary-button"
                  style={{ fontSize: '12px' }}
                  onClick={() => setExpandedId(isExpanded ? null : channel.id)}
                >
                  {isExpanded ? 'Hide Steps' : 'How to Connect'}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  style={{ fontSize: '12px' }}
                  onClick={() => testChannel(channel.id, channel.composioToolkit)}
                  disabled={isTesting}
                >
                  {isTesting ? <><LoaderCircle size={12} className="spin" /> Testing...</> : <><Zap size={12} /> Test</>}
                </button>
              </div>

              {isExpanded && (
                <div style={{ marginTop: '14px', padding: '14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px' }}>
                  <strong style={{ fontSize: '12px', color: '#0f172a', display: 'block', marginBottom: '10px' }}>
                    Step-by-step connection guide:
                  </strong>
                  {channel.howToConnect.split('\n').map((step, i) => (
                    <div key={i} style={{ fontSize: '12px', color: '#334155', lineHeight: 1.6, padding: '3px 0' }}>
                      {step}
                    </div>
                  ))}

                  {channel.copyValue && (
                    <div style={{ marginTop: '12px' }}>
                      <small style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, display: 'block', marginBottom: '6px' }}>
                        {channel.copyLabel}:
                      </small>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                        <code style={{
                          flex: 1, fontSize: '11px', background: '#0f172a', color: '#e2e8f0',
                          padding: '10px 12px', borderRadius: '8px', display: 'block',
                          wordBreak: 'break-all', lineHeight: 1.5, maxHeight: '80px', overflow: 'auto',
                          whiteSpace: 'pre-wrap',
                        }}>
                          {channel.copyValue}
                        </code>
                        <button
                          type="button"
                          className="site-btn-primary"
                          style={{ fontSize: '11px', padding: '8px 10px', flexShrink: 0 }}
                          onClick={() => copyToClipboard(channel.copyValue!)}
                        >
                          <Copy size={12} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
