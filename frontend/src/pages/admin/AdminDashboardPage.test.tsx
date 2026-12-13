import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type { AdminStatsResponse } from "@/api/types"
import {
  AdminDashboardPage,
  formatProcessingTime,
} from "@/pages/admin/AdminDashboardPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function makeStats(overrides: Partial<AdminStatsResponse> = {}): AdminStatsResponse {
  return {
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
    completed_applications: 28,
    avg_processing_time_hours: 4.26,
    completed_by_form: [
      {
        form_id: 1,
        form_title: "Hostel Leave Form",
        completed_count: 10,
        approved_count: 8,
        rejected_count: 2,
      },
      {
        form_id: 2,
        form_title: "Lab Access Request",
        completed_count: 6,
        approved_count: 5,
        rejected_count: 1,
      },
      {
        form_id: 3,
        form_title: "Event Permission",
        completed_count: 4,
        approved_count: 3,
        rejected_count: 1,
      },
      {
        form_id: 4,
        form_title: "Bonafide Certificate",
        completed_count: 3,
        approved_count: 2,
        rejected_count: 1,
      },
      {
        form_id: 5,
        form_title: "Transcript Copy",
        completed_count: 2,
        approved_count: 2,
        rejected_count: 0,
      },
      {
        form_id: 6,
        form_title: "Scholarship Renewal",
        completed_count: 2,
        approved_count: 1,
        rejected_count: 1,
      },
      {
        form_id: 7,
        form_title: "Library Extension",
        completed_count: 1,
        approved_count: 0,
        rejected_count: 1,
      },
    ],
    office_stats: [
      {
        office_id: 1,
        office_name: "Computer Science",
        office_type: "DEPARTMENT",
        issued_applications: 30,
        pending_inbox: 12,
        actions_taken: 40,
      },
      {
        office_id: 2,
        office_name: "Dean Academic",
        office_type: "ADMIN_OFFICE",
        issued_applications: 25,
        pending_inbox: 10,
        actions_taken: 32,
      },
    ],
    trends: [
      { date: "2026-12-01", submitted: 3, completed: 1 },
      { date: "2026-12-02", submitted: 5, completed: 4 },
    ],
    ...overrides,
  }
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

describe("formatProcessingTime", () => {
  it("formats null, sub-minute, minutes, hours, and days cleanly", () => {
    expect(formatProcessingTime(null)).toBe("—")
    expect(formatProcessingTime(0.0014)).toBe("< 1m")
    expect(formatProcessingTime(0)).toBe("0m")
    expect(formatProcessingTime(0.5)).toBe("30m")
    expect(formatProcessingTime(4.26)).toBe("4.3h")
    expect(formatProcessingTime(36)).toBe("1.5d")
  })
})

describe("AdminDashboardPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("renders KPI cards, charts, Other form rollup, time-window switching without unmount, and sub-page links", async () => {
    setStoredToken("admin-token")
    const requestedDays: Array<string | null> = []

    const consoleErrorSpy = vi.spyOn(console, "error")
    const consoleWarnSpy = vi.spyOn(console, "warn")

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/admin/stats") {
        const daysParam = url.searchParams.get("days")
        requestedDays.push(daysParam)
        return jsonResponse(
          makeStats({
            avg_processing_time_hours: daysParam === "7" ? 36 : 4.26,
          }),
          200
        )
      }
      return jsonResponse({ detail: "Unexpected route" }, 404)
    })

    const user = userEvent.setup()
    renderDashboard()

    expect(
      await screen.findByRole("heading", { name: "System Administration" })
    ).toBeInTheDocument()

    expect(await screen.findByText("6 active offices")).toBeInTheDocument()
    expect(screen.getByText("240")).toBeInTheDocument()
    expect(screen.getByText("10 published forms")).toBeInTheDocument()
    expect(screen.getByText("55")).toBeInTheDocument()
    expect(screen.getByText("28 completed (51%)")).toBeInTheDocument()
    expect(screen.getByText("4.3h")).toBeInTheDocument()

    expect(
      screen.getByText("Submission & Completion Trends")
    ).toBeInTheDocument()
    expect(
      screen.getByText("Completed Applications by Form")
    ).toBeInTheDocument()
    expect(
      screen.getByText("Office & Department Workload")
    ).toBeInTheDocument()

    // Top 6 + rolled-up "Other" legend entry
    expect(screen.getByText("Hostel Leave Form")).toBeInTheDocument()
    expect(screen.getByText("Other")).toBeInTheDocument()
    expect(screen.getByText("0A / 1R")).toBeInTheDocument()

    // Status summary
    expect(screen.getByText("In Progress")).toBeInTheDocument()
    expect(screen.getByText("22")).toBeInTheDocument()
    expect(screen.getByText("Correction Required")).toBeInTheDocument()
    expect(screen.getByText("5")).toBeInTheDocument()
    expect(screen.getByText("Approved")).toBeInTheDocument()
    expect(screen.getByText("20")).toBeInTheDocument()
    expect(screen.getByText("Rejected")).toBeInTheDocument()
    expect(screen.getAllByText("8")).toHaveLength(2)

    // Switch time window 30d -> 7d -> 90d without unmounting dashboard
    const btn30 = screen.getByRole("button", { name: "30d" })
    const btn7 = screen.getByRole("button", { name: "7d" })
    const btn90 = screen.getByRole("button", { name: "90d" })
    expect(btn30).toHaveAttribute("aria-pressed", "true")

    await user.click(btn7)
    expect(btn7).toHaveAttribute("aria-pressed", "true")
    expect(screen.queryByLabelText("Loading system metrics")).not.toBeInTheDocument()
    expect(await screen.findByText("1.5d")).toBeInTheDocument()

    await user.click(btn90)
    expect(btn90).toHaveAttribute("aria-pressed", "true")
    expect(screen.queryByLabelText("Loading system metrics")).not.toBeInTheDocument()

    await waitFor(() => {
      expect(requestedDays).toEqual(["30", "7", "90"])
    })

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

  it("renders clean empty states when there are no completed forms or office activity", async () => {
    setStoredToken("admin-token")
    const emptyStats = makeStats({
      total_applications: 0,
      applications_by_status: {
        IN_PROGRESS: 0,
        CORRECTION_REQUIRED: 0,
        APPROVED: 0,
        REJECTED: 0,
      },
      completed_applications: 0,
      avg_processing_time_hours: null,
      completed_by_form: [],
      office_stats: [
        {
          office_id: 1,
          office_name: "Idle Office",
          office_type: "DEPARTMENT",
          issued_applications: 0,
          pending_inbox: 0,
          actions_taken: 0,
        },
      ],
      trends: [{ date: "2026-12-01", submitted: 0, completed: 0 }],
    })

    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(emptyStats, 200))

    renderDashboard()

    expect(await screen.findByText("0 completed")).toBeInTheDocument()
    expect(screen.getByText("—")).toBeInTheDocument()
    expect(screen.getByText("No finalized applications yet")).toBeInTheDocument()
    expect(screen.getByText("No completed applications yet.")).toBeInTheDocument()
    expect(
      screen.getByText("No office activity recorded yet.")
    ).toBeInTheDocument()
  })

  it("shows retryable error state when stats fetch fails and recovers on retry", async () => {
    setStoredToken("admin-token")
    let attempt = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname !== "/api/admin/stats") {
        return jsonResponse({ detail: "Unexpected route" }, 404)
      }
      attempt += 1
      if (attempt === 1) {
        return jsonResponse({ detail: "Stats temporarily unavailable" }, 500)
      }
      return jsonResponse(
        makeStats({
          total_offices: 2,
          active_offices: 2,
          total_students: 10,
          total_forms: 1,
          published_forms: 1,
          total_applications: 0,
          applications_by_status: {},
          completed_applications: 0,
          avg_processing_time_hours: null,
          completed_by_form: [],
          office_stats: [],
          trends: [],
        }),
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
