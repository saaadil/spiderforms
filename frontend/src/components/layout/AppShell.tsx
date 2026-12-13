import { useState, type ComponentType } from "react"
import {
  Building2,
  ClipboardList,
  FileCheck2,
  FileSpreadsheet,
  GraduationCap,
  Inbox,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  ShieldCheck,
  Sun,
  Users,
  X,
} from "lucide-react"
import { NavLink, Outlet, useNavigate } from "react-router"
import { cn } from "cn"

import { getRoleHomePath } from "@/auth/roleRoutes"
import { useAuth } from "@/auth/useAuth"
import { useTheme } from "@/components/theme-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

interface NavItem {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  end?: boolean
}

function getRoleNavItems(role: string): NavItem[] {
  switch (role) {
    case "ADMIN":
      return [
        {
          to: "/admin",
          label: "Overview",
          icon: LayoutDashboard,
          end: true,
        },
        {
          to: "/admin/offices",
          label: "Offices",
          icon: Building2,
        },
        {
          to: "/admin/users",
          label: "Users",
          icon: Users,
        },
        {
          to: "/admin/forms",
          label: "Forms",
          icon: FileSpreadsheet,
        },
        {
          to: "/admin/applications",
          label: "Applications",
          icon: ClipboardList,
        },
      ]
    case "OFFICE":
      return [
        {
          to: "/office",
          label: "Workspace",
          icon: Building2,
          end: true,
        },
        {
          to: "/office/inbox",
          label: "Inbox",
          icon: Inbox,
        },
        {
          to: "/office/forms",
          label: "Forms",
          icon: FileSpreadsheet,
        },
        {
          to: "/office/applications",
          label: "Applications",
          icon: ClipboardList,
        },
      ]
    case "STUDENT":
      return [
        {
          to: "/student",
          label: "Workspace",
          icon: GraduationCap,
          end: true,
        },
        {
          to: "/student/forms",
          label: "Available Forms",
          icon: FileSpreadsheet,
        },
        {
          to: "/student/applications",
          label: "My Applications",
          icon: ClipboardList,
        },
      ]
    default:
      return []
  }
}

export function AppShell() {
  const { user, logout } = useAuth()
  const { theme, setTheme } = useTheme()
  const navigate = useNavigate()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  if (!user) {
    return null
  }

  const roleItems = getRoleNavItems(user.role)
  const accountItems: NavItem[] = [
    {
      to: "/account/security",
      label: "Account Security",
      icon: ShieldCheck,
    },
  ]

  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches)

  const handleToggleTheme = () => {
    setTheme(isDark ? "light" : "dark")
  }

  const handleSignOut = async () => {
    setSigningOut(true)
    try {
      await logout()
      navigate("/login", { replace: true })
    } finally {
      setSigningOut(false)
    }
  }

  const renderNavLink = (item: NavItem) => {
    const Icon = item.icon
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        onClick={() => setSidebarOpen(false)}
        className={({ isActive }) =>
          cn(
            "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
            isActive
              ? "bg-sidebar-primary text-sidebar-primary-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          )
        }
      >
        <Icon className="size-4 shrink-0" />
        <span>{item.label}</span>
      </NavLink>
    )
  }

  return (
    <div className="flex min-h-svh bg-background text-foreground">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-transform duration-200 lg:static lg:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="flex h-14 items-center justify-between border-b border-sidebar-border px-4">
          <NavLink
            to={getRoleHomePath(user.role)}
            className="flex items-center gap-2.5 font-heading text-base font-semibold tracking-tight"
          >
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <FileCheck2 className="size-4" />
            </div>
            <span>SpiderForms</span>
          </NavLink>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation menu"
          >
            <X className="size-4" />
          </Button>
        </div>

        <nav
          aria-label="Primary navigation"
          className="flex flex-1 flex-col gap-6 p-3"
        >
          <div className="flex flex-col gap-1">
            <span className="px-3 pb-1 text-xs font-medium tracking-wider text-muted-foreground uppercase">
              Workspace
            </span>
            {roleItems.map(renderNavLink)}
          </div>

          <div className="flex flex-col gap-1">
            <span className="px-3 pb-1 text-xs font-medium tracking-wider text-muted-foreground uppercase">
              Account
            </span>
            {accountItems.map(renderNavLink)}
          </div>
        </nav>

        <div className="border-t border-sidebar-border p-3 text-xs text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{user.email}</span>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-border bg-background/95 px-4 backdrop-blur-xs sm:px-6">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="lg:hidden"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="size-4" />
            </Button>
            <span className="text-sm font-medium text-muted-foreground">
              Campus Workflow & Document Approvals
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleToggleTheme}
              aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            >
              {isDark ? (
                <>
                  <Sun className="size-4" />
                  <span className="hidden sm:inline">Light</span>
                </>
              ) : (
                <>
                  <Moon className="size-4" />
                  <span className="hidden sm:inline">Dark</span>
                </>
              )}
            </Button>

            <div className="hidden items-center gap-2 border-l border-border pl-3 sm:flex">
              <span className="max-w-44 truncate text-sm font-medium">
                {user.full_name}
              </span>
              <Badge variant="secondary">{user.role}</Badge>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={signingOut}
              onClick={handleSignOut}
            >
              <LogOut className="size-4" />
              <span>Sign out</span>
            </Button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">
          <div className="mx-auto max-w-7xl">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  )
}
