# BUILDICY — FOUNDATION AUDIT REPORT
## Production Architecture, Infrastructure, Data Integrity & Engineering Readiness

**Project:** Buildicy AI Funnel System  
**Audit Type:** Pre-Phase 4 Foundation & Architecture Readiness Audit  
**Execution Mode:** AUDIT ONLY — NO CODE CHANGES  
**Date:** 2026-12-15  

---

## Overall Production Readiness Classification

### **B. PRODUCTION READY WITH REQUIRED REMEDIATION**

Buildicy's multi-tenant relational core (workspace-scoped composite foreign keys, RLS helper functions, Supabase Auth/Storage isolation, Phase 3.1 Business DNA snapshot integrity, and Phase 3.2 unified lead qualification) provides a solid foundation, **but critical architectural, observability, background-runtime, and schema-fragmentation gaps must be remediated before implementing Phase 4 autonomous routing, workflow execution, background scheduling, and persistent lead memory.**

| Subsystem | Classification | Summary |
|---|---|---|
| Multi-Tenant Security & RLS | **Ready with Modifications** | Server-side `requireActor`/`requireAdmin` and Postgres RLS enforce workspace boundaries; frontend still stores tokens in `localStorage` alongside `sessionStorage` and lacks per-route API rate limiting. |
| Database Schema & Integrity | **Ready with Modifications** | Strong composite FKs `(workspace_id, id)` on core tables, `claim_due_actions` `SKIP LOCKED`, and `business_dna_versions`; however, `worker/src/app.ts` + `platform-routes.ts` mix live DB with monolithic in-memory stores, `lead_activities` vs `lead_activity_logs` are duplicated, and `workflows` / `lead_memory` tables do not yet exist. |
| Backend API Architecture | **Ready with Modifications** | Consistent Hono + Zod + `{ data } / { error }` envelope, unified Phase 3.1/3.2 DNA & qualification paths; `worker/src/app.ts` is a ~6,000-line monolith without `X-Request-Id` correlation, global pagination, or transactional multi-table writes. |
| Frontend Architecture | **Ready with Modifications** | React 19 + Vite + TanStack React Query (`staleTime: 15_000`) consumes live backend endpoints without hardcoded lead arrays; uses manual `window.location.pathname` routing (no TanStack Router despite stack assumptions) and retains `Demo Simulation` labels on unconfigured integrations. |
| Storage & Knowledge Retrieval | **Not Ready (for Knowledge RAG)** | Private `workspace-documents` bucket + RLS + signed/authenticated download work cleanly, but binary PDF/DOCX uploads store a placeholder string (`Uploaded binary document: ...`) instead of extracted text, and DB insert failure after Storage upload can leave orphaned Storage objects. |
| Background Execution & Runtime | **Not Ready (for Scale)** | Dual runtime (`worker/src/index.ts` `setInterval(60s)` vs `wrangler.toml` Cloudflare Worker `crons = ["*/1 * * * *"]`); module-level `memory*` state is incompatible with multi-instance/Cloudflare isolates, and `ai_agent_executions` lacks pipeline-level persistence. |
| Observability & CI/CD | **Not Ready** | No request correlation IDs, swallowed DB errors (`.catch(() => null)`) in non-qualification endpoints, and `.github/workflows/ci.yml` runs `npm test` in `DEMO_MODE=true` without Phase 3.1/3.2 or Playwright gates. |

---

## A. Architecture Overview

### Verified Technology Stack
- **Frontend (`src/`):** React `^19.1.1`, Vite `^7.1.7`, `@tanstack/react-query` `^5.87.1`, `lucide-react`. **Note:** `@tanstack/react-router` is **not** installed (`package.json`); `src/ui/App.tsx` implements manual `window.history.pushState` / `popstate` routing.
- **Backend (`worker/src/`):** Hono `^4.9.8` on TypeScript, runnable via `@hono/node-server` (`worker/src/index.ts`) or Cloudflare Workers (`worker/src/cloudflare.ts`, `wrangler.toml`).
- **Database, Auth & Storage:** Supabase PostgreSQL (`supabase/migrations/*.sql`), Supabase Auth (`/auth/v1/*`), Supabase Storage (`workspace-documents` private bucket).
- **AI & Shared Packages (`packages/`):**
  - `packages/contracts`: Zod schemas (`businessDnaSchema`, `campaignCreateSchema`, etc.)
  - `packages/ai-core`: `generateValidated`, `evaluateLeadWithBusinessDna`
  - `packages/ai-agents`: `@langchain/langgraph/web` `StateGraph` (`orchestrator.ts`, `pipeline-graph.ts`), 8 registered agents (chat `AI Receptionist` is still missing as a separate agent), `assertAgentPolicy`
  - `packages/automations`: `AUTOMATION_REGISTRY`, `evaluateAutomationPolicy`, `computeRetryBackoffMinutes`
  - `packages/workflow-core` & `packages/platform`: stage transitions, recovery scoring, module/package entitlements.

### Textual Architecture Map
```text
[React 19 + TanStack Query UI (src/ui/*)]
        │  fetch('/api/v1/*', Authorization: Bearer <token>, X-Workspace-Id)
        ▼
[Hono API (worker/src/app.ts ~6k LOC + worker/src/platform-routes.ts)]
   ├── Auth/RBAC: requireActor() / requireAdmin() -> Supabase Auth + workspace_memberships
   ├── DNA Snapshot: resolveApprovedBusinessDnaSnapshot() -> business_dna_versions
   ├── Unified Qual: evaluateLeadWithBusinessDna() + persistQualificationEvaluation()
   ├── AI Orchestration: @langchain/langgraph/web (8 agents) -> worker/src/ai-provider.ts
   └── Storage: Supabase Storage (/storage/v1/object/workspace-documents/*)
        │
        ├── Live Mode: Supabase PostgREST + RPC + Storage
        └── Demo Mode (DEMO_MODE=true): Ephemeral module-level memory* arrays/maps
        
[Background Dispatch (worker/src/dispatch.ts)]
   ├── Node.js: setInterval(60_000) in worker/src/index.ts
   └── Cloudflare: scheduled() cron "*/1 * * * *" in worker/src/cloudflare.ts
        └── RPC claim_due_actions(batch_size) [service_role + FOR UPDATE SKIP LOCKED]
```

### Key Architectural Findings
1. **Monolithic Backend File:** `worker/src/app.ts` is ~6,000 lines, mixing auth middleware, demo fixtures, route handlers, and DB helpers in one file alongside `worker/src/platform-routes.ts`.
2. **Demo vs Live Separation:** Controlled by `configured(env)` (`DEMO_MODE !== 'true'` and Supabase credentials present). Live mode fails fast on startup (`worker/src/index.ts:10-21`) if `SUPABASE_URL`, `SUPABASE_ANON_KEY`, or an AI key is missing, preventing silent fallback to demo data. However, demo-only `memory*` state lives in the same module scope as production handlers.

---

## B. Database Assessment

### Implemented Core Schema (`supabase/migrations/202611200001` through `202612150002`)
- **Tenancy & RBAC:** `profiles`, `workspaces`, `workspace_memberships`, `roles`, `permissions`, `role_permissions`, `platform_admins`, `service_packages`, `module_catalog`, `workspace_modules`.
- **Funnels & Leads:** `funnels`, `funnel_pages`, `forms`, `form_fields`, `funnel_views`, `leads`, `form_submissions`, `lead_activities`, `lead_notes`, `lead_activity_logs`.
- **Qualification & DNA:** `business_dna_profiles`, `business_dna_versions`, `qualification_rules`, `scoring_rules`, `qualification_results` (extended in `202612150002` with `qualification_status`, `dna_version`, `score_breakdown`, `missing_information`, `reasoning_summary`).
- **Conversations & Knowledge:** `knowledge_sources`, `knowledge_documents` (extended in `20261215` with `storage_bucket`, `storage_path`, `mime_type`, `file_size`, `category`), `conversations`, `conversation_messages`.
- **Automation, Campaigns & Agents:** `followup_sequences`, `followup_steps`, `workflow_executions`, `scheduled_actions`, `campaigns`, `campaign_enrollments`, `follow_up_tasks`, `ai_agent_executions`, `ai_configurations`, `ai_prompt_versions`, `ai_usage_records`, `notifications`, `workspace_notifications`, `idempotency_keys`, `activity_logs`.
- **Bookings & Recovery:** `booking_configs`, `booking_requests`, `appointments`, `calendar_connections`, `no_show_recovery_attempts`, `suppression_list`, `routing_rules`, `agents`, `crm_connections`, `crm_sync_logs`, `missed_call_events`.

### Schema Strengths
- Core tables enforce tenant integrity via composite foreign keys `foreign key (workspace_id, <entity_id>) references ... (workspace_id, id)` (`202611200001`).
- RLS is enabled across tenant tables using `public.is_workspace_member(workspace_id)`, `public.has_workspace_permission(workspace_id, ...)`, and `public.is_platform_admin()`.
- `claim_due_actions` (`202611200004`) uses `FOR UPDATE SKIP LOCKED` and restricts execution to `service_role`.

### Schema Gaps & Inconsistencies
1. **Duplicated Activity Tables:** Both `public.lead_activities` (`202611200001:44`) and `public.lead_activity_logs` (`20261122:82`) exist.
2. **Missing Phase 4 Tables:** No generalized `workflows` / `workflow_definitions` table (`workflow_executions.sequence_id` is coupled to `followup_sequences`), and no `lead_memory` / `memory_records` table for persistent cross-conversation lead memory.
3. **Agent Execution Telemetry Gap:** `ai_agent_executions` (`20261211:7-25`) lacks `dna_version`, `status`, `retry_count`, `started_at`, and `completed_at` columns.
4. **Root SQL Drift Risk:** `supabase_bootstrap.sql` and `supabase_fix.sql` sit at the repo root outside `supabase/migrations/` and can drift from ordered migrations.
5. **Non-Transactional Multi-Step Writes:** Backend APIs call PostgREST endpoints sequentially (e.g., Storage upload -> `knowledge_sources` -> `knowledge_documents`) rather than wrapping multi-table mutations in PostgreSQL RPCs.

---

## C. Security Assessment

- **Authentication & RBAC:** Server-side `requireActor()` (`worker/src/app.ts:5876`) validates Bearer JWTs via Supabase `/auth/v1/user`, checks `workspace_memberships` and `has_workspace_permission`, enforces `WORKSPACE_SUSPENDED` (`403`) and `MODULE_DISABLED` (`403`), and rejects cross-workspace `X-Workspace-Id` spoofing (`403`). `requireAdmin()` verifies `platform_admins`.
- **Business DNA & Agent Security (Phase 3.1):** `resolveApprovedBusinessDnaSnapshot()` and `assertAgentPolicy()` fail closed (`409` / `403`) on missing, unapproved, revoked, or cross-workspace DNA.
- **Security Gaps Found:**
  1. **Browser Token Storage (`src/ui/App.tsx:21-36`):** Access and refresh tokens are persisted in both `sessionStorage` and `localStorage` (exposed to any XSS vector rather than `httpOnly` cookies).
  2. **Missing General API Rate Limiting:** `public_intake_limits` (`202611200002`) guards public funnel intake, but `/auth/sign-in`, `/ai-agents/*`, and tenant API routes have no rate-limiting middleware.
  3. **In-Memory `DEMO_ACCOUNTS` Risk:** Safely gated behind `configured(env)` (`DEMO_MODE !== 'true'` + Supabase keys), but should be isolated from production bundle/runtime.

---

## D. API Assessment

- **Validation & Envelopes:** Consistent Zod validation (`422`) and `{ data }` / `{ error: { code, message } }` JSON envelopes handled by `errorResponse()` (`worker/src/app.ts:6143` -> mapped cleanly to `400/401/403/404/409/422/429/500` without leaking stack traces).
- **API Gaps Found:**
  1. **No Unified Pagination Contract:** List endpoints use ad-hoc `limit` values (e.g., `limit=20`, `limit=100`) without cursor/offset pagination metadata for large lead or message histories.
  2. **Pipeline Execution Persistence Gap:** `POST /api/v1/ai-agents/pipeline/run` persists qualification evaluations (Phase 3.2), but still does **not** persist step-by-step agent execution rows to `ai_agent_executions`.
  3. **Simulated Campaign Dispatch in Demo Mode:** `POST /api/v1/campaigns/:id/dispatch` (`worker/src/platform-routes.ts:557-585`) returns `delivery_mode: 'simulated'` when `!configured(env)`.

---

## E. Frontend Assessment

- **State & Caching:** Uses `@tanstack/react-query` (`staleTime: 15_000`, `retry: 1` in `src/main.tsx:7`) with explicit `invalidateQueries` on mutations (`src/ui/admin/BackOffice.tsx`, `src/ui/client/ClientPortal.tsx`).
- **Real Data Integration:** Leads, Business DNA, documents, change requests, notifications, and qualification evaluations load from backend APIs (verified via Phase 1C & Phase 2 Playwright E2E).
- **Frontend Gaps Found:**
  1. **Manual Routing:** `src/ui/App.tsx` manages `routePath` via `window.location.pathname` instead of a typed router (nested deep-links and route-level guards are manual).
  2. **401 Refresh Race Condition:** In `src/ui/App.tsx:54-73`, concurrent parallel `api()` calls that hit `401` simultaneously can each trigger `/auth/refresh` without an in-flight refresh mutex/lock.

---

## F. Infrastructure Assessment

- **Dual Runtime Mismatch:**
  - `worker/src/index.ts` runs a persistent Node.js server with `setInterval(..., 60_000)` calling `dispatchDueActions()`.
  - `wrangler.toml` + `worker/src/cloudflare.ts` target Cloudflare Workers (`crons = ["*/1 * * * *"]`).
- **Critical Infrastructure Risk:**
  1. **Ephemeral In-Memory Stores:** In Cloudflare Workers (or multi-instance Node.js), module-level `memory*` objects in `app.ts` and `platform-routes.ts` are not shared across isolates/instances. Production must rely strictly on Supabase/durable storage, and `memory*` fallbacks must never be reachable when `DEMO_MODE !== 'true'`.
  2. **No Dead-Letter Queue (DLQ) / Job UI Recovery:** `scheduled_actions` supports `attempts` and `retry` state via `claim_due_actions`, and `dispatch.ts` calls `computeRetryBackoffMinutes`, but there is no dedicated worker pool, concurrency cap beyond `batch_size = 25`, or long-running workflow queue for multi-step AI pipelines.

---

## G. Observability Assessment

- **Current State:** Ad-hoc `console.log(JSON.stringify(...))` / `console.error(...)` calls (`worker/src/index.ts:27`, `worker/src/app.ts:1356, 2296, 5868`).
- **Critical Gaps:**
  1. **No Request Correlation ID (`X-Request-Id`):** Impossible to correlate an incoming HTTP request with downstream DB calls, AI provider calls, or `scheduled_actions` retries.
  2. **Swallowed Errors:** Several non-critical DB writes (e.g., `platform-routes.ts:380` `.catch(() => null)` on `ai_agent_executions`, `app.ts` `.catch(() => [])`) silently discard errors, masking schema/permission failures.

---

## H. Testing Assessment

### Verified Automated Test Evidence (From Phase 3.2 Execution — No Code Modified Since)
- **TypeScript (`npm run typecheck` -> `tsc -b --pretty`):** **PASS** (0 errors) — *Local deterministic*.
- **Phase 1–3.2 Unit/API/Security/Integration Suites (`node --import tsx --test ...` across 12 test files):** **55 passed, 0 failed** — *Deterministic + Demo API + Mocked `AIProvider`*.
- **Playwright Browser E2E (`tests/e2e/phase1c.spec.ts` & `phase2.spec.ts` against `PORT=8799`, `VITE=5179`, `DEMO_MODE=true`):** **7 passed, 0 failed** — *Isolated Chromium against Demo API*.
- **Pre-existing Legacy Test (`tests/agents_and_automations.test.ts`):** **NOT PASSING** (failed subtest 1 at line 97 in Phase 3 audit; also legacy fixtures without `businessDna`/`dnaVersion` are rejected by Phase 3.1 guardrails).
- **Live Supabase Verification:** **NOT RE-EXECUTED** in this audit (live schema & storage verified previously in Phase 1B/2).
- **Live AI Provider Verification:** **BLOCKED** (`.env` OpenAI key returned `429` in Phase 3 audit).
- **CI/CD (`.github/workflows/ci.yml`):** Runs `typecheck`, `build`, and `npm test` only under `DEMO_MODE: 'true'`; excludes `phase3_1_dna_security.test.ts`, `phase3_2_unified_qualification.test.ts`, and Playwright E2E.

---

## I. Critical Issues

1. **[HIGH] Binary Document Content Not Extracted for AI Knowledge Retrieval (`worker/src/app.ts:2569-2573`):** PDF/DOCX uploads store only `Uploaded binary document: <filename> (<mime>, <bytes>)` in `knowledge_documents.content`.
2. **[HIGH] Orphaned Storage Objects on DB Failure (`worker/src/app.ts:2613-2641`):** Storage upload precedes DB inserts without rollback cleanup if DB insert fails.
3. **[HIGH] Missing `workflows` & `lead_memory` Schema + `ai_agent_executions` Telemetry Columns:** Needed before Phase 4 workflow engine and persistent lead memory.
4. **[HIGH] No Request Correlation (`X-Request-Id`) & Swallowed Persistence Errors:** `ai_agent_executions` and pipeline runs lack end-to-end traceability.
5. **[MEDIUM] Dual Runtime (`setInterval` vs Cloudflare Cron) & Non-Mutex 401 Refresh (`src/ui/App.tsx:54-73`):** Parallel 401s can race `/auth/refresh`; `localStorage` token storage increases XSS exposure.
6. **[MEDIUM] Missing General API / Auth Rate Limiting & Pagination:** Only `/public/funnels/:slug/submissions` has rate limiting (`public_intake_limits`).
7. **[LOW] Missing 9th Agent (`AI Receptionist`) & Unqualified-Lead Booking Edge (`pipeline-graph.ts:263-266`):** Already documented in Phase 3 audit.

---

## J. Technical Debt

- `worker/src/app.ts` (~6,000 lines) is an oversized monolith mixing demo stores, auth, and ~50+ routes.
- Duplicated activity tables (`lead_activities` vs `lead_activity_logs`).
- Legacy `tests/agents_and_automations.test.ts` & `tests/deep_verification.test.ts` still assume pre-Phase-3.1 `executeAgent` without `businessDna`/`dnaVersion`.
- Root `supabase_bootstrap.sql` and `supabase_fix.sql` duplicate migration logic outside `supabase/migrations/`.

---

## K. Future Compatibility

| Planned System | Classification | Reason |
|---|---|---|
| Automatic Lead Routing | **Ready with Modifications** | `routing_rules` & `leads` exist, but `leads` lacks explicit `assigned_agent_id` / routing audit FK and transactional assignment RPC. |
| Lead Assignment | **Ready with Modifications** | Needs `assigned_to` / `assignment_history` columns/table + `workspace_memberships` validation. |
| Workflow Engine | **Not Ready** | `workflow_executions` is coupled to `followup_sequences`; no generalized `workflows` / `workflow_versions` schema exists. |
| Background Scheduler | **Ready with Modifications** | `scheduled_actions` + `claim_due_actions` (`SKIP LOCKED`) is strong, but needs unified worker runtime (Node vs Cloudflare Cron), dead-letter handling, and observability. |
| Follow-up Engine | **Ready with Modifications** | `followup_sequences`, `followup_steps`, `follow_up_tasks`, `suppression_list`, and `computeRetryBackoffMinutes` exist; needs pipeline/scheduler wiring. |
| Lead Memory | **Not Ready** | Only `conversations` & `conversation_messages` exist; no structured `lead_memory` table or summarization pipeline. |
| Business Knowledge Base | **Not Ready** | `knowledge_documents` & Storage RLS work, but binary PDF/DOCX text extraction and chunked retrieval are missing. |
| Campaign Management | **Ready with Modifications** | `campaigns` & `campaign_enrollments` exist in `20261211`, but live outbound dispatch & analytics aggregation need completion. |
| Admin/Client Communication | **Ready** | `workspace_notifications`, `client_change_requests`, and `business_dna_profiles` / `versions` are persisted and verified. |
| AI Agent APIs | **Ready with Modifications** | Phase 3.1/3.2 secured DNA & qualification; still needs `AI Receptionist` agent, `unqualified` booking edge fix, and pipeline `ai_agent_executions` persistence. |
| Analytics | **Ready with Modifications** | `funnel_views`, `qualification_results`, `visitor_sessions` exist; needs indexed materialized/aggregated queries and pagination. |

---

## L. Recommended Remediation Plan (Ordered Modules)

1. **Module R1 — Observability, Error Integrity & Auth Hardening (Risk: Low)**
   - **Problem:** No `X-Request-Id` tracing, swallowed `.catch(() => null)` DB writes, concurrent 401 refresh race, and missing auth/API rate limiting.
   - **Affected Files:** `worker/src/app.ts`, `worker/src/platform-routes.ts`, `src/ui/App.tsx`.
   - **Proposed Correction:** Add Hono request-ID middleware, structured error logging, refresh-token promise mutex in `src/ui/App.tsx`, and rate limiting on `/auth/*` and `/ai-agents/*`.
   - **Acceptance Criteria:** Every request/error logs a `requestId`; concurrent 401s trigger exactly 1 refresh call; DB errors surface cleanly.

2. **Module R2 — Storage Compensation & Document Text Extraction (Risk: Medium)**
   - **Problem:** Binary PDF/DOCX uploads store placeholder text and can orphan Storage objects on DB failure.
   - **Affected Files:** `worker/src/app.ts` (`POST /documents`), `packages/platform/`.
   - **Proposed Correction:** Add compensating Storage delete on DB insert failure and extract text (PDF/DOCX) into `knowledge_documents.content` (or async processing queue).
   - **Acceptance Criteria:** Uploading a PDF/DOCX populates searchable text in `knowledge_documents.content`; failed DB writes leave zero orphaned objects.

3. **Module R3 — Phase 3.3 Agent & Pipeline Completion (Risk: Medium)**
   - **Problem:** Missing 9th agent (`AI Receptionist`), `unqualified` leads reaching `booking_assistant` on `booking_intent`, and unpersisted `/ai-agents/pipeline/run` step traces.
   - **Affected Files:** `packages/ai-agents/src/`, `worker/src/platform-routes.ts`, `supabase/migrations/` (extend `ai_agent_executions` with `dna_version`, `status`, `retry_count`).
   - **Acceptance Criteria:** All 9 agents registered & tested; unqualified leads never reach `booking_assistant`; pipeline runs persist full execution traces.

4. **Module R4 — Phase 4 Schema Foundation (`workflows`, `lead_memory`, Lead Assignment & Deduplication) (Risk: Medium)**
   - **Problem:** No generalized `workflows` table, no `lead_memory` table, duplicated `lead_activities` vs `lead_activity_logs`, and no transactional lead-routing/assignment RPC.
   - **Affected Files:** New ordered migration in `supabase/migrations/`, `packages/contracts/src/index.ts`.
   - **Acceptance Criteria:** Non-destructive migration adds `workflows`, `lead_memory`, `leads.assigned_to` + indexes & RLS; legacy activity tables reconciled.

5. **Module R5 — CI/CD & Modular Backend Refactor (Risk: Low–Medium)**
   - **Problem:** `worker/src/app.ts` monolith (~6k LOC); `.github/workflows/ci.yml` omits Phase 3.1/3.2 & Playwright E2E and runs stale `agents_and_automations.test.ts`.
   - **Affected Files:** `.github/workflows/ci.yml`, `package.json`, `worker/src/app.ts` (split into domain route modules).
   - **Acceptance Criteria:** CI gates all Phase 1–3.2 + Playwright suites; `app.ts` split into clean domain routers without breaking contracts.
