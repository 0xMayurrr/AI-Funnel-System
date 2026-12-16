import type { MiddlewareHandler } from 'hono'

export type LogLevel = 'info' | 'warn' | 'error'

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/
const SENSITIVE_KEY_RE = /^(password|passcode|token|access_token|refresh_token|secret|api_?key|authorization|cookie|set-cookie|credential|private_?key|service_role_key|supabase_service_role_key)$/i
const SENSITIVE_PARTIAL_RE = /(password|secret|token|api_?key|authorization|private_?key|credential)/i

/**
 * Validates an incoming X-Request-Id or generates a fresh UUIDv4.
 */
export function resolveRequestId(incoming?: string | null): string {
  const trimmed = incoming?.trim()
  if (trimmed && REQUEST_ID_RE.test(trimmed)) {
    return trimmed
  }
  return crypto.randomUUID()
}

/**
 * Safely reads the requestId attached by requestCorrelationMiddleware.
 */
export function getRequestId(c: { get: (key: never) => unknown; req?: { header?: (name: string) => string | undefined } }): string {
  try {
    const existing = c.get('requestId' as never) as unknown
    if (typeof existing === 'string' && existing.length > 0) return existing
  } catch {
    // Context may not have requestId set in isolated unit tests
  }
  return resolveRequestId(c.req?.header?.('X-Request-Id'))
}

function redactString(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]')
}

/**
 * Recursively strips sensitive keys, bearer tokens, and JWTs before logging.
 */
export function sanitizeLogData(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      status: (value as { status?: unknown }).status,
      code: (value as { code?: unknown }).code,
    }
  }
  if (depth >= 4) return '[TRUNCATED]'
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogData(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key) || SENSITIVE_PARTIAL_RE.test(key)) {
        out[key] = '[REDACTED]'
      } else {
        out[key] = sanitizeLogData(entry, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

/**
 * Emits a single-line structured JSON log record compatible with Node.js and Cloudflare Workers.
 */
export function logEvent(level: LogLevel, event: string, context: Record<string, unknown> = {}): void {
  const sanitized = sanitizeLogData(context) as Record<string, unknown>
  const record = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...sanitized,
  }
  const line = JSON.stringify(record)
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else {
    console.log(line)
  }
}

/**
 * Hono middleware that assigns/propagates X-Request-Id and logs request duration.
 */
export function requestCorrelationMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const requestId = resolveRequestId(c.req.header('X-Request-Id'))
    c.set('requestId', requestId)
    c.header('X-Request-Id', requestId)
    const startedAt = Date.now()
    try {
      await next()
    } finally {
      c.header('X-Request-Id', requestId)
      const durationMs = Math.max(0, Date.now() - startedAt)
      const workspaceId = c.req.header('X-Workspace-Id')
      logEvent(c.res.status >= 500 ? 'error' : 'info', 'http_request_completed', {
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs,
        ...(workspaceId ? { workspaceId } : {}),
      })
    }
  }
}
