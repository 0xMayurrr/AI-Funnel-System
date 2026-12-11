import type { ThinkingEffort } from '../../../ai-core/src/index.ts'
import type { AgentName } from '../types.ts'

export interface ParsedAgentInstructions {
  agentName: AgentName
  rawMarkdown: string
  systemPrompt: string
  thinkingSection: string
  defaultEffort?: ThinkingEffort
  guardrailsSection: string
  source: 'instructions_md' | 'embedded_fallback'
}

const instructionCache = new Map<AgentName, ParsedAgentInstructions>()

function extractMarkdownSection(markdown: string, heading: string): string {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`^##\\s+${escaped}\\s*\\r?\\n([\\s\\S]*?)(?=^##\\s+|\\Z)`, 'm')
  const match = markdown.match(regex)
  return match ? match[1].trim() : ''
}

function readInstructionFileSync(agentName: AgentName): string | null {
  try {
    const getBuiltinModule = (globalThis as { process?: { getBuiltinModule?: (id: string) => any } }).process?.getBuiltinModule
    if (typeof getBuiltinModule !== 'function') return null
    const fs = getBuiltinModule('node:fs') as { existsSync: (p: string) => boolean; readFileSync: (p: string, enc: string) => string } | undefined
    const path = getBuiltinModule('node:path') as { dirname: (p: string) => string; resolve: (...parts: string[]) => string } | undefined
    const url = getBuiltinModule('node:url') as { fileURLToPath: (u: string) => string } | undefined
    if (!fs || !path || !url) return null

    const here = path.dirname(url.fileURLToPath(import.meta.url))
    const candidate = path.resolve(here, '..', '..', 'instructions', agentName, 'instructions.md')
    if (!fs.existsSync(candidate)) return null
    return fs.readFileSync(candidate, 'utf8')
  } catch {
    return null
  }
}

export function loadAgentInstructions(agentName: AgentName, fallbackSystemPrompt: string): ParsedAgentInstructions {
  const cached = instructionCache.get(agentName)
  if (cached) return cached

  const rawMarkdown = readInstructionFileSync(agentName)
  if (!rawMarkdown) {
    const fallback: ParsedAgentInstructions = {
      agentName,
      rawMarkdown: '',
      systemPrompt: fallbackSystemPrompt,
      thinkingSection: '',
      guardrailsSection: '',
      source: 'embedded_fallback',
    }
    instructionCache.set(agentName, fallback)
    return fallback
  }

  const parsedPrompt = extractMarkdownSection(rawMarkdown, 'System Prompt') || fallbackSystemPrompt
  const thinkingSection = extractMarkdownSection(rawMarkdown, 'Thinking Efficiency')
  const effortMatch = thinkingSection.match(/default\s+effort\s*:\s*`?(minimal|low|medium|high)`?/i)
  const defaultEffort = effortMatch ? (effortMatch[1].toLowerCase() as ThinkingEffort) : undefined

  const parsed: ParsedAgentInstructions = {
    agentName,
    rawMarkdown,
    systemPrompt: parsedPrompt,
    thinkingSection,
    defaultEffort,
    guardrailsSection: extractMarkdownSection(rawMarkdown, 'Guardrails & Policy'),
    source: 'instructions_md',
  }
  instructionCache.set(agentName, parsed)
  return parsed
}

export function clearInstructionCache(): void {
  instructionCache.clear()
}
