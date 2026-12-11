# Buildicy AI Agent Architecture

## Design Principles
- **Isolation:** Every agent lives in `packages/ai-agents/src/agents/<agent-name>/` with its own versioned prompt, Zod input/output schemas, policy checks, and deterministic fallback/validation.
- **No Arbitrary Side Effects:** Agents return structured proposals (`recommended_actions`, `extracted_fields`, `next_action`); backend services and the Automation Engine authorize and persist mutations.
- **Traceability:** Every invocation is recorded with `agent_name`, `prompt_version`, `model`, `input_tokens`, `output_tokens`, `latency_ms`, `confidence`, and `validation_status`.

## Agent Inventory
1. **Business Analysis Agent (`business-analysis`)** — Extracts structured Business DNA from website/document text, detects gaps/conflicts, never self-approves.
2. **Funnel Strategy Agent (`funnel-strategy`)** — Generates inbound/outbound funnel & campaign configurations from approved Business DNA; requires client approval for outbound activation.
3. **Lead Qualification Agent (`lead-qualification`)** — Evaluates prospects against workspace-configurable, industry-agnostic criteria with evidence & missing info.
4. **AI Lead Scoring Agent (`lead-scoring`)** — Computes explainable 0–100 score, category, positive/risk signals, missing info, and next action.
5. **Conversation Assistant Agent (`conversation-assistant`)** — Handles inbound & outbound prospect replies using approved Business DNA, detects objections & handover triggers.
6. **Follow-up Strategy Agent (`follow-up-strategy`)** — Recommends contextual follow-up timing, channel, and copy while respecting quiet hours, frequency caps, and stop conditions.
7. **Booking Assistant Agent (`booking-assistant`)** — Handles slot offers (Mode A) or preferred-time capture (Mode B), never inventing availability or marking pending requests confirmed.
8. **No-Show Recovery Agent (`no-show-recovery`)** — Generates contextual recovery outreach for verified no-show appointments without repetitive spamming.
