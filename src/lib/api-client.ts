const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const AUTH_KEYS = [
  'buildicy_logged_in',
  'buildicy_role',
  'buildicy_user_email',
  'buildicy_access_token',
  'buildicy_refresh_token',
  'buildicy_workspace_id',
] as const

export type AuthStorageAdapter = {
  getSession(key: string): string | null
  setSession(key: string, value: string): void
  removeSession(key: string): void
  getLocal(key: string): string | null
  setLocal(key: string, value: string): void
  removeLocal(key: string): void
}

export type ApiError = Error & {
  code?: string
  status?: number
  requestId?: string
}

export type ApiClientDeps = {
  fetch?: typeof globalThis.fetch
  storage?: AuthStorageAdapter
  onSessionExpired?: () => void
}

export function createBrowserAuthStorage(): AuthStorageAdapter {
  return {
    getSession: (key) => (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null),
    setSession: (key, value) => {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, value)
    },
    removeSession: (key) => {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key)
    },
    getLocal: (key) => (typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null),
    setLocal: (key, value) => {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
    },
    removeLocal: (key) => {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(key)
    },
  }
}

export function createApiClient(deps: ApiClientDeps = {}) {
  const fetchImpl = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))
  const storage = deps.storage ?? createBrowserAuthStorage()
  const onSessionExpired =
    deps.onSessionExpired ??
    (() => {
      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.href = '/login'
      }
    })

  let refreshPromise: Promise<string | null> | null = null
  let sessionExpiredHandled = false
  let signOutPromise: Promise<void> | null = null

  const getToken = () =>
    storage.getSession('buildicy_access_token') ?? storage.getLocal('buildicy_access_token')

  const getRefreshToken = () =>
    storage.getSession('buildicy_refresh_token') ?? storage.getLocal('buildicy_refresh_token')

  const getWorkspaceId = () => {
    const raw = storage.getSession('buildicy_workspace_id') ?? storage.getLocal('buildicy_workspace_id')
    return raw && UUID_RE.test(raw) ? raw : null
  }

  const persistTokens = (accessToken: string, refreshToken?: string) => {
    sessionExpiredHandled = false
    storage.setSession('buildicy_access_token', accessToken)
    storage.setLocal('buildicy_access_token', accessToken)
    if (refreshToken) {
      storage.setSession('buildicy_refresh_token', refreshToken)
      storage.setLocal('buildicy_refresh_token', refreshToken)
    }
  }

  const clearAuthStorage = () => {
    for (const key of AUTH_KEYS) {
      storage.removeSession(key)
      storage.removeLocal(key)
    }
  }

  const handleSessionExpired = () => {
    clearAuthStorage()
    if (!sessionExpiredHandled) {
      sessionExpiredHandled = true
      onSessionExpired()
    }
  }

  const refreshAccessToken = async (): Promise<string | null> => {
    if (refreshPromise) return refreshPromise

    refreshPromise = (async () => {
      const refreshToken = getRefreshToken()
      if (!refreshToken) {
        handleSessionExpired()
        return null
      }

      try {
        const refreshed = await fetchImpl('/api/v1/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: refreshToken }),
        })
        if (!refreshed.ok) {
          handleSessionExpired()
          return null
        }
        const payload = (await refreshed.json().catch(() => ({}))) as {
          data?: { access_token?: string; refresh_token?: string }
        }
        const nextAccessToken = payload.data?.access_token
        if (!nextAccessToken) {
          handleSessionExpired()
          return null
        }
        persistTokens(nextAccessToken, payload.data?.refresh_token)
        return nextAccessToken
      } catch {
        handleSessionExpired()
        return null
      } finally {
        refreshPromise = null
      }
    })()

    return refreshPromise
  }

  const buildError = (
    message: string,
    status: number,
    code?: string,
    requestId?: string
  ): ApiError => {
    const error = new Error(message) as ApiError
    error.code = code
    error.status = status
    error.requestId = requestId
    return error
  }

  const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const send = (authToken: string | null) => {
      const isForm = typeof FormData !== 'undefined' && init?.body instanceof FormData
      const workspaceId = getWorkspaceId()
      return fetchImpl(`/api/v1${path}`, {
        ...init,
        headers: {
          ...(isForm ? {} : { 'Content-Type': 'application/json' }),
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}),
          ...init?.headers,
        },
      })
    }

    const canRefresh = path !== '/auth/refresh' && path !== '/auth/sign-in' && path !== '/auth/sign-out'
    let response = await send(getToken())

    if (response.status === 401 && canRefresh) {
      if (!getRefreshToken()) {
        handleSessionExpired()
        throw buildError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED')
      }
      const nextToken = await refreshAccessToken()
      if (!nextToken) {
        throw buildError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED')
      }
      // Retry exactly once with the refreshed token; never loop on a second 401
      response = await send(nextToken)
      if (response.status === 401) {
        handleSessionExpired()
        throw buildError('Your session has expired. Please sign in again.', 401, 'SESSION_EXPIRED')
      }
    }

    const payload = (await response.json().catch(() => ({}))) as {
      data?: T
      error?: { code?: string; message?: string; requestId?: string }
    }
    if (!response.ok) {
      const requestId = payload.error?.requestId ?? response.headers.get('X-Request-Id') ?? undefined
      throw buildError(
        payload.error?.message ?? 'The request could not be completed.',
        response.status,
        payload.error?.code,
        requestId
      )
    }
    return payload.data as T
  }

  const signOut = async (): Promise<void> => {
    if (signOutPromise) return signOutPromise
    signOutPromise = (async () => {
      const token = getToken()
      clearAuthStorage()
      if (token) {
        await fetchImpl('/api/v1/auth/sign-out', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => undefined)
      }
    })().finally(() => {
      signOutPromise = null
    })
    return signOutPromise
  }

  return {
    api,
    signOut,
    refreshAccessToken,
    clearAuthStorage,
    persistTokens,
    getToken,
    getRefreshToken,
    getWorkspaceId,
  }
}

export const defaultApiClient = createApiClient()
export const api = defaultApiClient.api
