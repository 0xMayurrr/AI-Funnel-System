export const packageCodes = ['starter', 'growth', 'scale'] as const
export type PackageCode = (typeof packageCodes)[number]

export const featureKeys = [
  'ai_funnel_capture',
  'ai_qualification_scoring',
  'personalised_followups',
  'business_knowledge_base',
  'appointment_booking',
  'calendar_integration',
  'booking_reminders',
  'ai_noshow_recovery',
  'lead_dashboard',
  'human_handover',
  'ai_voice_receptionist',
  'incoming_call_handling',
  'whatsapp_ai_conversations',
  'missed_call_recovery',
  'voice_lead_qualification',
  'intelligent_scheduling',
  'multi_channel_enquiry',
  'ai_lead_reactivation',
  'ai_conversation_insights',
  'ai_conversion_optimisation',
] as const

export type FeatureKey = (typeof featureKeys)[number]

export interface PackageDefinition {
  code: PackageCode
  name: string
  tagline: string
  monthlyPriceLabel: string
  limits: {
    funnels: number
    leads_per_month: number
    ai_calls_per_month: number
    team_seats: number
  }
  features: readonly FeatureKey[]
  highlights: readonly string[]
}

const STARTER_FEATURES: readonly FeatureKey[] = [
  'ai_funnel_capture',
  'ai_qualification_scoring',
  'personalised_followups',
  'business_knowledge_base',
  'appointment_booking',
  'calendar_integration',
  'booking_reminders',
  'ai_noshow_recovery',
  'lead_dashboard',
  'human_handover',
]

const GROWTH_FEATURES: readonly FeatureKey[] = [
  ...STARTER_FEATURES,
  'ai_voice_receptionist',
  'incoming_call_handling',
  'whatsapp_ai_conversations',
  'missed_call_recovery',
  'voice_lead_qualification',
  'intelligent_scheduling',
  'multi_channel_enquiry',
]

const SCALE_FEATURES: readonly FeatureKey[] = [
  ...GROWTH_FEATURES,
  'ai_lead_reactivation',
  'ai_conversation_insights',
  'ai_conversion_optimisation',
]

export const BUILDICY_PACKAGES: Record<PackageCode, PackageDefinition> = {
  starter: {
    code: 'starter',
    name: 'Starter',
    tagline: 'AI Funnel & Booking System',
    monthlyPriceLabel: 'Starter Plan',
    limits: { funnels: 3, leads_per_month: 500, ai_calls_per_month: 1500, team_seats: 3 },
    features: STARTER_FEATURES,
    highlights: [
      'AI lead capture & custom DFY funnels',
      'AI qualification and lead scoring',
      'Personalised follow-ups & booking reminders',
      'Business knowledge base (Business DNA)',
      'Appointment booking & calendar integration',
      'AI No-show Recovery',
      'Lead dashboard & human handover',
    ],
  },
  growth: {
    code: 'growth',
    name: 'Growth',
    tagline: 'AI Funnel + AI Receptionist',
    monthlyPriceLabel: 'Growth Plan',
    limits: { funnels: 10, leads_per_month: 2500, ai_calls_per_month: 7500, team_seats: 10 },
    features: GROWTH_FEATURES,
    highlights: [
      'Everything in Starter',
      'AI Voice Receptionist & incoming call handling',
      'WhatsApp AI two-way conversations',
      'Missed-call recovery within seconds',
      'Voice lead qualification & intelligent scheduling',
      'Multi-channel enquiry handling',
    ],
  },
  scale: {
    code: 'scale',
    name: 'Scale',
    tagline: 'AI Growth Intelligence',
    monthlyPriceLabel: 'Scale Plan',
    limits: { funnels: -1, leads_per_month: 10000, ai_calls_per_month: 30000, team_seats: 25 },
    features: SCALE_FEATURES,
    highlights: [
      'Everything in Growth',
      'AI Lead Reactivation for dormant databases',
      'AI Conversation Insights & objection patterns',
      'AI Conversion Optimisation recommendations',
    ],
  },
}

export function normalizePackageCode(code?: string | null): PackageCode {
  if (code === 'starter' || code === 'growth' || code === 'scale') return code
  if (code === 'custom') return 'scale'
  return 'starter'
}

export function hasPackageFeature(packageCode: string | null | undefined, feature: FeatureKey): boolean {
  const pkg = BUILDICY_PACKAGES[normalizePackageCode(packageCode)]
  return pkg.features.includes(feature)
}

export function requiredPackageForFeature(feature: FeatureKey): PackageCode {
  if (BUILDICY_PACKAGES.starter.features.includes(feature)) return 'starter'
  if (BUILDICY_PACKAGES.growth.features.includes(feature)) return 'growth'
  return 'scale'
}

export function getPackageEntitlements(packageCode: string | null | undefined) {
  const normalized = normalizePackageCode(packageCode)
  const pkg = BUILDICY_PACKAGES[normalized]
  return {
    code: normalized,
    name: pkg.name,
    tagline: pkg.tagline,
    limits: pkg.limits,
    features: Object.fromEntries(featureKeys.map((k) => [k, pkg.features.includes(k)])) as Record<FeatureKey, boolean>,
  }
}
