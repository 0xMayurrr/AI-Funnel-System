import { useState, useEffect, useRef } from 'react'
import {
  Sparkles, Send, CheckCheck, Shield,
  Paperclip, Smile, Building2,
  FileText, CheckCircle2, QrCode, ExternalLink, X, RefreshCw,
  MapPin
} from 'lucide-react'
import { api } from '../App'

export type ChatMessage = {
  id?: string
  sender: 'lead' | 'assistant' | 'human'
  text: string
  time: string
  status?: 'sent' | 'delivered' | 'read'
  attachment?: {
    type: 'pdf' | 'image' | 'location'
    title: string
    size?: string
  }
}

export type WhatsAppLead = {
  id: string
  name: string
  email: string
  phone: string
  company: string
  service: string
  budget: string
  status: 'new' | 'qualified' | 'unqualified' | 'contacted' | 'booked'
  source: string
  created_at: string
  verifiedBuyer?: boolean
}

interface WhatsAppChatPanelProps {
  lead: WhatsAppLead
  onRequestAgencyChange?: () => void
}

export function WhatsAppChatPanel({ lead, onRequestAgencyChange }: WhatsAppChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [inputText, setInputText] = useState('')
  const [isTyping, setIsTyping] = useState(false)
  const [showMetaModal, setShowMetaModal] = useState(false)
  const [activeAttachmentMenu, setActiveAttachmentMenu] = useState(false)
  const [waStatus, setWaStatus] = useState<{ status: string; business_name?: string; configured?: boolean } | null>(null)
  const [chatError, setChatError] = useState('')
  const [loadingHistory, setLoadingHistory] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api<{ status: string; business_name?: string; configured?: boolean }>('/integrations/whatsapp/status')
      .then(setWaStatus)
      .catch(() => {})
  }, [])

  // Scroll to bottom on new messages
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }

  // Load conversation messages from API for current selected lead
  useEffect(() => {
    let cancelled = false
    setLoadingHistory(true)
    setChatError('')

    api<{ messages: Array<{ id: string; sender_type: string; content: string; created_at: string }> }>(`/leads/${lead.id}/conversation`)
      .then(data => {
        if (cancelled) return
        if (data?.messages && Array.isArray(data.messages) && data.messages.length > 0) {
          const formatted: ChatMessage[] = data.messages.map((m) => {
            const date = new Date(m.created_at)
            const timeStr = isNaN(date.getTime())
              ? '10:42 AM'
              : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            return {
              id: m.id,
              sender: m.sender_type as 'lead' | 'assistant' | 'human',
              text: m.content,
              time: timeStr,
              status: 'read'
            }
          })
          setMessages(formatted)
        } else {
          setMessages([])
        }
        setLoadingHistory(false)
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setChatError(err.message || 'Unable to load conversation history.')
          setLoadingHistory(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [lead.id])

  useEffect(() => {
    scrollToBottom()
  }, [messages, isTyping])

  // Send a manual human agent message
  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend ?? inputText).trim()
    if (!text) return
    setChatError('')

    const now = new Date()
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

    try {
      const saved = await api<{ id: string }>(`/leads/${lead.id}/conversation/messages`, {
        method: 'POST',
        body: JSON.stringify({
          sender_type: 'human',
          content: text,
          review_state: 'approved'
        })
      })
      setMessages(prev => [...prev, { id: saved?.id, sender: 'human', text, time: timeStr, status: 'delivered' }])
      if (!textToSend) setInputText('')
    } catch (e) {
      setChatError(e instanceof Error ? e.message : 'Failed to send message.')
    }
  }

  // Generate an AI response via the real AI provider API
  const handleGenerateAiReply = async () => {
    setIsTyping(true)
    setChatError('')
    const now = new Date()
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

    try {
      const data = await api<{ id?: string; content: string }>(`/leads/${lead.id}/conversation/ai-reply`, { method: 'POST' })
      setIsTyping(false)
      setMessages(prev => [
        ...prev,
        {
          id: data?.id,
          sender: 'assistant',
          text: data.content,
          time: timeStr,
          status: 'read'
        }
      ])
    } catch (err) {
      setIsTyping(false)
      setChatError(err instanceof Error ? err.message : 'Unable to generate AI reply right now.')
    }
  }

  // Quick Action Dispatchers
  const sendQuickPrompt = (promptText: string) => {
    handleSendMessage(promptText)
  }

  // Send an attachment (e.g. Brochure PDF)
  const sendAttachment = (title: string, size: string) => {
    setActiveAttachmentMenu(false)
    const now = new Date()
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

    setMessages(prev => [
      ...prev,
      {
        sender: 'assistant',
        text: `Here is the requested confidential brochure: ${title}.`,
        time: timeStr,
        status: 'read',
        attachment: {
          type: 'pdf',
          title,
          size
        }
      }
    ])
  }

  return (
    <div className="wa-business-panel">
      {/* 1. Authentic WhatsApp Business Top Header */}
      <div className="wa-top-header">
        <div className="wa-lead-info">
          <div className="wa-avatar-box">
            <span>{lead.name.slice(0, 2).toUpperCase()}</span>
            <span className="wa-online-status" title="Online via WhatsApp" />
          </div>

          <div className="wa-title-details">
            <div className="wa-name-row">
              <h4>{lead.name}</h4>
              <span className="wa-verified-badge" title="Verified WhatsApp Business Account">
                <CheckCircle2 size={13} />
              </span>
              <span className={`wa-status-badge ${lead.status}`}>
                {lead.status === 'qualified' ? 'VIP QUALIFIED' : lead.status.toUpperCase()}
              </span>
            </div>
            <p className="wa-meta-sub">
              <span>{lead.phone}</span>
              <span className="wa-dot-sep">•</span>
              <span>{lead.company}</span>
              <span className="wa-dot-sep">•</span>
              <span className="wa-budget-tag">{lead.budget}</span>
            </p>
          </div>
        </div>

        {/* Action Controls & Meta Cloud API Status */}
        <div className="wa-header-actions">
          <button
            type="button"
            className="wa-api-status-pill"
            onClick={() => setShowMetaModal(true)}
            title="View Messaging Channel Status"
          >
            <span className="pulse-emerald-dot" />
            <span>WhatsApp Channel: <strong>{waStatus?.configured ? 'Live' : 'Demo Mode'}</strong></span>
          </button>

          <button
            type="button"
            className="wa-ai-trigger-btn"
            onClick={handleGenerateAiReply}
            disabled={isTyping}
          >
            <Sparkles size={14} />
            <span>{isTyping ? 'Drafting Reply...' : 'Draft AI Reply'}</span>
          </button>
        </div>
      </div>

      {chatError && (
        <div style={{ padding: '8px 14px', background: '#fef2f2', color: '#b91c1c', fontSize: '12px', borderBottom: '1px solid #fecaca' }}>
          {chatError}
        </div>
      )}

      {/* 2. Authentic WhatsApp Wallpaper Body */}
      <div className="wa-chat-viewport">
        {/* Security Notice Pill */}
        <div className="wa-security-pill">
          <Shield size={12} />
          <span>Managed by Buildicy AI Concierge. All replies are logged to your lead timeline.</span>
        </div>

        {/* Date Separator */}
        <div className="wa-date-divider">
          <span>TODAY</span>
        </div>

        {/* Loading Indicator */}
        {loadingHistory && (
          <div className="wa-history-loading">
            <RefreshCw size={14} className="spin-icon" />
            <span>Loading WhatsApp conversation history...</span>
          </div>
        )}

        {/* Message Stream */}
        <div className="wa-message-stream">
          {messages.map((msg, index) => {
            const isOutgoing = msg.sender === 'assistant' || msg.sender === 'human'
            const isAi = msg.sender === 'assistant'

            return (
              <div
                key={msg.id ?? index}
                className={`wa-bubble-row ${isOutgoing ? 'outgoing' : 'incoming'}`}
              >
                <div className={`wa-speech-bubble ${msg.sender}`}>
                  {/* Sender Tag */}
                  <div className="wa-bubble-header">
                    <span className="wa-sender-label">
                      {isAi
                        ? '🤖 Prestige AI Concierge'
                        : msg.sender === 'human'
                        ? '👤 Christian Sterling (Senior Broker)'
                        : `${lead.name} (Inbound Prospect)`}
                    </span>
                  </div>

                  {/* Attachment if present */}
                  {msg.attachment && (
                    <div className="wa-bubble-attachment">
                      <div className="attachment-icon-box">
                        <FileText size={20} />
                      </div>
                      <div className="attachment-meta">
                        <strong>{msg.attachment.title}</strong>
                        <small>{msg.attachment.size ?? '4.2 MB PDF'}</small>
                      </div>
                      <button type="button" className="attachment-dl-btn" title="Download Brochure">
                        <ExternalLink size={14} />
                      </button>
                    </div>
                  )}

                  {/* Message Text */}
                  <p className="wa-bubble-content">{msg.text}</p>

                  {/* Time & Delivery Checkmarks */}
                  <div className="wa-bubble-footer">
                    <span className="wa-msg-time">{msg.time}</span>
                    {isOutgoing && (
                      <span className="wa-check-status" title="Delivered & Read on WhatsApp">
                        <CheckCheck size={14} className="double-blue-check" />
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}

          {/* Typing Indicator */}
          {isTyping && (
            <div className="wa-bubble-row outgoing">
              <div className="wa-speech-bubble assistant typing">
                <span className="wa-sender-label">🤖 Prestige AI Concierge</span>
                <div className="wa-typing-dots">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* 3. Quick Action Chips */}
      <div className="wa-quick-actions-bar">
        <span className="quick-label">⚡ AI Broker Quick Actions:</span>
        <div className="quick-chips-scroll">
          <button
            type="button"
            className="wa-chip"
            onClick={() => sendQuickPrompt('Would Thursday at 11:00 AM work best for your private chauffeur walkthrough of the Biscayne Villa?')}
          >
            📅 Propose Thursday 11 AM Walkthrough
          </button>
          <button
            type="button"
            className="wa-chip"
            onClick={() => sendAttachment('Biscayne_Bay_Waterfront_Villa_Dossier.pdf', '6.8 MB')}
          >
            📄 Send $3.5M Villa PDF Brochure
          </button>
          <button
            type="button"
            className="wa-chip"
            onClick={() => sendQuickPrompt('Could you kindly confirm if you have a pre-approval letter or proof of liquid cash funds ready for the seller reserve?')}
          >
            💼 Verify Proof of Cash Funds
          </button>
          <button
            type="button"
            className="wa-chip"
            onClick={() => sendQuickPrompt('I have dispatched your GPS gate pass code: #9842. Security at the guardhouse will have your name on the VIP guest registry.')}
          >
            📍 Send Guardhouse Gate Pass
          </button>
        </div>
      </div>

      {/* 4. Authentic WhatsApp Input Bar */}
      <div className="wa-input-dock">
        {/* Attachment & Emoji */}
        <div className="wa-input-tools">
          <button
            type="button"
            className="wa-tool-btn"
            title="Insert Emoji"
            onClick={() => setInputText(prev => prev + ' 🏡')}
          >
            <Smile size={20} />
          </button>

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="wa-tool-btn"
              title="Attach Document or Brochure"
              onClick={() => setActiveAttachmentMenu(prev => !prev)}
            >
              <Paperclip size={20} />
            </button>

            {activeAttachmentMenu && (
              <div className="attachment-dropdown-menu">
                <button
                  type="button"
                  onClick={() => sendAttachment('Prestige_Waterfront_Villa_Collection.pdf', '5.4 MB')}
                >
                  <FileText size={15} /> Attach Luxury Brochure (PDF)
                </button>
                <button
                  type="button"
                  onClick={() => sendAttachment('Floorplan_Architectural_Drawings.pdf', '3.1 MB')}
                >
                  <Building2 size={15} /> Attach Architectural Floorplan
                </button>
                <button
                  type="button"
                  onClick={() => sendAttachment('Private_Gate_VIP_Pass.pdf', '1.2 MB')}
                >
                  <MapPin size={15} /> Attach Gate Access Pass
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Text Input */}
        <div className="wa-input-box-wrapper">
          <input
            type="text"
            className="wa-real-input"
            placeholder={`Message ${lead.name} on WhatsApp... (Press Enter to send)`}
            value={inputText}
            onChange={e => setInputText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') handleSendMessage()
            }}
          />
        </div>

        {/* Send / Mic Button */}
        {inputText.trim() ? (
          <button
            type="button"
            className="wa-send-btn active"
            onClick={() => handleSendMessage()}
            title="Send WhatsApp Message"
            disabled={!inputText.trim()}
          >
            <Send size={16} />
          </button>
        ) : (
          <button
            type="button"
            className="wa-send-btn active"
            title="Send WhatsApp Message"
            disabled
          >
            <Send size={16} />
          </button>
        )}
      </div>

      {/* 5. WhatsApp Channel Status Modal (Business-Focused) */}
      {showMetaModal && (
        <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setShowMetaModal(false) }}>
          <section className="modal wa-meta-modal" role="dialog" aria-modal="true">
            <div className="modal-heading">
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span className="wa-modal-icon-badge">
                  <CheckCircle2 size={20} />
                </span>
                <div>
                  <h2 style={{ margin: 0, fontSize: '18px' }}>WhatsApp Business Channel</h2>
                  <small style={{ color: waStatus?.configured ? '#16a34a' : '#d97706', fontWeight: 700 }}>
                    {waStatus?.configured ? 'LIVE CHANNEL ACTIVE' : 'DEMO SIMULATION MODE'}
                  </small>
                </div>
              </div>
              <button className="icon-btn" onClick={() => setShowMetaModal(false)}>
                <X size={18} />
              </button>
            </div>

            <p style={{ fontSize: '13px', color: '#475569', lineHeight: 1.5, margin: '14px 0 18px' }}>
              {waStatus?.configured
                ? 'Your workspace is connected to WhatsApp Business. Inbound prospect messages sync here automatically and are handled by your Buildicy AI Concierge.'
                : 'You are viewing the WhatsApp conversation interface in Demo Mode. Buildicy manages your live WhatsApp Business connection once activated for your account.'}
            </p>

            <div className="wa-specs-grid">
              <div className="wa-spec-cell">
                <small>Business Account</small>
                <strong>{waStatus?.business_name ?? 'Client Workspace'}</strong>
              </div>
              <div className="wa-spec-cell">
                <small>Channel Status</small>
                <strong style={{ color: waStatus?.configured ? '#16a34a' : '#d97706' }}>
                  {waStatus?.configured ? 'Connected & Active' : 'Demo Simulation'}
                </strong>
              </div>
            </div>

            {/* QR Code Section */}
            <div className="wa-qr-section">
              <div className="qr-box">
                <QrCode size={48} style={{ color: '#075e54' }} />
              </div>
              <div>
                <strong>Scan with your Mobile WhatsApp to Test Real Chat:</strong>
                <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#64748b' }}>
                  Point your smartphone camera to open a direct WhatsApp chat with the Prestige Luxury Realty AI Receptionist. Every message you send appears live in this real-time lead recovery dashboard!
                </p>
              </div>
            </div>

            <div className="modal-actions" style={{ justifyContent: 'space-between', marginTop: '20px' }}>
              {onRequestAgencyChange && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setShowMetaModal(false)
                    onRequestAgencyChange()
                  }}
                >
                  Request Phone Number Change
                </button>
              )}
              <button type="button" className="primary-button" onClick={() => setShowMetaModal(false)}>
                Close
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
