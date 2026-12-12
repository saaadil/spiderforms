import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type { OfficeWithUserResponse, UserResponse } from "@/api/types"
import { AdminUsersPage } from "@/pages/admin/AdminUsersPage"

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body !== null ? { "Content-Type": "application/json" } : {}),
      ...extraHeaders,
    },
  })
}

const OFFICES: OfficeWithUserResponse[] = [
  {
    id: 10,
    name: "Computer Science",
    office_type: "DEPARTMENT",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    office_user: null,
  },
  {
    id: 20,
    name: "Dean Office",
    office_type: "ADMIN_OFFICE",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    office_user: null,
  },
]

const ALL_USERS: UserResponse[] = Array.from({ length: 25 }, (_, i) => {
  const idx = i + 1
  if (idx === 1) {
    return {
      id: 1,
      roll_number: null,
      email: "admin@spiderforms.local",
      full_name: "Root Admin",
      role: "ADMIN",
      office_id: null,
      department_id: null,
      academic_year: null,
      is_active: true,
    }
  }
  if (idx === 2) {
    return {
      id: 2,
      roll_number: null,
      email: "dean@spiderforms.local",
      full_name: "Dean Officer",
      role: "OFFICE",
      office_id: 20,
      department_id: null,
      academic_year: null,
      is_active: true,
    }
  }
  return {
    id: idx,
    roll_number: `CS24B${String(idx).padStart(3, "0")}`,
    email: `student${idx}@spiderforms.local`,
    full_name: idx === 22 ? "Alice Wonder" : `Student ${idx}`,
    role: "STUDENT",
    office_id: null,
    department_id: 10,
    academic_year: 2,
    is_active: idx !== 3,
  }
})

function renderUsersPage() {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <AdminUsersPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("AdminUsersPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("paginates with X-Total-Count and resets offset on debounced search with zero double-fetch", async () => {
    setStoredToken("admin-token")
    const userRequests: string[] = []

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/admin/offices") {
        return jsonResponse(OFFICES, 200)
      }

      if (url.pathname === "/api/admin/users" && req.method === "GET") {
        userRequests.push(url.search)
        const role = url.searchParams.get("role")
        const search = url.searchParams.get("search")?.toLowerCase() ?? ""
        const limit = Number(url.searchParams.get("limit") ?? "20")
        const offset = Number(url.searchParams.get("offset") ?? "0")

        let filtered = ALL_USERS
        if (role) {
          filtered = filtered.filter((u) => u.role === role)
        }
        if (search) {
          filtered = filtered.filter(
            (u) =>
              u.full_name.toLowerCase().includes(search) ||
              u.email.toLowerCase().includes(search) ||
              (u.roll_number ?? "").toLowerCase().includes(search)
          )
        }

        const page = filtered.slice(offset, offset + limit)
        return jsonResponse(page, 200, {
          "X-Total-Count": String(filtered.length),
        })
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderUsersPage()

    expect(await screen.findByText("Showing 1–20 of 25")).toBeInTheDocument()
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled()

    await user.click(screen.getByRole("button", { name: "Next" }))
    expect(await screen.findByText("Showing 21–25 of 25")).toBeInTheDocument()
    expect(screen.getByText("Alice Wonder")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled()

    const countBeforeSearch = userRequests.length
    const searchInput = screen.getByLabelText("Search Users")
    fireEvent.change(searchInput, { target: { value: "alice" } })

    // Debounce must hold off any immediate fetch
    expect(userRequests).toHaveLength(countBeforeSearch)

    await waitFor(
      () => {
        expect(userRequests.length).toBe(countBeforeSearch + 1)
      },
      { timeout: 1500 }
    )

    // Only one settled request combining search=alice AND offset=0 (zero stale offset fetch)
    const settledParams = new URLSearchParams(
      userRequests[userRequests.length - 1]
    )
    expect(settledParams.get("search")).toBe("alice")
    expect(settledParams.get("offset")).toBe("0")
    expect(await screen.findByText("Showing 1–1 of 1")).toBeInTheDocument()

    // Clearing + filtering dropdown resets offset cleanly
    fireEvent.change(searchInput, { target: { value: "" } })
    await waitFor(
      () => {
        expect(screen.getByText("Showing 1–20 of 25")).toBeInTheDocument()
      },
      { timeout: 1500 }
    )

    await user.click(screen.getByRole("button", { name: "Next" }))
    expect(await screen.findByText("Showing 21–25 of 25")).toBeInTheDocument()

    const beforeRoleFilter = userRequests.length
    await user.click(screen.getByLabelText("Role"))
    await user.click(await screen.findByRole("option", { name: "Office" }))

    await waitFor(() => {
      expect(userRequests.length).toBe(beforeRoleFilter + 1)
    })
    const roleParams = new URLSearchParams(
      userRequests[userRequests.length - 1]
    )
    expect(roleParams.get("role")).toBe("OFFICE")
    expect(roleParams.get("offset")).toBe("0")
    expect(screen.getByText("Dean Officer")).toBeInTheDocument()
  })

  it("enforces admin/office guards and handles password reset and student activation toggling", async () => {
    setStoredToken("admin-token")
    let usersState = ALL_USERS.slice(0, 4).map((u) => ({ ...u }))
    let resetPayload: unknown = null

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/admin/offices") {
        return jsonResponse(OFFICES, 200)
      }

      if (url.pathname === "/api/admin/users" && req.method === "GET") {
        return jsonResponse(usersState, 200, {
          "X-Total-Count": String(usersState.length),
        })
      }

      if (
        url.pathname === "/api/admin/users/4/reset-password" &&
        req.method === "POST"
      ) {
        resetPayload = await req.json()
        return new Response(null, { status: 204 })
      }

      if (
        url.pathname === "/api/admin/users/4/status" &&
        req.method === "PATCH"
      ) {
        const body = (await req.json()) as { is_active: boolean }
        usersState = usersState.map((u) =>
          u.id === 4 ? { ...u, is_active: body.is_active } : u
        )
        return jsonResponse(
          usersState.find((u) => u.id === 4),
          200
        )
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderUsersPage()

    expect(await screen.findByText("Root Admin")).toBeInTheDocument()

    // Admin row has disabled Reset Password and Protected status control
    const resetButtons = screen.getAllByRole("button", {
      name: /reset password/i,
    })
    expect(resetButtons[0]).toBeDisabled()
    expect(screen.getByRole("button", { name: "Protected" })).toBeDisabled()

    // Office row renders link to /admin/offices instead of user status toggle
    const manageOfficesLink = screen.getByRole("link", {
      name: "Manage in Offices",
    })
    expect(manageOfficesLink).toHaveAttribute("href", "/admin/offices")

    // Reset password for Student 4 (id=4, 4th row)
    await user.click(resetButtons[3]!)
    await user.type(screen.getByLabelText("New Password"), "newpass123")
    await user.click(screen.getByRole("button", { name: "Save New Password" }))

    await waitFor(() => {
      expect(resetPayload).toEqual({ new_password: "newpass123" })
    })
    expect(
      screen.queryByRole("heading", { name: "Reset Password" })
    ).not.toBeInTheDocument()

    // Deactivate active Student 4 -> confirmation dialog -> PATCH false -> button flips to Activate
    await user.click(screen.getByRole("button", { name: "Deactivate" }))
    expect(
      await screen.findByRole("heading", {
        name: "Deactivate Student Account",
      })
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole("button", { name: "Confirm Deactivation" })
    )

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "Activate" })).toHaveLength(
        2
      )
    })
  })
})
