'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, bootstrapEmbeddedSession } from './api'
import { FALLBACK_IMAGE, FALLBACK_VIDEO, TRENDING_LIVE_SLUGS, TRENDING_STUBS } from './catalog'
import type { CreativeCoreConfig } from './creative-types'
import { LOCAL_MODEL } from './local/model'
import type { LocalState } from './local/types'
import type { Me, Model } from './types'
import { isStudioHistoryOwnerScope } from './local/studio-history'

const INITIAL_LOCAL_STATE: LocalState = {
  status: 'offline',
  hint: 'unknown',
  system: null,
  unetFile: null,
}

interface StudioState {
  me: Me | null
  connected: boolean
  ownerScope: string | null
  imageModels: Model[]
  videoModels: Model[]
  textModels: Model[]
  trending: Model[]
  loadingModels: boolean
  modelsError: boolean
  modelsErrorMessage: string
  modelsReconnectRequired: boolean
  creativeCore: CreativeCoreConfig
  loadingCreativeConfig: boolean
  localState: LocalState
  connect: (key: string) => Promise<void>
  login: (email: string, password: string) => Promise<any>
  login2fa: (tempToken: string, code: string) => Promise<any>
  disconnect: () => void
  refreshMe: () => Promise<void>
  refreshModels: () => Promise<void>
  refreshCreativeConfig: () => Promise<void>
  refreshLocal: () => Promise<void>
}

const EMPTY_FEATURE_STATUS = {
  image: { configured: false, available: false, degraded: false, group_id: null },
  text: { configured: false, available: false, degraded: false, group_id: null },
  video: { configured: false, available: false, degraded: false, group_id: null },
}

const EMPTY_CORE_CONFIG: CreativeCoreConfig = {
  enabled: false,
  database: 'postgresql',
  asset_storage: 'filesystem',
  planner_enabled: false,
  features: { image: false, text: false, video: false },
  feature_status: EMPTY_FEATURE_STATUS,
  api_key_login_enabled: false,
}

const StudioCtx = createContext<StudioState>({
  me: null,
  connected: false,
  ownerScope: null,
  imageModels: FALLBACK_IMAGE,
  videoModels: FALLBACK_VIDEO,
  textModels: [{ slug: 'gpt-4.1-mini', name: 'GPT-4.1 mini', type: 'text', creator: 'OpenAI' }],
  trending: TRENDING_STUBS,
  loadingModels: true,
  modelsError: false,
  modelsErrorMessage: '',
  modelsReconnectRequired: false,
  creativeCore: EMPTY_CORE_CONFIG,
  loadingCreativeConfig: true,
  localState: INITIAL_LOCAL_STATE,
  connect: async () => {},
  login: async () => ({}),
  login2fa: async () => ({}),
  disconnect: () => {},
  refreshMe: async () => {},
  refreshModels: async () => {},
  refreshCreativeConfig: async () => {},
  refreshLocal: async () => {},
})

const AUTH_TRANSITION_KEY = 'cinlan:auth-transition'

function notifyAuthTransition(id: string, phase: 'changing' | 'settled') {
  try { localStorage.setItem(AUTH_TRANSITION_KEY, JSON.stringify({ id, phase })) } catch { /* Focus revalidation remains available when storage is blocked. */ }
}

function completeMe(value: Me): Me {
  if (!isStudioHistoryOwnerScope(value?.history_scope)) throw new Error('Account information is incomplete. Please sign in again.')
  return value
}

export function StudioProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [imageModels, setImageModels] = useState<Model[]>([])
  const [videoModels, setVideoModels] = useState<Model[]>([])
  const [textModels, setTextModels] = useState<Model[]>([])
  const [loadingModels, setLoadingModels] = useState(true)
  const [modelsError, setModelsError] = useState(false)
  const [modelsErrorMessage, setModelsErrorMessage] = useState('')
  const [modelsReconnectRequired, setModelsReconnectRequired] = useState(false)
  const [creativeCore, setCreativeCore] = useState<CreativeCoreConfig>(EMPTY_CORE_CONFIG)
  const [loadingCreativeConfig, setLoadingCreativeConfig] = useState(true)
  const [catalogAuthoritative, setCatalogAuthoritative] = useState(false)
  const [localState, setLocalState] = useState<LocalState>(INITIAL_LOCAL_STATE)
  const modelRequestId = useRef(0)
  const configRequestId = useRef(0)
  const meRequestId = useRef(0)
  const identityEpoch = useRef(0)
  const ownerScopeRef = useRef<string | null>(null)
  const authPending = useRef(false)
  const authOperationEpoch = useRef<number | null>(null)
  const remoteAuthPending = useRef(false)
  const remoteTransitionId = useRef<string | null>(null)
  const authQueue = useRef<Promise<void>>(Promise.resolve())

  const clearIdentity = useCallback(() => {
    const epoch = ++identityEpoch.current
    meRequestId.current += 1
    modelRequestId.current += 1
    configRequestId.current += 1
    ownerScopeRef.current = null
    setMe(null)
    setImageModels([])
    setVideoModels([])
    setTextModels([])
    setCatalogAuthoritative(false)
    setModelsError(false)
    setModelsErrorMessage('')
    setModelsReconnectRequired(false)
    setLoadingModels(false)
    return epoch
  }, [])

  const refreshMe = useCallback(async () => {
    if (authPending.current || remoteAuthPending.current) return
    const requestId = ++meRequestId.current
    const epoch = identityEpoch.current
    let nextMe: Me | null = null
    try { nextMe = completeMe(await api.me(AbortSignal.timeout(15_000))) } catch { /* Fail closed until a complete identity is available. */ }
    if (requestId !== meRequestId.current || epoch !== identityEpoch.current || authPending.current || remoteAuthPending.current) return
    if (ownerScopeRef.current && ownerScopeRef.current !== nextMe?.history_scope) clearIdentity()
    ownerScopeRef.current = nextMe?.history_scope ?? null
    setMe(nextMe)
  }, [clearIdentity])

  const changeAccount = useCallback(<T,>(run: (epoch: number) => Promise<T>): Promise<T> => {
    const epoch = clearIdentity()
    const transitionId = crypto.randomUUID()
    authPending.current = true
    authOperationEpoch.current = epoch
    remoteAuthPending.current = false
    remoteTransitionId.current = null
    notifyAuthTransition(transitionId, 'changing')
    // Web Locks serialize cookie changes across tabs; the promise queue covers browsers without them.
    const operation = authQueue.current.then(async () => {
      const execute = async () => {
        if (epoch !== identityEpoch.current) throw new DOMException('Account changed', 'AbortError')
        return run(epoch)
      }
      return navigator.locks?.request ? navigator.locks.request('cinlan-studio-auth-cookie', execute) : execute()
    }).finally(() => {
      if (authOperationEpoch.current === epoch) authPending.current = false
      notifyAuthTransition(transitionId, 'settled')
    })
    authQueue.current = operation.then(() => {}, () => {})
    return operation
  }, [clearIdentity])

  const acceptAccount = useCallback(async (epoch: number) => {
    const nextMe = completeMe(await api.me(AbortSignal.timeout(15_000)))
    if (epoch !== identityEpoch.current) throw new DOMException('Account changed', 'AbortError')
    ownerScopeRef.current = nextMe.history_scope
    setMe(nextMe)
  }, [])

  const refreshLocal = useCallback(async () => {
    setLocalState(INITIAL_LOCAL_STATE)
  }, [])

  const refreshCreativeConfig = useCallback(async () => {
    const requestId = ++configRequestId.current
    const epoch = identityEpoch.current
    try {
      const config = await api.creativeConfig()
      if (requestId === configRequestId.current && epoch === identityEpoch.current) setCreativeCore(config)
    } finally {
      if (requestId === configRequestId.current && epoch === identityEpoch.current) setLoadingCreativeConfig(false)
    }
  }, [])

  const refreshModels = useCallback(async () => {
    const requestId = ++modelRequestId.current
    setLoadingModels(true)
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const { models, authoritative = false, degraded = false, reconnect_required = false, error } = await api.models()
          if (degraded && attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 600))
            continue
          }
          if (requestId !== modelRequestId.current) return
          setImageModels(models.filter((m) => m.type === 'image'))
          setVideoModels(models.filter((m) => m.type === 'video'))
          setTextModels(models.filter((m) => m.type === 'text'))
          setCatalogAuthoritative(authoritative)
          setModelsError(degraded)
          setModelsErrorMessage(degraded ? (error?.message || '模型目录加载失败，请稍后重试') : '')
          setModelsReconnectRequired(degraded && reconnect_required)
          return
        } catch {
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 600))
            continue
          }
        }
      }
      if (requestId === modelRequestId.current) {
        setModelsError(true)
        setModelsErrorMessage('模型目录加载失败，请稍后重试')
        setModelsReconnectRequired(false)
      }
    } catch {
      if (requestId === modelRequestId.current) {
        setModelsError(true)
        setModelsErrorMessage('模型目录加载失败，请稍后重试')
        setModelsReconnectRequired(false)
      }
    } finally {
      if (requestId === modelRequestId.current) setLoadingModels(false)
    }
  }, [])

  useEffect(() => {
    const synchronize = async (clear: boolean) => {
      if (authPending.current || remoteAuthPending.current) return
      const previous = ownerScopeRef.current
      if (clear) clearIdentity()
      await refreshMe()
      if (clear || ownerScopeRef.current !== previous) void Promise.allSettled([refreshModels(), refreshCreativeConfig()])
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== AUTH_TRANSITION_KEY || !event.newValue) return
      try {
        // Ignore an older notification queued before the latest local or remote transition.
        if (localStorage.getItem(AUTH_TRANSITION_KEY) !== event.newValue) return
        const message = JSON.parse(event.newValue) as { id?: string; phase?: string }
        if (typeof message.id !== 'string') return
        if (message.phase === 'changing') {
          remoteAuthPending.current = true
          remoteTransitionId.current = message.id
          clearIdentity()
        } else if (message.phase === 'settled') {
          if (remoteAuthPending.current && remoteTransitionId.current !== message.id) return
          remoteAuthPending.current = false
          remoteTransitionId.current = null
          const settle = () => { void synchronize(true) }
          if (authPending.current) void authQueue.current.then(settle, settle)
          else settle()
        }
      } catch { /* Ignore malformed notifications and unavailable browser storage. */ }
    }
    const onFocus = () => {
      remoteAuthPending.current = false
      remoteTransitionId.current = null
      void synchronize(false)
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', onFocus)
    }
  }, [clearIdentity, refreshCreativeConfig, refreshMe, refreshModels])

  useEffect(() => {
    // No mounted guard: React StrictMode's dev double-invoke would otherwise
    // drop the resolved catalog and leave us on the fallback list.
    let active = true
    void (async () => {
      await bootstrapEmbeddedSession().catch(() => false)
      if (!active) return
      await Promise.all([
        refreshModels(),
        refreshMe(),
        refreshCreativeConfig().catch(() => {}),
      ])
    })()
    return () => { active = false }
  }, [refreshCreativeConfig, refreshMe, refreshModels])

  const connect = useCallback((key: string) => changeAccount(async (epoch) => {
    const response = await fetch('/api/v1/auth/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(15_000),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.message || 'Key 无效')
    if (epoch !== identityEpoch.current) throw new DOMException('Account changed', 'AbortError')
    await acceptAccount(epoch)
    void Promise.allSettled([refreshModels(), refreshCreativeConfig()])
  }), [acceptAccount, changeAccount, refreshCreativeConfig, refreshModels])

  const login = useCallback((email: string, password: string) => changeAccount(async (epoch) => {
    const response = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(15_000),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.message || '登录失败')
    if (epoch !== identityEpoch.current) throw new DOMException('Account changed', 'AbortError')
    if (data?.requires_2fa) return data
    await acceptAccount(epoch)
    void Promise.allSettled([refreshModels(), refreshCreativeConfig()])
    return data
  }), [acceptAccount, changeAccount, refreshCreativeConfig, refreshModels])

  const login2fa = useCallback((tempToken: string, code: string) => changeAccount(async (epoch) => {
    const response = await fetch('/api/v1/auth/login/2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ temp_token: tempToken, code }),
      signal: AbortSignal.timeout(15_000),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.message || '二次验证失败')
    if (epoch !== identityEpoch.current) throw new DOMException('Account changed', 'AbortError')
    await acceptAccount(epoch)
    void Promise.allSettled([refreshModels(), refreshCreativeConfig()])
    return data
  }), [acceptAccount, changeAccount, refreshCreativeConfig, refreshModels])

  const disconnect = useCallback(() => {
    void changeAccount(async (epoch) => {
      await fetch('/api/v1/auth/logout', { method: 'POST', signal: AbortSignal.timeout(15_000) })
      if (epoch === identityEpoch.current) await Promise.allSettled([refreshModels(), refreshCreativeConfig()])
    }).catch(() => {})
  }, [changeAccount, refreshCreativeConfig, refreshModels])

  const allowPreviewFallback = !catalogAuthoritative && (!me || loadingModels)
  const cloudImage = imageModels.length || !allowPreviewFallback ? imageModels : FALLBACK_IMAGE
  const resolvedImage = cloudImage.filter((model) => model.slug !== LOCAL_MODEL.slug)
  const resolvedVideo = videoModels.length || !allowPreviewFallback ? videoModels : FALLBACK_VIDEO
  const resolvedText = textModels.length || !allowPreviewFallback ? textModels : [{ slug: 'gpt-4.1-mini', name: 'GPT-4.1 mini', type: 'text', creator: 'OpenAI' }]
  const trending = [
    ...(TRENDING_LIVE_SLUGS.map((slug) =>
      [...resolvedImage, ...resolvedVideo].find((m) => m.slug === slug)
    ).filter(Boolean) as Model[]),
    ...TRENDING_STUBS,
  ]

  return (
    <StudioCtx.Provider
      value={{
        me,
        connected: !!me && isStudioHistoryOwnerScope(me.history_scope),
        ownerScope: me?.history_scope ?? null,
        imageModels: resolvedImage,
        videoModels: resolvedVideo,
        textModels: resolvedText,
        trending,
        loadingModels,
        modelsError,
        modelsErrorMessage,
        modelsReconnectRequired,
        creativeCore,
        loadingCreativeConfig,
        localState,
        connect,
        login,
        login2fa,
        disconnect,
        refreshMe,
        refreshModels,
        refreshCreativeConfig,
        refreshLocal,
      }}
    >
      {children}
    </StudioCtx.Provider>
  )
}

export const useStudio = () => useContext(StudioCtx)
