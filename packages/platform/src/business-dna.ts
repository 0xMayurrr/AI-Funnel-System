import type { BusinessDnaInput } from '../../contracts/src/index'

export interface DnaConflict {
  id: string
  severity: 'warning' | 'error'
  field: string
  message: string
  suggestion: string
}

export interface BusinessDnaRecord {
  workspace_id: string
  status: 'draft' | 'submitted_for_review' | 'changes_requested' | 'approved'
  dna: BusinessDnaInput
  conflicts: DnaConflict[]
  completeness_score: number
  approved_version?: number
  client_approved_at?: string | null
  admin_approved_at?: string | null
  admin_review_notes?: string
  updated_at: string
}

export interface BusinessDnaVersionSnapshot {
  id: string
  workspace_id: string
  version: number
  dna_payload: BusinessDnaInput
  status: 'approved' | 'superseded'
  created_by?: string | null
  created_at: string
}

export function analyzeBusinessDna(dna: BusinessDnaInput): {
  conflicts: DnaConflict[]
  completeness_score: number
} {
  const conflicts: DnaConflict[] = []
  let score = 0

  // 1. Business profile (15 pts)
  if (dna.business_profile.business_name && dna.business_profile.industry && dna.business_profile.location) {
    score += 15
  } else {
    conflicts.push({
      id: 'missing-profile',
      severity: 'error',
      field: 'business_profile',
      message: 'Business name, industry, and primary location are required.',
      suggestion: 'Complete Step 1 with your business identity and service area.',
    })
  }

  // 2. Services & minimum budget (15 pts)
  if (dna.services_and_products.offerings.length > 0) {
    score += 15
  } else {
    conflicts.push({
      id: 'missing-offerings',
      severity: 'error',
      field: 'services_and_products',
      message: 'No services or products listed.',
      suggestion: 'Add at least one core service or property offering in Step 2.',
    })
  }

  // 3. Website extraction (10 pts)
  if (dna.website_extraction.website_url.trim()) {
    score += 10
    if (dna.website_extraction.extraction_status === 'not_started') {
      conflicts.push({
        id: 'website-not-extracted',
        severity: 'warning',
        field: 'website_extraction',
        message: 'Website URL provided but business summary has not been extracted yet.',
        suggestion: 'Run website extraction in Step 3 so AI has verified context.',
      })
    }
  }

  // 4. Documents (15 pts)
  if (dna.documents.length > 0) {
    score += 15
  } else {
    conflicts.push({
      id: 'no-documents',
      severity: 'warning',
      field: 'documents',
      message: 'No supporting PDFs, brochures, FAQs, or price lists uploaded.',
      suggestion: 'Upload at least one price list or FAQ document in Step 4.',
    })
  }

  // 5. Target customer (15 pts)
  if (dna.target_customer.ideal_customer_profile.trim().length >= 15) {
    score += 15
  } else {
    conflicts.push({
      id: 'thin-icp',
      severity: 'warning',
      field: 'target_customer',
      message: 'Target customer profile is too brief for accurate AI qualification.',
      suggestion: 'Describe ideal buyers and disqualified profiles in Step 5.',
    })
  }

  // Conflict check: Minimum budget vs disqualified text mismatch
  const disqLower = dna.target_customer.disqualified_profiles.toLowerCase()
  const rulesText = dna.business_rules_and_restrictions.qualification_rules.join(' ').toLowerCase()
  if (dna.services_and_products.minimum_budget >= 1000000 && disqLower.includes('under $500k') && rulesText.includes('under $2m')) {
    conflicts.push({
      id: 'budget-threshold-conflict',
      severity: 'error',
      field: 'business_rules_and_restrictions',
      message: 'Conflicting minimum budget: Services state $1M, disqualified profiles mention $500k, and AI rules mention $2M.',
      suggestion: 'Align your minimum budget threshold across Services (Step 2) and AI Rules (Step 6).',
    })
  }

  // 6. Business rules & restrictions (15 pts)
  if (
    dna.business_rules_and_restrictions.qualification_rules.length > 0 &&
    dna.business_rules_and_restrictions.ai_restrictions.length > 0
  ) {
    score += 15
  } else {
    conflicts.push({
      id: 'missing-restrictions',
      severity: 'warning',
      field: 'business_rules_and_restrictions',
      message: 'AI restrictions or qualification rules are incomplete.',
      suggestion: 'Define what the AI must never promise (e.g. legal/mortgage guarantees) in Step 6.',
    })
  }

  // 7. Required integrations (15 pts)
  if (dna.required_integrations.booking_url.trim()) {
    score += 15
  } else {
    conflicts.push({
      id: 'missing-booking-url',
      severity: 'error',
      field: 'required_integrations',
      message: 'No calendar booking link configured.',
      suggestion: 'Provide your Calendly, Cal.com, or Google Calendar link in Step 7.',
    })
  }

  return {
    conflicts,
    completeness_score: Math.min(100, score),
  }
}
