import { Hono } from 'hono'
import { z } from 'zod'
import { getRequestId, logEvent } from './logger.ts'
import { configured, query, supabaseRequest, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'

export const NOTIFICATION_CATEGORIES = [
  'enquiry_received',
  'qualification_completed',
  'appointment_booked',
  'appointment_confirmed',
  'appointment_rescheduled',
  'appointment_cancelled',
  'appointment_reminder',
  'appointment_attended',
  'appointment_no_show',
  'change_request_submitted',
  'change_request_updated',
  'business_dna_approved',
  'business_dna_rejected',
  'integration_failed',
  'platform_error',
  'workflow_failed',
  'package_updated',
  'campaign_dispatched',
  'system',
] as const

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]
export type NotificationScope = 'workspace' | 'admin' | 'all'

export type WorkspaceNotificationRecord = {
  id: string
  workspace_id: string
  type: string
  notification_type?: string
  category: string
  recipient_scope: NotificationScope
  title: string
  body: string
  entity_type?: string | null
  entity_id?: string | null
  read: boolean
  read_at?: string | null
  metadata?: Record<string, unknown>
  idempotency_key?: string | null
  created_at: string
}

export type NotificationWriteInput = {
  workspaceId: string
  category: string
  title: string
  body: string
  recipientScope?: NotificationScope
  entityType?: string | null
  entityId?: string | null
  metadata?: Record<string, unknown>
  idempotencyKey?: string | null
  requestId?: string
  throwOnError?: boolean
}

function mapNotificationRow(row: Record<string, unknown>): WorkspaceNotificationRecord {
  const category = String(row.category ?? row.notification_type ?? row.type ?? 'system')
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    type: String(row.type ?? row.notification_type ?? category),
    notification_type: typeof row.notification_type === 'string' ? row.notification_type : category,
    category,
    recipient_scope: (row.recipient_scope as NotificationScope) ?? 'workspace',
    title: String(row.title ?? ''),
    body: String(row.body ?? ''),
    entity_type: typeof row.entity_type === 'string' ? row.entity_type : null,
    entity_id: typeof row.entity_id === 'string' ? row.entity_id : null,
    read: Boolean(row.read),
    read_at: typeof row.read_at === 'string' ? row.read_at : null,
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>,
    idempotency_key: typeof row.idempotency_key === 'string' ? row.idempotency_key : null,
    created_at: String(row.created_at ?? new Date().toISOString()),
  }
}

export async function persistWorkspaceNotification(
  env: PrivilegedEnv,
  input: NotificationWriteInput,
  memoryNotifications: WorkspaceNotificationRecord[]
): Promise<WorkspaceNotificationRecord | null> {
  const scope: NotificationScope = input.recipientScope ?? 'workspace'
  const now = new Date().toISOString()

  if (!configured(env)) {
    if (input.idempotencyKey) {
      const existing = memoryNotifications.find(
        (n) => n.workspace_id === input.workspaceId && n.idempotency_key === input.idempotencyKey
      )
      if (existing) return existing
    }
    const created: WorkspaceNotificationRecord = {
      id: `notif-${crypto.randomUUID().slice(0, 8)}`,
      workspace_id: input.workspaceId,
      type: input.category,
      notification_type: input.category,
      category: input.category,
      recipient_scope: scope,
      title: input.title,
      body: input.body,
      entity_type: input.entityType ?? null,
      entity_id: input.entityId ?? null,
      read: false,
      read_at: null,
      metadata: input.metadata ?? {},
      idempotency_key: input.idempotencyKey ?? null,
      created_at: now,
    }
    memoryNotifications.unshift(created)
    return created
  }

  try {
    if (input.idempotencyKey) {
      const existingRows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        `/rest/v1/workspace_notifications?select=*&workspace_id=eq.${encodeURIComponent(input.workspaceId)}&idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&limit=1`
      )
      if (existingRows[0]) return mapNotificationRow(existingRows[0])
    }

    const rows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
      env,
      '/rest/v1/workspace_notifications',
      {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          workspace_id: input.workspaceId,
          notification_type: input.category,
          category: input.category,
          recipient_scope: scope,
          title: input.title,
          body: input.body,
          entity_type: input.entityType ?? null,
          entity_id: input.entityId ?? null,
          read: false,
          metadata: input.metadata ?? {},
          ...(input.idempotencyKey ? { idempotency_key: input.idempotencyKey } : {}),
        }),
      }
    )
    return rows[0] ? mapNotificationRow(rows[0]) : null
  } catch (err) {
    if ((err as { code?: string })?.code === '23505' && input.idempotencyKey) {
      const existingRows = await supabaseServiceRequest<Array<Record<string, unknown>>>(
        env,
        `/rest/v1/workspace_notifications?select=*&workspace_id=eq.${encodeURIComponent(input.workspaceId)}&idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&limit=1`
      ).catch(() => [])
      if (existingRows[0]) return mapNotificationRow(existingRows[0])
    }
    logEvent('error', 'notification_persist_failed', {
      requestId: input.requestId,
      workspaceId: input.workspaceId,
      category: input.category,
      entityType: input.entityType,
      entityId: input.entityId,
      error: err,
    })
    if (input.throwOnError) throw err
    return null
  }
}

export type NotificationRouteDeps<TEnv extends PrivilegedEnv> = {
  localEnv: (env?: TEnv) => TEnv
  requireActor: (
    c: any,
    permission?: string,
    moduleCode?: string
  ) => Promise<{ userId: string; workspaceId: string; role: string; accessToken: string; isPlatformAdmin: boolean }>
  requireAdmin: (c: any) => Promise<{ userId: string; accessToken: string }>
  errorResponse: (c: any, error: unknown) => Response
  memoryNotifications: WorkspaceNotificationRecord[]
}

const listQuerySchema = z.object({
  category: z.string().trim().min(1).max(80).optional(),
  read: z.enum(['true', 'false']).optional(),
  workspace_id: z.string().optional(),
  recipient_scope: z.enum(['workspace', 'admin', 'all']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
})

export function createNotificationRoutes<TEnv extends PrivilegedEnv>(deps: NotificationRouteDeps<TEnv>) {
  const router = new Hono<{ Bindings: TEnv }>()

  // --------------------------------------------------------------------------
  // Client Portal Notification APIs
  // --------------------------------------------------------------------------
  router.get('/notifications', async (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid notification filters.', requestId: getRequestId(c) } }, 422)
    }
    const env = deps.localEnv(c.env)
    const f = parsed.data
    try {
      const actor = await deps.requireActor(c)
      if (configured(env)) {
        const filters: Record<string, string | number | undefined> = {
          select: '*',
          workspace_id: `eq.${actor.workspaceId}`,
          recipient_scope: 'in.(workspace,all)',
          category: f.category ? `eq.${f.category}` : undefined,
          read: f.read ? `eq.${f.read}` : undefined,
          order: 'created_at.desc',
          limit: f.limit,
          offset: f.offset,
        }
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?${query(filters)}`
        )
        return c.json({
          data: rows.map(mapNotificationRow),
          meta: { count: rows.length, offset: f.offset, limit: f.limit, has_more: rows.length === f.limit },
        })
      }

      const filtered = deps.memoryNotifications.filter((n) => {
        if (n.workspace_id !== actor.workspaceId) return false
        if (n.recipient_scope === 'admin') return false
        if (f.category && n.category !== f.category && n.type !== f.category) return false
        if (f.read === 'true' && !n.read) return false
        if (f.read === 'false' && n.read) return false
        return true
      })
      const page = filtered.slice(f.offset, f.offset + f.limit)
      return c.json({
        data: page,
        meta: { total: filtered.length, count: page.length, offset: f.offset, limit: f.limit, has_more: f.offset + page.length < filtered.length },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/notifications/unread-count', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c)
      if (configured(env)) {
        const rows = await supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?select=id&workspace_id=eq.${actor.workspaceId}&recipient_scope=in.(workspace,all)&read=eq.false`
        )
        return c.json({ data: { unread_count: rows.length } })
      }
      const unread_count = deps.memoryNotifications.filter(
        (n) => n.workspace_id === actor.workspaceId && n.recipient_scope !== 'admin' && !n.read
      ).length
      return c.json({ data: { unread_count } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/notifications/:id/read', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireActor(c)
      const now = new Date().toISOString()
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${actor.workspaceId}&recipient_scope=in.(workspace,all)`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ read: true, read_at: now }),
          }
        )
        if (!rows[0]) {
          return c.json({ error: { code: 'NOT_FOUND', message: 'Notification not found.', requestId: getRequestId(c) } }, 404)
        }
        return c.json({ data: { success: true, notification: mapNotificationRow(rows[0]) } })
      }
      const n = deps.memoryNotifications.find(
        (item) => item.id === id && item.workspace_id === actor.workspaceId && item.recipient_scope !== 'admin'
      )
      if (!n) return c.json({ error: { code: 'NOT_FOUND', message: 'Notification not found.', requestId: getRequestId(c) } }, 404)
      n.read = true
      n.read_at = now
      return c.json({ data: { success: true, notification: n } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/notifications/read-all', async (c) => {
    const env = deps.localEnv(c.env)
    try {
      const actor = await deps.requireActor(c)
      const now = new Date().toISOString()
      if (configured(env)) {
        const rows = await supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?workspace_id=eq.${actor.workspaceId}&recipient_scope=in.(workspace,all)&read=eq.false`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ read: true, read_at: now }),
          }
        )
        return c.json({ data: { success: true, updated: rows.length } })
      }
      let updated = 0
      for (const n of deps.memoryNotifications) {
        if (n.workspace_id === actor.workspaceId && n.recipient_scope !== 'admin' && !n.read) {
          n.read = true
          n.read_at = now
          updated += 1
        }
      }
      return c.json({ data: { success: true, updated } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  // --------------------------------------------------------------------------
  // Admin Portal Notification APIs
  // --------------------------------------------------------------------------
  router.get('/admin/notifications', async (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query())
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid notification filters.', requestId: getRequestId(c) } }, 422)
    }
    const env = deps.localEnv(c.env)
    const f = parsed.data
    try {
      const actor = await deps.requireAdmin(c)
      if (configured(env)) {
        const filters: Record<string, string | number | undefined> = {
          select: '*',
          workspace_id: f.workspace_id ? `eq.${f.workspace_id}` : undefined,
          recipient_scope: f.recipient_scope ? `eq.${f.recipient_scope}` : undefined,
          category: f.category ? `eq.${f.category}` : undefined,
          read: f.read ? `eq.${f.read}` : undefined,
          order: 'created_at.desc',
          limit: f.limit,
          offset: f.offset,
        }
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?${query(filters)}`
        )
        return c.json({
          data: rows.map(mapNotificationRow),
          meta: { count: rows.length, offset: f.offset, limit: f.limit, has_more: rows.length === f.limit },
        })
      }

      const filtered = deps.memoryNotifications.filter((n) => {
        if (f.workspace_id && n.workspace_id !== f.workspace_id) return false
        if (f.recipient_scope && n.recipient_scope !== f.recipient_scope) return false
        if (f.category && n.category !== f.category && n.type !== f.category) return false
        if (f.read === 'true' && !n.read) return false
        if (f.read === 'false' && n.read) return false
        return true
      })
      const page = filtered.slice(f.offset, f.offset + f.limit)
      return c.json({
        data: page,
        meta: { total: filtered.length, count: page.length, offset: f.offset, limit: f.limit, has_more: f.offset + page.length < filtered.length },
      })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.get('/admin/notifications/unread-count', async (c) => {
    const env = deps.localEnv(c.env)
    const wsFilter = c.req.query('workspace_id')
    try {
      const actor = await deps.requireAdmin(c)
      if (configured(env)) {
        const filters: Record<string, string | undefined> = {
          select: 'id',
          read: 'eq.false',
          workspace_id: wsFilter ? `eq.${wsFilter}` : undefined,
        }
        const rows = await supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?${query(filters)}`
        )
        return c.json({ data: { unread_count: rows.length } })
      }
      const unread_count = deps.memoryNotifications.filter(
        (n) => !n.read && (!wsFilter || n.workspace_id === wsFilter)
      ).length
      return c.json({ data: { unread_count } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/admin/notifications/:id/read', async (c) => {
    const env = deps.localEnv(c.env)
    const id = c.req.param('id')
    try {
      const actor = await deps.requireAdmin(c)
      const now = new Date().toISOString()
      if (configured(env)) {
        const rows = await supabaseRequest<Array<Record<string, unknown>>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?id=eq.${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ read: true, read_at: now }),
          }
        )
        if (!rows[0]) {
          return c.json({ error: { code: 'NOT_FOUND', message: 'Notification not found.', requestId: getRequestId(c) } }, 404)
        }
        return c.json({ data: { success: true, notification: mapNotificationRow(rows[0]) } })
      }
      const n = deps.memoryNotifications.find((item) => item.id === id)
      if (!n) return c.json({ error: { code: 'NOT_FOUND', message: 'Notification not found.', requestId: getRequestId(c) } }, 404)
      n.read = true
      n.read_at = now
      return c.json({ data: { success: true, notification: n } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  router.post('/admin/notifications/read-all', async (c) => {
    const env = deps.localEnv(c.env)
    const wsFilter = c.req.query('workspace_id')
    try {
      const actor = await deps.requireAdmin(c)
      const now = new Date().toISOString()
      if (configured(env)) {
        const filters: Record<string, string | undefined> = {
          read: 'eq.false',
          workspace_id: wsFilter ? `eq.${wsFilter}` : undefined,
        }
        const rows = await supabaseRequest<Array<{ id: string }>>(
          env,
          actor.accessToken,
          `/rest/v1/workspace_notifications?${query(filters)}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ read: true, read_at: now }),
          }
        )
        return c.json({ data: { success: true, updated: rows.length } })
      }
      let updated = 0
      for (const n of deps.memoryNotifications) {
        if (!n.read && (!wsFilter || n.workspace_id === wsFilter)) {
          n.read = true
          n.read_at = now
          updated += 1
        }
      }
      return c.json({ data: { success: true, updated } })
    } catch (error) {
      return deps.errorResponse(c, error)
    }
  })

  return router
}
