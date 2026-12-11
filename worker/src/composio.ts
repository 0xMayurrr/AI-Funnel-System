export interface ComposioEnv {
  COMPOSIO_API_KEY?: string
  COMPOSIO_BASE_URL?: string
  APP_ORIGIN?: string
}

export interface ComposioToolkitDefinition {
  channelId: string
  toolkitSlug: string
  displayName: string
  category: 'crm' | 'calendar' | 'messaging' | 'social' | 'email'
  description: string
}

export interface ComposioAccountSummary {
  id: string
  toolkitSlug: string
  status: 'ACTIVE' | 'INITIATED' | 'INACTIVE' | 'EXPIRED' | 'FAILED'
  createdAt: string
  mode: 'composio_live' | 'demo_simulated'
}

export const COMPOSIO_TOOLKITS: ComposioToolkitDefinition[] = [
  {
    channelId: 'google_calendar',
    toolkitSlug: 'googlecalendar',
    displayName: 'Google Calendar',
    category: 'calendar',
    description: 'Sync real-time advisor calendar slots for automatic Mode A booking confirmations.',
  },
  {
    channelId: 'hubspot',
    toolkitSlug: 'hubspot',
    displayName: 'HubSpot CRM',
    category: 'crm',
    description: 'Push qualified leads, scores, and booked tours straight into HubSpot contacts & deals.',
  },
  {
    channelId: 'googlesheets',
    toolkitSlug: 'googlesheets',
    displayName: 'Google Sheets',
    category: 'crm',
    description: 'Append every captured and AI-qualified lead row to a live client tracking sheet.',
  },
  {
    channelId: 'gmail',
    toolkitSlug: 'gmail',
    displayName: 'Gmail',
    category: 'email',
    description: 'Send AI-drafted follow-ups and booking confirmations from the workspace Gmail account.',
  },
  {
    channelId: 'calendly',
    toolkitSlug: 'calendly',
    displayName: 'Calendly',
    category: 'calendar',
    description: 'Connect Calendly event types and automatically reconcile scheduled buyer tours.',
  },
  {
    channelId: 'slack',
    toolkitSlug: 'slack',
    displayName: 'Slack',
    category: 'messaging',
    description: 'Send instant qualified lead alerts and human handover notifications to team channels.',
  },
  {
    channelId: 'whatsapp',
    toolkitSlug: 'whatsapp',
    displayName: 'WhatsApp Business',
    category: 'messaging',
    description: 'Connect WhatsApp Business via Composio or Meta Cloud API for instant lead replies.',
  },
  {
    channelId: 'meta_ads',
    toolkitSlug: 'facebook',
    displayName: 'Facebook / Meta Ads',
    category: 'social',
    description: 'Sync Meta Lead Gen forms and page leads directly into your AI qualification pipeline.',
  },
  {
    channelId: 'instagram',
    toolkitSlug: 'instagram',
    displayName: 'Instagram',
    category: 'social',
    description: 'Connect your Instagram business account for DM/bio lead capture and attribution.',
  },
  {
    channelId: 'linkedin',
    toolkitSlug: 'linkedin',
    displayName: 'LinkedIn',
    category: 'social',
    description: 'Connect your LinkedIn company profile for B2B lead routing and campaign sync.',
  },
  {
    channelId: 'google_my_business',
    toolkitSlug: 'googlebusinessprofile',
    displayName: 'Google Business Profile',
    category: 'social',
    description: 'Sync your Google Business Profile listing and capture search-to-funnel leads.',
  },
]

const memoryDemoAccounts = new Map<string, ComposioAccountSummary[]>()

export function isComposioConfigured(env: ComposioEnv): boolean {
  const key = env.COMPOSIO_API_KEY?.trim() ?? ''
  return Boolean(key) && !key.startsWith('ck_')
}

function getComposioKeyWarning(env: ComposioEnv): string | undefined {
  const key = env.COMPOSIO_API_KEY?.trim() ?? ''
  if (key.startsWith('ck_')) {
    return 'Provided key starts with "ck_" (Composio Consumer Key). Project OAuth (/api/v3) requires a Project API Key starting with "ak_" from Project Settings → API Keys.'
  }
  return undefined
}

function getBaseUrl(env: ComposioEnv): string {
  return (env.COMPOSIO_BASE_URL?.trim() || 'https://backend.composio.dev/api/v3').replace(/\/$/, '')
}

async function composioFetch<T>(
  env: ComposioEnv,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const apiKey = env.COMPOSIO_API_KEY?.trim()
  if (!apiKey) throw new Error('COMPOSIO_API_KEY is not configured.')

  const res = await fetch(`${getBaseUrl(env)}${path}`, {
    ...init,
    signal: AbortSignal.timeout(15000),
    headers: {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })

  if (!res.ok) {
    const body = (await res.text()).slice(0, 400)
    throw new Error(`Composio API error (${res.status}): ${body}`)
  }

  return res.json() as Promise<T>
}

export async function listComposioConnections(
  env: ComposioEnv,
  workspaceId: string
): Promise<{ configured: boolean; mode: 'composio_live' | 'demo_simulated'; accounts: ComposioAccountSummary[]; configWarning?: string }> {
  const keyWarning = getComposioKeyWarning(env)
  if (!isComposioConfigured(env)) {
    return {
      configured: false,
      mode: 'demo_simulated',
      accounts: memoryDemoAccounts.get(workspaceId) ?? [],
      ...(keyWarning ? { configWarning: keyWarning } : {}),
    }
  }

  try {
    const data = await composioFetch<{
      items?: Array<{
        id?: string
        toolkit?: { slug?: string }
        appName?: string
        status?: string
        created_at?: string
        createdAt?: string
      }>
    }>(env, `/connected_accounts?user_ids=${encodeURIComponent(workspaceId)}&limit=50`)

    const accounts: ComposioAccountSummary[] = (data.items ?? []).map(item => ({
      id: String(item.id ?? ''),
      toolkitSlug: String(item.toolkit?.slug ?? item.appName ?? '').toLowerCase(),
      status: (['ACTIVE', 'INITIATED', 'INACTIVE', 'EXPIRED', 'FAILED'].includes(String(item.status).toUpperCase())
        ? String(item.status).toUpperCase()
        : 'INITIATED') as ComposioAccountSummary['status'],
      createdAt: item.created_at ?? item.createdAt ?? new Date().toISOString(),
      mode: 'composio_live',
    }))

    return { configured: true, mode: 'composio_live', accounts }
  } catch (err) {
    return {
      configured: false,
      mode: 'demo_simulated',
      accounts: memoryDemoAccounts.get(workspaceId) ?? [],
      configWarning: err instanceof Error ? err.message : 'Unable to authenticate with Composio API.',
    }
  }
}

async function resolveOrCreateAuthConfigId(
  env: ComposioEnv,
  toolkitSlug: string,
  displayName: string
): Promise<string> {
  const existing = await composioFetch<{ items?: Array<{ id?: string; disabled?: boolean }> }>(
    env,
    `/auth_configs?toolkit_slug=${encodeURIComponent(toolkitSlug)}`
  )
  const active = (existing.items ?? []).find(cfg => cfg.id && !cfg.disabled)
  if (active?.id) return active.id

  const created = await composioFetch<{ id?: string; auth_config?: { id?: string } }>(
    env,
    '/auth_configs',
    {
      method: 'POST',
      body: JSON.stringify({
        toolkit: { slug: toolkitSlug },
        auth_config: {
          type: 'use_composio_managed_auth',
          name: `${displayName} (Buildicy)`,
        },
      }),
    }
  )
  const createdId = created.id ?? created.auth_config?.id
  if (!createdId) {
    throw new Error(`Composio did not return an auth_config_id for ${toolkitSlug}.`)
  }
  return createdId
}

export async function initiateComposioConnection(
  env: ComposioEnv,
  params: { workspaceId: string; toolkitSlug: string; callbackUrl?: string }
): Promise<{
  mode: 'composio_live' | 'demo_simulated'
  toolkitSlug: string
  connectedAccountId: string
  redirectUrl?: string
  expiresAt?: string
  status: ComposioAccountSummary['status']
}> {
  const toolkitDef = COMPOSIO_TOOLKITS.find(t => t.toolkitSlug === params.toolkitSlug.toLowerCase())
  const slug = toolkitDef?.toolkitSlug ?? params.toolkitSlug.toLowerCase()
  const displayName = toolkitDef?.displayName ?? slug

  if (!isComposioConfigured(env)) {
    const existing = memoryDemoAccounts.get(params.workspaceId) ?? []
    const existingActive = existing.find(a => a.toolkitSlug === slug && a.status === 'ACTIVE')
    if (existingActive) {
      return {
        mode: 'demo_simulated',
        toolkitSlug: slug,
        connectedAccountId: existingActive.id,
        status: 'ACTIVE',
      }
    }
    const created: ComposioAccountSummary = {
      id: `demo-ca-${crypto.randomUUID().slice(0, 8)}`,
      toolkitSlug: slug,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      mode: 'demo_simulated',
    }
    memoryDemoAccounts.set(params.workspaceId, [...existing, created])
    return {
      mode: 'demo_simulated',
      toolkitSlug: slug,
      connectedAccountId: created.id,
      status: 'ACTIVE',
    }
  }

  const authConfigId = await resolveOrCreateAuthConfigId(env, slug, displayName)
  const link = await composioFetch<{
    redirect_url?: string
    connected_account_id?: string
    expires_at?: string
  }>(env, '/connected_accounts/link', {
    method: 'POST',
    body: JSON.stringify({
      auth_config_id: authConfigId,
      user_id: params.workspaceId,
      ...(params.callbackUrl ? { callback_url: params.callbackUrl } : {}),
    }),
  })

  return {
    mode: 'composio_live',
    toolkitSlug: slug,
    connectedAccountId: link.connected_account_id ?? '',
    redirectUrl: link.redirect_url,
    expiresAt: link.expires_at,
    status: 'INITIATED',
  }
}

export async function disconnectComposioConnection(
  env: ComposioEnv,
  workspaceId: string,
  accountId: string
): Promise<{ disconnected: boolean; mode: 'composio_live' | 'demo_simulated' }> {
  if (!isComposioConfigured(env)) {
    const current = memoryDemoAccounts.get(workspaceId) ?? []
    const next = current.filter(a => a.id !== accountId)
    memoryDemoAccounts.set(workspaceId, next)
    return { disconnected: next.length !== current.length, mode: 'demo_simulated' }
  }

  await composioFetch(env, `/connected_accounts/${encodeURIComponent(accountId)}?revoke_on_delete=true`, {
    method: 'DELETE',
  })
  return { disconnected: true, mode: 'composio_live' }
}
