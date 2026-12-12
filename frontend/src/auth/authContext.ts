import { createContext } from "react"

import type { TokenResponse, UserResponse } from "@/api/types"

export interface AuthContextValue {
  user: UserResponse | null
  isBootstrapping: boolean
  isAuthenticated: boolean
  setSession: (session: TokenResponse) => void
  logout: () => Promise<void>
  logoutAll: () => Promise<void>
  refreshUser: () => Promise<UserResponse | null>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
