import app from './app.ts'
import { dispatchDueActions } from './dispatch.ts'
import { hasConfiguredAIProvider } from './ai-provider.ts'
import { logEvent } from './logger.ts'

// Fail fast on missing required env vars in live mode
const DEMO_MODE = process.env.DEMO_MODE
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY

if (DEMO_MODE !== 'true') {
  const missing: string[] = []
  if (!SUPABASE_URL) missing.push('SUPABASE_URL')
  if (!SUPABASE_ANON_KEY) missing.push('SUPABASE_ANON_KEY')
  if (!hasConfiguredAIProvider(process.env)) {
    missing.push('AI_API_KEY (or OPENAI_API_KEY / OPENROUTER_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY)')
  }
  if (missing.length) {
    console.error(`[STARTUP ERROR] Missing required env vars: ${missing.join(', ')}. Set DEMO_MODE=true to run without them.`)
    process.exit(1)
  }
}

const port = Number(process.env.PORT ?? 8787)
const { serve } = await import('@hono/node-server')
const server = serve({ fetch: app.fetch, port }, (info) => console.log(`Buildicy API listening on http://localhost:${info.port}`))
const dispatchEnv={...process.env,SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY:process.env.SUPABASE_SERVICE_ROLE_KEY,RESEND_API_KEY:process.env.RESEND_API_KEY,RESEND_FROM_EMAIL:process.env.RESEND_FROM_EMAIL}
const dispatchTimer = setInterval(() => {
  void dispatchDueActions(dispatchEnv)
    .then((result) => {
      if (result.claimed || result.workflows?.claimed) logEvent('info', 'scheduled_dispatch', result)
    })
    .catch((error) => logEvent('error', 'scheduled_dispatch_failed', { error }))
}, 60_000)

const shutdown = (signal: string) => {
  logEvent('info', 'node_worker_shutdown', { signal })
  clearInterval(dispatchTimer)
  server.close(() => process.exit(0))
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
