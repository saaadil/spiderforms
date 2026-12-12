import { Navigate, Outlet, useLocation } from "react-router"

import type { UserRole } from "@/api/types"
import { getRoleHomePath, isPathAllowedForRole } from "@/auth/roleRoutes"
import { useAuth } from "@/auth/useAuth"

function getStateRedirectFrom(state: unknown): string | null {
  if (typeof state !== "object" || state === null) {
    return null
  }
  const from = (state as Record<string, unknown>).from
  return typeof from === "string" ? from : null
}

function AuthLoadingScreen() {
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-6">
      <div
        role="status"
        className="flex items-center gap-3 text-sm text-muted-foreground"
      >
        <span className="size-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        <span>Verifying session...</span>
      </div>
    </div>
  )
}

export function HomeRedirect() {
  const { user, isBootstrapping } = useAuth()

  if (isBootstrapping) {
    return <AuthLoadingScreen />
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  return <Navigate to={getRoleHomePath(user.role)} replace />
}

export function PublicOnlyRoute() {
  const { user, isBootstrapping } = useAuth()
  const location = useLocation()

  if (isBootstrapping) {
    return <AuthLoadingScreen />
  }

  if (user) {
    const from = getStateRedirectFrom(location.state)
    const destination =
      from && isPathAllowedForRole(from, user.role)
        ? from
        : getRoleHomePath(user.role)
    return <Navigate to={destination} replace />
  }

  return <Outlet />
}

export function RequireAuth() {
  const { user, isBootstrapping } = useAuth()
  const location = useLocation()

  if (isBootstrapping) {
    return <AuthLoadingScreen />
  }

  if (!user) {
    const from = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to="/login" replace state={{ from }} />
  }

  return <Outlet />
}

export function RequireRole({ allowedRoles }: { allowedRoles: UserRole[] }) {
  const { user, isBootstrapping } = useAuth()

  if (isBootstrapping) {
    return <AuthLoadingScreen />
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (!allowedRoles.includes(user.role as UserRole)) {
    return <Navigate to={getRoleHomePath(user.role)} replace />
  }

  return <Outlet />
}
