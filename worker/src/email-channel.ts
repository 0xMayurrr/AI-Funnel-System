import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { evaluateAutomationPolicy } from '../../packages/automations/src/policies/safeguards.ts'
import { ResendEmailProvider } from './email-provider.ts'
import { resolveApprovedBusinessDnaSnapshot, type MemoryDnaProfileRecord, type MemoryDnaVersionRecord } from './dna-snapshot.ts'
import { logEvent } from './logger.ts'
import { cancelEntityScheduledActions } from './scheduler.ts'
import { configured, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'
import { ingestWorkflowEvent } from './workflow-engine.ts'

export type EmailChannelEnv = PrivilegedEnv & {
  RESEND_API_KEY?: string
  RESEND_FROM_EMAIL?: string
  EMAIL_WEBHOOK_SECRET?: string
  APP_ORIGIN?: string
}

export type EmailChannelConfigRecord = {
  workspace_id: string
  provider: 'resend' | 'gmail_oauth' | 'smtp_relay'
  sender_name: string
  sender_email: string
  reply_to_email: string
  inbound_address: string
  signature_text: string
  signature_html: string
  auto_reply_enabled: boolean
  ai_personalisation_enabled: boolean
  verified: boolean
  status: 'disconnected' | 'configured' | 'verified' | 'error'
  daily_limit: number
  metadata: Record<string, unknown>
  created_at: string
  updated_at: string
}

export type EmailTemplateRecord = {
  id: string
  workspace_id: string
  name: string
  category: 'welcome' | 'qualification' | 'follow_up' | 'booking' | 'reminder' | 'custom'
  subject_template: string
  body_template: string
  active: boolean
  created_at: string
  updated_at: string
}

export type EmailMessageRecord = {
  id: string
  workspace_id: string
  lead_id: string | null
  conversation_id: string | null
  direction: 'inbound' | 'outbound'
  provider: string
  provider_message_id: string | null
  rfc_message_id: string | null
  in_reply_to: string | null
  thread_id: string | null
  from_email: string
  to_email: string
  subject: string
  body_text: string
  body_html: string
  delivery_status: 'queued' | 'sent' | 'delivered' | 'bounced' | 'complained' | 'failed' | 'received'
  bounce_reason: string | null
  idempotency_key: string
  metadata: Record<string, unknown>
  created_at: string
  updated_at: string
}

export type EmailSuppressionRecord = {
  id: string
  workspace_id: string
  email_normalized: string
  reason: 'unsubscribe' | 'hard_bounce' | 'complaint' | 'manual'
  source: string
  created_at: string
}

export const emailChannelConfigPutSchema = z.object({
  provider: z.enum(['resend', 'gmail_oauth', 'smtp_relay']).default('resend'),
  sender_name: z.string().trim().min(1).max(120),
  sender_email: z.string().trim().email().max(200),
  reply_to_email: z.string().trim().email().max(200).optional().or(z.literal('')),
  inbound_address: z.string().trim().email().max(200).optional().or(z.literal('')),
  signature_text: z.string().max(2000).default(''),
  signature_html: z.string().max(4000).default(''),
  auto_reply_enabled: z.boolean().default(true),
  ai_personalisation_enabled: z.boolean().default(true),
  daily_limit: z.number().int().min(1).max(50000).default(500),
})

export const emailTemplateCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.enum(['welcome', 'qualification', 'follow_up', 'booking', 'reminder', 'custom']).default('follow_up'),
  subject_template: z.string().trim().min(1).max(300),
  body_template: z.string().trim().min(1).max(10000),
  active: z.boolean().default(true),
})

export const outboundEmailSendSchema = z.object({
  lead_id: z.string().min(1).max(160).optional(),
  to_email: z.string().trim().email().max(200),
  subject: z.string().trim().min(1).max(300),
  body_text: z.string().trim().min(1).max(20000),
  template_id: z.string().optional(),
  thread_id: z.string().max(200).optional(),
  in_reply_to: z.string().max(200).optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
  skip_consent_check: z.boolean().optional(),
})

export const inboundEmailWebhookSchema = z.object({
  workspace_id: z.string().uuid().optional(),
  from_email: z.string().trim().email(),
  from_name: z.string().trim().max(160).optional(),
  to_email: z.string().trim().email(),
  subject: z.string().max(300).default('(No Subject)'),
  text: z.string().max(50000).default(''),
  html: z.string().max(100000).optional(),
  message_id: z.string().max(250).optional(),
  in_reply_to: z.string().max(250).optional(),
  thread_id: z.string().max(250).optional(),
  provider: z.string().max(60).default('resend'),
})

export const emailDeliveryEventSchema = z.object({
  type: z.enum(['email.sent', 'email.delivered', 'email.bounced', 'email.complained', 'email.delivery_delayed']),
  data: z.object({
    email_id: z.string().min(1),
    to: z.array(z.string()).optional(),
    reason: z.string().optional(),
  }),
})

export const emailSuppressionCreateSchema = z.object({
  email: z.string().trim().email().max(200),
  reason: z.enum(['unsubscribe', 'hard_bounce', 'complaint', 'manual']).default('manual'),
  source: z.string().trim().max(80).default('client_portal'),
})

export const memoryEmailConfigs: Record<string, EmailChannelConfigRecord> = {}
export const memoryEmailTemplates: EmailTemplateRecord[] = []
export const memoryEmailMessages: EmailMessageRecord[] = []
export const memoryEmailSuppressions: EmailSuppressionRecord[] = []

export function verifyEmailWebhookSignature(
  rawBody: string,
  secret: string | undefined,
  providedSecretHeader: string | undefined,
  providedHmacHeader: string | undefined
): boolean {
  if (!secret) return true
  if (providedSecretHeader) {
    const a = Buffer.from(providedSecretHeader)
    const b = Buffer.from(secret)
    if (a.length === b.length && timingSafeEqual(a, b)) return true
  }
  if (providedHmacHeader) {
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex')
    const clean = providedHmacHeader.replace(/^sha256=/i, '').trim()
    const a = Buffer.from(clean)
    const b = Buffer.from(expected)
    if (a.length === b.length && timingSafeEqual(a, b)) return true
  }
  return false
}

export function defaultEmailConfig(workspaceId: string, env: EmailChannelEnv): EmailChannelConfigRecord {
  const now = new Date().toISOString()
  return {
    workspace_id: workspaceId,
    provider: 'resend',
    sender_name: 'Buildicy Concierge',
    sender_email: env.RESEND_FROM_EMAIL ?? '',
    reply_to_email: env.RESEND_FROM_EMAIL ?? '',
    inbound_address: '',
    signature_text: 'Best regards,\nBuildicy Concierge Team',
    signature_html: '<p>Best regards,<br/>Buildicy Concierge Team</p>',
    auto_reply_enabled: true,
    ai_personalisation_enabled: true,
    verified: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL),
    status: env.RESEND_API_KEY && env.RESEND_FROM_EMAIL ? 'configured' : 'disconnected',
    daily_limit: 500,
    metadata: {},
    created_at: now,
    updated_at: now,
  }
}

export async function getEmailChannelConfig(
  env: EmailChannelEnv,
  workspaceId: string
): Promise<EmailChannelConfigRecord> {
  if (!configured(env)) {
    return memoryEmailConfigs[workspaceId] ?? defaultEmailConfig(workspaceId, env)
  }
  const rows = await supabaseServiceRequest<EmailChannelConfigRecord[]>(
    env,
    `/rest/v1/email_channel_configs?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`
  ).catch(() => [])
  return rows[0] ?? defaultEmailConfig(workspaceId, env)
}

export async function upsertEmailChannelConfig(
  env: EmailChannelEnv,
  workspaceId: string,
  input: z.infer<typeof emailChannelConfigPutSchema>
): Promise<EmailChannelConfigRecord> {
  const now = new Date().toISOString()
  const hasServerCreds = Boolean(env.RESEND_API_KEY)
  const status: EmailChannelConfigRecord['status'] =
    input.provider === 'resend' && hasServerCreds ? 'verified' : 'configured'
  const record: EmailChannelConfigRecord = {
    workspace_id: workspaceId,
    provider: input.provider,
    sender_name: input.sender_name,
    sender_email: input.sender_email.toLowerCase(),
    reply_to_email: (input.reply_to_email || input.sender_email).toLowerCase(),
    inbound_address: (input.inbound_address || '').toLowerCase(),
    signature_text: input.signature_text,
    signature_html: input.signature_html || (input.signature_text ? `<p>${input.signature_text.replaceAll('\n', '<br/>')}</p>` : ''),
    auto_reply_enabled: input.auto_reply_enabled,
    ai_personalisation_enabled: input.ai_personalisation_enabled,
    verified: status === 'verified',
    status,
    daily_limit: input.daily_limit,
    metadata: {},
    created_at: now,
    updated_at: now,
  }

  if (!configured(env)) {
    memoryEmailConfigs[workspaceId] = record
    return record
  }

  const rows = await supabaseServiceRequest<EmailChannelConfigRecord[]>(env, '/rest/v1/email_channel_configs', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      workspace_id: workspaceId,
      provider: record.provider,
      sender_name: record.sender_name,
      sender_email: record.sender_email,
      reply_to_email: record.reply_to_email,
      inbound_address: record.inbound_address,
      signature_text: record.signature_text,
      signature_html: record.signature_html,
      auto_reply_enabled: record.auto_reply_enabled,
      ai_personalisation_enabled: record.ai_personalisation_enabled,
      verified: record.verified,
      status: record.status,
      daily_limit: record.daily_limit,
      updated_at: now,
    }),
  })

  // Sync with integration_connections so Connections / IntegrationHub reflects live Email status
  await supabaseServiceRequest(env, '/rest/v1/integration_connections', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      workspace_id: workspaceId,
      provider: 'email',
      status: record.verified ? 'connected' : 'configured',
      config: { sender_email: record.sender_email, email_provider: record.provider },
    }),
  }).catch(() => {})

  return rows[0] ?? record
}

export async function isEmailSuppressed(
  env: EmailChannelEnv,
  workspaceId: string,
  emailNormalized: string
): Promise<boolean> {
  const email = emailNormalized.trim().toLowerCase()
  if (!configured(env)) {
    return memoryEmailSuppressions.some((s) => s.workspace_id === workspaceId && s.email_normalized === email)
  }
  const rows = await supabaseServiceRequest<Array<{ id: string }>>(
    env,
    `/rest/v1/email_suppressions?select=id&workspace_id=eq.${encodeURIComponent(workspaceId)}&email_normalized=eq.${encodeURIComponent(email)}&limit=1`
  ).catch(() => [])
  return rows.length > 0
}

export async function addEmailSuppression(
  env: EmailChannelEnv,
  workspaceId: string,
  emailNormalized: string,
  reason: EmailSuppressionRecord['reason'],
  source: string
): Promise<EmailSuppressionRecord> {
  const email = emailNormalized.trim().toLowerCase()
  const now = new Date().toISOString()

  if (!configured(env)) {
    const existing = memoryEmailSuppressions.find((s) => s.workspace_id === workspaceId && s.email_normalized === email)
    if (existing) return existing
    const item: EmailSuppressionRecord = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      email_normalized: email,
      reason,
      source,
      created_at: now,
    }
    memoryEmailSuppressions.unshift(item)
    return item
  }

  const rows = await supabaseServiceRequest<EmailSuppressionRecord[]>(env, '/rest/v1/email_suppressions', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      workspace_id: workspaceId,
      email_normalized: email,
      reason,
      source,
    }),
  })

  // Also mark matching workspace leads opted out and cancel pending follow-ups
  const leadRows = await supabaseServiceRequest<Array<{ id: string }>>(
    env,
    `/rest/v1/leads?select=id&workspace_id=eq.${encodeURIComponent(workspaceId)}&email_normalized=eq.${encodeURIComponent(email)}`
  ).catch(() => [])
  for (const l of leadRows) {
    await supabaseServiceRequest(
      env,
      `/rest/v1/leads?id=eq.${encodeURIComponent(l.id)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ opt_out: true, updated_at: now }),
      }
    ).catch(() => {})
    await cancelEntityScheduledActions(env, workspaceId, 'lead', l.id, `email_suppressed:${reason}`).catch(() => {})
  }

  return (
    rows[0] ?? {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      email_normalized: email,
      reason,
      source,
      created_at: now,
    }
  )
}

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export async function dispatchWorkspaceEmail(params: {
  env: EmailChannelEnv
  workspaceId: string
  input: z.infer<typeof outboundEmailSendSchema>
  memoryLeads?: Array<Record<string, any>>
  memoryDna?: Record<string, MemoryDnaProfileRecord>
  memoryDnaVersions?: Record<string, MemoryDnaVersionRecord[]>
}): Promise<{ message: EmailMessageRecord; deduplicated: boolean }> {
  const { env, workspaceId, input } = params
  const toEmail = input.to_email.trim().toLowerCase()
  const idemKey = input.idempotency_key ?? `email-out:${workspaceId}:${toEmail}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`

  // Idempotency check
  if (!configured(env)) {
    const existing = memoryEmailMessages.find((m) => m.workspace_id === workspaceId && m.idempotency_key === idemKey)
    if (existing) return { message: existing, deduplicated: true }
  } else {
    const existing = await supabaseServiceRequest<EmailMessageRecord[]>(
      env,
      `/rest/v1/email_messages?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&idempotency_key=eq.${encodeURIComponent(idemKey)}&limit=1`
    ).catch(() => [])
    if (existing[0]) return { message: existing[0], deduplicated: true }
  }

  // Suppression & Policy check
  const suppressed = await isEmailSuppressed(env, workspaceId, toEmail)
  const policy = evaluateAutomationPolicy({
    channel: 'email',
    optedOut: suppressed,
    suppressed,
    hasConsent: input.skip_consent_check ? true : !suppressed,
    isDemoWorkspace: !configured(env),
  })
  if (!policy.allowed) {
    throw Object.assign(new Error(`Email blocked by suppression/consent policy (${policy.reason}).`), {
      status: 409,
      code: 'EMAIL_SUPPRESSED',
    })
  }

  const config = await getEmailChannelConfig(env, workspaceId)
  const fromEmail = config.sender_email || env.RESEND_FROM_EMAIL || 'concierge@buildicy.local'

  // Business DNA personalisation
  const dna = await resolveApprovedBusinessDnaSnapshot({
    env,
    workspaceId,
    memoryBusinessDna: params.memoryDna ?? {},
    memoryBusinessDnaVersions: params.memoryDnaVersions ?? {},
  }).catch(() => ({ ok: false as const, dna: undefined }))

  const businessName = dna.ok ? dna.dna?.business_profile?.business_name ?? config.sender_name : config.sender_name
  const unsubscribeUrl = `${(env.APP_ORIGIN || 'http://localhost:5173').replace(/\/$/, '')}/api/v1/public/email/unsubscribe?workspace_id=${encodeURIComponent(workspaceId)}&email=${encodeURIComponent(toEmail)}`

  const signatureText = config.signature_text ? `\n\n${config.signature_text}` : `\n\n— ${businessName}`
  const finalText = `${input.body_text}${signatureText}\n\nUnsubscribe: ${unsubscribeUrl}`
  const finalHtml = `<p>${escapeHtml(input.body_text).replaceAll('\n', '<br/>')}</p>${config.signature_html ? `<div>${config.signature_html}</div>` : `<p>— ${escapeHtml(businessName)}</p>`}<p style="font-size:11px;color:#64748b;margin-top:16px;"><a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe</a></p>`

  let deliveryStatus: EmailMessageRecord['delivery_status'] = 'sent'
  let providerMessageId: string | null = null
  let bounceReason: string | null = null

  if (!configured(env)) {
    providerMessageId = `demo-msg-${crypto.randomUUID().slice(0, 8)}`
  } else if (env.RESEND_API_KEY && (env.RESEND_FROM_EMAIL || config.sender_email)) {
    try {
      const provider = new ResendEmailProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL || config.sender_email)
      const sent = await provider.send({
        from: env.RESEND_FROM_EMAIL || fromEmail,
        to: toEmail,
        subject: input.subject,
        text: finalText,
        html: finalHtml,
        idempotencyKey: idemKey,
      })
      providerMessageId = sent.providerReference
      deliveryStatus = 'sent'
    } catch (err) {
      deliveryStatus = 'failed'
      bounceReason = err instanceof Error ? err.message : 'Email provider dispatch failed'
      logEvent('error', 'email_channel_dispatch_failed', { workspaceId, toEmail, error: bounceReason })
    }
  } else {
    throw Object.assign(new Error('Resend email credentials (RESEND_API_KEY / RESEND_FROM_EMAIL) are not configured on the server.'), {
      status: 409,
      code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
    })
  }

  const now = new Date().toISOString()
  const threadId = input.thread_id || `thread-${workspaceId.slice(0, 8)}-${toEmail}`

  if (!configured(env)) {
    const msg: EmailMessageRecord = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      lead_id: input.lead_id ?? null,
      conversation_id: null,
      direction: 'outbound',
      provider: config.provider,
      provider_message_id: providerMessageId,
      rfc_message_id: `<${crypto.randomUUID()}@buildicy.mail>`,
      in_reply_to: input.in_reply_to ?? null,
      thread_id: threadId,
      from_email: fromEmail,
      to_email: toEmail,
      subject: input.subject,
      body_text: finalText,
      body_html: finalHtml,
      delivery_status: deliveryStatus,
      bounce_reason: bounceReason,
      idempotency_key: idemKey,
      metadata: { dna_personalised: Boolean(dna.ok && config.ai_personalisation_enabled) },
      created_at: now,
      updated_at: now,
    }
    memoryEmailMessages.unshift(msg)
    await ingestWorkflowEvent(env, {
      workspace_id: workspaceId,
      event_type: 'conversation.message_sent',
      entity_type: input.lead_id ? 'lead' : 'email',
      entity_id: input.lead_id ?? msg.id,
      idempotency_key: `email-sent-wf:${msg.id}`,
      source: 'email_channel',
      schema_version: '1.0',
      payload: { channel: 'email', email_message_id: msg.id, to_email: toEmail, delivery_status: deliveryStatus },
    }).catch(() => {})
    return { message: msg, deduplicated: false }
  }

  const inserted = await supabaseServiceRequest<EmailMessageRecord[]>(env, '/rest/v1/email_messages', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      workspace_id: workspaceId,
      lead_id: input.lead_id ?? null,
      direction: 'outbound',
      provider: config.provider,
      provider_message_id: providerMessageId,
      rfc_message_id: `<${crypto.randomUUID()}@buildicy.mail>`,
      in_reply_to: input.in_reply_to ?? null,
      thread_id: threadId,
      from_email: fromEmail,
      to_email: toEmail,
      subject: input.subject,
      body_text: finalText,
      body_html: finalHtml,
      delivery_status: deliveryStatus,
      bounce_reason: bounceReason,
      idempotency_key: idemKey,
      metadata: { dna_personalised: Boolean(dna.ok && config.ai_personalisation_enabled) },
    }),
  })
  const msg = inserted[0]
  await ingestWorkflowEvent(env, {
    workspace_id: workspaceId,
    event_type: 'conversation.message_sent',
    entity_type: input.lead_id ? 'lead' : 'email',
    entity_id: input.lead_id ?? msg.id,
    idempotency_key: `email-sent-wf:${msg.id}`,
    source: 'email_channel',
    schema_version: '1.0',
    payload: { channel: 'email', email_message_id: msg.id, to_email: toEmail, delivery_status: deliveryStatus },
  }).catch(() => {})
  return { message: msg, deduplicated: false }
}
