# Buildicy — Runtime Compatibility & Production Foundation Architecture

## 1. Authoritative Production Runtime
- **Authoritative Server Runtime:** **Node.js 22+** (`@hono/node-server` via `worker/src/index.ts`, `npm start`, `npm run dev:api`).
- **Cloudflare Workers Compatibility Target:** `worker/src/cloudflare.ts` + `wrangler.toml` (`compatibility_date = "2026-11-20"`, cron `*/1 * * * *`).
- **Why Node.js is Authoritative Today:**
  - Local development, Playwright E2E, and `npm start` execute `worker/src/index.ts`.
  - All backend foundation modules (`worker/src/logger.ts`, `worker/src/rate-limit.ts`, `worker/src/supabase.ts`, `worker/src/dispatch.ts`) are written strictly against **Web Standard APIs** (`fetch`, `crypto.randomUUID`, `crypto.subtle`, `AbortSignal.timeout`, `TextEncoder`) so the same Hono `app` runs unmodified in both Node.js and Cloudflare Workers.

## 2. Component Runtime Compatibility Matrix

| Component | Node.js | Cloudflare Workers | Notes / Migration Requirement |
|---|---|---|---|
| Hono API (`worker/src/app.ts`, `platform-routes.ts`) | Compatible | Compatible | Uses Web Standards; `localEnv(c.env)` merges `c.env` and `process.env`. |
| Request Correlation & Structured Logging (`worker/src/logger.ts`) | Compatible | Compatible | Single-line JSON via `console.*` with automatic secret/token redaction. |
| Durable Rate Limiter (`worker/src/rate-limit.ts` + `202612150003_api_rate_limits.sql`) | Compatible | Compatible | Uses Supabase PostgREST RPC `check_rate_limit` in live mode (shared across all instances/isolates). Demo/test mode uses `MemoryRateLimitStore`. |
| Database Access (`worker/src/supabase.ts`) | Compatible | Compatible | Stateless HTTP/JSON via Supabase PostgREST & Auth REST APIs (no persistent TCP pool needed). |
| Scheduled Dispatch (`worker/src/dispatch.ts`) | Compatible (`setInterval` 60s) | Compatible (`scheduled()` cron) | Uses `claim_due_actions` (`FOR UPDATE SKIP LOCKED`) in Postgres; safe for concurrent workers. |
| Demo In-Memory Stores (`memoryLeads`, `memoryWorkspaces`, etc.) | Demo/Test Only | Incompatible (ephemeral per isolate) | Strictly gated behind `!configured(env)` (`DEMO_MODE=true`). Never reachable when `DEMO_MODE=false`. |

## 3. Authentication & Token Storage Posture
- **Single-Flight Refresh Mutex (`src/lib/api-client.ts`):** Concurrent `401` responses share a single in-flight `/api/v1/auth/refresh` promise. Failed refreshes or repeated `401`s clear auth storage once, prevent infinite retry loops, and deduplicate sign-out calls.
- **Token Storage Trade-off:** Tokens are currently stored in `sessionStorage` and `localStorage` to remain compatible with the existing Supabase SPA + Vite proxy architecture and page-reload persistence. For higher XSS resilience in a future phase, migrate to `httpOnly; Secure; SameSite=Lax` cookies issued by a dedicated BFF/auth proxy.

## 4. Future Migration Notes (Out of Scope for Foundation Hardening)
- Splitting `worker/src/app.ts` into domain routers for maintainability.
- Replacing `setInterval` with a dedicated queue/worker pool or Cloudflare Queues for long-running multi-step AI pipelines.
- Periodic pruning of expired rows from `public.api_rate_limits` (e.g., via `pg_cron` or scheduled cleanup).
