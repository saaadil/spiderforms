import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, type MemoryRouterProps } from "react-router"
import { Toaster } from "sonner"
import { afterEach, describe, expect, it, vi } from "vitest"

import { getStoredToken, setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type { UserResponse, UserRole } from "@/api/types"
import { AuthProvider } from "@/auth/AuthProvider"
import { ThemeProvider } from "@/components/theme-provider"

import { AppRoutes } from "./AppRoutes"

function makeUser(role: UserRole): UserResponse {
  if (role === "ADMIN") {
    return {
      id: 1,
      roll_number: null,
      email: "admin@spiderforms.local",
      full_name: "System Admin",
      role: "ADMIN",
      office_id: null,
      department_id: null,
      academic_year: null,
      is_active: true,
    }
  }
  if (role === "OFFICE") {
    return {
      id: 2,
      roll_number: null,
      email: "cse@spiderforms.local",
      full_name: "CSE Office",
      role: "OFFICE",
      office_id: 1,
      department_id: null,
      academic_year: null,
      is_active: true,
    }
  }
  return {
    id: 3,
    roll_number: "CS24B001",
    email: "alice@spiderforms.local",
    full_name: "Alice Student",
    role: "STUDENT",
    office_id: null,
    department_id: 1,
    academic_year: 2,
    is_active: true,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function renderRoutes(initialEntries: MemoryRouterProps["initialEntries"]) {
  return render(
    <ThemeProvider>
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter initialEntries={initialEntries}>
          <AuthProvider>
            <AppRoutes />
            <Toaster position="top-right" richColors />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  )
}

describe("RouteGuards and LoginPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it.each(["/admin", "/office", "/student", "/account/security"])(
    "redirects unauthenticated user visiting %s to /login",
    async (protectedPath) => {
      renderRoutes([protectedPath])
      expect(
        await screen.findByText("Sign in to SpiderForms")
      ).toBeInTheDocument()
    }
  )

  it.each<[UserRole, string, string]>([
    ["STUDENT", "/admin", "Student Portal"],
    ["OFFICE", "/student", "Office Workspace"],
    ["ADMIN", "/office", "System Administration"],
  ])(
    "redirects wrong role %s away from %s to their own home (%s)",
    async (role, targetPath, expectedHeading) => {
      setStoredToken("valid-token")
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const req = input as Request
        if (new URL(req.url).pathname === "/api/admin/stats") {
          return jsonResponse(
            {
              total_offices: 0,
              active_offices: 0,
              total_students: 0,
              total_forms: 0,
              published_forms: 0,
              total_applications: 0,
              applications_by_status: {},
              completed_applications: 0,
              avg_processing_time_hours: null,
              completed_by_form: [],
              office_stats: [],
              trends: [],
            },
            200
          )
        }
        return jsonResponse(makeUser(role), 200)
      })

      renderRoutes([targetPath])
      expect(
        await screen.findByRole("heading", { name: expectedHeading }, { timeout: 5000 })
      ).toBeInTheDocument()
    }
  )

  it.each<[UserRole, string]>([
    ["ADMIN", "System Administration"],
    ["OFFICE", "Office Workspace"],
    ["STUDENT", "Student Portal"],
  ])(
    "redirects authenticated %s away from /login and /signup to their role home",
    async (role, expectedHeading) => {
      setStoredToken("valid-token")
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const req = input as Request
        if (new URL(req.url).pathname === "/api/admin/stats") {
          return jsonResponse(
            {
              total_offices: 0,
              active_offices: 0,
              total_students: 0,
              total_forms: 0,
              published_forms: 0,
              total_applications: 0,
              applications_by_status: {},
              completed_applications: 0,
              avg_processing_time_hours: null,
              completed_by_form: [],
              office_stats: [],
              trends: [],
            },
            200
          )
        }
        return jsonResponse(makeUser(role), 200)
      })

      const first = renderRoutes(["/login"])
      expect(
        await screen.findByRole("heading", { name: expectedHeading }, { timeout: 5000 })
      ).toBeInTheDocument()
      first.unmount()

      renderRoutes(["/signup"])
      expect(
        await screen.findByRole("heading", { name: expectedHeading }, { timeout: 5000 })
      ).toBeInTheDocument()
    }
  )

  it("post-login redirect honors compatible state.from (/account/security) and rejects incompatible role path (/admin for STUDENT)", async () => {
    const student = makeUser("STUDENT")
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      if (req.url.endsWith("/api/auth/login")) {
        return jsonResponse(
          { access_token: "fresh-student-token", token_type: "bearer", user: student },
          200
        )
      }
      return jsonResponse(student, 200)
    })

    const user = userEvent.setup()

    // 1. Compatible state.from = /account/security (captured via RequireAuth redirect)
    const run1 = renderRoutes(["/account/security"])
    await screen.findByText("Sign in to SpiderForms")
    await user.type(screen.getByLabelText("Email or Roll Number"), "CS24B001")
    await user.type(screen.getByLabelText("Password"), "password123")
    await user.click(screen.getByRole("button", { name: "Sign in" }))

    expect(
      await screen.findByRole("heading", { name: "Account Security" })
    ).toBeInTheDocument()
    expect(getStoredToken()).toBe("fresh-student-token")
    run1.unmount()
    window.localStorage.clear()

    // 2. Incompatible state.from = /admin -> falls back to /student
    renderRoutes([{ pathname: "/login", state: { from: "/admin" } }])
    await screen.findByText("Sign in to SpiderForms")
    await user.type(screen.getByLabelText("Email or Roll Number"), "CS24B001")
    await user.type(screen.getByLabelText("Password"), "password123")
    await user.click(screen.getByRole("button", { name: "Sign in" }))

    expect(
      await screen.findByRole("heading", { name: "Student Portal" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "System Administration" })).toBeNull()
  })

  it("LoginPage validates empty fields and displays 401 server error without crashing", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ detail: "Invalid credentials" }, 401))

    const user = userEvent.setup()
    renderRoutes(["/login"])

    await screen.findByText("Sign in to SpiderForms")
    await user.click(screen.getByRole("button", { name: "Sign in" }))

    expect(
      await screen.findByText("Email or roll number is required")
    ).toBeInTheDocument()
    expect(await screen.findByText("Password is required")).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText("Email or Roll Number"), "CS24B001")
    await user.type(screen.getByLabelText("Password"), "wrongpass")
    await user.click(screen.getByRole("button", { name: "Sign in" }))

    await waitFor(() => {
      expect(screen.getByText("Invalid credentials")).toBeInTheDocument()
    })
    expect(getStoredToken()).toBeNull()
  })
})
