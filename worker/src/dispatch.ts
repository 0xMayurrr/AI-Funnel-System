import { ResendEmailProvider } from './email-provider.ts'
import { sendMetaWhatsAppMessage, type IntegrationsEnv } from './integrations.ts'
import { computeRetryBackoffMinutes, evaluateAutomationPolicy } from '../../packages/automations/src/index.ts'
import { logEvent } from './logger.ts'
import type { SupabaseEnv } from './supabase.ts'
import { processWorkflowBatch } from './workflow-engine.ts'

export type DispatchEnv = SupabaseEnv & IntegrationsEnv & {
  SUPABASE_SERVICE_ROLE_KEY?: string
  RESEND_API_KEY?: string
  RESEND_FROM_EMAIL?: string
  MAX_ACTION_ATTEMPTS?: string
  DISPATCH_WORKER_ID?: string
  DISPATCH_LEASE_SECONDS?: string
}

type Action = {
  id: string
  workspace_id: string
  execution_id: string | null
  action_type?: string
  entity_type?: string | null
  entity_id?: string | null
  attempts: number
  max_attempts?: number
  idempotency_key: string
  payload: Record<string, unknown>
}

type DbLead = {
  id: string
  name: string
  email_normalized: string | null
  phone?: string | null
  whatsapp_number?: string | null
  company: string
  opt_out?: boolean
  communication_preferences: Record<string, unknown>
}

type Step = {
  id: string
  position: number
  action_type: string
  delay_config: { minutes?: number }
  config: { subject?: string; body?: string }
}

const root = (env: DispatchEnv) => env.SUPABASE_URL!.replace(/\/$/, '')

async function db<T>(env: DispatchEnv, path: string, init?: RequestInit): Promise<T> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY!
  const response = await fetch(`${root(env)}${path}`, {
    ...init,
    signal: AbortSignal.timeout(10000),
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  const raw = await response.text()
  let payload: unknown = null
  try {
    payload = raw ? JSON.parse(raw) : null
  } catch {
    payload = { message: raw.slice(0, 200) }
  }
  if (!response.ok) {
    throw Object.assign(
      new Error((payload as { message?: string })?.message ?? 'Scheduler database operation failed.'),
      { status: response.status }
    )
  }
  return payload as T
}

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

const format = (value: string, lead: DbLead) =>
  value.replaceAll('{{name}}', lead.name).replaceAll('{{company}}', lead.company ?? '').replaceAll('{{email}}', lead.email_normalized ?? '')

export async function dispatchDueActions(env: DispatchEnv) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return { claimed: 0, completed: 0, failed: 0, skipped: 'scheduler credentials not configured' }
  }

  const defaultMaxAttempts = Math.max(1, Math.min(20, Number(env.MAX_ACTION_ATTEMPTS ?? 5)))
  const workerId = env.DISPATCH_WORKER_ID ?? `worker-${crypto.randomUUID().slice(0, 8)}`
  const leaseSeconds = Math.max(30, Math.min(3600, Number(env.DISPATCH_LEASE_SECONDS ?? 300)))

  const actions = await db<Action[]>(env, '/rest/v1/rpc/claim_due_actions', {
    method: 'POST',
    body: JSON.stringify({ batch_size: 25, worker_id: workerId, lease_seconds: leaseSeconds }),
  })

  let completed = 0
  let failed = 0

  for (const action of actions) {
    const actionMaxAttempts = Math.max(1, Math.min(20, Number(action.max_attempts ?? defaultMaxAttempts)))
    const actionType = action.action_type ?? 'followup_step'

    try {
      if (actionType === 'followup_step') {
        await executeFollowupStep(env, action)
      } else if (actionType === 'appointment_reminder') {
        await executeAppointmentReminder(env, action)
      } else if (actionType === 'in_app_notification') {
        await executeInAppNotification(env, action)
      } else if (actionType === 'email_dispatch' || actionType === 'whatsapp_dispatch') {
        await executeDirectMessage(env, action, actionType === 'email_dispatch' ? 'email' : 'whatsapp')
      } else {
        throw Object.assign(new Error(`Unsupported scheduled action type: ${actionType}`), { permanent: true })
      }
      completed += 1
    } catch (error) {
      const failure = error as { name?: string; message?: string; transient?: boolean; permanent?: boolean; status?: number }
      const isTimeout = failure.name === 'AbortError' || failure.name === 'TimeoutError'
      const transient = failure.permanent
        ? false
        : failure.transient ?? (isTimeout || failure.status === 429 || (failure.status ?? 0) >= 500)
      const { willRetry, delayMinutes } = computeRetryBackoffMinutes(action.attempts, actionMaxAttempts)
      const retry = transient && willRetry
      const nowIso = new Date().toISOString()
      const nextRetryAt = retry ? new Date(Date.now() + delayMinutes * 60000).toISOString() : null
      const errorMsg = String(failure.message ?? 'delivery_failed').slice(0, 300)

      logEvent(retry ? 'warn' : 'error', 'scheduled_action_execution_failed', {
        actionId: action.id,
        workspaceId: action.workspace_id,
        actionType,
        attempts: action.attempts,
        maxAttempts: actionMaxAttempts,
        retry,
        nextRetryAt,
        error: errorMsg,
      })

      await db(env, `/rest/v1/scheduled_actions?id=eq.${action.id}&workspace_id=eq.${action.workspace_id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          state: retry ? 'retry' : 'failed',
          run_at: nextRetryAt ?? undefined,
          next_retry_at: nextRetryAt,
          last_executed_at: nowIso,
          last_error: errorMsg,
          locked_until: null,
          updated_at: nowIso,
          payload: { ...action.payload, last_error: errorMsg },
        }),
      })

      if (action.execution_id) {
        await db(env, `/rest/v1/workflow_executions?id=eq.${action.execution_id}&workspace_id=eq.${action.workspace_id}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            state: retry ? 'retry' : 'failed',
            error_code: String(failure.status ?? 'delivery_failed'),
            updated_at: nowIso,
          }),
        })
      }

      if (!retry) {
        await db(env, '/rest/v1/workspace_notifications', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify({
            workspace_id: action.workspace_id,
            notification_type: 'workflow_failed',
            category: 'workflow_failed',
            recipient_scope: 'all',
            title: 'Scheduled Action Failed',
            body: `Scheduled ${actionType.replace(/_/g, ' ')} failed permanently (${errorMsg.slice(0, 120)}).`,
            entity_type: action.entity_type ?? 'scheduled_action',
            entity_id: action.entity_id ?? action.id,
            read: false,
            idempotency_key: `wf-fail:${action.id}`,
          }),
        }).catch((notifErr) => {
          logEvent('warn', 'workflow_failure_notification_failed', {
            workspaceId: action.workspace_id,
            actionId: action.id,
            error: notifErr,
          })
        })
      }

      failed += 1
    }
  }

  const workflows = await processWorkflowBatch(env, { workerId, leaseSeconds }).catch((wfErr) => {
    logEvent('warn', 'workflow_batch_processing_failed', { workerId, error: wfErr })
    return { claimed: 0, completed: 0, failed: 0 }
  })

  return { claimed: actions.length, completed, failed, workerId, workflows }
}

async function executeFollowupStep(env: DispatchEnv, action: Action) {
  const leadId = String(action.payload.lead_id ?? '')
  const stepId = String(action.payload.step_id ?? '')
  const sequenceId = String(action.payload.sequence_id ?? '')
  if (!leadId || !stepId || !sequenceId) {
    throw Object.assign(new Error('Missing lead_id, step_id, or sequence_id in followup_step payload.'), { permanent: true })
  }

  const [leadRows, wsRows] = await Promise.all([
    db<DbLead[]>(env, `/rest/v1/leads?select=id,name,email_normalized,phone,whatsapp_number,company,opt_out,communication_preferences&id=eq.${leadId}&workspace_id=eq.${action.workspace_id}&limit=1`),
    db<Array<{ is_demo?: boolean }>>(env, `/rest/v1/workspaces?select=is_demo&id=eq.${action.workspace_id}&limit=1`).catch((err) => {
      logEvent('warn', 'dispatch_workspace_lookup_failed', { workspaceId: action.workspace_id, actionId: action.id, error: err })
      return []
    }),
  ])
  const lead = leadRows[0]
  if (!lead) throw Object.assign(new Error('Lead record was removed.'), { permanent: true })

  const isDemoWorkspace = Boolean(wsRows[0]?.is_demo) || env.DEMO_MODE === 'true'
  const preferences = lead.communication_preferences ?? {}
  const steps = await db<Step[]>(env, `/rest/v1/followup_steps?select=id,position,action_type,delay_config,config&id=eq.${stepId}&workspace_id=eq.${action.workspace_id}&limit=1`)
  const step = steps[0]
  if (!step) throw Object.assign(new Error('Follow-up step no longer exists.'), { permanent: true })

  const channel = step.action_type === 'email' ? 'email' : step.action_type === 'whatsapp' ? 'whatsapp' : 'internal'
  const hasConsent = channel === 'email' ? preferences.email_consent === true : channel === 'whatsapp' ? preferences.whatsapp_consent !== false : true
  const policy = evaluateAutomationPolicy({
    channel,
    hasConsent,
    optedOut: lead.opt_out === true || preferences.opted_out === true,
    isDemoWorkspace,
  })

  if (!policy.allowed) {
    await settle(env, action, 'cancelled', policy.reason ?? 'policy_blocked')
    return
  }

  const sequenceRows = await db<Array<{ id: string; status: string }>>(env, `/rest/v1/followup_sequences?select=id,status&id=eq.${sequenceId}&workspace_id=eq.${action.workspace_id}&limit=1`)
  if (sequenceRows[0]?.status !== 'active') {
    await settle(env, action, 'cancelled', 'sequence_inactive')
    return
  }

  let providerReference = 'internal'
  if (step.action_type === 'email') {
    if (!lead.email_normalized) throw Object.assign(new Error('Lead has no email address.'), { permanent: true })
    const subject = format(step.config.subject ?? '', lead)
    const body = format(step.config.body ?? '', lead)
    if (!subject.trim() || !body.trim()) throw Object.assign(new Error('Email subject or body is blank.'), { permanent: true })
    if (policy.deliveryMode === 'simulated') {
      providerReference = `demo-email-${action.id}`
    } else {
      if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
        throw Object.assign(new Error('Email delivery credentials are not configured.'), { permanent: true })
      }
      const provider = new ResendEmailProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL)
      const result = await provider.send({
        from: env.RESEND_FROM_EMAIL,
        to: lead.email_normalized,
        subject,
        text: body,
        html: `<p>${escapeHtml(body).replaceAll('\n', '<br/>')}</p>`,
        idempotencyKey: action.idempotency_key,
      })
      providerReference = result.providerReference
    }
  } else if (step.action_type === 'whatsapp') {
    const targetPhone = lead.whatsapp_number || lead.phone
    if (!targetPhone) throw Object.assign(new Error('Lead has no WhatsApp/phone number.'), { permanent: true })
    const body = format(step.config.body ?? '', lead)
    if (!body.trim()) throw Object.assign(new Error('WhatsApp message body is blank.'), { permanent: true })
    if (policy.deliveryMode === 'simulated') {
      providerReference = `demo-wa-${action.id}`
    } else {
      if (!env.META_WHATSAPP_TOKEN || !env.META_WHATSAPP_PHONE_ID) {
        throw Object.assign(new Error('WhatsApp delivery credentials are not configured.'), { permanent: true })
      }
      const waRes = await sendMetaWhatsAppMessage(env, targetPhone, body)
      providerReference = waRes.message_id ?? `wa-${action.id}`
    }
  } else if (step.action_type !== 'internal_notification') {
    throw Object.assign(new Error('Unsupported follow-up action.'), { permanent: true })
  }

  const nowIso = new Date().toISOString()
  await db(env, '/rest/v1/notifications', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({
      workspace_id: action.workspace_id,
      lead_id: lead.id,
      channel,
      status: 'sent',
      idempotency_key: action.idempotency_key,
      provider_reference: providerReference,
    }),
  })

  await markActionSucceeded(env, action, nowIso)

  const nextRows = await db<Step[]>(env, `/rest/v1/followup_steps?select=id,position,action_type,delay_config,config&workspace_id=eq.${action.workspace_id}&sequence_id=eq.${sequenceId}&position=gt.${step.position}&order=position.asc&limit=1`)
  const next = nextRows[0]
  if (next && action.execution_id) {
    const executionRows = await db<Array<{ id: string }>>(env, `/rest/v1/workflow_executions?id=eq.${action.execution_id}&workspace_id=eq.${action.workspace_id}&select=id`)
    const delay = Math.max(0, Number(next.delay_config?.minutes ?? 0))
    await db(env, '/rest/v1/scheduled_actions', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({
        workspace_id: action.workspace_id,
        execution_id: executionRows[0]?.id ?? null,
        action_type: 'followup_step',
        run_at: new Date(Date.now() + delay * 60000).toISOString(),
        state: 'pending',
        idempotency_key: `execution:${action.execution_id}:step:${next.id}`,
        payload: { step_id: next.id, lead_id: lead.id, sequence_id: sequenceId },
      }),
    })
    await db(env, `/rest/v1/workflow_executions?id=eq.${action.execution_id}&workspace_id=eq.${action.workspace_id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ state: 'pending', updated_at: nowIso }),
    })
  } else if (action.execution_id) {
    await db(env, `/rest/v1/workflow_executions?id=eq.${action.execution_id}&workspace_id=eq.${action.workspace_id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ state: 'succeeded', updated_at: nowIso }),
    })
  }
}

async function executeAppointmentReminder(env: DispatchEnv, action: Action) {
  const appointmentId = String(action.payload.appointment_id ?? action.entity_id ?? '')
  const leadId = String(action.payload.lead_id ?? '')
  const reminderKind = String(action.payload.reminder_kind ?? 'upcoming_reminder')
  const channel = String(action.payload.channel ?? 'in_app')
  const localTimeLabel = String(action.payload.local_time_label ?? action.payload.appointment_start_utc ?? '')

  if (!appointmentId || !leadId) {
    throw Object.assign(new Error('Appointment reminder payload missing appointment_id or lead_id.'), { permanent: true })
  }

  const [aptRows, leadRows, wsRows] = await Promise.all([
    db<Array<{ id: string; status: string }>>(env, `/rest/v1/appointments?select=id,status&id=eq.${encodeURIComponent(appointmentId)}&workspace_id=eq.${action.workspace_id}&limit=1`),
    db<DbLead[]>(env, `/rest/v1/leads?select=id,name,email_normalized,phone,whatsapp_number,company,opt_out,communication_preferences&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${action.workspace_id}&limit=1`),
    db<Array<{ is_demo?: boolean }>>(env, `/rest/v1/workspaces?select=is_demo&id=eq.${action.workspace_id}&limit=1`).catch(() => []),
  ])

  const apt = aptRows[0]
  if (!apt || ['cancelled', 'completed', 'no_show'].includes(apt.status.toLowerCase())) {
    await settle(env, action, 'cancelled', `appointment_${apt?.status?.toLowerCase() ?? 'missing'}`)
    return
  }

  const lead = leadRows[0]
  if (!lead) throw Object.assign(new Error('Lead record was removed.'), { permanent: true })

  const isDemoWorkspace = Boolean(wsRows[0]?.is_demo) || env.DEMO_MODE === 'true'
  const preferences = lead.communication_preferences ?? {}
  if (lead.opt_out === true || preferences.opted_out === true) {
    await settle(env, action, 'cancelled', 'lead_opted_out')
    return
  }

  const titleMap: Record<string, string> = {
    confirmation: `Appointment Confirmed: ${lead.name}`,
    upcoming_reminder: `Upcoming Appointment Reminder: ${lead.name}`,
    final_reminder: `Final Appointment Reminder: ${lead.name}`,
  }
  const title = titleMap[reminderKind] ?? `Appointment Reminder: ${lead.name}`
  const body = `Scheduled for ${localTimeLabel}.`

  let providerReference = 'in_app'
  if (channel === 'email') {
    if (!lead.email_normalized) throw Object.assign(new Error('Lead has no email address for reminder.'), { permanent: true })
    if (isDemoWorkspace) {
      providerReference = `demo-rem-email-${action.id}`
    } else {
      if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
        throw Object.assign(new Error('Email delivery credentials are not configured.'), { permanent: true })
      }
      const provider = new ResendEmailProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL)
      const res = await provider.send({
        from: env.RESEND_FROM_EMAIL,
        to: lead.email_normalized,
        subject: title,
        text: body,
        html: `<p>${escapeHtml(body)}</p>`,
        idempotencyKey: action.idempotency_key,
      })
      providerReference = res.providerReference
    }
  } else if (channel === 'whatsapp') {
    const targetPhone = lead.whatsapp_number || lead.phone
    if (!targetPhone) throw Object.assign(new Error('Lead has no WhatsApp/phone number for reminder.'), { permanent: true })
    if (isDemoWorkspace) {
      providerReference = `demo-rem-wa-${action.id}`
    } else {
      if (!env.META_WHATSAPP_TOKEN || !env.META_WHATSAPP_PHONE_ID) {
        throw Object.assign(new Error('WhatsApp delivery credentials are not configured.'), { permanent: true })
      }
      const waRes = await sendMetaWhatsAppMessage(env, targetPhone, `${title} — ${body}`)
      providerReference = waRes.message_id ?? `wa-rem-${action.id}`
    }
  }

  const nowIso = new Date().toISOString()
  await db(env, '/rest/v1/workspace_notifications', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({
      workspace_id: action.workspace_id,
      notification_type: 'appointment_reminder',
      category: 'appointment_reminder',
      recipient_scope: 'workspace',
      title,
      body,
      entity_type: 'appointment',
      entity_id: appointmentId,
      read: false,
      metadata: { reminder_kind: reminderKind, channel, provider_reference: providerReference },
      idempotency_key: `notif:${action.idempotency_key}`,
    }),
  })

  if (channel === 'email' || channel === 'whatsapp') {
    await db(env, '/rest/v1/notifications', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({
        workspace_id: action.workspace_id,
        lead_id: lead.id,
        channel,
        status: 'sent',
        idempotency_key: action.idempotency_key,
        provider_reference: providerReference,
      }),
    })
  }

  await markActionSucceeded(env, action, nowIso)
}

async function executeInAppNotification(env: DispatchEnv, action: Action) {
  const title = String(action.payload.title ?? '')
  const body = String(action.payload.body ?? '')
  const category = String(action.payload.category ?? 'system')
  if (!title.trim() || !body.trim()) {
    throw Object.assign(new Error('Notification payload requires title and body.'), { permanent: true })
  }

  await db(env, '/rest/v1/workspace_notifications', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({
      workspace_id: action.workspace_id,
      notification_type: category,
      category,
      recipient_scope: String(action.payload.recipient_scope ?? 'workspace'),
      title,
      body,
      entity_type: action.entity_type ?? null,
      entity_id: action.entity_id ?? null,
      read: false,
      idempotency_key: `notif:${action.idempotency_key}`,
    }),
  })

  await markActionSucceeded(env, action, new Date().toISOString())
}

async function executeDirectMessage(env: DispatchEnv, action: Action, channel: 'email' | 'whatsapp') {
  const leadId = String(action.payload.lead_id ?? '')
  const body = String(action.payload.body ?? '')
  const subject = String(action.payload.subject ?? 'Buildicy Update')
  if (!leadId || !body.trim()) {
    throw Object.assign(new Error('Direct dispatch payload requires lead_id and body.'), { permanent: true })
  }

  const leadRows = await db<DbLead[]>(env, `/rest/v1/leads?select=id,name,email_normalized,phone,whatsapp_number,company,opt_out,communication_preferences&id=eq.${encodeURIComponent(leadId)}&workspace_id=eq.${action.workspace_id}&limit=1`)
  const lead = leadRows[0]
  if (!lead) throw Object.assign(new Error('Lead record was removed.'), { permanent: true })
  if (lead.opt_out === true || lead.communication_preferences?.opted_out === true) {
    await settle(env, action, 'cancelled', 'lead_opted_out')
    return
  }

  let providerReference = ''
  if (channel === 'email') {
    if (!lead.email_normalized) throw Object.assign(new Error('Lead has no email address.'), { permanent: true })
    if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
      throw Object.assign(new Error('Email delivery credentials are not configured.'), { permanent: true })
    }
    const provider = new ResendEmailProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL)
    const res = await provider.send({
      from: env.RESEND_FROM_EMAIL,
      to: lead.email_normalized,
      subject,
      text: body,
      html: `<p>${escapeHtml(body).replaceAll('\n', '<br/>')}</p>`,
      idempotencyKey: action.idempotency_key,
    })
    providerReference = res.providerReference
  } else {
    const phone = lead.whatsapp_number || lead.phone
    if (!phone) throw Object.assign(new Error('Lead has no WhatsApp/phone number.'), { permanent: true })
    if (!env.META_WHATSAPP_TOKEN || !env.META_WHATSAPP_PHONE_ID) {
      throw Object.assign(new Error('WhatsApp delivery credentials are not configured.'), { permanent: true })
    }
    const waRes = await sendMetaWhatsAppMessage(env, phone, body)
    providerReference = waRes.message_id ?? `wa-${action.id}`
  }

  await db(env, '/rest/v1/notifications', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({
      workspace_id: action.workspace_id,
      lead_id: lead.id,
      channel,
      status: 'sent',
      idempotency_key: action.idempotency_key,
      provider_reference: providerReference,
    }),
  })

  await markActionSucceeded(env, action, new Date().toISOString())
}

async function markActionSucceeded(env: DispatchEnv, action: Action, nowIso: string) {
  await db(env, `/rest/v1/scheduled_actions?id=eq.${action.id}&workspace_id=eq.${action.workspace_id}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      state: 'succeeded',
      last_executed_at: nowIso,
      last_error: null,
      locked_until: null,
      updated_at: nowIso,
    }),
  })
}

async function settle(env: DispatchEnv, action: Action, state: 'cancelled', reason: string) {
  const nowIso = new Date().toISOString()
  await db(env, `/rest/v1/scheduled_actions?id=eq.${action.id}&workspace_id=eq.${action.workspace_id}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      state,
      last_error: reason,
      locked_until: null,
      updated_at: nowIso,
      payload: { ...action.payload, cancel_reason: reason },
    }),
  })
  if (action.execution_id) {
    await db(env, `/rest/v1/workflow_executions?id=eq.${action.execution_id}&workspace_id=eq.${action.workspace_id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ state, updated_at: nowIso }),
    })
  }
}
