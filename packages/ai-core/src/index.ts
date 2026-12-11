import { z } from 'zod'

export type AIProviderKind = 'openai' | 'openrouter' | 'anthropic' | 'gemini' | 'groq' | 'openai-compatible'

export type ThinkingEffort = 'minimal' | 'low' | 'medium' | 'high'

export interface ThinkingProfile {
  effort: ThinkingEffort
  budgetTokens: number
  maxOutputTokens: number
  temperature: number
  reason: string
}

export interface AIProviderEnv {
  AI_PROVIDER_CODE?: string
  AI_API_KEY?: string
  AI_API_URL?: string
  AI_DEFAULT_MODEL?: string
  OPENAI_API_KEY?: string
  OPENROUTER_API_KEY?: string
  ANTHROPIC_API_KEY?: string
  CLAUDE_API_KEY?: string
  GEMINI_API_KEY?: string
  GOOGLE_API_KEY?: string
  GROQ_API_KEY?: string
  OPENROUTER_SITE_URL?: string
  OPENROUTER_APP_NAME?: string
}

export interface ProviderCapabilities {
  structuredOutput: boolean
  toolCalling: boolean
  extendedThinking?: boolean
  maxContextTokens?: number
}

export interface GenerateRequest<T> {
  model: string
  systemPrompt: string
  input: unknown
  outputSchema: z.ZodType<T>
  timeoutMs: number
  maxRetries: number
  thinking?: ThinkingProfile
}

export interface GenerateResult<T> {
  output: T
  provider: string
  model: string
  inputTokens?: number
  outputTokens?: number
  latencyMs: number
  thinkingEffort?: ThinkingEffort
}

export interface AIProvider {
  readonly code: string
  capabilities(model: string): ProviderCapabilities
  generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>>
}

export class AIUnavailableError extends Error {
  constructor(message = 'AI provider is not configured') { super(message); this.name = 'AIUnavailableError' }
}

const THINKING_PRESETS: Record<ThinkingEffort, Omit<ThinkingProfile, 'reason'>> = {
  minimal: { effort: 'minimal', budgetTokens: 0, maxOutputTokens: 700, temperature: 0.1 },
  low: { effort: 'low', budgetTokens: 512, maxOutputTokens: 1024, temperature: 0.15 },
  medium: { effort: 'medium', budgetTokens: 2048, maxOutputTokens: 2048, temperature: 0.2 },
  high: { effort: 'high', budgetTokens: 6144, maxOutputTokens: 4096, temperature: 0.2 },
}

export function resolveThinkingProfile(opts?: {
  effort?: ThinkingEffort
  taskComplexity?: 'trivial' | 'standard' | 'complex'
  reason?: string
}): ThinkingProfile {
  const effort: ThinkingEffort = opts?.effort ?? (
    opts?.taskComplexity === 'complex'
      ? 'high'
      : opts?.taskComplexity === 'trivial'
        ? 'minimal'
        : 'medium'
  )
  const preset = THINKING_PRESETS[effort]
  return {
    ...preset,
    reason: opts?.reason ?? `Calibrated ${effort} thinking profile`,
  }
}

/** Provider-neutral validation and capability gate. No concrete provider is enabled by default. */
export async function generateValidated<T>(provider: AIProvider, request: GenerateRequest<T>) {
  if (!provider.capabilities(request.model).structuredOutput) throw new AIUnavailableError('Selected model cannot satisfy the structured output requirement')
  const result = await provider.generate(request)
  return {
    ...result,
    output: request.outputSchema.parse(result.output),
    thinkingEffort: result.thinkingEffort ?? request.thinking?.effort,
  }
}
