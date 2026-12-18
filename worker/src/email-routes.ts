import { Hono } from 'hono'
import { executeAgent } from '../../packages/ai-agents/src/index.ts'
import { type MemoryDnaProfileRecord, type MemoryDnaVersionRecord, resolveApprovedBusinessDnaSnapshot } from './dna-snapshot.ts'
import {
  addEmailSuppression,
  dispatchWorkspaceEmail,
  emailChannelConfigPutSchema,
  emailDeliveryEventSchema,
  emailSuppressionCreateSchema,
  emailTemplateCreateSchema,
  getEmailChannelConfig,
  inboundEmailWebhookSchema,
  memoryEmailMessages,
  memoryEmailSuppressions,
  memoryEmailTemplates,
  outboundEmailSendSchema,
  upsertEmailChannelConfig,
  verifyEmailWebhookSignature,
  type EmailChannelEnv,
  type EmailMessageRecord,
  type EmailSuppressionRecord,
  type EmailTemplateRecord,
} from './email-channel.ts'
import { getRequestId, logEvent } from './logger.ts'
import { persistWorkspaceNotification, type WorkspaceNotificationRecord } from './notification-service.ts'
import { configured, supabaseRequest, supabaseServiceRequest } from './supabase.ts'
import { ingestWorkflowEvent } from './workflow-engine.ts'

export type EmailRouteDeps<TEnv extends EmailChannelEnv> = {
  localEnv: (env?: TEnv) => TEnv
  requireActor: (
    c: any,
    permission?: string,
    moduleCode?: string
  ) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  errorResponse: (c: any, error: unknown) => Response
  memoryLeads: Array<Record<string, any>>
  memoryConversations: Array<Record<string, any>>
  memoryNotifications: WorkspaceNotificationRecord[]
  memoryDna: Record<string, MemoryDnaProfileRecord>
  memoryDnaVersions: Record<string, MemoryDnaVersionRecord[]>
  autoQualifyLead?: (env: TEnv, workspaceId: string, leadInput: any) => Promise<unknown>
}

export function createEmailRoutes<TEnv extends EmailChannelEnv>(deps: EmailRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  // 1. Workspace Email Channel Configuration (Core Feature — Not Premium-Gated)
  router.get('/email-channel/config', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      const config = await getEmailChannelConfig(env, actor.workspaceId)
      return c.json({ data: config })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.put('/email-channel/config', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = emailChannelConfigPutSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid email channel configuration.', fields: parsed.error.flatten().fieldErrors, requestId: getRequestId(c) } },
        422
      )
    }
    try {
      const actor = await deps.requireActor(c, 'workspace.manage', 'ai_funnel')
      const saved = await upsertEmailChannelConfig(env, actor.workspaceId, parsed.data)
      return c.json({ data: saved })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 2. Email Templates
  router.get('/email-channel/templates', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      if (!configured(env)) {
        return c.json({ data: memoryEmailTemplates.filter((t) => t.workspace_id === actor.workspaceId) })
      }
      const rows = await supabaseRequest<EmailTemplateRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/email_templates?select=*&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&order=created_at.desc`
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/email-channel/templates', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = emailTemplateCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid email template.', requestId: getRequestId(c) } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'workspace.manage', 'ai_funnel')
      const now = new Date().toISOString()
      if (!configured(env)) {
        const tpl: EmailTemplateRecord = {
          id: crypto.randomUUID(),
          workspace_id: actor.workspaceId,
          name: parsed.data.name,
          category: parsed.data.category,
          subject_template: parsed.data.subject_template,
          body_template: parsed.data.body_template,
          active: parsed.data.active,
          created_at: now,
          updated_at: now,
        }
        memoryEmailTemplates.unshift(tpl)
        return c.json({ data: tpl }, 201)
      }
      const rows = await supabaseServiceRequest<EmailTemplateRecord[]>(env, '/rest/v1/email_templates', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          workspace_id: actor.workspaceId,
          name: parsed.data.name,
          category: parsed.data.category,
          subject_template: parsed.data.subject_template,
          body_template: parsed.data.body_template,
          active: parsed.data.active,
        }),
      })
      return c.json({ data: rows[0] }, 201)
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.delete('/email-channel/templates/:id', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c, 'workspace.manage', 'ai_funnel')
      if (!configured(env)) {
        const idx = memoryEmailTemplates.findIndex((t) => t.id === id && t.workspace_id === actor.workspaceId)
        if (idx === -1) return c.json({ error: { code: 'NOT_FOUND', message: 'Template not found.' } }, 404)
        memoryEmailTemplates.splice(idx, 1)
        return c.json({ data: { deleted: true } })
      }
      await supabaseServiceRequest(
        env,
        `/rest/v1/email_templates?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}`,
        { method: 'DELETE' }
      )
      return c.json({ data: { deleted: true } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 3. Messages & Delivery Metrics
  router.get('/email-channel/messages', async (c) => {
    const env = deps.localEnv(c.env)
    const limit = Math.max(1, Math.min(100, Number(c.req.query('limit') ?? 50)))
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      if (!configured(env)) {
        return c.json({
          data: memoryEmailMessages.filter((m) => m.workspace_id === actor.workspaceId).slice(0, limit),
        })
      }
      const rows = await supabaseRequest<EmailMessageRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/email_messages?select=*&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&order=created_at.desc&limit=${limit}`
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/email-channel/metrics', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      const msgs = !configured(env)
        ? memoryEmailMessages.filter((m) => m.workspace_id === actor.workspaceId)
        : await supabaseRequest<EmailMessageRecord[]>(
            env,
            actor.accessToken,
            `/rest/v1/email_messages?select=direction,delivery_status&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=500`
          ).catch(() => [])
      const sups = !configured(env)
        ? memoryEmailSuppressions.filter((s) => s.workspace_id === actor.workspaceId)
        : await supabaseRequest<EmailSuppressionRecord[]>(
            env,
            actor.accessToken,
            `/rest/v1/email_suppressions?select=id&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&limit=500`
          ).catch(() => [])

      return c.json({
        data: {
          outbound_total: msgs.filter((m) => m.direction === 'outbound').length,
          inbound_total: msgs.filter((m) => m.direction === 'inbound').length,
          delivered: msgs.filter((m) => m.delivery_status === 'delivered' || m.delivery_status === 'sent').length,
          bounced: msgs.filter((m) => m.delivery_status === 'bounced' || m.delivery_status === 'complained').length,
          failed: msgs.filter((m) => m.delivery_status === 'failed').length,
          suppressed_contacts: sups.length,
        },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 4. Outbound Email Dispatch
  router.post('/email-channel/send', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = outboundEmailSendSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid outbound email request.', requestId: getRequestId(c) } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const result = await dispatchWorkspaceEmail({
        env,
        workspaceId: actor.workspaceId,
        input: parsed.data,
        memoryLeads: deps.memoryLeads,
        memoryDna: deps.memoryDna,
        memoryDnaVersions: deps.memoryDnaVersions,
      })
      return c.json({ data: result.message, deduplicated: result.deduplicated }, result.deduplicated ? 200 : 201)
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 5. Suppressions & Public Unsubscribe
  router.get('/email-channel/suppressions', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c, 'workspace.read', 'ai_funnel')
      if (!configured(env)) {
        return c.json({ data: memoryEmailSuppressions.filter((s) => s.workspace_id === actor.workspaceId) })
      }
      const rows = await supabaseRequest<EmailSuppressionRecord[]>(
        env,
        actor.accessToken,
        `/rest/v1/email_suppressions?select=*&workspace_id=eq.${encodeURIComponent(actor.workspaceId)}&order=created_at.desc`
      )
      return c.json({ data: rows })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/email-channel/suppressions', async (c) => {
    const env = deps.localEnv(c.env)
    const parsed = emailSuppressionCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid suppression request.', requestId: getRequestId(c) } }, 422)
    }
    try {
      const actor = await deps.requireActor(c, 'leads.manage', 'ai_funnel')
      const item = await addEmailSuppression(env, actor.workspaceId, parsed.data.email, parsed.data.reason, parsed.data.source)
      return c.json({ data: item }, 201)
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/public/email/unsubscribe', async (c) => {
    const env = deps.localEnv(c.env)
    const workspaceId = c.req.query('workspace_id')
    const email = c.req.query('email')
    if (!workspaceId || !email) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'workspace_id and email are required.' } }, 422)
    }
    try {
      const item = await addEmailSuppression(env, workspaceId, email, 'unsubscribe', 'unsubscribe_link')
      return c.json({ data: { unsubscribed: true, email: item.email_normalized } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 6. Inbound Email Receiving & AI Threading Webhook
  router.post('/webhooks/email/inbound', async (c) => {
    const env = deps.localEnv(c.env)
    const rawBody = await c.req.text()
    if (
      configured(env) &&
      !verifyEmailWebhookSignature(
        rawBody,
        env.EMAIL_WEBHOOK_SECRET,
        c.req.header('X-Webhook-Secret'),
        c.req.header('X-Email-Signature')
      )
    ) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid email webhook signature.' } }, 401)
    }

    let jsonBody: unknown = null
    try {
      jsonBody = rawBody ? JSON.parse(rawBody) : null
    } catch {
      jsonBody = null
    }
    const parsed = inboundEmailWebhookSchema.safeParse(jsonBody)
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid inbound email payload.' } }, 422)
    }

    const payload = parsed.data
    const fromEmail = payload.from_email.toLowerCase()
    const toEmail = payload.to_email.toLowerCase()
    const now = new Date().toISOString()

    try {
      let workspaceId = payload.workspace_id
      if (!workspaceId && configured(env)) {
        const cfgRows = await supabaseServiceRequest<Array<{ workspace_id: string }>>(
          env,
          `/rest/v1/email_channel_configs?select=workspace_id&or=(inbound_address.eq.${encodeURIComponent(toEmail)},sender_email.eq.${encodeURIComponent(toEmail)})&limit=1`
        ).catch(() => [])
        workspaceId = cfgRows[0]?.workspace_id
      }
      if (!workspaceId && !configured(env)) {
        workspaceId = '00000000-0000-4000-8000-000000000001'
      }
      if (!workspaceId) {
        return c.json({ error: { code: 'WORKSPACE_NOT_FOUND', message: 'No workspace matched inbound email address.' } }, 404)
      }

      const idemKey = `inbound-email:${payload.message_id || `${fromEmail}:${payload.subject}:${payload.text.slice(0, 40)}`}`
      const threadId = payload.thread_id || payload.in_reply_to || `thread-${workspaceId.slice(0, 8)}-${fromEmail}`

      // Deduplicate repeated webhook deliveries
      if (!configured(env)) {
        const dup = memoryEmailMessages.find((m) => m.workspace_id === workspaceId && m.idempotency_key === idemKey)
        if (dup) return c.json({ data: { deduplicated: true, message: dup } })
      } else {
        const dup = await supabaseServiceRequest<EmailMessageRecord[]>(
          env,
          `/rest/v1/email_messages?select=*&workspace_id=eq.${encodeURIComponent(workspaceId)}&idempotency_key=eq.${encodeURIComponent(idemKey)}&limit=1`
        ).catch(() => [])
        if (dup[0]) return c.json({ data: { deduplicated: true, message: dup[0] } })
      }

      // Match existing lead by email_normalized or create a new lead
      let leadId: string | null = null
      let leadName = payload.from_name || fromEmail.split('@')[0]
      let conversationStatus = 'open'

      if (!configured(env)) {
        let lead = deps.memoryLeads.find(
          (l) => l.workspace_id === workspaceId && String(l.email || '').toLowerCase() === fromEmail
        )
        if (!lead) {
          leadId = `lead-em-${crypto.randomUUID().slice(0, 8)}`
          lead = {
            id: leadId,
            workspace_id: workspaceId,
            name: leadName,
            email: fromEmail,
            company: '',
            service: payload.subject,
            status: 'new',
            source: 'email_inbound',
            created_at: now,
            consent: true,
            stage: 'NEW',
            recovery_score: 50,
            recovery_priority: 'Warm Recovery',
            leakage_status: 'None',
            crm_sync_status: 'synced',
          }
          deps.memoryLeads.unshift(lead)
          if (deps.autoQualifyLead) {
            await deps.autoQualifyLead(env, workspaceId, {
              leadId,
              name: leadName,
              email: fromEmail,
              serviceInquiry: `${payload.subject}: ${payload.text.slice(0, 400)}`,
            }).catch(() => {})
          }
        } else {
          leadId = lead.id
          leadName = lead.name
        }
      } else {
        const existingLeads = await supabaseServiceRequest<Array<{ id: string; name: string }>>(
          env,
          `/rest/v1/leads?select=id,name&workspace_id=eq.${encodeURIComponent(workspaceId)}&email_normalized=eq.${encodeURIComponent(fromEmail)}&limit=1`
        ).catch(() => [])
        if (existingLeads[0]) {
          leadId = existingLeads[0].id
          leadName = existingLeads[0].name
        } else {
          const createdLead = await supabaseServiceRequest<Array<{ id: string; name: string }>>(env, '/rest/v1/leads', {
            method: 'POST',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              workspace_id: workspaceId,
              name: leadName,
              email_normalized: fromEmail,
              source: 'email_inbound',
              status: 'new',
              communication_preferences: { email_consent: true, service: payload.subject },
            }),
          })
          leadId = createdLead[0]?.id ?? null
          if (leadId && deps.autoQualifyLead) {
            await deps.autoQualifyLead(env, workspaceId, {
              leadId,
              name: leadName,
              email: fromEmail,
              serviceInquiry: `${payload.subject}: ${payload.text.slice(0, 400)}`,
            }).catch(() => {})
          }
        }
      }

      // Persist inbound email_messages record
      let inboundMsg: EmailMessageRecord
      if (!configured(env)) {
        inboundMsg = {
          id: crypto.randomUUID(),
          workspace_id: workspaceId,
          lead_id: leadId,
          conversation_id: null,
          direction: 'inbound',
          provider: payload.provider,
          provider_message_id: payload.message_id ?? null,
          rfc_message_id: payload.message_id ?? null,
          in_reply_to: payload.in_reply_to ?? null,
          thread_id: threadId,
          from_email: fromEmail,
          to_email: toEmail,
          subject: payload.subject,
          body_text: payload.text,
          body_html: payload.html ?? '',
          delivery_status: 'received',
          bounce_reason: null,
          idempotency_key: idemKey,
          metadata: {},
          created_at: now,
          updated_at: now,
        }
        memoryEmailMessages.unshift(inboundMsg)
      } else {
        const rows = await supabaseServiceRequest<EmailMessageRecord[]>(env, '/rest/v1/email_messages', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            workspace_id: workspaceId,
            lead_id: leadId,
            direction: 'inbound',
            provider: payload.provider,
            provider_message_id: payload.message_id ?? null,
            rfc_message_id: payload.message_id ?? null,
            in_reply_to: payload.in_reply_to ?? null,
            thread_id: threadId,
            from_email: fromEmail,
            to_email: toEmail,
            subject: payload.subject,
            body_text: payload.text,
            body_html: payload.html ?? '',
            delivery_status: 'received',
            idempotency_key: idemKey,
          }),
        })
        inboundMsg = rows[0]
      }

      await persistWorkspaceNotification(
        env,
        {
          workspaceId,
          category: 'enquiry_received',
          title: `Inbound Email: ${leadName}`,
          body: `${payload.subject} (${fromEmail})`,
          entityType: 'lead',
          entityId: leadId ?? inboundMsg.id,
          idempotencyKey: `email-in-notif:${inboundMsg.id}`,
        },
        deps.memoryNotifications
      ).catch(() => {})

      await ingestWorkflowEvent(env, {
        workspace_id: workspaceId,
        event_type: 'conversation.message_received',
        entity_type: 'lead',
        entity_id: leadId ?? inboundMsg.id,
        idempotency_key: `email-in-wf:${inboundMsg.id}`,
        source: 'email_inbound',
        schema_version: '1.0',
        payload: { channel: 'email', from_email: fromEmail, subject: payload.subject, thread_id: threadId },
      }).catch(() => {})

      // AI Agent understanding & optional auto-reply (respecting Business DNA & human handover)
      const cfg = await getEmailChannelConfig(env, workspaceId)
      let aiReplyResult: { replied: boolean; draft_reply?: string } = { replied: false }
      if (cfg.auto_reply_enabled && conversationStatus !== 'waiting_human') {
        const dna = await resolveApprovedBusinessDnaSnapshot({
          env,
          workspaceId,
          memoryBusinessDna: deps.memoryDna,
          memoryBusinessDnaVersions: deps.memoryDnaVersions,
        }).catch(() => ({ ok: false as const, dna: undefined, version: null }))

        if (dna.ok && dna.dna) {
          const agentRun = await executeAgent(
            'conversation-assistant',
            {
              workspaceId,
              model: 'gpt-4o-mini',
              businessDna: dna.dna,
              dnaApproved: true,
              dnaVersion: dna.version ?? 1,
              dnaWorkspaceId: workspaceId,
            },
            {
              leadName,
              latestMessage: `${payload.subject}: ${payload.text}`,
              channel: 'email',
              direction: 'inbound',
            }
          ).catch((err) => {
            logEvent('warn', 'email_ai_assistant_failed', { workspaceId, error: err })
            return null
          })
          const replyText = (agentRun?.output as { reply?: string } | undefined)?.reply
          if (replyText) {
            aiReplyResult = { replied: true, draft_reply: replyText }
          }
        }
      }

      return c.json({ data: { deduplicated: false, message: inboundMsg, lead_id: leadId, ai_reply: aiReplyResult } }, 201)
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // 7. Provider Delivery / Bounce / Complaint Tracking Webhook
  router.post('/webhooks/email/events', async (c) => {
    const env = deps.localEnv(c.env)
    const rawBody = await c.req.text()
    if (
      configured(env) &&
      !verifyEmailWebhookSignature(
        rawBody,
        env.EMAIL_WEBHOOK_SECRET,
        c.req.header('X-Webhook-Secret'),
        c.req.header('X-Email-Signature')
      )
    ) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid email webhook signature.' } }, 401)
    }
    let body: unknown = null
    try {
      body = rawBody ? JSON.parse(rawBody) : null
    } catch {
      body = null
    }
    const parsed = emailDeliveryEventSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid email delivery event payload.' } }, 422)
    }

    const evt = parsed.data
    const statusMap: Record<string, EmailMessageRecord['delivery_status']> = {
      'email.sent': 'sent',
      'email.delivered': 'delivered',
      'email.bounced': 'bounced',
      'email.complained': 'complained',
    }
    const nextStatus = statusMap[evt.type]
    const now = new Date().toISOString()

    try {
      if (!configured(env)) {
        const msg = memoryEmailMessages.find((m) => m.provider_message_id === evt.data.email_id)
        if (msg && nextStatus) {
          msg.delivery_status = nextStatus
          msg.bounce_reason = evt.data.reason ?? msg.bounce_reason
          msg.updated_at = now
          if (nextStatus === 'bounced' || nextStatus === 'complained') {
            await addEmailSuppression(
              env,
              msg.workspace_id,
              msg.to_email,
              nextStatus === 'bounced' ? 'hard_bounce' : 'complaint',
              'provider_webhook'
            )
          }
        }
        return c.json({ data: { processed: true, status: nextStatus ?? evt.type } })
      }

      const matched = await supabaseServiceRequest<EmailMessageRecord[]>(
        env,
        `/rest/v1/email_messages?select=*&provider_message_id=eq.${encodeURIComponent(evt.data.email_id)}&limit=1`
      ).catch(() => [])
      if (matched[0] && nextStatus) {
        await supabaseServiceRequest(env, `/rest/v1/email_messages?id=eq.${encodeURIComponent(matched[0].id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            delivery_status: nextStatus,
            bounce_reason: evt.data.reason ?? matched[0].bounce_reason,
            updated_at: now,
          }),
        })
        if (nextStatus === 'bounced' || nextStatus === 'complained') {
          await addEmailSuppression(
            env,
            matched[0].workspace_id,
            matched[0].to_email,
            nextStatus === 'bounced' ? 'hard_bounce' : 'complaint',
            'provider_webhook'
          )
          await persistWorkspaceNotification(
            env,
            {
              workspaceId: matched[0].workspace_id,
              category: 'integration_failed',
              title: `Email ${nextStatus === 'bounced' ? 'Bounced' : 'Complaint'}`,
              body: `Delivery to ${matched[0].to_email} ${nextStatus}${evt.data.reason ? `: ${evt.data.reason}` : '.'}`,
              entityType: 'email',
              entityId: matched[0].id,
              idempotencyKey: `email-event:${matched[0].id}:${nextStatus}`,
            },
            deps.memoryNotifications
          ).catch(() => {})
        }
      }
      return c.json({ data: { processed: true, status: nextStatus ?? evt.type } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  return router
}
