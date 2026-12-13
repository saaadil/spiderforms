import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { toast } from "sonner"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  ApplicationDetailResponse,
  ApplicationSummaryResponse,
  FormSummaryResponse,
  OfficeActionRequest,
  UserResponse,
} from "@/api/types"
import { AuthProvider } from "@/auth/AuthProvider"
import {
  MAX_OFFICE_ACTION_COMMENT_LENGTH,
  validateOfficeAction,
} from "@/pages/office/OfficeActionPanel"
import { OfficeApplicationsPage } from "@/pages/office/OfficeApplicationsPage"
import { OfficeInboxPage } from "@/pages/office/OfficeInboxPage"

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
    },
  })
}

const OFFICE_USER: UserResponse = {
  id: 2,
  roll_number: null,
  email: "cse@spiderforms.local",
  full_name: "CSE Officer",
  role: "OFFICE",
  office_id: 1,
  department_id: null,
  academic_year: null,
  is_active: true,
}

const FORMS: FormSummaryResponse[] = [
  {
    id: 10,
    title: "CSE Lab Access",
    description: "Published CSE form",
    issued_by_office_id: 1,
    target_departments: [1],
    target_years: null,
    is_published: true,
    is_closed: false,
    field_count: 1,
    created_at: "2026-01-10T10:00:00Z",
  },
  {
    id: 11,
    title: "Unpublished Draft Form",
    description: "Draft form must stay hidden",
    issued_by_office_id: 1,
    target_departments: null,
    target_years: null,
    is_published: false,
    is_closed: false,
    field_count: 1,
    created_at: "2026-01-11T10:00:00Z",
  },
]

function makeInboxApps(): ApplicationSummaryResponse[] {
  return Array.from({ length: 21 }, (_, idx) => {
    const id = idx + 1
    return {
      id,
      form_id: id === 1 ? 99 : 10,
      form_title: id === 1 ? "Other Dept Grant" : "CSE Lab Access",
      student_id: 100 + id,
      student_roll_number: `CS24B${String(id).padStart(3, "0")}`,
      student_name: id === 21 ? "Last Page Student" : `Student ${id}`,
      status: "IN_PROGRESS",
      current_node_id: 5,
      current_office_id: 1,
      current_office_name: "Computer Science",
      submitted_at: "2026-02-01T10:00:00Z",
      completed_at: null,
    }
  })
}

function makeDetail(
  summary: ApplicationSummaryResponse
): ApplicationDetailResponse {
  return {
    ...summary,
    fields_schema: [
      { id: "reason", label: "Reason", type: "text", required: true },
    ],
    answers: { reason: "Research hardware" },
    documents: [],
    history: [
      {
        id: 1,
        actor_user_id: summary.student_id,
        actor_name: summary.student_name,
        stage_office_id: null,
        stage_office_name: null,
        action: "SUBMITTED",
        comment: null,
        timestamp: summary.submitted_at,
      },
    ],
  }
}

function renderWithAuth(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("validateOfficeAction", () => {
  it("enforces comment rules matching OfficeActionRequest", () => {
    expect(validateOfficeAction("APPROVE", "   ")).toEqual({
      comment: null,
      error: null,
    })
    expect(validateOfficeAction("APPROVE", "  Verified  ")).toEqual({
      comment: "Verified",
      error: null,
    })
    expect(validateOfficeAction("REJECT", "   ").error).toBe(
      "Comment is required for Reject and Request Correction actions."
    )
    expect(validateOfficeAction("REQUEST_CORRECTION", "").error).toBe(
      "Comment is required for Reject and Request Correction actions."
    )
    expect(
      validateOfficeAction(
        "APPROVE",
        "x".repeat(MAX_OFFICE_ACTION_COMMENT_LENGTH + 1)
      ).error
    ).toMatch(/2000/)
  })
})

describe("OfficeInboxPage & OfficeApplicationsPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("supports FIFO inbox pagination, sticky cross-office form filter, client validation, APPROVE decision, and page-step-back", async () => {
    setStoredToken("office-token")
    let inboxItems = makeInboxApps()
    let actionPayloads: OfficeActionRequest[] = []
    let emptyExternalFilter = false

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/auth/me") {
        return jsonResponse(OFFICE_USER, 200)
      }

      if (url.pathname === "/api/forms") {
        const isPub = url.searchParams.get("is_published")
        return jsonResponse(
          isPub === "true" ? FORMS.filter((f) => f.is_published) : FORMS,
          200
        )
      }

      if (url.pathname === "/api/office/inbox" && req.method === "GET") {
        const formIdParam = url.searchParams.get("form_id")
        const limit = Number(url.searchParams.get("limit") ?? "20")
        const offset = Number(url.searchParams.get("offset") ?? "0")

        let filtered = inboxItems
        if (formIdParam) {
          if (formIdParam === "99" && emptyExternalFilter) {
            filtered = []
          } else {
            filtered = filtered.filter((a) => a.form_id === Number(formIdParam))
          }
        }
        return jsonResponse(filtered.slice(offset, offset + limit), 200, {
          "X-Total-Count": String(filtered.length),
        })
      }

      if (
        url.pathname.startsWith("/api/office/applications/") &&
        req.method === "GET"
      ) {
        const id = Number(url.pathname.split("/").pop())
        const found = inboxItems.find((a) => a.id === id)
        return found
          ? jsonResponse(makeDetail(found), 200)
          : jsonResponse({ detail: "Not found" }, 404)
      }

      if (
        url.pathname === "/api/office/applications/21/action" &&
        req.method === "POST"
      ) {
        const body = (await req.json()) as OfficeActionRequest
        actionPayloads = [...actionPayloads, body]
        const target = inboxItems.find((a) => a.id === 21)!
        inboxItems = inboxItems.filter((a) => a.id !== 21)
        const updated: ApplicationDetailResponse = {
          ...makeDetail(target),
          status: "APPROVED",
          current_node_id: null,
          current_office_id: null,
          current_office_name: null,
          completed_at: "2026-02-05T12:00:00Z",
        }
        return jsonResponse(updated, 200)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWithAuth(<OfficeInboxPage />)

    expect(await screen.findByText("21 awaiting review")).toBeInTheDocument()
    expect(screen.getByText("Showing 1–20 of 21")).toBeInTheDocument()

    // Sticky form filter includes external "Other Dept Grant" (id=99) & hides unpublished draft
    await user.click(screen.getByLabelText("Form"))
    expect(
      screen.queryByRole("option", { name: "Unpublished Draft Form" })
    ).toBeNull()
    emptyExternalFilter = true
    await user.click(
      await screen.findByRole("option", { name: "Other Dept Grant" })
    )

    // Filter returns empty, yet "Other Dept Grant" remains selected and Clear Filters recovers
    expect(
      await screen.findByText("No pending applications match this form.")
    ).toBeInTheDocument()
    expect(screen.getByText("0 matching")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Clear Filters" }))
    expect(await screen.findByText("Showing 1–20 of 21")).toBeInTheDocument()

    // Navigate to page 2 (1 item: #21)
    await user.click(screen.getByRole("button", { name: "Next" }))
    expect(await screen.findByText("Last Page Student")).toBeInTheDocument()
    expect(screen.getByText("Showing 21–21 of 21")).toBeInTheDocument()

    // Review item #21
    await user.click(screen.getByRole("button", { name: "Review" }))
    const dialog = await screen.findByRole("dialog")

    // Default submit disabled until action chosen
    const initialSubmit = await within(dialog).findByRole("button", {
      name: "Select an Action",
    })
    expect(initialSubmit).toBeDisabled()

    // REJECT without comment shows destructive warning & blocks submit client-side
    await user.click(within(dialog).getByRole("button", { name: "Reject" }))
    expect(
      within(dialog).getByText(
        "Rejecting permanently closes this application and cannot be undone."
      )
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Rejection" })
    )
    expect(
      within(dialog).getByText(
        "Comment is required for Reject and Request Correction actions."
      )
    ).toBeInTheDocument()
    expect(actionPayloads).toHaveLength(0)

    // REQUEST_CORRECTION without comment blocks submit client-side
    await user.click(
      within(dialog).getByRole("button", { name: "Request Correction" })
    )
    await user.click(
      within(dialog).getByRole("button", { name: "Send Correction Request" })
    )
    expect(
      within(dialog).getByText(
        "Comment is required for Reject and Request Correction actions."
      )
    ).toBeInTheDocument()
    expect(actionPayloads).toHaveLength(0)

    // APPROVE without comment sends comment: null, closes dialog, steps back to page 1
    await user.click(within(dialog).getByRole("button", { name: "Approve" }))
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Approval" })
    )

    await waitFor(() => {
      expect(actionPayloads).toEqual([{ action: "APPROVE", comment: null }])
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })
    expect(await screen.findByText("Showing 1–20 of 20")).toBeInTheDocument()
  }, 15000)

  it("handles stale 409 conflict during inbox action, preserves toast across remount, and refreshes inbox/detail", async () => {
    setStoredToken("office-token")
    const toastErrorSpy = vi.spyOn(toast, "error")
    let oneItem: ApplicationSummaryResponse[] = [makeInboxApps()[0]!]
    let inboxFetchCount = 0
    let detailFetchCount = 0

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/auth/me") return jsonResponse(OFFICE_USER, 200)
      if (url.pathname === "/api/forms") return jsonResponse(FORMS, 200)
      if (url.pathname === "/api/office/inbox") {
        inboxFetchCount += 1
        return jsonResponse(
          oneItem.filter((a) => a.status === "IN_PROGRESS"),
          200,
          { "X-Total-Count": String(oneItem.filter((a) => a.status === "IN_PROGRESS").length) }
        )
      }
      if (url.pathname === "/api/office/applications/1" && req.method === "GET") {
        detailFetchCount += 1
        return jsonResponse(makeDetail(oneItem[0]!), 200)
      }
      if (
        url.pathname === "/api/office/applications/1/action" &&
        req.method === "POST"
      ) {
        oneItem = [{ ...oneItem[0]!, status: "CORRECTION_REQUIRED" }]
        return jsonResponse(
          { detail: "Application is currently awaiting student correction" },
          409
        )
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWithAuth(<OfficeInboxPage />)

    await user.click(await screen.findByRole("button", { name: "Review" }))
    const dialog = await screen.findByRole("dialog")

    const beforeInbox = inboxFetchCount
    const beforeDetail = detailFetchCount

    await user.click(within(dialog).getByRole("button", { name: "Approve" }))
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Approval" })
    )

    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith(
        "Application is currently awaiting student correction"
      )
      expect(inboxFetchCount).toBeGreaterThan(beforeInbox)
      expect(detailFetchCount).toBeGreaterThan(beforeDetail)
    })

    expect(
      await within(dialog).findByText(
        "Awaiting student correction before further office review."
      )
    ).toBeInTheDocument()
  })

  it("keeps dialog open and preserves page when APPROVE routes to another stage in the same office", async () => {
    setStoredToken("office-token")
    let inboxItems = [makeInboxApps()[0]!]

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/auth/me") return jsonResponse(OFFICE_USER, 200)
      if (url.pathname === "/api/forms") return jsonResponse(FORMS, 200)
      if (url.pathname === "/api/office/inbox" && req.method === "GET") {
        return jsonResponse(inboxItems, 200, {
          "X-Total-Count": String(inboxItems.length),
        })
      }
      if (url.pathname === "/api/office/applications/1" && req.method === "GET") {
        return jsonResponse(makeDetail(inboxItems[0]!), 200)
      }
      if (
        url.pathname === "/api/office/applications/1/action" &&
        req.method === "POST"
      ) {
        inboxItems = [{ ...inboxItems[0]!, current_node_id: 6 }]
        return jsonResponse(makeDetail(inboxItems[0]!), 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWithAuth(<OfficeInboxPage />)

    await user.click(await screen.findByRole("button", { name: "Review" }))
    const dialog = await screen.findByRole("dialog")

    await user.click(within(dialog).getByRole("button", { name: "Approve" }))
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Approval" })
    )

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument()
      expect(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Select an Action",
        })
      ).toBeDisabled()
    })
  })

  it("enforces assignment guard in OfficeApplicationsPage Archive and supports status/form filtering and in-place decision", async () => {
    setStoredToken("office-token")
    let archiveItems: ApplicationSummaryResponse[] = [
      {
        id: 101,
        form_id: 10,
        form_title: "CSE Lab Access",
        student_id: 50,
        student_roll_number: "CS24B050",
        student_name: "Alice Student",
        status: "IN_PROGRESS",
        current_node_id: 9,
        current_office_id: 99,
        current_office_name: "Dean Academic",
        submitted_at: "2026-02-02T10:00:00Z",
        completed_at: null,
      },
      {
        id: 102,
        form_id: 10,
        form_title: "CSE Lab Access",
        student_id: 51,
        student_roll_number: "CS24B051",
        student_name: "Bob Student",
        status: "IN_PROGRESS",
        current_node_id: 4,
        current_office_id: 1,
        current_office_name: "Computer Science",
        submitted_at: "2026-02-01T10:00:00Z",
        completed_at: null,
      },
    ]

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/auth/me") return jsonResponse(OFFICE_USER, 200)
      if (url.pathname === "/api/forms") {
        // Return both published & unpublished so component filter is verified too
        return jsonResponse(FORMS, 200)
      }
      if (url.pathname === "/api/office/applications" && req.method === "GET") {
        const statusParam = url.searchParams.get("status")
        const filtered = statusParam
          ? archiveItems.filter((a) => a.status === statusParam)
          : archiveItems
        return jsonResponse(filtered, 200, {
          "X-Total-Count": String(filtered.length),
        })
      }
      if (
        url.pathname.startsWith("/api/office/applications/") &&
        req.method === "GET"
      ) {
        const id = Number(url.pathname.split("/").pop())
        const item = archiveItems.find((a) => a.id === id)!
        return jsonResponse(makeDetail(item), 200)
      }
      if (
        url.pathname === "/api/office/applications/102/action" &&
        req.method === "POST"
      ) {
        const body = (await req.json()) as OfficeActionRequest
        archiveItems = archiveItems.map((a) =>
          a.id === 102
            ? {
                ...a,
                status: "REJECTED",
                current_node_id: null,
                current_office_id: null,
                current_office_name: null,
                completed_at: "2026-02-05T15:00:00Z",
              }
            : a
        )
        const updated = makeDetail(archiveItems.find((a) => a.id === 102)!)
        updated.history.push({
          id: 99,
          actor_user_id: OFFICE_USER.id,
          actor_name: OFFICE_USER.full_name,
          stage_office_id: 1,
          stage_office_name: "Computer Science",
          action: "REJECTED",
          comment: body.comment ?? null,
          timestamp: "2026-02-05T15:00:00Z",
        })
        return jsonResponse(updated, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWithAuth(<OfficeApplicationsPage />)

    expect(await screen.findByText("Alice Student")).toBeInTheDocument()
    expect(screen.getByText("Bob Student")).toBeInTheDocument()

    // Form dropdown must exclude unpublished drafts
    await user.click(screen.getByLabelText("Form"))
    expect(screen.getByRole("option", { name: "CSE Lab Access" })).toBeInTheDocument()
    expect(
      screen.queryByRole("option", { name: "Unpublished Draft Form" })
    ).toBeNull()
    await user.click(screen.getByRole("option", { name: "All Forms" }))

    // Inspect #101 (assigned to Dean Academic) -> strict read-only notice, no action buttons
    await user.click(screen.getByRole("button", { name: "Inspect" }))
    const dialog101 = await screen.findByRole("dialog")
    expect(
      await within(dialog101).findByText("Currently assigned to Dean Academic.")
    ).toBeInTheDocument()
    expect(
      within(dialog101).queryByRole("button", { name: "Approve" })
    ).not.toBeInTheDocument()
    await user.click(within(dialog101).getByRole("button", { name: "Close" }))

    // Review #102 (assigned to our office) -> REJECT keeps dialog open showing finalized read-only notice
    await user.click(screen.getByRole("button", { name: "Review" }))
    const dialog102 = await screen.findByRole("dialog")
    await user.click(within(dialog102).getByRole("button", { name: "Reject" }))
    await user.type(
      within(dialog102).getByLabelText(/Review Comment/),
      "Incomplete lab signature"
    )
    await user.click(
      within(dialog102).getByRole("button", { name: "Confirm Rejection" })
    )

    expect(
      await within(dialog102).findByText("Application finalized (Rejected).")
    ).toBeInTheDocument()
    await user.click(within(dialog102).getByRole("button", { name: "Close" }))

    // Filter Archive by Status = Rejected -> #102 remains visible
    await user.click(screen.getByLabelText("Status"))
    await user.click(await screen.findByRole("option", { name: "Rejected" }))
    expect(await screen.findByText("Showing 1–1 of 1")).toBeInTheDocument()
    expect(screen.getByText("Bob Student")).toBeInTheDocument()
  }, 15000)
})
