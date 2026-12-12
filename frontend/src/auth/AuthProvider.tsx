import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { getMe, logoutAll as apiLogoutAll } from "@/api/auth"
import {
  ApiError,
  TOKEN_STORAGE_KEY,
  clearStoredToken,
  getStoredToken,
  registerUnauthorizedHandler,
  setStoredToken,
} from "@/api/client"
import type { TokenResponse, UserResponse } from "@/api/types"

import { AuthContext, type AuthContextValue } from "./authContext"

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [user, setUser] = useState<UserResponse | null>(null)
  const [isBootstrapping, setIsBootstrapping] = useState<boolean>(() =>
    Boolean(getStoredToken())
  )

  const authSeqRef = useRef(0)
  const userRef = useRef<UserResponse | null>(null)
  const suppressUnauthorizedRef = useRef(false)
  const inflightAbortRef = useRef<AbortController | null>(null)

  const applyUser = useCallback((nextUser: UserResponse | null) => {
    userRef.current = nextUser
    setUser(nextUser)
  }, [])

  const startTokenVerification = useCallback(
    (seq: number) => {
      const controller = new AbortController()
      inflightAbortRef.current = controller
      suppressUnauthorizedRef.current = true

      void getMe(controller.signal)
        .then((me) => {
          if (authSeqRef.current === seq) {
            applyUser(me)
          }
        })
        .catch((error: unknown) => {
          if (authSeqRef.current !== seq) {
            return
          }
          if (error instanceof ApiError && error.status === 401) {
            clearStoredToken()
            queryClient.clear()
            applyUser(null)
          } else {
            applyUser(null)
          }
        })
        .finally(() => {
          if (authSeqRef.current === seq) {
            suppressUnauthorizedRef.current = false
            inflightAbortRef.current = null
            setIsBootstrapping(false)
          }
        })
    },
    [applyUser, queryClient]
  )

  const handleUnauthorized = useCallback(() => {
    if (!getStoredToken() || suppressUnauthorizedRef.current) {
      return
    }
    ++authSeqRef.current
    inflightAbortRef.current?.abort()
    inflightAbortRef.current = null
    clearStoredToken()
    void queryClient.cancelQueries()
    queryClient.clear()
    applyUser(null)
    setIsBootstrapping(false)
    toast.error("Your session expired. Please sign in again.")
  }, [applyUser, queryClient])

  useLayoutEffect(() => {
    registerUnauthorizedHandler(handleUnauthorized)
    return () => {
      registerUnauthorizedHandler(null)
    }
  }, [handleUnauthorized])

  useEffect(() => {
    if (!getStoredToken()) {
      return undefined
    }
    const seqStore = authSeqRef
    const seq = ++seqStore.current
    startTokenVerification(seq)

    return () => {
      if (seqStore.current === seq) {
        ++seqStore.current
      }
      inflightAbortRef.current?.abort()
      inflightAbortRef.current = null
    }
  }, [startTokenVerification])

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== TOKEN_STORAGE_KEY) {
        return
      }
      if (event.storageArea && event.storageArea !== window.localStorage) {
        return
      }

      const seq = ++authSeqRef.current
      inflightAbortRef.current?.abort()
      inflightAbortRef.current = null
      void queryClient.cancelQueries()
      queryClient.clear()

      const nextToken =
        event.key === null ? getStoredToken() : event.newValue
      if (!nextToken) {
        suppressUnauthorizedRef.current = false
        applyUser(null)
        setIsBootstrapping(false)
        return
      }

      setIsBootstrapping(true)
      startTokenVerification(seq)
    }

    window.addEventListener("storage", onStorage)
    return () => {
      window.removeEventListener("storage", onStorage)
    }
  }, [applyUser, queryClient, startTokenVerification])

  const setSession = useCallback(
    (session: TokenResponse) => {
      ++authSeqRef.current
      inflightAbortRef.current?.abort()
      inflightAbortRef.current = null
      suppressUnauthorizedRef.current = false

      const previousUserId = userRef.current?.id
      setStoredToken(session.access_token)
      if (previousUserId !== undefined && previousUserId !== session.user.id) {
        void queryClient.cancelQueries()
        queryClient.clear()
      }
      applyUser(session.user)
      setIsBootstrapping(false)
    },
    [applyUser, queryClient]
  )

  const logout = useCallback(async () => {
    ++authSeqRef.current
    inflightAbortRef.current?.abort()
    inflightAbortRef.current = null
    suppressUnauthorizedRef.current = true
    try {
      clearStoredToken()
      await queryClient.cancelQueries()
      queryClient.clear()
      applyUser(null)
      setIsBootstrapping(false)
    } finally {
      suppressUnauthorizedRef.current = false
    }
  }, [applyUser, queryClient])

  const logoutAll = useCallback(async () => {
    suppressUnauthorizedRef.current = true
    try {
      await queryClient.cancelQueries()
      try {
        await apiLogoutAll()
      } catch (error: unknown) {
        if (!(error instanceof ApiError && error.status === 401)) {
          throw error
        }
      }
      ++authSeqRef.current
      inflightAbortRef.current?.abort()
      inflightAbortRef.current = null
      clearStoredToken()
      queryClient.clear()
      applyUser(null)
      setIsBootstrapping(false)
    } finally {
      suppressUnauthorizedRef.current = false
    }
  }, [applyUser, queryClient])

  const refreshUser = useCallback(async (): Promise<UserResponse | null> => {
    const token = getStoredToken()
    if (!token) {
      ++authSeqRef.current
      applyUser(null)
      return null
    }
    const seq = ++authSeqRef.current
    const me = await getMe()
    if (authSeqRef.current === seq) {
      applyUser(me)
      return me
    }
    return userRef.current
  }, [applyUser])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isBootstrapping,
      isAuthenticated: Boolean(user),
      setSession,
      logout,
      logoutAll,
      refreshUser,
    }),
    [user, isBootstrapping, setSession, logout, logoutAll, refreshUser]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
