import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type { OfficeWithUserResponse } from "@/api/types"
import { AdminOfficesPage } from "@/pages/admin/AdminOfficesPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const INITIAL_OFFICES: OfficeWithUserResponse[] = [
  {
    id: 1,
    name: "Computer Science",
    office_type: "DEPARTMENT",
    is_active: true,
    created_at: "2026-01-10T09:00:00Z",
    office_user: {
      id: 11,
      email: "cse@spiderforms.local",
      full_name: "CSE Coordinator",
      is_active: true,
    },
  },
  {
    id: 2,
    name: "Accounts Office",
    office_type: "ADMIN_OFFICE",
    is_active: false,
    created_at: "2026-01-12T10:00:00Z",
    office_user: {
      id: 12,
      email: "accounts@spiderforms.local",
      full_name: "Accounts Officer",
      is_active: false,
    },
  },
]

function renderOfficesPage() {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <AdminOfficesPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("AdminOfficesPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("renders offices, filters client-side, and creates a new office cleanly", async () => {
    setStoredToken("admin-token")
    let officesState = [...INITIAL_OFFICES]

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/admin/offices" && req.method === "GET") {
        return jsonResponse(officesState, 200)
      }

      if (url.pathname === "/api/admin/offices" && req.method === "POST") {
        const body = (await req.json()) as {
          name: string
          office_type: string
          email: string
          full_name: string
          password: string
        }
        if (body.name === "Computer Science") {
          return jsonResponse({ detail: "Office name already exists" }, 409)
        }
        const created: OfficeWithUserResponse = {
          id: 3,
          name: body.name,
          office_type: body.office_type,
          is_active: true,
          created_at: "2026-02-01T10:00:00Z",
          office_user: {
            id: 13,
            email: body.email,
            full_name: body.full_name,
            is_active: true,
          },
        }
        officesState = [...officesState, created]
        return jsonResponse(created, 201)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderOfficesPage()

    expect(await screen.findByText("Computer Science")).toBeInTheDocument()
    expect(screen.getByText("Accounts Office")).toBeInTheDocument()

    // Filter search narrows rows client-side
    await user.type(
      screen.getByLabelText("Search Offices"),
      "accounts@spiderforms.local"
    )
    expect(screen.queryByText("Computer Science")).not.toBeInTheDocument()
    expect(screen.getByText("Accounts Office")).toBeInTheDocument()

    await user.clear(screen.getByLabelText("Search Offices"))
    expect(screen.getByText("Computer Science")).toBeInTheDocument()

    // Create office modal -> duplicate 409 stays open -> fix name -> 201 closes & refreshes
    await user.click(screen.getByRole("button", { name: /create office/i }))
    await user.type(
      screen.getByLabelText("Office Name"),
      "Computer Science"
    )
    await user.type(
      screen.getByLabelText("Officer Full Name"),
      "Mech Head"
    )
    await user.type(
      screen.getByLabelText("Officer Email"),
      "mech@spiderforms.local"
    )
    await user.type(screen.getByLabelText("Initial Password"), "secretpass1")

    const submitButtons = screen.getAllByRole("button", {
      name: /create office/i,
    })
    await user.click(submitButtons[submitButtons.length - 1]!)

    expect(
      await screen.findByText("Office name already exists")
    ).toBeInTheDocument()

    await user.clear(screen.getByLabelText("Office Name"))
    await user.type(
      screen.getByLabelText("Office Name"),
      "Mechanical Engineering"
    )
    const submitButtons2 = screen.getAllByRole("button", {
      name: /create office/i,
    })
    await user.click(submitButtons2[submitButtons2.length - 1]!)

    expect(
      await screen.findByText("Mechanical Engineering")
    ).toBeInTheDocument()
  })

  it("handles 409 deactivation conflict without mutating local status and supports activation", async () => {
    setStoredToken("admin-token")
    let officesState = [...INITIAL_OFFICES]

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/admin/offices" && req.method === "GET") {
        return jsonResponse(officesState, 200)
      }

      if (
        url.pathname === "/api/admin/offices/1/status" &&
        req.method === "PATCH"
      ) {
        return jsonResponse(
          {
            detail:
              "Cannot deactivate an office referenced by a published form workflow",
          },
          409
        )
      }

      if (
        url.pathname === "/api/admin/offices/2/status" &&
        req.method === "PATCH"
      ) {
        officesState = officesState.map((o) =>
          o.id === 2
            ? {
                ...o,
                is_active: true,
                office_user: o.office_user
                  ? { ...o.office_user, is_active: true }
                  : null,
              }
            : o
        )
        return jsonResponse(officesState[1], 200)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderOfficesPage()

    expect(await screen.findByText("Computer Science")).toBeInTheDocument()

    // Deactivate triggers confirmation dialog
    await user.click(screen.getByRole("button", { name: "Deactivate" }))
    expect(
      await screen.findByRole("heading", { name: "Deactivate Office" })
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole("button", { name: "Confirm Deactivation" })
    )

    expect(
      await screen.findByText(
        "Cannot deactivate an office referenced by a published form workflow"
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Cancel" }))

    // Computer Science must remain Active after 409
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeInTheDocument()

    // Activate Accounts Office succeeds
    await user.click(screen.getByRole("button", { name: "Activate" }))

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "Deactivate" })).toHaveLength(
        2
      )
    })
  })

  it("handles 409 removal conflict and permanently removes unreferenced offices", async () => {
    setStoredToken("admin-token")
    let officesState = [...INITIAL_OFFICES]

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/admin/offices" && req.method === "GET") {
        return jsonResponse(officesState, 200)
      }

      if (url.pathname === "/api/admin/offices/1" && req.method === "DELETE") {
        return jsonResponse(
          {
            detail:
              "Cannot delete office because it is referenced by existing students, forms, workflows, or applications. Deactivate the office instead to preserve audit integrity.",
          },
          409
        )
      }

      if (url.pathname === "/api/admin/offices/2" && req.method === "DELETE") {
        officesState = officesState.filter((o) => o.id !== 2)
        return new Response(null, { status: 204 })
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderOfficesPage()

    expect(await screen.findByText("Computer Science")).toBeInTheDocument()

    // Referenced office -> 409 alert inside Remove Office dialog, row stays in list
    await user.click(
      screen.getByRole("button", { name: "Remove Computer Science" })
    )
    expect(
      await screen.findByRole("heading", { name: "Remove Office" })
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Confirm Removal" }))
    expect(
      await screen.findByText(/Deactivate the office instead/i)
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Cancel" }))
    expect(screen.getByText("Computer Science")).toBeInTheDocument()

    // Unreferenced office -> 204 removes row after list invalidation
    await user.click(
      screen.getByRole("button", { name: "Remove Accounts Office" })
    )
    await user.click(screen.getByRole("button", { name: "Confirm Removal" }))

    await waitFor(() => {
      expect(screen.queryByText("Accounts Office")).not.toBeInTheDocument()
    })
    expect(screen.getByText("Computer Science")).toBeInTheDocument()
  })
})
