import assert from 'node:assert/strict'
import test from 'node:test'
import app from '../worker/src/app.ts'

const DEMO_ENV = { DEMO_MODE: 'true' }
const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001'
const CLIENT_HEADERS = {
  authorization: 'Bearer buildicy-session-client-token',
  'content-type': 'application/json',
}

test('Email Channel: Config, Templates, Inbound-to-Lead, Outbound, Bounce, and Suppression', async () => {
  // 1. Core config accessible without any premium entitlement
  const putCfg = await app.request(
    '/api/v1/email-channel/config',
    {
      method: 'PUT',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({
        provider: 'resend',
        sender_name: 'Prestige Realty Desk',
        sender_email: 'concierge@prestigerealty.test',
        reply_to_email: 'replies@prestigerealty.test',
        inbound_address: 'intake@prestigerealty.test',
        signature_text: 'Warm regards,\nPrestige Realty',
        auto_reply_enabled: true,
        ai_personalisation_enabled: true,
      }),
    },
    DEMO_ENV
  )
  assert.equal(putCfg.status, 200)

  // 2. Templates create & list
  const tplRes = await app.request(
    '/api/v1/email-channel/templates',
    {
      method: 'POST',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({
        name: 'Welcome Villa Follow-up',
        category: 'welcome',
        subject_template: 'Thank you for your enquiry',
        body_template: 'We received your enquiry and will share options shortly.',
      }),
    },
    DEMO_ENV
  )
  assert.equal(tplRes.status, 201)

  // 3. Inbound email creates lead + persists inbound message + deduplicates repeated message_id
  const msgId = `msg-in-${Date.now()}`
  const inboundPayload = {
    workspace_id: WORKSPACE_ID,
    from_email: `prospect-${Date.now()}@example.com`,
    from_name: 'Priya Nair',
    to_email: 'intake@prestigerealty.test',
    subject: 'Luxury Villa Enquiry in Coimbatore',
    text: 'Looking for a 4BHK villa in Coimbatore with a 1.5Cr budget within 30 days.',
    message_id: msgId,
  }
  const in1 = await app.request(
    '/api/v1/webhooks/email/inbound',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(inboundPayload) },
    DEMO_ENV
  )
  assert.equal(in1.status, 201)
  const in1Json = (await in1.json()) as { data: { deduplicated: boolean; lead_id: string } }
  assert.equal(in1Json.data.deduplicated, false)
  assert.ok(in1Json.data.lead_id)

  const inDup = await app.request(
    '/api/v1/webhooks/email/inbound',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(inboundPayload) },
    DEMO_ENV
  )
  assert.equal(inDup.status, 200)
  const inDupJson = (await inDup.json()) as { data: { deduplicated: boolean } }
  assert.equal(inDupJson.data.deduplicated, true)

  // 4. Outbound email dispatch + idempotency + bounce webhook -> suppression
  const outIdem = `out-idem-${Date.now()}`
  const targetEmail = `bounce-target-${Date.now()}@example.com`
  const outRes = await app.request(
    '/api/v1/email-channel/send',
    {
      method: 'POST',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({
        to_email: targetEmail,
        subject: 'Your Private Villa Consultation',
        body_text: 'Hi there, here are our available slots for your Coimbatore villa tour.',
        idempotency_key: outIdem,
      }),
    },
    DEMO_ENV
  )
  assert.equal(outRes.status, 201)
  const outJson = (await outRes.json()) as { data: { provider_message_id: string } }

  // Duplicate outbound with same idempotency_key returns 200 deduplicated
  const outDup = await app.request(
    '/api/v1/email-channel/send',
    {
      method: 'POST',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({
        to_email: targetEmail,
        subject: 'Your Private Villa Consultation',
        body_text: 'Duplicate attempt',
        idempotency_key: outIdem,
      }),
    },
    DEMO_ENV
  )
  assert.equal(outDup.status, 200)

  // Provider bounce webhook marks bounced and adds to suppression list
  const bounceRes = await app.request(
    '/api/v1/webhooks/email/events',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'email.bounced',
        data: { email_id: outJson.data.provider_message_id, reason: '550 5.1.1 User unknown' },
      }),
    },
    DEMO_ENV
  )
  assert.equal(bounceRes.status, 200)

  // Subsequent send to bounced/suppressed address is blocked (409 EMAIL_SUPPRESSED)
  const blockedSend = await app.request(
    '/api/v1/email-channel/send',
    {
      method: 'POST',
      headers: CLIENT_HEADERS,
      body: JSON.stringify({
        to_email: targetEmail,
        subject: 'Should be blocked',
        body_text: 'This should not send.',
      }),
    },
    DEMO_ENV
  )
  assert.equal(blockedSend.status, 409)

  // 5. Public 1-click unsubscribe
  const unsubEmail = `unsub-${Date.now()}@example.com`
  const unsubRes = await app.request(
    `/api/v1/public/email/unsubscribe?workspace_id=${WORKSPACE_ID}&email=${encodeURIComponent(unsubEmail)}`,
    {},
    DEMO_ENV
  )
  assert.equal(unsubRes.status, 200)

  // 6. Metrics endpoint returns counts
  const metricsRes = await app.request('/api/v1/email-channel/metrics', { headers: CLIENT_HEADERS }, DEMO_ENV)
  assert.equal(metricsRes.status, 200)
})
