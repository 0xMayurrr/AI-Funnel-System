# PHASE 3 — AI AGENT INTELLIGENCE & ORCHESTRATION
## Complete Engineering Audit & Runtime Verification Report

**Project:** Buildicy AI Funnel System  
**Phase:** 3 (Audit-First Assessment)  
**Date:** 2026-12-15  
**Scope:** Internal AI agents, Business DNA context injection, LangGraph orchestration, structured I/O validation, AI provider & failure handling, execution persistence, workspace isolation, and Phase 1/2 regression verification.  
**External Integrations:** Excluded per Phase 3 scope (no WhatsApp Cloud API, Meta Lead Ads, email delivery, external calendars, or CRM dispatch enabled).

---

## A. Executive Summary

**Overall Phase 3 Readiness:** **PARTIAL — Not Ready for Phase 4 / Production AI Orchestration**

### What Is Working
- **Core Agent & LangGraph Scaffolding:** 8 agents are registered in `packages/ai-agents/src/index.ts`, wired into `@langchain/langgraph/web` `StateGraph` workflows (`packages/ai-agents/src/orchestration/orchestrator.ts` and `pipeline-graph.ts`), and pass deterministic and mocked-provider tests.
- **Structured Output Validation:** `generateValidated` in `packages/ai-core/src/index.ts` enforces `provider.capabilities(model).structuredOutput` and parses responses with `zod` (`request.outputSchema.parse(result.output)`), rejecting malformed or schema-violating outputs.
- **Deterministic Safety Guardrails:** Individual agents enforce hard deterministic pre-checks for opt-outs (`conversation-assistant.ts`, `follow-up-strategy.ts`, `no-show-recovery.ts`), human handover keywords (`conversation-assistant.ts`), follow-up attempt caps (`attemptsSoFar >= 5`), and verified no-show / attempt limits (`verifiedNoShow`, `attemptNumber > 3`).
- **Workspace Execution Isolation:** `GET /api/v1/ai-agents/executions` and `POST /api/v1/ai-agents/:agentName/run` enforce workspace scoping; cross-workspace execution leakage is prevented (verified in `tests/phase3_agent_audit.test.ts`).
- **Phase 1 & Phase 2 Integrity:** TypeScript typecheck (`tsc -b`), all 48 Phase 1–3 unit/API tests, and all 7 Playwright E2E regression tests (`phase1c.spec.ts` + `phase2.spec.ts`) pass.

### What Is Partially Working
- **AI Provider Execution & Fallbacks:** Five agents (`business-analysis`, `funnel-strategy`, `conversation-assistant`, `follow-up-strategy`, `no-show-recovery`) call `generateValidated` when `ctx.provider && ctx.dnaApproved`, but catch provider exceptions and silently return deterministic fallbacks without recording failure or retry telemetry.
- **Single-Agent Execution Persistence:** `POST /api/v1/ai-agents/:agentName/run` (`worker/src/platform-routes.ts:272-318`) persists successful runs, but omits `dna_version`, `status`, `error_details`, `retry_count`, `started_at`, and `completed_at`, swallows DB errors with `.catch(() => null)`, and does not persist failed runs.

### What Is Broken or Missing
- **Missing 9th Agent (`AI Receptionist Agent`):** Only 8 agents exist in `packages/ai-agents/src/agents/`, `AGENT_REGISTRY`, and `AGENT_RUNNERS`. Chat receptionist duties are partially overlapped by `conversation-assistant`.
- **Phase 2 Engine Disconnected from Orchestration:** `buildLeadPipelineGraph` (`packages/ai-agents/src/orchestration/pipeline-graph.ts:97-158`) still calls legacy Phase 1 `runLeadQualificationAgent` (parses `$` only, not `₹`/lakh/crore; ignores `target_locations` and `offerings`) and `runLeadScoringAgent` (ignores `service_fit`, `location_fit`, and `completeness`), rather than Phase 2's `evaluateLeadWithBusinessDna` (`packages/ai-core/src/dna-qualification.ts`).
- **Unqualified Leads Can Reach Booking:** `pipeline-graph.ts:263-266` routes to `booking_assistant` whenever `state.conversation?.booking_intent` is true, even if `qualification.classification === 'unqualified'`.
- **Pipeline Runs Not Persisted:** `POST /api/v1/ai-agents/pipeline/run` (`worker/src/platform-routes.ts:203-270`) does not write any records to `ai_agent_executions` or `memoryAgentExecutions`.
- **Business DNA Versioning & Missing-DNA Bypass:**
  - `assertAgentPolicy` (`packages/ai-agents/src/policies/guardrails.ts:24-30`) checks `ctx.businessDna && !ctx.dnaApproved`, allowing execution when `ctx.businessDna` is `undefined`.
  - `buildActorAgentContext` (`worker/src/platform-routes.ts:168-201`) reads `business_dna_profiles` instead of `business_dna_versions`: submitting a pending edit (`client_approved: true`) allowed `lead-qualification` to return HTTP `201`, while `client_approved: false` threw an uncaught `assertAgentPolicy` error (HTTP `500`) instead of falling back to the last approved `v1` snapshot or returning `4xx`.
- **Live AI Provider Blocked (429):** `.env` resolves to OpenAI (`gpt-4o-mini`), which currently returns HTTP `429` (`AI provider temporary failure (429)`), blocking live LLM verification.

---

## B. Nine-Agent Status Matrix

| Agent | Implemented | Independently Tested | Orchestrated | DNA Integrated | Persistent Execution | Status |
|---|---|---|---|---|---|---|
| 1. Business Analysis Agent | Yes (`packages/ai-agents/src/agents/business-analysis.ts`) | Yes (Deterministic & Mocked) | Yes (`runOnboardingPipelineGraph`) | N/A (Generates DNA draft; `requires_client_approval: true`) | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |
| 2. Funnel Strategy Agent | Yes (`packages/ai-agents/src/agents/funnel-strategy.ts`) | Yes (Deterministic) | Yes (`runOnboardingPipelineGraph`) | Partial (reads `ctx.businessDna`, no `v1` snapshot pinning) | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |
| 3. AI Receptionist Agent | No (Not implemented as a distinct agent) | No | No | No | No | **FAIL** |
| 4. Lead Qualification Agent | Yes (`packages/ai-agents/src/agents/lead-qualification.ts`) | Yes (Deterministic) | Yes (`runLeadPipelineGraph`) | Partial (legacy `$`-only parser; disconnected from Phase 2 `evaluateLeadWithBusinessDna`) | Partial (single-run only; pipeline unpersisted) | **FAIL** |
| 5. Lead Scoring Agent | Yes (`packages/ai-agents/src/agents/lead-scoring.ts`) | Yes (Deterministic only) | Yes (`runLeadPipelineGraph`) | Partial (no `service_fit`, `location_fit`, or `completeness`) | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |
| 6. Conversation Assistant Agent | Yes (`packages/ai-agents/src/agents/conversation-assistant.ts`) | Yes (Deterministic & Mocked) | Yes (`runLeadPipelineGraph`, edge bug on `booking_intent`) | Partial (ignores pending vs approved `v1` snapshot) | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |
| 7. Follow-up Strategy Agent | Yes (`packages/ai-agents/src/agents/follow-up-strategy.ts`) | Yes (Deterministic) | Yes (`runLeadPipelineGraph`, `runRecoveryPipelineGraph`) | Partial | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |
| 8. Booking Assistant Agent | Yes (`packages/ai-agents/src/agents/booking-assistant.ts`) | Yes (Deterministic only; pre-existing `tests/agents_and_automations.test.ts:97` fails without `requestedSlot`) | Yes (`runLeadPipelineGraph`) | Partial | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |
| 9. No-show Recovery Agent | Yes (`packages/ai-agents/src/agents/no-show-recovery.ts`) | Yes (Deterministic) | Yes (`runRecoveryPipelineGraph`) | Partial | Partial (single-run only; pipeline unpersisted) | **PARTIAL** |

---

## C. Architecture Findings

1. **LangGraph Orchestration (`packages/ai-agents/src/orchestration/`):**
   - `orchestrator.ts` defines `buildAgentExecutionGraph()` (`policy_guard` → `thinking_budget_router` → agent node → `finalize_record`) using `@langchain/langgraph/web` `StateGraph`.
   - `pipeline-graph.ts` defines three graphs: `buildLeadPipelineGraph()`, `buildOnboardingPipelineGraph()`, and `buildRecoveryPipelineGraph()`.
   - In `buildLeadPipelineGraph()`, `conversation_assistant`'s conditional edge (`pipeline-graph.ts:263-266`) routes to `booking_assistant` when `state.conversation?.booking_intent` is true regardless of `qualification.classification`, allowing unqualified leads to reach booking.
2. **Agent Dependencies & Phase 2 Disconnect:**
   - `lead-qualification.ts` and `lead-scoring.ts` are legacy Phase 1 implementations. Phase 2's industry-agnostic `evaluateLeadWithBusinessDna` (`packages/ai-core/src/dna-qualification.ts`) is wired into `/api/v1/leads/:id/qualify`, but is **not** invoked by `lead-qualification.ts` or `buildLeadPipelineGraph()`.
3. **Business DNA Context Injection (`worker/src/platform-routes.ts:168-201`, `guardrails.ts:24-30`):**
   - `buildActorAgentContext` queries `business_dna_profiles` (`status, dna_payload`) instead of `business_dna_versions`, so pending client edits (`submitted_for_review`) do not resolve to the last valid approved snapshot (`v1`).
   - `assertAgentPolicy` (`guardrails.ts:24-30`) skips the approval check when `ctx.businessDna` is `undefined`.
4. **AI Provider Architecture (`worker/src/ai-provider.ts`):**
   - `resolveAIProviderCredentials` supports `openai`, `openrouter`, `anthropic`, `gemini`, `groq`, and `openai-compatible` with `withRetry`, `AbortSignal.timeout`, and JSON extraction.
   - Live check against `.env` (`kind: 'openai'`, `defaultModel: 'gpt-4o-mini'`, `hasKey: true`) failed with `AI provider temporary failure (429)`.
   - Agents wrap `generateValidated` in `try/catch` and silently fall back to deterministic logic, hiding provider outages from execution records.
5. **Execution Persistence (`worker/src/platform-routes.ts:203-318`):**
   - `POST /ai-agents/pipeline/run` returns `201` with graph output but writes zero records to `ai_agent_executions` or `memoryAgentExecutions`.
   - `POST /ai-agents/:agentName/run` records successful runs without `dna_version`, `status`, `error_details`, `retry_count`, `started_at`, or `completed_at`, and does not record failed runs.

---

## D. Test Results

| Test Category | Passed | Failed | Blocked | Execution Mode & Evidence |
|---|---:|---:|---:|---|
| TypeScript Typecheck (`npm run typecheck`) | 1 | 0 | 0 | Deterministic (`tsc -b --pretty`, exit code 0) |
| Phase 3 Agent Audit (`tests/phase3_agent_audit.test.ts`) | 6 | 0 | 0 | Deterministic + Mocked `AIProvider` + Demo API |
| Phase 2 Regression (`tests/phase2_dna_qualification.test.ts`) | 4 | 0 | 0 | Deterministic + Demo API |
| Phase 1 Core Regression (`tests/phase1_core_platform.test.ts`) | 5 | 0 | 0 | Demo API + Migration check |
| Core API, Security, Lifecycle, Recovery, Contracts, Workflow | 33 | 0 | 0 | Unit + Demo API (`tests/api.test.ts`, `security_and_e2e.test.ts`, `workspace_lifecycle.test.ts`, `schema_repair.test.ts`, `recovery_platform.test.ts`, `contracts.test.ts`, `workflow.test.ts`) |
| Pre-existing Agent Suite (`tests/agents_and_automations.test.ts`) | 3 | 1 | 0 | Subtest 1 failed at `tests/agents_and_automations.test.ts:97` (`bookingManual.output.booking_status_to_set === 'pending'` when `requestedSlot` omitted); run exited early during audit |
| Live AI Provider (`generateValidated` with `.env` OpenAI) | 0 | 0 | 1 | **BLOCKED**: HTTP `429` (`AI provider temporary failure (429)`) |
| Playwright E2E (`tests/e2e/phase1c.spec.ts` & `phase2.spec.ts`) | 7 | 0 | 0 | Isolated Chromium against `PORT=8799` / `VITE=5179` (`DEMO_MODE=true`) |

### Commands Executed
```powershell
npm run typecheck; if ($?) { node --import tsx --test tests/phase3_agent_audit.test.ts tests/phase2_dna_qualification.test.ts tests/phase1_core_platform.test.ts tests/api.test.ts tests/security_and_e2e.test.ts tests/workspace_lifecycle.test.ts tests/schema_repair.test.ts tests/recovery_platform.test.ts tests/contracts.test.ts tests/workflow.test.ts }
# Result: 48 passed, 0 failed (exit code 0)

npx playwright test tests/e2e/phase1c.spec.ts tests/e2e/phase2.spec.ts --reporter=list
# Result (against PORT=8799, VITE=5179, DEMO_MODE=true): 7 passed (2.2m), 0 failed
```

---

## E. Issues and Recommendations

1. **[HIGH] Missing 9th Agent (`AI Receptionist Agent`)**
   - **Affected Component:** Agent Registry & Runtime (`packages/ai-agents/src/`)
   - **Exact Source File:** `packages/ai-agents/src/index.ts`, `packages/ai-agents/src/orchestration/orchestrator.ts`
   - **Root Cause:** Only 8 agents are defined and registered; chat receptionist enquiry handling is partially merged into `conversation-assistant.ts`.
   - **Reproduction Steps:** Inspect `getAgentRegistry()` (verified in `tests/phase3_agent_audit.test.ts` subtest 1: returns 8 items).
   - **Recommended Solution:** Implement `ai-receptionist` agent (chat-only) with approved Business DNA FAQ/service retrieval and human-handover escalation, register it in `AGENT_REGISTRY` and `AGENT_RUNNERS`, and wire it into `buildLeadPipelineGraph` before qualification/conversation.
   - **Dependencies:** Approved Business DNA snapshot retrieval.

2. **[HIGH] Phase 2 Qualification & Scoring Disconnected from Agent Pipeline**
   - **Affected Component:** Lead Qualification & Scoring Agents / Pipeline
   - **Exact Source File:** `packages/ai-agents/src/agents/lead-qualification.ts`, `packages/ai-agents/src/agents/lead-scoring.ts`, `packages/ai-agents/src/orchestration/pipeline-graph.ts:97-158`
   - **Root Cause:** `pipeline-graph.ts` still invokes legacy Phase 1 `runLeadQualificationAgent` (`$`-only regex, no location/service matching) and `runLeadScoringAgent` instead of Phase 2's `evaluateLeadWithBusinessDna` (`packages/ai-core/src/dna-qualification.ts`).
   - **Reproduction Steps:** Run `runLeadPipelineGraph` with INR lakh/crore budget or location exclusion; Phase 2 rules in `dna_payload` are not applied identically to `/api/v1/leads/:id/qualify`.
   - **Recommended Solution:** Delegate `lead-qualification` and `lead-scoring` agent execution to `evaluateLeadWithBusinessDna` so API and agent pipeline share one deterministic + DNA-versioned engine.
   - **Dependencies:** `packages/ai-core/src/dna-qualification.ts`.

3. **[HIGH] Unqualified Leads Route to Booking Assistant on `booking_intent`**
   - **Affected Component:** LangGraph Lead Pipeline Conditional Edge
   - **Exact Source File:** `packages/ai-agents/src/orchestration/pipeline-graph.ts:263-266`
   - **Root Cause:** Edge condition checks `state.conversation?.booking_intent` without checking `state.qualification?.classification !== 'unqualified'`.
   - **Reproduction Steps:** Verified in `tests/phase3_agent_audit.test.ts` subtest 6 (`budgetNumeric: 200_000`, `minimumBudget: 1_000_000`, `latestMessage: 'I want to book a viewing'` -> `qualification.classification === 'unqualified'`, yet `nextStep === 'booking'` and `booking` is populated).
   - **Recommended Solution:** Guard the `booking` edge so `unqualified` leads route to `follow_up_strategy` or `end`, never `booking_assistant`.
   - **Dependencies:** None.

4. **[HIGH] Pipeline Executions Not Persisted & Missing Execution Telemetry**
   - **Affected Component:** AI Agent Execution Persistence
   - **Exact Source File:** `worker/src/platform-routes.ts:203-318`
   - **Root Cause:** `POST /ai-agents/pipeline/run` never writes to `ai_agent_executions` or `memoryAgentExecutions`. `POST /ai-agents/:agentName/run` omits `dna_version`, `status`, `error_details`, `retry_count`, `started_at`, and `completed_at`, does not persist failed runs, and swallows DB errors with `.catch(() => null)`.
   - **Reproduction Steps:** Verified in `tests/phase3_agent_audit.test.ts` subtest 5 (`POST /api/v1/ai-agents/pipeline/run` returns `201`, but `GET /api/v1/ai-agents/executions` count does not increase).
   - **Recommended Solution:** Persist every pipeline step and single-agent run (both success and failure) with `dna_version`, `status`, `retry_count`, `error_details`, and timestamps.
   - **Dependencies:** `ai_agent_executions` table schema.

5. **[HIGH] Business DNA Versioning & Missing-DNA Policy Bypass**
   - **Affected Component:** Agent Policy Guardrails & Context Builder
   - **Exact Source File:** `packages/ai-agents/src/policies/guardrails.ts:24-30`, `worker/src/platform-routes.ts:168-201`
   - **Root Cause:** `assertAgentPolicy` checks `ctx.businessDna && !ctx.dnaApproved` (allowing `undefined` DNA), and `buildActorAgentContext` reads `business_dna_profiles` instead of the latest approved snapshot in `business_dna_versions`. Unapproved DNA throws an uncaught error yielding HTTP `500`.
   - **Reproduction Steps:** Verified in `tests/phase3_agent_audit.test.ts` subtest 6 (`PUT /api/v1/business-dna` with `client_approved: false` causes `POST /api/v1/ai-agents/lead-qualification/run` to return HTTP `500`; with `client_approved: true` it returns `201` despite pending admin approval).
   - **Recommended Solution:** Resolve the latest active approved snapshot from `business_dna_versions`, fail closed with HTTP `400`/`409` if no approved snapshot exists or approval is revoked, and disallow `undefined` `businessDna` for DNA-dependent agents.
   - **Dependencies:** `business_dna_versions` table.

6. **[MEDIUM] Silent Provider Fallback Masks Failures & Live OpenAI Key Rate-Limited (429)**
   - **Affected Component:** Agent Provider Error Handling & `.env` OpenAI Credential
   - **Exact Source File:** `packages/ai-agents/src/agents/business-analysis.ts`, `funnel-strategy.ts`, `conversation-assistant.ts`, `follow-up-strategy.ts`, `no-show-recovery.ts`, `worker/src/ai-provider.ts`
   - **Root Cause:** Agents catch `generateValidated` errors and return deterministic fallbacks without surfacing `provider_failed` / `retry_count` metadata; `.env` OpenAI key currently returns HTTP `429`.
   - **Reproduction Steps:** Live `generateValidated` call against `.env` OpenAI returned `AI provider temporary failure (429)`.
   - **Recommended Solution:** Record provider error/fallback metadata in execution traces and provision a valid, non-rate-limited LLM key (or fallback provider) for live verification.
   - **Dependencies:** External AI provider quota/key.

7. **[LOW] Pre-existing Booking Assistant Test Mismatch**
   - **Affected Component:** Booking Assistant Test Expectation
   - **Exact Source File:** `tests/agents_and_automations.test.ts:97`, `packages/ai-agents/src/agents/booking-assistant.ts`
   - **Root Cause:** `booking-assistant.ts` returns `booking_status_to_set: 'pending'` only when `requestedSlot` is provided; `tests/agents_and_automations.test.ts:97` omits `requestedSlot` and asserts `'pending'`.
   - **Reproduction Steps:** Run `node --import tsx --test tests/agents_and_automations.test.ts`.
   - **Recommended Solution:** Align `booking-assistant.ts` or the test fixture after confirming whether slotless manual requests should set `'pending'`.
   - **Dependencies:** None.

---

## F. Phase 3 Readiness

| Component | Classification | Rationale |
|---|---|---|
| Structured I/O & Zod Validation (`ai-core`) | **PASS** | `generateValidated` rejects malformed JSON/schema violations in unit tests. |
| Workspace Isolation (Executions API) | **PASS** | Cross-workspace execution reads blocked (`tests/phase3_agent_audit.test.ts`). |
| Individual Agents (8 existing) | **PARTIAL** | Execute deterministically & with mocked providers; `lead-qualification` & `lead-scoring` lag behind Phase 2; `booking-assistant` test mismatch at line 97. |
| AI Receptionist Agent (9th agent) | **FAIL** | Not implemented as a separate registered agent. |
| LangGraph Orchestration & Handoffs | **PARTIAL** | Graphs execute, but `booking_intent` routes unqualified leads to booking and Phase 2 engine is disconnected. |
| Business DNA Snapshot Injection | **FAIL** | Reads `business_dna_profiles` instead of `business_dna_versions`; `undefined` DNA bypasses guard; unapproved DNA throws HTTP `500`. |
| Execution Persistence & Traceability | **FAIL** | `/ai-agents/pipeline/run` does not persist; single-agent runs omit `dna_version`, `status`, `retry_count`, and failures. |
| Live AI Provider Execution | **BLOCKED** | `.env` OpenAI key returns HTTP `429` (`AI provider temporary failure (429)`). |
| Phase 1 & Phase 2 Regression Suites | **PASS** | 48/48 unit/API tests + 7/7 Playwright E2E tests pass. |
