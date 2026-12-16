import { z } from 'zod'
import type { BusinessDnaInput } from '../../contracts/src/index.ts'
import { generateValidated, type AIProvider } from './index.ts'

export type QualificationStatus = 'qualified' | 'disqualified' | 'needs_more_info' | 'needs_human_review'
export type DbClassification = 'qualified' | 'unqualified' | 'review'

export const scoreBreakdownSchema = z.object({
  budget_fit: z.number().int().min(0).max(25),
  service_fit: z.number().int().min(0).max(20),
  location_fit: z.number().int().min(0).max(15),
  timeline_fit: z.number().int().min(0).max(15),
  intent_signals: z.number().int().min(0).max(15),
  completeness: z.number().int().min(0).max(10),
})

export type ScoreBreakdown = z.infer<typeof scoreBreakdownSchema>

export const dnaEvaluationOutputSchema = z.object({
  qualification_status: z.enum(['qualified', 'disqualified', 'needs_more_info', 'needs_human_review']),
  score: z.number().int().min(0).max(100),
  score_breakdown: scoreBreakdownSchema,
  confidence: z.number().min(0).max(1),
  reasons: z.array(z.string()).min(1),
  missing_information: z.array(z.string()),
  reasoning_summary: z.string(),
})

export type ApprovedDnaResolution =
  | { ok: true; workspaceId: string; version: number; dna: BusinessDnaInput; updatedAt?: string }
  | {
      ok: false
      workspaceId: string
      reason: 'missing' | 'pending_approval' | 'changes_requested' | 'incomplete'
      status: string
      version: number | null
      message: string
    }

export interface LeadEvaluationInput {
  leadId: string
  name: string
  email?: string
  phone?: string
  serviceInquiry?: string
  budgetText?: string
  budgetNumeric?: number
  location?: string
  timelineText?: string
  timelineDays?: number
  financingStatus?: string
  answers?: Record<string, unknown>
}

export interface DnaLeadEvaluationResult {
  qualification_status: QualificationStatus
  db_classification: DbClassification
  score: number
  score_breakdown: ScoreBreakdown
  confidence: number
  reasons: string[]
  missing_information: string[]
  reasoning_summary: string
  dna_version: number | null
  evaluated_at: string
  provider: string
  model: string
  inputTokens?: number
  outputTokens?: number
}

export function parseBudgetAmount(raw: string | number | undefined | null): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text) return undefined

  // Indian units: crore / cr, lakh / lac
  const croreMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:crores?|cr)\b/i)
  if (croreMatch) return Math.round(Number(croreMatch[1]) * 10_000_000)

  const lakhMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:lakhs?|lacs?)\b/i)
  if (lakhMatch) return Math.round(Number(lakhMatch[1]) * 100_000)

  // Western units: M / million, K
  const mMatch = text.match(/(?:[$€£₹]|usd|eur|gbp|inr)?\s*(\d+(?:\.\d+)?)\s*(?:m|million|mn)\b/i)
  if (mMatch) return Math.round(Number(mMatch[1]) * 1_000_000)

  const kMatch = text.match(/(?:[$€£₹]|usd|eur|gbp|inr)?\s*(\d+(?:\.\d+)?)\s*k\b/i)
  if (kMatch) return Math.round(Number(kMatch[1]) * 1_000)

  // Plain currency / formatted number (e.g. $1,250,000 or ₹80,00,000 or 120000)
  const plainMatch = text.match(/(?:[$€£₹]\s*)?(\d{1,3}(?:,\d{2,3})+|\d{4,})/)
  if (plainMatch) {
    const num = Number(plainMatch[1].replace(/,/g, ''))
    if (Number.isFinite(num) && num > 0) return num
  }
  return undefined
}

export function parseTimelineDays(raw: string | number | undefined | null): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text) return undefined

  const days = text.match(/\b(\d{1,3})\s*(?:-|\sto\s)?\s*days?\b/i)
  if (days) return Number(days[1])
  const weeks = text.match(/\b(\d{1,2})\s*weeks?\b/i)
  if (weeks) return Number(weeks[1]) * 7
  const months = text.match(/\b(\d{1,2})\s*months?\b/i)
  if (months) return Number(months[1]) * 30
  const years = text.match(/\b(\d{1,2})\s*years?\b/i)
  if (years) return Number(years[1]) * 365
  if (/\b(immediate|immediately|asap|this week|this month|urgent)\b/i.test(text)) return 14
  return undefined
}

function extractMaxTimelineDaysFromRules(dna: BusinessDnaInput): number | undefined {
  const joined = dna.business_rules_and_restrictions.qualification_rules.join(' ')
  const match = joined.match(/within\s+(\d{1,2})\s*(months?|weeks?|days?)/i)
  if (!match) return undefined
  const val = Number(match[1])
  const unit = match[2].toLowerCase()
  if (unit.startsWith('month')) return val * 30
  if (unit.startsWith('week')) return val * 7
  return val
}

function tokenizeSignificant(text: string): string[] {
  const stop = new Set([
    'and', 'the', 'for', 'with', 'from', 'that', 'this', 'your', 'our', 'are', 'under',
    'over', 'within', 'only', 'minimum', 'budget', 'looking', 'seeking', 'need', 'want',
  ])
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 3 && !stop.has(t))
}

function matchesDisqualifiedProfile(dna: BusinessDnaInput, leadTextLower: string): string | null {
  const disqRaw = dna.target_customer.disqualified_profiles.trim()
  if (!disqRaw) return null
  const clauses = disqRaw
    .split(/[,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean)

  for (const clause of clauses) {
    const clauseLower = clause.toLowerCase()
    if (leadTextLower.includes(clauseLower)) {
      return clause
    }
    const tokens = tokenizeSignificant(clauseLower)
    if (tokens.length >= 2) {
      const hits = tokens.filter(t => leadTextLower.includes(t))
      if (hits.length >= Math.min(2, tokens.length) && hits.length / tokens.length >= 0.6) {
        return clause
      }
    }
  }
  return null
}

function toDbClassification(status: QualificationStatus): DbClassification {
  if (status === 'qualified') return 'qualified'
  if (status === 'disqualified') return 'unqualified'
  return 'review'
}

export async function evaluateLeadWithBusinessDna(params: {
  dnaResolution: ApprovedDnaResolution
  lead: LeadEvaluationInput
  knowledgeSnippets?: Array<{ title: string; content: string }>
  provider?: AIProvider
  model?: string
}): Promise<DnaLeadEvaluationResult> {
  const { dnaResolution, lead } = params
  const evaluatedAt = new Date().toISOString()

  // Fail closed: never invent business rules or qualify without approved Business DNA
  if (!dnaResolution.ok) {
    return {
      qualification_status: 'needs_human_review',
      db_classification: 'review',
      score: 0,
      score_breakdown: {
        budget_fit: 0,
        service_fit: 0,
        location_fit: 0,
        timeline_fit: 0,
        intent_signals: 0,
        completeness: 0,
      },
      confidence: 0,
      reasons: [dnaResolution.message],
      missing_information: ['approved_business_dna'],
      reasoning_summary: dnaResolution.message,
      dna_version: dnaResolution.version,
      evaluated_at: evaluatedAt,
      provider: 'dna-guardrail',
      model: 'none',
    }
  }

  const dna = dnaResolution.dna
  const combinedLeadText = [
    lead.serviceInquiry ?? '',
    lead.budgetText ?? '',
    lead.location ?? '',
    lead.timelineText ?? '',
    lead.financingStatus ?? '',
    JSON.stringify(lead.answers ?? {}),
  ]
    .filter(Boolean)
    .join(' ')
  const leadLower = combinedLeadText.toLowerCase()

  const minBudget = dna.services_and_products.minimum_budget
  const parsedBudget =
    lead.budgetNumeric ??
    parseBudgetAmount(lead.budgetText) ??
    parseBudgetAmount(lead.serviceInquiry) ??
    parseBudgetAmount(String(lead.answers?.budget ?? ''))

  const parsedTimeline =
    lead.timelineDays ??
    parseTimelineDays(lead.timelineText) ??
    parseTimelineDays(lead.serviceInquiry) ??
    parseTimelineDays(String(lead.answers?.timeline ?? ''))

  const reasons: string[] = []
  const missing: string[] = []
  const breakdown: ScoreBreakdown = {
    budget_fit: 0,
    service_fit: 0,
    location_fit: 0,
    timeline_fit: 0,
    intent_signals: 0,
    completeness: 0,
  }

  // 1. Disqualified profile check
  const disqHit = matchesDisqualifiedProfile(dna, leadLower)
  if (disqHit) {
    reasons.push(`Matches disqualified profile in Business DNA v${dnaResolution.version}: "${disqHit}".`)
  }

  // 2. Budget fit (0-25)
  let budgetDisqualified = false
  if (minBudget > 0) {
    if (parsedBudget !== undefined) {
      if (parsedBudget >= minBudget) {
        const ratio = parsedBudget / minBudget
        breakdown.budget_fit = ratio >= 1.25 ? 25 : 21
        reasons.push(`Budget (${parsedBudget.toLocaleString()} ${dna.services_and_products.currency}) meets minimum ${minBudget.toLocaleString()} ${dna.services_and_products.currency}.`)
      } else {
        budgetDisqualified = true
        breakdown.budget_fit = 0
        reasons.push(`Budget (${parsedBudget.toLocaleString()} ${dna.services_and_products.currency}) is below minimum ${minBudget.toLocaleString()} ${dna.services_and_products.currency}.`)
      }
    } else {
      breakdown.budget_fit = 5
      missing.push('budget')
      reasons.push(`Budget not specified; Business DNA requires minimum ${minBudget.toLocaleString()} ${dna.services_and_products.currency}.`)
    }
  } else {
    breakdown.budget_fit = parsedBudget !== undefined ? 22 : 15
    if (parsedBudget !== undefined) reasons.push(`Budget provided (${parsedBudget.toLocaleString()}).`)
  }

  // 3. Service / Offering fit (0-20)
  const offerings = dna.services_and_products.offerings
  if (offerings.length > 0) {
    const offeringTokens = offerings.flatMap(o => tokenizeSignificant(o))
    const matchedOfferings = offerings.filter(o => {
      const toks = tokenizeSignificant(o)
      return toks.some(t => leadLower.includes(t))
    })
    const industryTokens = tokenizeSignificant(dna.business_profile.industry)
    const industryHit = industryTokens.some(t => leadLower.includes(t))
    if (matchedOfferings.length > 0) {
      breakdown.service_fit = 20
      reasons.push(`Matches Business DNA offering: "${matchedOfferings[0]}".`)
    } else if (industryHit || offeringTokens.some(t => leadLower.includes(t))) {
      breakdown.service_fit = 14
      reasons.push(`Aligns with ${dna.business_profile.industry} services.`)
    } else if ((lead.serviceInquiry ?? '').trim().length < 5) {
      breakdown.service_fit = 4
      missing.push('service_requirement')
    } else {
      breakdown.service_fit = 8
      reasons.push(`Service inquiry does not explicitly match configured offerings (${offerings.slice(0, 2).join(', ')}).`)
    }
  } else {
    breakdown.service_fit = (lead.serviceInquiry ?? '').trim().length >= 5 ? 16 : 5
  }

  // 4. Location fit (0-15)
  const targetLocs = dna.target_customer.target_locations.filter(Boolean)
  const primaryLoc = dna.business_profile.location
  const allLocs = [...targetLocs, ...(primaryLoc ? [primaryLoc] : [])]
  const leadLocText = `${lead.location ?? ''} ${lead.serviceInquiry ?? ''}`.toLowerCase()
  if (allLocs.length > 0) {
    const matchedLoc = allLocs.find(loc =>
      tokenizeSignificant(loc).some(tok => leadLocText.includes(tok))
    )
    if (matchedLoc) {
      breakdown.location_fit = 15
      reasons.push(`Location aligns with target area (${matchedLoc}).`)
    } else if (!(lead.location ?? '').trim()) {
      breakdown.location_fit = 5
      missing.push('location')
    } else {
      breakdown.location_fit = 3
      reasons.push(`Location "${lead.location}" is outside primary target locations (${targetLocs.join(', ') || primaryLoc}).`)
    }
  } else {
    breakdown.location_fit = 12
  }

  // 5. Timeline fit (0-15)
  const maxRuleDays = extractMaxTimelineDaysFromRules(dna)
  let timelineMismatch = false
  if (parsedTimeline !== undefined) {
    if (maxRuleDays && parsedTimeline > maxRuleDays) {
      timelineMismatch = true
      breakdown.timeline_fit = 4
      reasons.push(`Timeline (~${parsedTimeline} days) exceeds preferred window (within ${maxRuleDays} days).`)
    } else if (parsedTimeline <= 30) {
      breakdown.timeline_fit = 15
      reasons.push(`High-urgency timeline (~${parsedTimeline} days).`)
    } else if (parsedTimeline <= 90) {
      breakdown.timeline_fit = 12
      reasons.push(`Near-term timeline (~${parsedTimeline} days).`)
    } else {
      breakdown.timeline_fit = 7
      reasons.push(`Longer timeline (~${parsedTimeline} days).`)
    }
  } else {
    breakdown.timeline_fit = 3
    missing.push('timeline')
  }

  // 6. Intent signals (0-15)
  let intentPts = 4
  if (/\b(pre-?approv|cash|ready|book|visit|tour|consultation|demo|schedule|asap)\b/i.test(leadLower)) {
    intentPts += 7
    reasons.push('High-intent buying/booking signals detected.')
  }
  if ((lead.financingStatus ?? '').trim() && !/unknown|none/i.test(lead.financingStatus ?? '')) {
    intentPts += 4
  }
  breakdown.intent_signals = Math.min(15, intentPts)

  // 7. Completeness (0-10)
  let compPts = 0
  if ((lead.email ?? '').includes('@') || (lead.phone ?? '').trim().length >= 6) compPts += 3
  if (parsedBudget !== undefined) compPts += 3
  if (parsedTimeline !== undefined) compPts += 2
  if ((lead.serviceInquiry ?? '').trim().length >= 10) compPts += 2
  breakdown.completeness = Math.min(10, compPts)

  const deterministicScore = Math.max(
    0,
    Math.min(
      100,
      breakdown.budget_fit +
        breakdown.service_fit +
        breakdown.location_fit +
        breakdown.timeline_fit +
        breakdown.intent_signals +
        breakdown.completeness
    )
  )

  let status: QualificationStatus
  let confidence = 0.85

  if (disqHit || budgetDisqualified) {
    status = 'disqualified'
    confidence = 0.92
  } else if (missing.length >= 2) {
    status = 'needs_more_info'
    confidence = 0.58
  } else if (timelineMismatch || (missing.length === 1 && deterministicScore < 65)) {
    status = 'needs_human_review'
    confidence = 0.64
  } else if (deterministicScore >= 65 && missing.length <= 1) {
    status = 'qualified'
    confidence = missing.length === 0 ? 0.91 : 0.8
  } else if (missing.length === 1) {
    status = 'needs_more_info'
    confidence = 0.65
  } else {
    status = 'needs_human_review'
    confidence = 0.68
  }

  let finalScore = deterministicScore
  let finalBreakdown = breakdown
  let finalReasons = reasons
  let finalMissing = missing
  let finalSummary = `${dna.business_profile.business_name} (DNA v${dnaResolution.version}): ${reasons.slice(0, 3).join(' ')}`
  let usedProvider = 'dna-rule-engine'
  let usedModel = 'deterministic-v2'
  let inputTokens = 0
  let outputTokens = 0

  // Optional live AI enhancement when an AI provider is configured (never overrides hard DNA disqualifiers)
  if (params.provider) {
    try {
      const aiRes = await generateValidated(params.provider, {
        model: params.model || 'gpt-4o-mini',
        systemPrompt: [
          'You are Buildicy Business DNA Lead Qualification Engine.',
          'Evaluate the lead STRICTLY using the provided approved Business DNA and approved knowledge snippets.',
          'NEVER invent business services, prices, locations, or policies not present in Business DNA.',
          'If critical criteria are missing, classify as needs_more_info or needs_human_review.',
        ].join(' '),
        input: {
          business_dna_version: dnaResolution.version,
          business_dna: dna,
          knowledge_snippets: params.knowledgeSnippets ?? [],
          lead,
          baseline_evaluation: {
            qualification_status: status,
            score: deterministicScore,
            score_breakdown: breakdown,
            reasons,
            missing_information: missing,
          },
        },
        outputSchema: dnaEvaluationOutputSchema,
        timeoutMs: 20_000,
        maxRetries: 1,
      })

      // Hard guardrail: AI cannot override a deterministic budget/disqualifier rejection
      const guardedStatus: QualificationStatus =
        disqHit || budgetDisqualified ? 'disqualified' : aiRes.output.qualification_status

      status = guardedStatus
      finalScore = guardedStatus === 'disqualified' ? Math.min(aiRes.output.score, 40) : aiRes.output.score
      finalBreakdown = aiRes.output.score_breakdown
      confidence = aiRes.output.confidence
      finalReasons = aiRes.output.reasons
      finalMissing = aiRes.output.missing_information
      finalSummary = aiRes.output.reasoning_summary
      usedProvider = params.provider.code
      usedModel = params.model || 'gpt-4o-mini'
      inputTokens = aiRes.inputTokens ?? 0
      outputTokens = aiRes.outputTokens ?? 0
    } catch {
      // Fall back cleanly to deterministic DNA evaluation
    }
  }

  return {
    qualification_status: status,
    db_classification: toDbClassification(status),
    score: status === 'disqualified' ? Math.min(finalScore, 40) : finalScore,
    score_breakdown: finalBreakdown,
    confidence,
    reasons: finalReasons.length > 0 ? finalReasons : ['Evaluated against approved Business DNA.'],
    missing_information: finalMissing,
    reasoning_summary: finalSummary,
    dna_version: dnaResolution.version,
    evaluated_at: evaluatedAt,
    provider: usedProvider,
    model: usedModel,
    inputTokens,
    outputTokens,
  }
}
