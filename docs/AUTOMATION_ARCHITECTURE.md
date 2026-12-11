# Buildicy Automation Architecture

## Execution Lifecycle
`Trigger -> Validate -> Policy & Permission Check -> Load Context -> Execute Agent -> Validate Output -> Execute Permitted Action -> Persist Result -> Schedule Next Step -> Monitor Outcome`

## Safeguards & Policies (`packages/automations/src/policies/`)
1. **Consent & Opt-Out Gate:** Blocks outbound/follow-up dispatch if `opted_out === true` or channel consent is absent.
2. **Quiet Hours:** Defers non-urgent outbound messages outside workspace business hours.
3. **Frequency Cap:** Limits outbound follow-ups per lead within a rolling 24h/7d window.
4. **Stop Conditions:** Halts sequences when a lead replies, books a confirmed appointment, opts out, or enters `waiting_human`.
5. **Idempotency & Retries:** Every `scheduled_actions` row has a unique `(workspace_id, idempotency_key)` and exponential backoff up to `MAX_ACTION_ATTEMPTS`, transitioning to `failed` (dead-letter) for Admin retry.
6. **Demo Isolation:** Workspaces with `is_demo = true` or `DEMO_MODE = 'true'` log simulated deliveries and never invoke live external messaging or calendar APIs.
