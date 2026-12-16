import type { Context, MiddlewareHandler } from 'hono'
import { getRequestId, logEvent } from './logger.ts'
import { configured, supabaseServiceRequest, type PrivilegedEnv } from './supabase.ts'

export type RateLimitPolicy = {
  id: string
  maxRequests: number
  windowSeconds: number
}

export type RateLimitDecision = {
  allowed: boolean
  limit: number
  remaining: number
  resetAtEpochSeconds: number
  retryAfterSeconds: number
}

export type RateLimitStore = {
  check(bucketKey: string, windowSeconds: number, maxRequests: number): Promise<RateLimitDecision>
}

export const RATE_LIMIT_POLICIES = {
  authSignIn: { id: 'auth_signin', maxRequests: 15, windowSeconds: 60 },
  authRefresh: { id: 'auth_refresh', maxRequests: 30, windowSeconds: 60 },
  publicIntake: { id: 'public_intake', maxRequests: 12, windowSeconds: 60 },
  aiExecution: { id: 'ai_execution', maxRequests: 30, windowSeconds: 60 },
  adminOps: { id: 'admin_ops', maxRequests: 60, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitPolicy>

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number }>()

  async check(bucketKey: string, windowSeconds: number, maxRequests: number): Promise<RateLimitDecision> {
    const nowEpoch = Math.floor(Date.now() / 1000)
    const windowStart = Math.floor(nowEpoch / windowSeconds) * windowSeconds
    const resetAtEpochSeconds = windowStart + windowSeconds
    const compositeKey = `${bucketKey}:${windowStart}`

    // Prune expired buckets occasionally to keep memory bounded in long-lived demo/test processes
    if (this.buckets.size > 5000) {
      for (const key of this.buckets.keys()) {
        const suffix = Number(key.slice(key.lastIndexOf(':') + 1))
        if (Number.isFinite(suffix) && suffix + windowSeconds < nowEpoch) {
          this.buckets.delete(key)
        }
      }
    }

    const current = (this.buckets.get(compositeKey)?.count ?? 0) + 1
    this.buckets.set(compositeKey, { count: current })

    const allowed = current <= maxRequests
    return {
      allowed,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - current),
      resetAtEpochSeconds,
      retryAfterSeconds: allowed ? 0 : Math.max(1, resetAtEpochSeconds - nowEpoch),
    }
  }

  reset(): void {
    this.buckets.clear()
  }
}

export const defaultDemoRateLimitStore = new MemoryRateLimitStore()

async function hashBucketPart(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24)
}

export function extractClientIp(c: Pick<Context, 'req'>): string {
  const cfIp = c.req.header('CF-Connecting-IP')
  if (cfIp) return cfIp.trim()
  const forwarded = c.req.header('X-Forwarded-For')
  if (forwarded) return forwarded.split(',')[0].trim()
  const realIp = c.req.header('X-Real-IP')
  if (realIp) return realIp.trim()
  return 'unknown'
}

export async function evaluateRateLimit(
  env: PrivilegedEnv,
  policy: RateLimitPolicy,
  scopeKey: string,
  demoStore: RateLimitStore = defaultDemoRateLimitStore
): Promise<RateLimitDecision> {
  const bucketKey = `${policy.id}:${scopeKey}`

  if (configured(env) && env.SUPABASE_SERVICE_ROLE_KEY) {
    const result = await supabaseServiceRequest<{
      allowed: boolean
      limit: number
      remaining: number
      reset_at: number
      retry_after_seconds: number
    }>(env, '/rest/v1/rpc/check_rate_limit', {
      method: 'POST',
      body: JSON.stringify({
        p_bucket_key: bucketKey,
        p_window_seconds: policy.windowSeconds,
        p_max_requests: policy.maxRequests,
      }),
    })
    return {
      allowed: Boolean(result.allowed),
      limit: Number(result.limit ?? policy.maxRequests),
      remaining: Number(result.remaining ?? 0),
      resetAtEpochSeconds: Number(result.reset_at ?? Math.floor(Date.now() / 1000) + policy.windowSeconds),
      retryAfterSeconds: Number(result.retry_after_seconds ?? 0),
    }
  }

  return demoStore.check(bucketKey, policy.windowSeconds, policy.maxRequests)
}

export function createRateLimitMiddleware<TEnv extends PrivilegedEnv>(options: {
  policy: RateLimitPolicy
  getEnv: (c: Context<{ Bindings: TEnv }>) => TEnv & { RATE_LIMIT_DISABLED?: string }
  scope: 'ip' | 'workspace_or_ip' | 'actor_or_ip'
  store?: RateLimitStore
}): MiddlewareHandler<{ Bindings: TEnv }> {
  return async (c, next) => {
    const env = options.getEnv(c)
    if (env.RATE_LIMIT_DISABLED === 'true') {
      return next()
    }

    const requestId = getRequestId(c)
    const ipHash = await hashBucketPart(extractClientIp(c))
    let scopeKey = `ip:${ipHash}`

    if (options.scope === 'workspace_or_ip') {
      const workspaceId = c.req.header('X-Workspace-Id') || c.req.query('workspace_id')
      if (workspaceId) {
        scopeKey = `ws:${workspaceId}`
      } else {
        const auth = c.req.header('Authorization')
        if (auth) {
          scopeKey = `auth:${await hashBucketPart(auth)}`
        }
      }
    } else if (options.scope === 'actor_or_ip') {
      const auth = c.req.header('Authorization')
      if (auth) {
        scopeKey = `actor:${await hashBucketPart(auth)}`
      }
    }

    try {
      const decision = await evaluateRateLimit(env, options.policy, scopeKey, options.store)
      c.header('X-RateLimit-Limit', String(decision.limit))
      c.header('X-RateLimit-Remaining', String(decision.remaining))
      c.header('X-RateLimit-Reset', String(decision.resetAtEpochSeconds))

      if (!decision.allowed) {
        c.header('Retry-After', String(decision.retryAfterSeconds))
        logEvent('warn', 'rate_limit_exceeded', {
          requestId,
          policy: options.policy.id,
          path: c.req.path,
          method: c.req.method,
          retryAfterSeconds: decision.retryAfterSeconds,
        })
        return c.json(
          {
            error: {
              code: 'RATE_LIMIT_EXCEEDED',
              message: 'Too many requests. Please wait before retrying.',
              requestId,
            },
          },
          429
        )
      }
    } catch (err) {
      // Rate limiter backend outage must be logged with correlation context
      logEvent('error', 'rate_limit_check_failed', {
        requestId,
        policy: options.policy.id,
        path: c.req.path,
        error: err,
      })
    }

    return next()
  }
}
