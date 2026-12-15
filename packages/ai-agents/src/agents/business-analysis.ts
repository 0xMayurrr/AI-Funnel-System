import { z } from 'zod'
import { generateValidated } from '../../../ai-core/src/index.ts'
import { getAgentSystemPrompt } from '../prompts/registry.ts'
import { sanitizeUntrustedText } from '../policies/guardrails.ts'
import { resolveAgentThinkingProfile } from '../policies/thinking.ts'
import type { AgentContext } from '../types.ts'

export const businessAnalysisInputSchema = z.object({
  businessName: z.string().min(1),
  industry: z.string().default('General Business'),
  websiteUrl: z.string().optional(),
  websiteText: z.string().default(''),
  headings: z.array(z.string()).default([]),
  bookingLinks: z.array(z.string()).default([]),
  structuredData: z.array(z.record(z.string(), z.unknown())).default([]),
  documentTexts: z.array(z.object({ title: z.string(), content: z.string() })).default([]),
})

export const businessAnalysisOutputSchema = z.object({
  business_name: z.string().optional(),
  industry: z.string().optional(),
  location: z.string().optional(),
  business_hours: z.string().optional(),
  timezone: z.string().optional(),
  brand_tone: z.string().optional(),
  extracted_summary: z.string().optional(),
  offerings: z.array(z.string()),
  currency: z.string().optional(),
  minimum_budget: z.number().min(0).optional(),
  target_audience: z.string(),
  target_locations: z.array(z.string()).default([]),
  pricing_notes: z.string(),
  suggested_questions: z.array(z.string()),
  booking_url: z.string().optional(),
  missing_information: z.array(z.string()),
  conflicts: z.array(z.string()),
  requires_client_approval: z.literal(true),
  confidence: z.number().min(0).max(1),
})

export type BusinessAnalysisInput = z.input<typeof businessAnalysisInputSchema>
export type BusinessAnalysisOutput = z.infer<typeof businessAnalysisOutputSchema>

function inferIndustryFromText(text: string, fallback: string): string {
  const lower = text.toLowerCase()
  if (/\b(ai growth|lead capture|ai funnel|ai receptionist|saas|software|platform|api|cloud|b2b|crm|automation)\b/.test(lower)) {
    return /\b(ai growth|lead capture|ai funnel|ai receptionist)\b/.test(lower)
      ? 'AI Growth Systems & Lead Automation'
      : 'B2B SaaS & Software'
  }
  if (/\b(real estate|villa|penthouse|brokerage|properties|mls|realtor)\b/.test(lower)) return 'Luxury Real Estate & Brokerage'
  if (/\b(dental|clinic|patient|medical|orthodontic|implant|dermatolog|medspa)\b/.test(lower)) return 'Healthcare & Medical Aesthetics'
  if (/\b(law|legal|attorney|consulting|advisory|accounting|agency)\b/.test(lower)) return 'Professional Services & Consulting'
  if (/\b(university|admissions|tutoring|academy|course|education)\b/.test(lower)) return 'Education & Training'
  return fallback
}

function inferMinimumBudgetFromText(text: string): number | undefined {
  const mMatch = text.match(/\$\s?(\d+(?:\.\d+)?)\s?(?:m|million)\b/i)
  if (mMatch) return Math.round(Number(mMatch[1]) * 1_000_000)
  const kMatch = text.match(/\$\s?(\d+(?:\.\d+)?)\s?k\b/i)
  if (kMatch) return Math.round(Number(kMatch[1]) * 1_000)
  const numMatch = text.match(/\$\s?(\d{1,3}(?:,\d{3})+)/)
  if (numMatch) return Number(numMatch[1].replace(/,/g, ''))
  return undefined
}

function extractLocationFromStructured(structured: Array<Record<string, unknown>>, text: string): string | undefined {
  for (const item of structured) {
    const area = item.areaServed
    if (typeof area === 'string' && area.trim()) return area.trim()
    const addr = item.address as Record<string, unknown> | undefined
    if (addr && typeof addr === 'object') {
      const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(v => typeof v === 'string' && v.trim())
      if (parts.length > 0) return parts.join(', ')
    }
  }
  const locMatch = text.match(/\b(?:located in|serving|based in|headquartered in)\s+([A-Z][A-Za-z\s,]{3,45})/i)
  return locMatch?.[1]?.trim()
}

function extractHoursFromStructured(structured: Array<Record<string, unknown>>, text: string): string | undefined {
  for (const item of structured) {
    if (typeof item.openingHours === 'string' && item.openingHours.trim()) return item.openingHours.trim()
  }
  const hrsMatch = text.match(/\b(?:Mon(?:day)?\s*[-–]\s*(?:Fri|Sat|Sun)(?:day)?[^.\n]{0,40})/i)
  return hrsMatch?.[0]?.trim()
}

export function inferTimezoneFromLocation(location?: string, text = ''): { timezone: string; tzLabel: string; defaultHours: string } | undefined {
  const hay = `${location ?? ''} ${text}`.toLowerCase()
  if (/\b(india|tamil nadu|coimbatore|chennai|bengaluru|bangalore|mumbai|delhi|hyderabad|pune|kolkata|karnataka|maharashtra|ist)\b/i.test(hay)) {
    return { timezone: 'Asia/Kolkata', tzLabel: 'IST', defaultHours: 'Mon–Sat, 9:30 AM – 6:30 PM IST' }
  }
  if (/\b(dubai|abu dhabi|uae|united arab emirates|sharjah)\b/i.test(hay)) {
    return { timezone: 'Asia/Dubai', tzLabel: 'GST', defaultHours: 'Sun–Thu, 9:00 AM – 6:00 PM GST' }
  }
  if (/\b(london|manchester|birmingham|united kingdom|england|scotland|uk)\b/i.test(hay)) {
    return { timezone: 'Europe/London', tzLabel: 'GMT', defaultHours: 'Mon–Fri, 9:00 AM – 6:00 PM GMT' }
  }
  if (/\b(singapore)\b/i.test(hay)) {
    return { timezone: 'Asia/Singapore', tzLabel: 'SGT', defaultHours: 'Mon–Fri, 9:00 AM – 6:00 PM SGT' }
  }
  if (/\b(sydney|melbourne|brisbane|australia)\b/i.test(hay)) {
    return { timezone: 'Australia/Sydney', tzLabel: 'AEST', defaultHours: 'Mon–Fri, 9:00 AM – 5:30 PM AEST' }
  }
  if (/\b(toronto|vancouver|montreal|canada)\b/i.test(hay)) {
    return { timezone: 'America/Toronto', tzLabel: 'EST', defaultHours: 'Mon–Fri, 9:00 AM – 5:30 PM EST' }
  }
  if (/\b(california|san francisco|los angeles|seattle|oregon|pst|pdt)\b/i.test(hay)) {
    return { timezone: 'America/Los_Angeles', tzLabel: 'PST', defaultHours: 'Mon–Fri, 9:00 AM – 6:00 PM PST' }
  }
  if (/\b(texas|austin|dallas|chicago|illinois|cst|cdt)\b/i.test(hay)) {
    return { timezone: 'America/Chicago', tzLabel: 'CST', defaultHours: 'Mon–Fri, 9:00 AM – 6:00 PM CST' }
  }
  if (/\b(new york|miami|florida|boston|atlanta|united states|usa|est|edt)\b/i.test(hay)) {
    return { timezone: 'America/New_York', tzLabel: 'EST', defaultHours: 'Mon–Fri, 9:00 AM – 6:00 PM EST' }
  }
  return undefined
}

function reconcileLocationAndTimezone(
  output: BusinessAnalysisOutput,
  fallbackIndustry: string,
  siteText: string
): BusinessAnalysisOutput {
  const geo = inferTimezoneFromLocation(output.location, siteText.slice(0, 1200))
  const timezone = geo?.timezone || output.timezone?.trim() || 'UTC'

  let businessHours = output.business_hours?.trim() || ''
  if (!businessHours) {
    businessHours = geo?.defaultHours || 'Mon–Fri, 9:00 AM – 6:00 PM'
  } else if (geo && /\b(EST|EDT|PST|PDT|CST|CDT|GMT|IST|GST|SGT|AEST)\b/i.test(businessHours) && !new RegExp(`\\b${geo.tzLabel}\\b`, 'i').test(businessHours)) {
    businessHours = businessHours.replace(/\b(EST|EDT|PST|PDT|CST|CDT|GMT|IST|GST|SGT|AEST)\b/gi, geo.tzLabel)
  }

  return {
    ...output,
    industry: output.industry?.trim() || fallbackIndustry,
    timezone,
    business_hours: businessHours,
    brand_tone: output.brand_tone?.trim() || 'Clear, consultative, and responsive',
    requires_client_approval: true,
  }
}

export async function runBusinessAnalysisAgent(
  ctx: AgentContext,
  rawInput: BusinessAnalysisInput
): Promise<{ output: BusinessAnalysisOutput; validationStatus: 'validated' | 'fallback'; inputTokens: number; outputTokens: number }> {
  const input = businessAnalysisInputSchema.parse(rawInput)
  const sanitizedDocs = input.documentTexts.map(d => ({ title: d.title, content: sanitizeUntrustedText(d.content, 2000) }))
  const sanitizedSite = sanitizeUntrustedText(input.websiteText, 6000)
  const sanitizedHeadings = input.headings.map(h => sanitizeUntrustedText(h, 200)).filter(Boolean)
  const combinedText = [sanitizedHeadings.join('. '), sanitizedSite].filter(Boolean).join('\n')
  const inferredIndustry = inferIndustryFromText(combinedText, input.industry)

  if (ctx.provider) {
    try {
      const res = await generateValidated(ctx.provider, {
        model: ctx.model,
        systemPrompt: getAgentSystemPrompt('business-analysis'),
        input: {
          ...input,
          industry: inferredIndustry,
          headings: sanitizedHeadings,
          websiteText: sanitizedSite,
          structuredData: input.structuredData.slice(0, 4),
          documentTexts: sanitizedDocs,
        },
        outputSchema: businessAnalysisOutputSchema,
        timeoutMs: 25000,
        maxRetries: 1,
        thinking: ctx.thinkingProfile ?? resolveAgentThinkingProfile('business-analysis', ctx, input),
      })
      return {
        output: reconcileLocationAndTimezone(res.output, inferredIndustry, combinedText),
        validationStatus: 'validated',
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
      }
    } catch {
      // Fall through to deterministic extraction
    }
  }

  const inferredBudget = inferMinimumBudgetFromText(combinedText)
  const inferredBookingUrl = input.bookingLinks[0] || ''
  const inferredLocation = extractLocationFromStructured(input.structuredData, combinedText)
  const geo = inferTimezoneFromLocation(inferredLocation, combinedText.slice(0, 1200))
  const inferredHours = extractHoursFromStructured(input.structuredData, combinedText) || geo?.defaultHours

  const missing: string[] = [
    'Qualification rules, AI restrictions & compliance guardrails (must be defined by human team)',
  ]
  if (!sanitizedSite && sanitizedDocs.length === 0) missing.push('Website content or supporting documents')
  if (!inferredBookingUrl) missing.push('Calendar or booking link')
  if (inferredBudget === undefined) missing.push('Minimum budget / eligibility threshold')

  const extractedOfferings = Array.from(new Set(
    sanitizedHeadings
      .filter(h => h.length >= 4 && h.length <= 80 && !/^(home|about|contact|menu|login|sign in)$/i.test(h))
  )).slice(0, 6)

  const offerings = extractedOfferings.length > 0
    ? extractedOfferings
    : [`${input.businessName} Core Consultation`, `${inferredIndustry} Service Package`]

  const summary = sanitizedSite
    ? sanitizedSite.slice(0, 480) + (sanitizedSite.length > 480 ? '…' : '')
    : `Analyzed ${input.businessName} (${inferredIndustry}).`

  const rawOutput: BusinessAnalysisOutput = {
    business_name: input.businessName,
    industry: inferredIndustry,
    location: inferredLocation || 'Primary Service Area (Confirm location)',
    business_hours: inferredHours || 'Mon–Fri, 9:00 AM – 6:00 PM',
    timezone: geo?.timezone || 'UTC',
    brand_tone: 'Consultative, clear, and responsive',
    extracted_summary: summary,
    offerings,
    currency: 'USD',
    minimum_budget: inferredBudget,
    target_audience: `Prospective ${inferredIndustry} clients seeking ${offerings.slice(0, 2).join(' and ')}.`,
    target_locations: inferredLocation ? [inferredLocation] : [],
    pricing_notes: inferredBudget !== undefined
      ? `Detected pricing/budget signal around $${inferredBudget.toLocaleString()} from website content; confirm exact tiers before publishing.`
      : 'Verify pricing tiers and minimum qualification budget manually before publishing.',
    suggested_questions: [
      'What specific service or outcome are you looking for?',
      'What is your target timeline to get started?',
      'What budget range have you allocated for this?',
    ],
    booking_url: inferredBookingUrl || undefined,
    missing_information: missing,
    conflicts: [],
    requires_client_approval: true,
    confidence: sanitizedSite || sanitizedDocs.length > 0 ? 0.84 : 0.58,
  }

  return {
    output: reconcileLocationAndTimezone(rawOutput, inferredIndustry, combinedText),
    validationStatus: 'fallback',
    inputTokens: 0,
    outputTokens: 0,
  }
}
