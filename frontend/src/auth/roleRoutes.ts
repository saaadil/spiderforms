import type { UserRole } from "@/api/types"

const ROLE_HOME_MAP: Record<UserRole, string> = {
  ADMIN: "/admin",
  OFFICE: "/office",
  STUDENT: "/student",
}

export function getRoleHomePath(role: string): string {
  if (role === "ADMIN" || role === "OFFICE" || role === "STUDENT") {
    return ROLE_HOME_MAP[role]
  }
  return "/login"
}

export function isPathAllowedForRole(path: string, role: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) {
    return false
  }

  const pathname = path.split(/[?#]/, 1)[0] ?? ""
  if (pathname === "/account/security") {
    return true
  }

  const roleHome = getRoleHomePath(role)
  if (roleHome === "/login") {
    return false
  }

  return pathname === roleHome || pathname.startsWith(`${roleHome}/`)
}
