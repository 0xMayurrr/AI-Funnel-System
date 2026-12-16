import type { BusinessDnaInput } from '../../packages/contracts/src/index.ts'
import type { ApprovedDnaResolution } from '../../packages/ai-core/src/dna-qualification.ts'
import { configured, supabaseRequest, supabaseServiceRequest, type SupabaseEnv } from './supabase.ts'

export type MemoryDnaProfileRecord = {
  workspace_id: string
  status: string
  approved_version?: number
  dna?: BusinessDnaInput
  dna_payload?: BusinessDnaInput
  updated_at?: string
}

export type MemoryDnaVersionRecord = {
  id: string
  workspace_id: string
  version: number
  dna_payload: BusinessDnaInput
  status: string
  created_by?: string | null
  created_at: string
}

export async function resolveApprovedBusinessDnaSnapshot(params: {
  env: SupabaseEnv
  accessToken?: string
  workspaceId: string
  memoryBusinessDna: Record<string, MemoryDnaProfileRecord>
  memoryBusinessDnaVersions: Record<string, MemoryDnaVersionRecord[]>
}): Promise<ApprovedDnaResolution> {
  const { env, accessToken, workspaceId, memoryBusinessDna, memoryBusinessDnaVersions } = params

  if (!workspaceId || typeof workspaceId !== 'string') {
    return {
      ok: false,
      workspaceId: String(workspaceId ?? ''),
      reason: 'missing',
      status: 'missing',
      version: null,
      message: 'Workspace ID is required to resolve approved Business DNA.',
    }
  }

  if (!configured(env)) {
    const rec = memoryBusinessDna[workspaceId]
    if (!rec) {
      return {
        ok: false,
        workspaceId,
        reason: 'missing',
        status: 'missing',
        version: null,
        message: 'No Business DNA found for this workspace. Complete and approve Business DNA before AI execution.',
      }
    }
    if (rec.status === 'changes_requested' || rec.status === 'revoked') {
      return {
        ok: false,
        workspaceId,
        reason: 'changes_requested',
        status: rec.status,
        version: rec.approved_version ?? null,
        message: `Business DNA approval is "${rec.status}". AI execution is blocked until re-approved.`,
      }
    }

    const versions = (memoryBusinessDnaVersions[workspaceId] ?? [])
      .filter(v => v.workspace_id === workspaceId && v.status === 'approved' && typeof v.version === 'number' && v.version >= 1)
      .sort((a, b) => b.version - a.version)
    const latestApproved = versions[0]
    if (!latestApproved) {
      return {
        ok: false,
        workspaceId,
        reason: 'pending_approval',
        status: rec.status,
        version: null,
        message: `Business DNA is currently "${rec.status}" with no approved snapshot.`,
      }
    }

    const dnaToUse = latestApproved.dna_payload
    if (!dnaToUse?.business_profile?.business_name || !dnaToUse?.services_and_products?.offerings?.length) {
      return {
        ok: false,
        workspaceId,
        reason: 'incomplete',
        status: rec.status,
        version: latestApproved.version,
        message: 'Approved Business DNA snapshot is incomplete (missing business name or offerings).',
      }
    }

    return {
      ok: true,
      workspaceId,
      version: latestApproved.version,
      dna: dnaToUse,
      updatedAt: latestApproved.created_at ?? rec.updated_at,
    }
  }

  const fetchFn = accessToken
    ? <T>(p: string) => supabaseRequest<T>(env, accessToken, p)
    : <T>(p: string) => supabaseServiceRequest<T>(env, p)

  const profileRows = await fetchFn<Array<Record<string, unknown>>>(
    `/rest/v1/business_dna_profiles?select=workspace_id,status,approved_version,updated_at&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`
  )
  const profile = profileRows[0]
  if (!profile) {
    return {
      ok: false,
      workspaceId,
      reason: 'missing',
      status: 'missing',
      version: null,
      message: 'No Business DNA found for this workspace. Complete and approve Business DNA before AI execution.',
    }
  }

  const status = String(profile.status ?? 'draft')
  const approvedVersion = typeof profile.approved_version === 'number' && profile.approved_version > 0 ? profile.approved_version : null
  if (status === 'changes_requested' || status === 'revoked') {
    return {
      ok: false,
      workspaceId,
      reason: 'changes_requested',
      status,
      version: approvedVersion,
      message: `Business DNA approval is "${status}". AI execution is blocked until re-approved.`,
    }
  }

  const versionRows = await fetchFn<Array<{ workspace_id: string; version: number; dna_payload: BusinessDnaInput; status: string; created_at: string }>>(
    `/rest/v1/business_dna_versions?select=workspace_id,version,dna_payload,status,created_at&workspace_id=eq.${encodeURIComponent(workspaceId)}&status=eq.approved&order=version.desc&limit=1`
  )

  const latestApproved = versionRows[0]
  if (
    !latestApproved ||
    latestApproved.workspace_id !== workspaceId ||
    latestApproved.status !== 'approved' ||
    typeof latestApproved.version !== 'number' ||
    latestApproved.version < 1
  ) {
    return {
      ok: false,
      workspaceId,
      reason: 'pending_approval',
      status,
      version: null,
      message: `Business DNA is currently "${status}" with no approved snapshot.`,
    }
  }

  const dnaToUse = latestApproved.dna_payload
  if (!dnaToUse?.business_profile?.business_name || !dnaToUse?.services_and_products?.offerings?.length) {
    return {
      ok: false,
      workspaceId,
      reason: 'incomplete',
      status,
      version: latestApproved.version,
      message: 'Approved Business DNA snapshot is incomplete (missing business name or offerings).',
    }
  }

  return {
    ok: true,
    workspaceId,
    version: latestApproved.version,
    dna: dnaToUse,
    updatedAt: latestApproved.created_at ?? String(profile.updated_at ?? ''),
  }
}
