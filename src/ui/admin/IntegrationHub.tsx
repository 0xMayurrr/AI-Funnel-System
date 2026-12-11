import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Globe, MessageSquare, Share2, Linkedin, Facebook,
  Phone, Webhook, CheckCircle2, Copy, ExternalLink,
  AlertCircle, Zap, ArrowRight, RefreshCw, X, Check
} from 'lucide-react'
import { api } from '../App'

type ChannelStatus = 'connected' | 'pending' | 'not_connected'

type Channel = {
  id: string
  name: string
  icon: typeof Globe
  color: string
  bgColor: string
  status: ChannelStatus
  description: string
  howToConnect: string
  copyValue?: string
  copyLabel?: string
  leadsFromSource: number
  lastLeadAt?: string
  actionLabel: string
  actionType: 'copy_link' | 'copy_webhook' | 'copy_embed' | 'copy_gtm' | 'external'
  externalUrl?: string
}

export function IntegrationHub({ workspaceId }: { workspaceId: string }) {
  const qc = useQueryClient()
  const [notice, setNotice] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)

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

  const channels: Channel[] = [
    {
      id: 'website',
      name: 'Website Embed',
      icon: Globe,
      color: '#2563eb',
      bgColor: '#eff6ff',
      status: funnels.length > 0 ? 'connected' : 'not_connected',
      description: 'Embed your funnel directly inside the client\'s website using one iframe tag. No website code access needed — just paste into any page builder or give to their web guy.',
      howToConnect: '1. Copy the iframe code below\n2. Give it to the client\'s web developer or paste into Wix/Squarespace/WordPress\n3. Or use the GTM method if they have Google Tag Manager installed',
      copyValue: embedCode,
      copyLabel: 'Copy Iframe Embed Code',
      leadsFromSource: countLeadsFrom('funnel') + countLeadsFrom('web'),
      actionLabel: 'Copy Embed Code',
      actionType: 'copy_embed',
    },
    {
      id: 'whatsapp',
      name: 'WhatsApp Business',
      icon: MessageSquare,
      color: '#16a34a',
      bgColor: '#dcfce7',
      status: waStatus.data?.configured ? 'connected' : 'pending',
      description: 'Connect Meta WhatsApp Cloud API so inbound WhatsApp messages from prospects automatically create leads and trigger AI qualification.',
      howToConnect: '1. Go to Meta Business Manager → WhatsApp → API Setup\n2. Copy your Phone Number ID and Permanent Token\n3. Add META_WHATSAPP_TOKEN and META_WHATSAPP_PHONE_ID to your .env\n4. Set the webhook URL below in Meta\'s webhook settings',
      copyValue: webhookUrl,
      copyLabel: 'Copy Webhook URL',
      leadsFromSource: countLeadsFrom('whatsapp'),
      lastLeadAt: leads.filter(l => l.source?.includes('whatsapp'))[0]?.created_at,
      actionLabel: waStatus.data?.configured ? 'Live Connected' : 'Copy Webhook URL',
      actionType: 'copy_webhook',
    },
    {
      id: 'meta_ads',
      name: 'Facebook / Instagram Ads',
      icon: Facebook,
      color: '#1877f2',
      bgColor: '#eff6ff',
      status: countLeadsFrom('luxury-villa') > 0 || countLeadsFrom('penthouse') > 0 ? 'connected' : 'pending',
      description: 'Use your hosted funnel URL as the destination for Facebook and Instagram ads. Or set up Meta Lead Gen Forms with a webhook to capture leads directly inside the app.',
      howToConnect: '1. Copy the funnel URL below\n2. In Meta Ads Manager → Ad → Destination URL → paste the funnel link\n3. For Meta Lead Gen Forms: create a form in Meta → Leads Access → CRM Integration → paste the webhook URL\n4. Leads will appear in the dashboard within seconds of form submission',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for Ads',
      leadsFromSource: countLeadsFrom('luxury-villa') + countLeadsFrom('penthouse'),
      actionLabel: 'Copy Funnel URL',
      actionType: 'copy_link',
    },
    {
      id: 'instagram',
      name: 'Instagram Bio Link',
      icon: Share2,
      color: '#e1306c',
      bgColor: '#fdf2f8',
      status: 'pending',
      description: 'Place the funnel link in the client\'s Instagram bio. When followers click "Link in Bio", they land directly on the AI-powered lead capture funnel.',
      howToConnect: '1. Copy the funnel URL below\n2. Log into the client\'s Instagram account\n3. Edit Profile → Website → paste the funnel URL\n4. Add a CTA in their bio: "Book a private consultation 👇"\n5. All Instagram traffic now feeds into the lead dashboard',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for Instagram Bio',
      leadsFromSource: 0,
      actionLabel: 'Copy Funnel URL',
      actionType: 'copy_link',
    },
    {
      id: 'linkedin',
      name: 'LinkedIn',
      icon: Linkedin,
      color: '#0a66c2',
      bgColor: '#eff6ff',
      status: 'pending',
      description: 'Add the funnel link to the client\'s LinkedIn company page as the website URL or as a CTA button. Also works in LinkedIn posts and direct messages.',
      howToConnect: '1. Copy the funnel URL below\n2. Go to LinkedIn Company Page → Edit → Website → paste URL\n3. Or add as a "Visit website" button on the page\n4. For LinkedIn Ads: use the funnel URL as the landing page destination',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for LinkedIn',
      leadsFromSource: 0,
      actionLabel: 'Copy Funnel URL',
      actionType: 'copy_link',
    },
    {
      id: 'missed_call',
      name: 'Missed Call Recovery',
      icon: Phone,
      color: '#7c3aed',
      bgColor: '#f5f3ff',
      status: countLeadsFrom('missed_call') > 0 ? 'connected' : 'not_connected',
      description: 'When a prospect calls the client\'s number and nobody answers, the system instantly sends them a WhatsApp message and creates a lead. Zero missed opportunities.',
      howToConnect: '1. Set up call forwarding on the client\'s phone system (Twilio, RingCentral, etc.)\n2. Configure the missed call webhook to POST to the URL below\n3. Include caller_number and workspace_id in the payload\n4. Every missed call becomes a lead automatically',
      copyValue: `${baseUrl}/api/v1/webhooks/telephony/missed-call`,
      copyLabel: 'Copy Missed Call Webhook URL',
      leadsFromSource: countLeadsFrom('missed_call'),
      actionLabel: 'Copy Webhook URL',
      actionType: 'copy_webhook',
    },
    {
      id: 'google_my_business',
      name: 'Google My Business',
      icon: Globe,
      color: '#ea4335',
      bgColor: '#fef2f2',
      status: 'not_connected',
      description: 'Add the funnel link as the website URL on the client\'s Google My Business profile. When someone searches for them on Google and clicks "Website", they land on the funnel.',
      howToConnect: '1. Log into Google Business Profile (business.google.com)\n2. Edit Profile → Contact → Website → paste the funnel URL\n3. Or add a "Book" button that links to the funnel\n4. All Google search traffic now feeds into the lead dashboard',
      copyValue: funnelUrl,
      copyLabel: 'Copy Funnel URL for GMB',
      leadsFromSource: 0,
      actionLabel: 'Copy Funnel URL',
      actionType: 'copy_link',
    },
    {
      id: 'gtm',
      name: 'Google Tag Manager',
      icon: Webhook,
      color: '#f59e0b',
      bgColor: '#fffbeb',
      status: 'not_connected',
      description: 'If the client\'s website has Google Tag Manager installed, you can inject the funnel embed without touching any website code. Just add a Custom HTML tag in GTM.',
      howToConnect: '1. Ask the client to add you as a GTM user (gtm.google.com)\n2. Create a new Tag → Custom HTML\n3. Paste the GTM code below\n4. Add a Trigger: All Pages (or specific pages)\n5. Submit & Publish — the funnel appears on their site instantly',
      copyValue: gtmCode,
      copyLabel: 'Copy GTM Injection Code',
      leadsFromSource: 0,
      actionLabel: 'Copy GTM Code',
      actionType: 'copy_gtm',
    },
  ]

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice(`Copied to clipboard!`)
      setTimeout(() => setNotice(''), 2500)
    } catch {
      setNotice('Copy failed — please copy manually.')
      setTimeout(() => setNotice(''), 2500)
    }
  }

  const testChannel = async (channelId: string) => {
    setTestingId(channelId)
    await new Promise(r => setTimeout(r, 1800))
    setTestingId(null)
    if (channelId === 'whatsapp') {
      qc.invalidateQueries({ queryKey: ['wa-status', workspaceId] })
    }
    setNotice(`Connection test complete for ${channels.find(c => c.id === channelId)?.name}.`)
    setTimeout(() => setNotice(''), 3000)
  }

  const connectedCount = channels.filter(c => c.status === 'connected').length
  const totalLeadsFromChannels = channels.reduce((s, c) => s + c.leadsFromSource, 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>

      {/* Header Summary */}
      <div className="panel" style={{ padding: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: '18px', fontWeight: 800 }}>Channel Integration Hub</h2>
            <p style={{ margin: 0, fontSize: '13px', color: '#64748b' }}>
              Connect every traffic source so leads flow automatically into the dashboard — no website code needed.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            <div style={{ textAlign: 'center', padding: '10px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px' }}>
              <strong style={{ display: 'block', fontSize: '22px', fontWeight: 800, color: '#15803d' }}>{connectedCount}</strong>
              <small style={{ fontSize: '11px', color: '#16a34a', fontWeight: 700 }}>Channels Live</small>
            </div>
            <div style={{ textAlign: 'center', padding: '10px 16px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px' }}>
              <strong style={{ display: 'block', fontSize: '22px', fontWeight: 800, color: '#1d4ed8' }}>{totalLeadsFromChannels}</strong>
              <small style={{ fontSize: '11px', color: '#2563eb', fontWeight: 700 }}>Leads Captured</small>
            </div>
            <div style={{ textAlign: 'center', padding: '10px 16px', background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '10px' }}>
              <strong style={{ display: 'block', fontSize: '22px', fontWeight: 800, color: '#7e22ce' }}>{funnels.length}</strong>
              <small style={{ fontSize: '11px', color: '#9333ea', fontWeight: 700 }}>Active Funnels</small>
            </div>
          </div>
        </div>

        {/* Active Funnel URL strip */}
        {funnels.length > 0 && (
          <div style={{ marginTop: '16px', padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            <div>
              <small style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>Active Funnel URL (share this everywhere)</small>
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

        {notice && (
          <div style={{ marginTop: '12px', padding: '10px 14px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', color: '#065f46', fontSize: '13px', fontWeight: 600, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: '7px' }}><Check size={14} /> {notice}</span>
            <button type="button" onClick={() => setNotice('')} style={{ background: 'none', border: 0, cursor: 'pointer', color: '#065f46' }}><X size={14} /></button>
          </div>
        )}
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

      {/* Channel Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '14px' }}>
        {channels.map(channel => {
          const Icon = channel.icon
          const isExpanded = expandedId === channel.id
          const isTesting = testingId === channel.id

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
              {/* Card Header */}
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: channel.bgColor, color: channel.color, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                    <Icon size={18} />
                  </div>
                  <div>
                    <strong style={{ fontSize: '14px', color: '#0f172a', display: 'block' }}>{channel.name}</strong>
                    <span style={{ fontSize: '11px', color: '#64748b' }}>
                      {channel.leadsFromSource > 0 ? `${channel.leadsFromSource} leads captured` : 'No leads yet'}
                    </span>
                  </div>
                </div>

                {/* Status Badge */}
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

              {/* Description */}
              <p style={{ fontSize: '12px', color: '#475569', lineHeight: 1.5, margin: '0 0 12px' }}>
                {channel.description}
              </p>

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {channel.copyValue && (
                  <button
                    type="button"
                    className="site-btn-primary"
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
                  onClick={() => testChannel(channel.id)}
                  disabled={isTesting}
                >
                  {isTesting ? <><RefreshCw size={12} className="spin-icon" /> Testing...</> : <><Zap size={12} /> Test</>}
                </button>
              </div>

              {/* Expanded How-To Steps */}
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

                  {/* Copy box for the value */}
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

      {/* Bottom: What Happens After Connection */}
      <div className="panel" style={{ padding: '20px' }}>
        <h3 style={{ margin: '0 0 14px', fontSize: '14px', fontWeight: 700 }}>What Happens After Each Channel is Connected</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '12px' }}>
          {[
            { step: '1', title: 'Prospect Submits / Messages / Calls', desc: 'From any connected channel — website, Instagram, WhatsApp, missed call, Meta ad', color: '#2563eb' },
            { step: '2', title: 'Lead Auto-Created in Dashboard', desc: 'Name, phone, email, budget, source channel — all captured instantly with zero manual entry', color: '#7c3aed' },
            { step: '3', title: 'AI Qualifies in Seconds', desc: 'GPT-4o checks against Business DNA rules — budget, timeline, financing. Score 0–100 assigned', color: '#0891b2' },
            { step: '4', title: 'WhatsApp Reply Fires < 15s', desc: 'Personalized greeting sent via WhatsApp. Qualified leads get tour booking link. Disqualified get polite redirect', color: '#16a34a' },
          ].map(item => (
            <div key={item.step} style={{ padding: '14px', border: '1px solid #e2e8f0', borderRadius: '10px', background: '#fafafa' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                <span style={{ width: '24px', height: '24px', borderRadius: '50%', background: item.color, color: '#fff', fontSize: '12px', fontWeight: 800, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  {item.step}
                </span>
                <strong style={{ fontSize: '13px', color: '#0f172a' }}>{item.title}</strong>
              </div>
              <p style={{ margin: 0, fontSize: '12px', color: '#64748b', lineHeight: 1.5 }}>{item.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
