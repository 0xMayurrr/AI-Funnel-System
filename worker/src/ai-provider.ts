import {
  resolveThinkingProfile,
  type AIProvider,
  type AIProviderEnv,
  type AIProviderKind,
  type GenerateRequest,
  type GenerateResult,
  type ProviderCapabilities,
  type ThinkingProfile,
} from '../../packages/ai-core/src/index.ts'

export interface ResolvedAICredentials {
  kind: AIProviderKind
  apiKey: string
  apiUrl: string
  defaultModel: string
  siteUrl?: string
  appName?: string
}

export type AIProviderFactory = (credentials: ResolvedAICredentials) => AIProvider

type ChatResponse = {
  choices?: Array<{ message?: { content?: string } }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

type AnthropicResponse = {
  content?: Array<{ type: string; text?: string }>
  usage?: { input_tokens?: number; output_tokens?: number }
}

type GeminiResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
}

const DEFAULT_ENDPOINTS: Record<AIProviderKind, { url: string; model: string }> = {
  openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  openrouter: { url: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  anthropic: { url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  groq: { url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b' },
  'openai-compatible': { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
}

export function detectAIProviderKindFromKey(apiKey?: string): AIProviderKind | null {
  const key = (apiKey ?? '').trim()
  if (!key) return null
  if (key.startsWith('sk-or-')) return 'openrouter'
  if (key.startsWith('sk-ant-')) return 'anthropic'
  if (key.startsWith('AIza')) return 'gemini'
  if (key.startsWith('gsk_')) return 'groq'
  if (key.startsWith('sk-')) return 'openai'
  return null
}

function detectKindFromUrl(apiUrl?: string): AIProviderKind | null {
  const url = (apiUrl ?? '').toLowerCase()
  if (!url) return null
  if (url.includes('openrouter.ai')) return 'openrouter'
  if (url.includes('anthropic.com')) return 'anthropic'
  if (url.includes('generativelanguage.googleapis.com')) return 'gemini'
  if (url.includes('api.groq.com')) return 'groq'
  if (url.includes('api.openai.com')) return 'openai'
  return null
}

function normalizeExplicitCode(code?: string): AIProviderKind | null {
  const normalized = (code ?? '').trim().toLowerCase()
  if (!normalized) return null
  if (normalized === 'openrouter') return 'openrouter'
  if (normalized === 'anthropic' || normalized === 'claude') return 'anthropic'
  if (normalized === 'gemini' || normalized === 'google') return 'gemini'
  if (normalized === 'groq') return 'groq'
  if (normalized === 'openai') return 'openai'
  if (normalized === 'openai-compatible') return 'openai-compatible'
  return null
}

export function resolveAIProviderCredentials(env: AIProviderEnv): ResolvedAICredentials | null {
  const explicitKind = normalizeExplicitCode(env.AI_PROVIDER_CODE)
  const rawGenericKey = env.AI_API_KEY?.trim()

  const providerKeyMap: Array<{ kind: AIProviderKind; key?: string }> = [
    { kind: 'openrouter', key: env.OPENROUTER_API_KEY?.trim() },
    { kind: 'anthropic', key: env.ANTHROPIC_API_KEY?.trim() || env.CLAUDE_API_KEY?.trim() },
    { kind: 'gemini', key: env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() },
    { kind: 'groq', key: env.GROQ_API_KEY?.trim() },
    { kind: 'openai', key: env.OPENAI_API_KEY?.trim() },
  ]

  let kind: AIProviderKind | null = explicitKind
  let apiKey = rawGenericKey || ''

  if (kind && kind !== 'openai-compatible') {
    const specificKey = providerKeyMap.find(p => p.kind === kind)?.key
    apiKey = apiKey || specificKey || ''
  } else {
    const keyDetected = detectAIProviderKindFromKey(apiKey)
    const urlDetected = detectKindFromUrl(env.AI_API_URL)
    if (keyDetected && (!env.AI_API_URL || urlDetected)) {
      kind = keyDetected
    } else if (!apiKey) {
      const matched = providerKeyMap.find(p => Boolean(p.key))
      if (matched?.key) {
        kind = matched.kind
        apiKey = matched.key
      }
    } else if (!kind) {
      kind = urlDetected ?? (env.AI_API_URL ? 'openai-compatible' : 'openai')
    }
  }

  if (!kind || !apiKey) return null

  const defaults = DEFAULT_ENDPOINTS[kind]
  const resolvedUrl =
    kind === 'openai-compatible'
      ? (env.AI_API_URL?.trim() || defaults.url)
      : (env.AI_API_URL?.trim() && detectKindFromUrl(env.AI_API_URL) === kind
          ? env.AI_API_URL.trim()
          : (kind === 'openai' && env.AI_API_URL?.trim() && !detectKindFromUrl(env.AI_API_URL)
              ? env.AI_API_URL.trim()
              : defaults.url))

  return {
    kind,
    apiKey,
    apiUrl: resolvedUrl.replace(/\/$/, ''),
    defaultModel: env.AI_DEFAULT_MODEL?.trim() || defaults.model,
    siteUrl: env.OPENROUTER_SITE_URL?.trim(),
    appName: env.OPENROUTER_APP_NAME?.trim() || 'Buildicy AI Funnel Platform',
  }
}

export function hasConfiguredAIProvider(env: AIProviderEnv): boolean {
  return resolveAIProviderCredentials(env) !== null
}

export function normalizeModelForProvider(kind: AIProviderKind, requestedModel: string, defaultModel: string): string {
  const model = (requestedModel || defaultModel).trim()
  const lower = model.toLowerCase()

  if (kind === 'openrouter') {
    if (model.includes('/')) return model
    if (lower.startsWith('claude-')) return `anthropic/${model}`
    if (lower.startsWith('gemini-')) return `google/${model}`
    if (/^(gpt-|o1|o3|o4)/.test(lower)) return `openai/${model}`
    return defaultModel
  }

  if (kind === 'anthropic') {
    const stripped = model.replace(/^anthropic\//i, '')
    if (stripped.toLowerCase().startsWith('claude-')) return stripped
    if (lower.includes('mini') || lower.includes('flash') || lower.includes('haiku')) return 'claude-3-5-haiku-latest'
    return defaultModel
  }

  if (kind === 'gemini') {
    const stripped = model.replace(/^google\//i, '')
    if (stripped.toLowerCase().startsWith('gemini-')) return stripped
    if (lower.includes('mini') || lower.includes('haiku') || lower.includes('flash')) return 'gemini-2.5-flash'
    if (lower.includes('gpt-4o') || lower.includes('gpt-4.1') || lower.includes('sonnet') || lower.includes('pro')) return 'gemini-2.5-pro'
    return defaultModel
  }

  if (kind === 'openai') {
    const stripped = model.replace(/^openai\//i, '')
    if (/^(claude-|gemini-|anthropic\/|google\/)/i.test(stripped)) return defaultModel
    return stripped
  }

  if (kind === 'groq') {
    if (lower.includes('gpt-oss') || lower.includes('qwen/') || lower.includes('llama')) return model
    if (lower.includes('gpt-4o-mini') || lower.includes('gpt-4.1-mini') || lower.includes('haiku') || lower.includes('flash')) {
      return 'openai/gpt-oss-20b'
    }
    if (lower.includes('gpt-4o') || lower.includes('gpt-4.1') || lower.includes('sonnet') || lower.includes('pro')) {
      return 'openai/gpt-oss-120b'
    }
    return defaultModel
  }

  return model
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed
  return JSON.parse(candidate)
}

function sanitizeSchemaForGemini(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeSchemaForGemini)
  if (!node || typeof node !== 'object') return node
  const record = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(record)) {
    if (k === '$schema' || k === 'additionalProperties') continue
    out[k] = sanitizeSchemaForGemini(v)
  }
  return out
}

async function withRetry<T>(
  request: { timeoutMs: number; maxRetries: number },
  runAttempt: (remainingMs: number) => Promise<T>
): Promise<T> {
  const deadline = Date.now() + request.timeoutMs
  let lastError: unknown
  for (let attempt = 0; attempt <= request.maxRetries; attempt += 1) {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) break
    try {
      return await runAttempt(remainingMs)
    } catch (error) {
      lastError = error
      if (attempt >= request.maxRetries || (error instanceof Error && error.message.includes('rejected the request ('))) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(250 * 2 ** attempt, 2000)))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('AI provider request failed.')
}

function resolveEffectiveThinking<T>(request: GenerateRequest<T>): ThinkingProfile {
  return request.thinking ?? resolveThinkingProfile({ taskComplexity: 'standard' })
}

/** OpenAI + OpenRouter + OpenAI-compatible transport adapter with reasoning effort support. */
export class OpenAICompatibleProvider implements AIProvider {
  readonly code: string
  private readonly credentials: ResolvedAICredentials

  constructor(env: AIProviderEnv) {
    const resolved = resolveAIProviderCredentials(env)
    this.credentials = resolved ?? {
      kind: normalizeExplicitCode(env.AI_PROVIDER_CODE) ?? 'openai-compatible',
      apiKey: env.AI_API_KEY?.trim() || '',
      apiUrl: (env.AI_API_URL?.trim() || DEFAULT_ENDPOINTS.openai.url).replace(/\/$/, ''),
      defaultModel: env.AI_DEFAULT_MODEL?.trim() || DEFAULT_ENDPOINTS.openai.model,
    }
    this.code = env.AI_PROVIDER_CODE || this.credentials.kind
  }

  capabilities(_model: string): ProviderCapabilities {
    return { structuredOutput: true, toolCalling: false, extendedThinking: true }
  }

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    if (!this.credentials.apiKey || !this.credentials.apiUrl) {
      throw new Error('AI provider credentials are not configured.')
    }
    const endpoint = `${this.credentials.apiUrl}/chat/completions`
    const model = normalizeModelForProvider(this.credentials.kind, request.model, this.credentials.defaultModel)
    const thinking = resolveEffectiveThinking(request)
    const schema = request.outputSchema.toJSONSchema()
    const start = Date.now()
    const isReasoningModel = /^(openai\/)?(o1|o3|o4|gpt-5)/i.test(model)

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.credentials.apiKey}`,
      'Content-Type': 'application/json',
    }
    if (this.credentials.kind === 'openrouter') {
      if (this.credentials.siteUrl) headers['HTTP-Referer'] = this.credentials.siteUrl
      if (this.credentials.appName) headers['X-Title'] = this.credentials.appName
    }

    const buildBody = (useStrictSchema: boolean): Record<string, unknown> => {
      const body: Record<string, unknown> = {
        model,
        messages: [
          {
            role: 'system',
            content: useStrictSchema
              ? request.systemPrompt
              : `${request.systemPrompt}\n\nReturn strictly valid JSON matching this schema: ${JSON.stringify(schema)}`,
          },
          { role: 'user', content: JSON.stringify(request.input) },
        ],
        response_format: useStrictSchema
          ? { type: 'json_schema', json_schema: { name: 'buildicy_result', strict: true, schema } }
          : { type: 'json_object' },
      }

      if (this.credentials.kind === 'openrouter') {
        body.max_tokens = thinking.maxOutputTokens
        body.temperature = thinking.temperature
        if (thinking.effort !== 'minimal') {
          body.reasoning = { effort: thinking.effort }
        }
      } else if (this.credentials.kind === 'groq') {
        body.temperature = thinking.temperature
        body.max_completion_tokens = thinking.maxOutputTokens
        if (/gpt-oss|qwen/i.test(model) && thinking.effort !== 'minimal') {
          body.reasoning_effort = thinking.effort
        }
      } else if (isReasoningModel) {
        body.max_completion_tokens = thinking.maxOutputTokens
        body.reasoning_effort = thinking.effort === 'minimal' ? 'low' : thinking.effort
      } else {
        body.temperature = thinking.temperature
        body.max_tokens = thinking.maxOutputTokens
      }
      return body
    }

    return withRetry(request, async (remainingMs) => {
      let response = await fetch(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(remainingMs),
        headers,
        body: JSON.stringify(buildBody(true)),
      })

      if (!response.ok && response.status === 400) {
        response = await fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(Math.max(1000, remainingMs)),
          headers,
          body: JSON.stringify(buildBody(false)),
        })
      }

      if (!response.ok) {
        const message = (await response.text()).slice(0, 500)
        if (response.status >= 500 || response.status === 429) throw new Error(`AI provider temporary failure (${response.status}).`)
        throw new Error(`AI provider rejected the request (${response.status}): ${message}`)
      }

      const payload = await response.json() as ChatResponse
      const content = payload.choices?.[0]?.message?.content
      if (!content) throw new Error('AI provider returned no structured result.')

      let parsed: unknown
      try { parsed = extractJsonObject(content) } catch { throw new Error('AI provider returned non-JSON content.') }

      return {
        output: request.outputSchema.parse(parsed),
        provider: this.code,
        model,
        inputTokens: payload.usage?.prompt_tokens,
        outputTokens: payload.usage?.completion_tokens,
        latencyMs: Date.now() - start,
        thinkingEffort: thinking.effort,
      }
    })
  }
}

/** Anthropic Claude Messages API adapter with adaptive extended thinking budget. */
export class AnthropicProvider implements AIProvider {
  readonly code = 'anthropic'

  constructor(private readonly credentials: ResolvedAICredentials) {}

  capabilities(_model: string): ProviderCapabilities {
    return { structuredOutput: true, toolCalling: false, extendedThinking: true }
  }

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    const model = normalizeModelForProvider('anthropic', request.model, this.credentials.defaultModel)
    const thinking = resolveEffectiveThinking(request)
    const schema = request.outputSchema.toJSONSchema()
    const start = Date.now()
    const enableThinking = (thinking.effort === 'medium' || thinking.effort === 'high') && thinking.budgetTokens >= 1024

    const body: Record<string, unknown> = {
      model,
      max_tokens: enableThinking ? Math.max(thinking.maxOutputTokens, thinking.budgetTokens + 1024) : thinking.maxOutputTokens,
      system: `${request.systemPrompt}\n\nRespond ONLY with valid JSON conforming to this JSON Schema (no markdown wrapper):\n${JSON.stringify(schema)}`,
      messages: [{ role: 'user', content: JSON.stringify(request.input) }],
    }

    if (enableThinking) {
      body.thinking = { type: 'enabled', budget_tokens: thinking.budgetTokens }
    } else {
      body.temperature = thinking.temperature
    }

    return withRetry(request, async (remainingMs) => {
      const response = await fetch(`${this.credentials.apiUrl}/messages`, {
        method: 'POST',
        signal: AbortSignal.timeout(remainingMs),
        headers: {
          'x-api-key': this.credentials.apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })

      if (!response.ok) {
        const message = (await response.text()).slice(0, 500)
        if (response.status >= 500 || response.status === 429) throw new Error(`AI provider temporary failure (${response.status}).`)
        throw new Error(`AI provider rejected the request (${response.status}): ${message}`)
      }

      const payload = await response.json() as AnthropicResponse
      const textBlock = payload.content?.find(block => block.type === 'text' && typeof block.text === 'string')?.text
      if (!textBlock) throw new Error('Anthropic provider returned no text result.')

      let parsed: unknown
      try { parsed = extractJsonObject(textBlock) } catch { throw new Error('Anthropic provider returned non-JSON content.') }

      return {
        output: request.outputSchema.parse(parsed),
        provider: this.code,
        model,
        inputTokens: payload.usage?.input_tokens,
        outputTokens: payload.usage?.output_tokens,
        latencyMs: Date.now() - start,
        thinkingEffort: thinking.effort,
      }
    })
  }
}

/** Google Gemini generateContent API adapter with native structured JSON & thinkingBudget. */
export class GeminiProvider implements AIProvider {
  readonly code = 'gemini'

  constructor(private readonly credentials: ResolvedAICredentials) {}

  capabilities(_model: string): ProviderCapabilities {
    return { structuredOutput: true, toolCalling: false, extendedThinking: true }
  }

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    const model = normalizeModelForProvider('gemini', request.model, this.credentials.defaultModel)
    const thinking = resolveEffectiveThinking(request)
    const cleanedSchema = sanitizeSchemaForGemini(request.outputSchema.toJSONSchema())
    const start = Date.now()
    const isThinkingCapable = /gemini-(2\.5|3)/i.test(model)

    const generationConfig: Record<string, unknown> = {
      temperature: thinking.temperature,
      maxOutputTokens: thinking.maxOutputTokens,
      responseMimeType: 'application/json',
      responseSchema: cleanedSchema,
    }

    if (isThinkingCapable) {
      const budget = model.toLowerCase().includes('pro') && thinking.budgetTokens === 0 ? 128 : thinking.budgetTokens
      generationConfig.thinkingConfig = { thinkingBudget: budget }
    }

    const endpoint = `${this.credentials.apiUrl}/models/${encodeURIComponent(model)}:generateContent`

    return withRetry(request, async (remainingMs) => {
      const response = await fetch(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(remainingMs),
        headers: {
          'x-goog-api-key': this.credentials.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(request.input) }] }],
          generationConfig,
        }),
      })

      if (!response.ok) {
        const message = (await response.text()).slice(0, 500)
        if (response.status >= 500 || response.status === 429) throw new Error(`AI provider temporary failure (${response.status}).`)
        throw new Error(`AI provider rejected the request (${response.status}): ${message}`)
      }

      const payload = await response.json() as GeminiResponse
      const text = payload.candidates?.[0]?.content?.parts?.map(p => p.text ?? '').join('')
      if (!text) throw new Error('Gemini provider returned no structured result.')

      let parsed: unknown
      try { parsed = extractJsonObject(text) } catch { throw new Error('Gemini provider returned non-JSON content.') }

      return {
        output: request.outputSchema.parse(parsed),
        provider: this.code,
        model,
        inputTokens: payload.usageMetadata?.promptTokenCount,
        outputTokens: payload.usageMetadata?.candidatesTokenCount,
        latencyMs: Date.now() - start,
        thinkingEffort: thinking.effort,
      }
    })
  }
}

const PROVIDER_REGISTRY = new Map<AIProviderKind, AIProviderFactory>([
  ['openai', (creds) => new OpenAICompatibleProvider({ AI_PROVIDER_CODE: 'openai', AI_API_KEY: creds.apiKey, AI_API_URL: creds.apiUrl, AI_DEFAULT_MODEL: creds.defaultModel })],
  ['openrouter', (creds) => new OpenAICompatibleProvider({ AI_PROVIDER_CODE: 'openrouter', AI_API_KEY: creds.apiKey, AI_API_URL: creds.apiUrl, AI_DEFAULT_MODEL: creds.defaultModel, OPENROUTER_SITE_URL: creds.siteUrl, OPENROUTER_APP_NAME: creds.appName })],
  ['groq', (creds) => new OpenAICompatibleProvider({ AI_PROVIDER_CODE: 'groq', AI_API_KEY: creds.apiKey, AI_API_URL: creds.apiUrl, AI_DEFAULT_MODEL: creds.defaultModel })],
  ['openai-compatible', (creds) => new OpenAICompatibleProvider({ AI_PROVIDER_CODE: 'openai-compatible', AI_API_KEY: creds.apiKey, AI_API_URL: creds.apiUrl, AI_DEFAULT_MODEL: creds.defaultModel })],
  ['anthropic', (creds) => new AnthropicProvider(creds)],
  ['gemini', (creds) => new GeminiProvider(creds)],
])

export function registerAIProvider(kind: AIProviderKind, factory: AIProviderFactory): void {
  PROVIDER_REGISTRY.set(kind, factory)
}

export function maybeCreateAIProvider(env: AIProviderEnv): AIProvider | undefined {
  const credentials = resolveAIProviderCredentials(env)
  if (!credentials) return undefined
  const factory = PROVIDER_REGISTRY.get(credentials.kind)
  if (!factory) throw new Error(`No AI provider adapter registered for kind "${credentials.kind}".`)
  return factory(credentials)
}

export function createAIProvider(env: AIProviderEnv): AIProvider {
  const provider = maybeCreateAIProvider(env)
  if (!provider) throw new Error('AI provider credentials are not configured.')
  return provider
}
