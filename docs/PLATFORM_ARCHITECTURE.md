# Buildicy Platform Architecture

## Overview
Buildicy is a multi-tenant **AI Funnel System + Lead Booking System** built on:
- **Frontend:** React 19, Vite 7, TanStack React Query 5 (`src/ui/`)
- **Backend API:** Hono 4 on Cloudflare Workers (`worker/src/cloudflare.ts`) and Node.js (`worker/src/index.ts`)
- **Database & Auth:** Supabase PostgreSQL with Row-Level Security (`supabase/migrations/`)
- **Shared Packages (`packages/`):**
  - `packages/contracts` — Canonical Zod schemas and domain types
  - `packages/platform` — Module registry, 3-tier package entitlements (`starter`, `growth`, `scale`), Business DNA analyzer
  - `packages/workflow-core` — 15-stage canonical lead lifecycle state machine, deterministic scoring, leakage detector
  - `packages/ai-core` — Provider-neutral `AIProvider` interface + `generateValidated` schema gate
  - `packages/ai-agents` — Independent 8-agent architecture (prompts, schemas, tools, policies, orchestration)
  - `packages/automations` — Persistent trigger, policy, workflow, retry, and monitoring engine

## Domain Boundaries
1. **Identity & Workspace Management** — Supabase Auth + `workspace_memberships` + `roles`/`permissions` + `is_demo` isolation.
2. **Business DNA & Knowledge** — Structured, versioned, workspace-approved business context + `knowledge_documents`.
3. **Channel Integrations** — Website pixel/forms, WhatsApp Business Cloud API, Email (Resend), Calendar (Google Calendar OAuth / Manual mode), extensible CRM adapters.
4. **Funnel & Campaign Management** — Inbound funnels and outbound campaigns (requiring explicit client approval).
5. **Visitor Tracking & Lead Capture** — Anonymous session/event ingestion linked to a `lead` only upon consented identification.
6. **AI Agents Engine** — 8 specialized agents with strict schema validation and tool boundaries.
7. **Automation Engine** — Durable `workflow_executions` + `scheduled_actions` with consent, opt-out, quiet hours, frequency caps, and exponential backoff.
8. **Lead Booking & No-Show Recovery** — Mode A (Connected Calendar) and Mode B (Manual Confirmation), plus verified no-show recovery.
9. **Human Handover** — `waiting_human` conversation state, AI pause, employee tasks, and safe AI resume.
10. **Admin & Client Portals** — Unified backend APIs and role-based enforcement (`platform_admin` vs `workspace_*`).
