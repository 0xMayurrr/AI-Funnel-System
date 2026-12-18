import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Mail, Send, ShieldAlert, FileText, CheckCircle2 } from 'lucide-react'
import { api } from '../App'

type EmailConfig = {
  provider: 'resend' | 'gmail_oauth' | 'smtp_relay'
  sender_name: string
  sender_email: string
  reply_to_email: string
  inbound_address: string
  signature_text: string
  auto_reply_enabled: boolean
  ai_personalisation_enabled: boolean
  verified: boolean
  status: string
  daily_limit: number
}

export function EmailChannelPanel() {
  const qc = useQueryClient()
  const [notice, setNotice] = useState('')

  const configQuery = useQuery({
    queryKey: ['email-channel-config'],
    queryFn: () => api<EmailConfig>('/email-channel/config'),
  })
  const metricsQuery = useQuery({
    queryKey: ['email-channel-metrics'],
    queryFn: () =>
      api<{
        outbound_total: number
        inbound_total: number
        delivered: number
        bounced: number
        failed: number
        suppressed_contacts: number
      }>('/email-channel/metrics'),
  })
  const templatesQuery = useQuery({
    queryKey: ['email-channel-templates'],
    queryFn: () => api<Array<{ id: string; name: string; category: string; subject_template: string; body_template: string }>>('/email-channel/templates'),
  })
  const messagesQuery = useQuery({
    queryKey: ['email-channel-messages'],
    queryFn: () => api<Array<{ id: string; direction: string; from_email: string; to_email: string; subject: string; delivery_status: string; bounce_reason?: string | null; created_at: string }>>('/email-channel/messages?limit=30'),
  })
  const suppressionsQuery = useQuery({
    queryKey: ['email-channel-suppressions'],
    queryFn: () => api<Array<{ id: string; email_normalized: string; reason: string; source: string; created_at: string }>>('/email-channel/suppressions'),
  })

  const [provider, setProvider] = useState<'resend' | 'gmail_oauth' | 'smtp_relay'>('resend')
  const [senderName, setSenderName] = useState('')
  const [senderEmail, setSenderEmail] = useState('')
  const [replyTo, setReplyTo] = useState('')
  const [inboundAddr, setInboundAddr] = useState('')
  const [signatureText, setSignatureText] = useState('')
  const [autoReply, setAutoReply] = useState(true)
  const [aiPersonalisation, setAiPersonalisation] = useState(true)

  const [tplName, setTplName] = useState('')
  const [tplSubject, setTplSubject] = useState('')
  const [tplBody, setTplBody] = useState('')

  const [sendTo, setSendTo] = useState('')
  const [sendSubject, setSendSubject] = useState('')
  const [sendBody, setSendBody] = useState('')

  const [suppressEmail, setSuppressEmail] = useState('')

  useEffect(() => {
    if (!configQuery.data) return
    setProvider(configQuery.data.provider)
    setSenderName(configQuery.data.sender_name || '')
    setSenderEmail(configQuery.data.sender_email || '')
    setReplyTo(configQuery.data.reply_to_email || '')
    setInboundAddr(configQuery.data.inbound_address || '')
    setSignatureText(configQuery.data.signature_text || '')
    setAutoReply(configQuery.data.auto_reply_enabled)
    setAiPersonalisation(configQuery.data.ai_personalisation_enabled)
  }, [configQuery.data])

  return (
    <div style={{ display: 'grid', gap: '16px', marginTop: '18px' }}>
      <div className="panel" style={{ padding: '20px' }}>
        <div className="panel-head-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Mail size={17} color="#7c3aed" /> Email Channel Integration (Core Growth Channel)
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
              Configure sender identity, inbound email-to-lead routing, Business DNA personalisation, templates, and suppression rules.
            </p>
          </div>
          <span className={`status-pill ${configQuery.data?.verified ? 'pill-green' : 'pill-amber'}`}>
            {configQuery.data?.status ?? 'configured'}
          </span>
        </div>

        {notice && <p style={{ fontSize: '13px', color: '#4f46e5', marginBottom: '10px' }}>{notice}</p>}

        {/* Metrics Row */}
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '14px', fontSize: '12px' }}>
          <span className="status-pill pill-purple">Outbound: {metricsQuery.data?.outbound_total ?? 0}</span>
          <span className="status-pill pill-purple">Inbound: {metricsQuery.data?.inbound_total ?? 0}</span>
          <span className="status-pill pill-green">Delivered/Sent: {metricsQuery.data?.delivered ?? 0}</span>
          <span className="status-pill pill-rose">Bounced: {metricsQuery.data?.bounced ?? 0}</span>
          <span className="status-pill pill-amber">Suppressed: {metricsQuery.data?.suppressed_contacts ?? 0}</span>
        </div>

        {/* Sender Configuration */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
          <label style={{ fontSize: '12px', display: 'grid', gap: '4px' }}>
            Provider
            <select value={provider} onChange={(e) => setProvider(e.target.value as EmailConfig['provider'])} style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px' }}>
              <option value="resend">Resend (Production API)</option>
              <option value="gmail_oauth">Gmail OAuth</option>
              <option value="smtp_relay">SMTP Relay</option>
            </select>
          </label>
          <label style={{ fontSize: '12px', display: 'grid', gap: '4px' }}>
            Sender Name
            <input type="text" value={senderName} onChange={(e) => setSenderName(e.target.value)} style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
          </label>
          <label style={{ fontSize: '12px', display: 'grid', gap: '4px' }}>
            Sender Email
            <input type="email" value={senderEmail} onChange={(e) => setSenderEmail(e.target.value)} placeholder="concierge@yourdomain.com" style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
          </label>
          <label style={{ fontSize: '12px', display: 'grid', gap: '4px' }}>
            Reply-To Email
            <input type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="replies@yourdomain.com" style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
          </label>
          <label style={{ fontSize: '12px', display: 'grid', gap: '4px' }}>
            Inbound Routing Address
            <input type="email" value={inboundAddr} onChange={(e) => setInboundAddr(e.target.value)} placeholder="intake@inbound.buildicy.com" style={{ height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
          </label>
        </div>

        <label style={{ fontSize: '12px', display: 'grid', gap: '4px', marginTop: '10px' }}>
          Email Signature
          <textarea rows={2} value={signatureText} onChange={(e) => setSignatureText(e.target.value)} style={{ borderRadius: '8px', border: '1px solid #cbd5e1', padding: '8px 10px' }} />
        </label>

        <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', marginTop: '10px', fontSize: '13px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="checkbox" checked={autoReply} onChange={(e) => setAutoReply(e.target.checked)} />
            AI Inbound Auto-Reply Enabled
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="checkbox" checked={aiPersonalisation} onChange={(e) => setAiPersonalisation(e.target.checked)} />
            Business DNA Personalisation Enabled
          </label>
          <button
            type="button"
            className="site-btn-primary"
            onClick={async () => {
              try {
                await api('/email-channel/config', {
                  method: 'PUT',
                  body: JSON.stringify({
                    provider,
                    sender_name: senderName || 'Buildicy Concierge',
                    sender_email: senderEmail,
                    reply_to_email: replyTo,
                    inbound_address: inboundAddr,
                    signature_text: signatureText,
                    auto_reply_enabled: autoReply,
                    ai_personalisation_enabled: aiPersonalisation,
                  }),
                })
                qc.invalidateQueries({ queryKey: ['email-channel-config'] })
                setNotice('Email channel configuration saved.')
              } catch (err) {
                setNotice(err instanceof Error ? err.message : 'Failed to save email configuration.')
              }
            }}
          >
            <CheckCircle2 size={14} /> Save Email Configuration
          </button>
        </div>
      </div>

      {/* Templates & Outbound Send */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
        <div className="panel" style={{ padding: '18px' }}>
          <h3 style={{ margin: '0 0 10px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <FileText size={15} /> Email Templates ({templatesQuery.data?.length ?? 0})
          </h3>
          <div style={{ display: 'grid', gap: '8px', marginBottom: '10px' }}>
            <input type="text" placeholder="Template name" value={tplName} onChange={(e) => setTplName(e.target.value)} style={{ height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
            <input type="text" placeholder="Subject template" value={tplSubject} onChange={(e) => setTplSubject(e.target.value)} style={{ height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
            <textarea rows={2} placeholder="Body template" value={tplBody} onChange={(e) => setTplBody(e.target.value)} style={{ borderRadius: '8px', border: '1px solid #cbd5e1', padding: '8px 10px' }} />
            <button
              type="button"
              className="secondary-button"
              onClick={async () => {
                try {
                  await api('/email-channel/templates', {
                    method: 'POST',
                    body: JSON.stringify({ name: tplName, subject_template: tplSubject, body_template: tplBody }),
                  })
                  setTplName('')
                  setTplSubject('')
                  setTplBody('')
                  qc.invalidateQueries({ queryKey: ['email-channel-templates'] })
                  setNotice('Email template created.')
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Failed to create template.')
                }
              }}
            >
              Add Template
            </button>
          </div>
          {(templatesQuery.data ?? []).map((t) => (
            <div key={t.id} style={{ fontSize: '12px', padding: '6px 0', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between' }}>
              <span><strong>{t.name}</strong> — {t.subject_template}</span>
              <span className="status-pill pill-purple">{t.category}</span>
            </div>
          ))}
        </div>

        <div className="panel" style={{ padding: '18px' }}>
          <h3 style={{ margin: '0 0 10px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Send size={15} /> Send Outbound Email
          </h3>
          <div style={{ display: 'grid', gap: '8px' }}>
            <input type="email" placeholder="Recipient email" value={sendTo} onChange={(e) => setSendTo(e.target.value)} style={{ height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
            <input type="text" placeholder="Subject" value={sendSubject} onChange={(e) => setSendSubject(e.target.value)} style={{ height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
            <textarea rows={3} placeholder="Message body (Business DNA signature & unsubscribe link appended automatically)" value={sendBody} onChange={(e) => setSendBody(e.target.value)} style={{ borderRadius: '8px', border: '1px solid #cbd5e1', padding: '8px 10px' }} />
            <button
              type="button"
              className="site-btn-primary"
              onClick={async () => {
                try {
                  await api('/email-channel/send', {
                    method: 'POST',
                    body: JSON.stringify({ to_email: sendTo, subject: sendSubject, body_text: sendBody }),
                  })
                  setSendTo('')
                  setSendSubject('')
                  setSendBody('')
                  qc.invalidateQueries({ queryKey: ['email-channel-messages'] })
                  qc.invalidateQueries({ queryKey: ['email-channel-metrics'] })
                  setNotice('Outbound email dispatched.')
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Outbound email failed.')
                }
              }}
            >
              Send Email
            </button>
          </div>
        </div>
      </div>

      {/* Message History & Suppression List */}
      <div className="panel" style={{ padding: '18px' }}>
        <h3 style={{ margin: '0 0 10px', fontSize: '15px' }}>Email Delivery, Bounce &amp; Reply Log</h3>
        {(messagesQuery.data ?? []).length === 0 ? (
          <p style={{ fontSize: '13px', color: '#64748b' }}>No email messages recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="swift-table">
              <thead>
                <tr><th>Direction</th><th>From</th><th>To</th><th>Subject</th><th>Status</th></tr>
              </thead>
              <tbody>
                {(messagesQuery.data ?? []).map((m) => (
                  <tr key={m.id}>
                    <td><span className="status-pill pill-purple">{m.direction}</span></td>
                    <td style={{ fontSize: '12px' }}>{m.from_email}</td>
                    <td style={{ fontSize: '12px' }}>{m.to_email}</td>
                    <td style={{ fontSize: '12px' }}>{m.subject}</td>
                    <td><span className={`status-pill ${m.delivery_status === 'bounced' || m.delivery_status === 'failed' ? 'pill-rose' : 'pill-green'}`}>{m.delivery_status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel" style={{ padding: '18px' }}>
        <h3 style={{ margin: '0 0 10px', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <ShieldAlert size={15} color="#dc2626" /> Unsubscribe &amp; Suppression List ({suppressionsQuery.data?.length ?? 0})
        </h3>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
          <input type="email" placeholder="Suppress email address…" value={suppressEmail} onChange={(e) => setSuppressEmail(e.target.value)} style={{ flex: 1, height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px' }} />
          <button
            type="button"
            className="secondary-button"
            onClick={async () => {
              if (!suppressEmail) return
              try {
                await api('/email-channel/suppressions', {
                  method: 'POST',
                  body: JSON.stringify({ email: suppressEmail, reason: 'manual' }),
                })
                setSuppressEmail('')
                qc.invalidateQueries({ queryKey: ['email-channel-suppressions'] })
                qc.invalidateQueries({ queryKey: ['email-channel-metrics'] })
                setNotice('Email added to suppression list.')
              } catch (err) {
                setNotice(err instanceof Error ? err.message : 'Failed to add suppression.')
              }
            }}
          >
            Suppress Email
          </button>
        </div>
      </div>
    </div>
  )
}
