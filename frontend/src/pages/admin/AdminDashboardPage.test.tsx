import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type { AdminStatsResponse } from "@/api/types"
import { AdminDashboardPage } from "@/pages/admin/AdminDashboardPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function renderDashboard(queryClient = createAppQueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("AdminDashboardPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("renders KPI cards, application status breakdown, and sub-page links", async () => {
    setStoredToken("admin-token")
    const stats: AdminStatsResponse = {
      total_offices: 8,
      active_offices: 6,
      total_students: 240,
      total_forms: 14,
      published_forms: 10,
      total_applications: 55,
      applications_by_status: {
        IN_PROGRESS: 22,
        CORRECTION_REQUIRED: 5,
        APPROVED: 20,
        REJECTED: 8,
      },
    }

    const consoleErrorSpy = vi.spyOn(console, "error")
    const consoleWarnSpy = vi.spyOn(console, "warn")

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      if (req.url.endsWith("/api/admin/stats")) {
        return jsonResponse(stats, 200)
      }
      return jsonResponse({ detail: "Unexpected route" }, 404)
    })

    renderDashboard()

    expect(
      await screen.findByRole("heading", { name: "System Administration" })
    ).toBeInTheDocument()

    expect(await screen.findByText("6 active offices")).toBeInTheDocument()
    expect(screen.getByText("240")).toBeInTheDocument()
    expect(screen.getByText("10 published forms")).toBeInTheDocument()
    expect(screen.getByText("55")).toBeInTheDocument()

    expect(screen.getByText("In Progress")).toBeInTheDocument()
    expect(screen.getByText("22")).toBeInTheDocument()
    expect(screen.getByText("Correction Required")).toBeInTheDocument()
    expect(screen.getByText("5")).toBeInTheDocument()
    expect(screen.getByText("Approved")).toBeInTheDocument()
    expect(screen.getByText("20")).toBeInTheDocument()
    expect(screen.getByText("Rejected")).toBeInTheDocument()
    // 8 appears in Total Offices KPI and Rejected status row
    expect(screen.getAllByText("8")).toHaveLength(2)

    const links = screen.getAllByRole("link", { name: /open/i })
    expect(links.map((el) => el.getAttribute("href"))).toEqual([
      "/admin/offices",
      "/admin/users",
      "/admin/forms",
      "/admin/applications",
    ])

    expect(consoleErrorSpy).not.toHaveBeenCalled()
    expect(consoleWarnSpy).not.toHaveBeenCalled()
  })

  it("shows retryable error state when stats fetch fails and recovers on retry", async () => {
    setStoredToken("admin-token")
    let attempt = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempt += 1
      if (attempt === 1) {
        return jsonResponse({ detail: "Stats temporarily unavailable" }, 500)
      }
      return jsonResponse(
        {
          total_offices: 2,
          active_offices: 2,
          total_students: 10,
          total_forms: 1,
          published_forms: 1,
          total_applications: 0,
          applications_by_status: {},
        } satisfies AdminStatsResponse,
        200
      )
    })

    const noRetryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const user = userEvent.setup()
    renderDashboard(noRetryClient)

    expect(
      await screen.findByText("Stats temporarily unavailable")
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Retry" }))

    await waitFor(() => {
      expect(screen.getByText("2 active offices")).toBeInTheDocument()
    })
  })
})
