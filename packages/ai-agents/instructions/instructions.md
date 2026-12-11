# Buildicy AI Agents Orchestration Guide

This directory holds the authoritative `instructions.md` specification for each of the 8 Buildicy AI agents orchestrated via `@langchain/langgraph`.

## LangGraph Orchestration Topologies

1. **Single-Agent Execution (`executeAgent`)**:
   - `START -> policy_guard -> thinking_budget_router -> <agent_node> -> finalize_record -> END`
   - Enforces call depth limits, opt-out checks, and Business DNA approval gates before calibrating thinking effort and executing the agent.
2. **Lead Conversion Pipeline (`runLeadPipelineGraph`)**:
   - `START -> policy_guard -> lead-qualification -> lead-scoring -> (conversation-assistant | booking-assistant | follow-up-strategy) -> END`
   - Automatically halts outbound automation on opt-out or human handover requests.
3. **Workspace Onboarding Pipeline (`runOnboardingPipelineGraph`)**:
   - `START -> policy_guard -> business-analysis -> (funnel-strategy | END)`
   - Extracts Business DNA first and only generates funnel strategy when requested or DNA is approved.
4. **No-Show Recovery Pipeline (`runRecoveryPipelineGraph`)**:
   - `START -> policy_guard -> no-show-recovery -> (follow-up-strategy | END)`
   - Verifies confirmed no-show and suppression rules before scheduling follow-up cadence.

## Thinking Efficiency Calibration

| Effort | Token Budget | Max Output | Typical Use |
| :--- | :--- | :--- | :--- |
| `minimal` | `0` | `700` | Deterministic checks, strict slot verification, opt-out short-circuits |
| `low` | `512` | `1024` | Short follow-up copy, simple no-show reschedule prompts |
| `medium` | `2048` | `2048` | Standard lead qualification, conversational replies |
| `high` | `6144` | `4096` | Multi-document Business DNA extraction, funnel architecture, complex objections |

## Plug-and-Play Provider Abstraction

The runtime provider factory (`createAIProvider`) automatically routes requests across **OpenAI**, **OpenRouter**, **Anthropic Claude**, **Google Gemini**, and custom OpenAI-compatible endpoints based on API key prefix, env vars, or `AI_PROVIDER_CODE`, translating `ThinkingProfile` to each provider's native reasoning controls.
