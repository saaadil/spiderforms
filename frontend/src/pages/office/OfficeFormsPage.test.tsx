import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  FormDetailResponse,
  FormSummaryResponse,
  OfficeDropdownResponse,
} from "@/api/types"
import { OfficeFormsPage } from "@/pages/office/OfficeFormsPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body !== null ? { "Content-Type": "application/json" } : undefined,
  })
}

const OFFICES: OfficeDropdownResponse[] = [
  { id: 1, name: "Dean Academic", office_type: "ADMIN_OFFICE" },
  { id: 2, name: "Computer Science", office_type: "DEPARTMENT" },
]

const INITIAL_FORMS: FormSummaryResponse[] = [
  {
    id: 10,
    title: "Stipend Draft",
    description: "Monthly PhD stipend claim",
    issued_by_office_id: 1,
    target_departments: [2, 99],
    target_years: [3, 4],
    is_published: false,
    is_closed: false,
    field_count: 2,
    created_at: "2026-02-01T10:00:00Z",
  },
  {
    id: 11,
    title: "Library Clearance",
    description: "No dues clearance",
    issued_by_office_id: 1,
    target_departments: null,
    target_years: null,
    is_published: true,
    is_closed: false,
    field_count: 1,
    created_at: "2026-02-02T10:00:00Z",
  },
]

function makeDetail(summary: FormSummaryResponse): FormDetailResponse {
  return {
    id: summary.id,
    title: summary.title,
    description: summary.description,
    issued_by_office_id: summary.issued_by_office_id,
    issued_by_office_name: "Dean Academic",
    fields_schema: [
      { id: "amount", label: "Amount", type: "number", required: true },
    ],
    target_departments: summary.target_departments,
    target_years: summary.target_years,
    is_published: summary.is_published,
    is_closed: summary.is_closed,
    created_at: summary.created_at,
    nodes: [],
    edges: [],
  }
}

function renderOfficeFormsPage() {
  const queryClient = createAppQueryClient()
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/office/forms"]}>
          <Routes>
            <Route path="/office/forms" element={<OfficeFormsPage />} />
            <Route path="/office/forms/new" element={<div>New Form Route</div>} />
            <Route
              path="/office/forms/:formId"
              element={<div>Form Editor Route</div>}
            />
            <Route
              path="/office/forms/:formId/workflow"
              element={<div>Workflow Route</div>}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  }
}

describe("OfficeFormsPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("maps department names, filters forms, handles publish validation errors, deletes safely, and toggles published status", async () => {
    setStoredToken("office-token")
    let formsState = [...INITIAL_FORMS]
    let publishAttempt = 0
    const seenRequests: string[] = []

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      seenRequests.push(`${req.method} ${url.pathname}${url.search}`)

      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(OFFICES, 200)
      }

      if (url.pathname === "/api/forms" && req.method === "GET") {
        const isPub = url.searchParams.get("is_published")
        const isClosed = url.searchParams.get("is_closed")
        const filtered = formsState.filter((f) => {
          if (isPub !== null && String(f.is_published) !== isPub) return false
          if (isClosed !== null && String(f.is_closed) !== isClosed) return false
          return true
        })
        return jsonResponse(filtered, 200)
      }

      if (url.pathname === "/api/forms/10/publish" && req.method === "POST") {
        publishAttempt += 1
        if (publishAttempt === 1) {
          return jsonResponse(
            { detail: "Form must define a valid approval workflow before publishing" },
            400
          )
        }
        formsState = formsState.map((f) =>
          f.id === 10 ? { ...f, is_published: true } : f
        )
        return jsonResponse(makeDetail(formsState[0]!), 200)
      }

      if (url.pathname === "/api/forms/10" && req.method === "DELETE") {
        formsState = formsState.filter((f) => f.id !== 10)
        return jsonResponse(null, 204)
      }

      if (url.pathname === "/api/forms/11/status" && req.method === "PATCH") {
        const body = (await req.json()) as { is_closed: boolean }
        formsState = formsState.map((f) =>
          f.id === 11 ? { ...f, is_closed: body.is_closed } : f
        )
        const target = formsState.find((f) => f.id === 11)!
        return jsonResponse(makeDetail(target), 200)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderOfficeFormsPage()

    expect(await screen.findByText("Stipend Draft")).toBeInTheDocument()
    expect(screen.getByText("Library Clearance")).toBeInTheDocument()
    expect(
      screen.getByText("Computer Science, Dept #99 · Years 3, 4")
    ).toBeInTheDocument()
    expect(screen.getByText("All Departments · All Years")).toBeInTheDocument()

    // Search filters client-side
    await user.type(screen.getByLabelText("Search Forms"), "Library")
    expect(screen.queryByText("Stipend Draft")).not.toBeInTheDocument()
    expect(screen.getByText("Library Clearance")).toBeInTheDocument()
    await user.clear(screen.getByLabelText("Search Forms"))

    // Publish attempt 1 -> surfaces 400 inside dialog without closing
    await user.click(screen.getByRole("button", { name: "Publish" }))
    const publishDialog = await screen.findByRole("dialog")
    await user.click(
      within(publishDialog).getByRole("button", { name: "Confirm Publish" })
    )
    expect(
      await within(publishDialog).findByText(
        "Form must define a valid approval workflow before publishing"
      )
    ).toBeInTheDocument()
    await user.click(within(publishDialog).getByRole("button", { name: "Cancel" }))

    // Close & reopen Library Clearance
    await user.click(screen.getByRole("button", { name: "Close Form" }))
    const closeDialog = await screen.findByRole("dialog")
    await user.click(
      within(closeDialog).getByRole("button", { name: "Confirm Close" })
    )
    expect(
      await screen.findByRole("button", { name: "Reopen Form" })
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Reopen Form" }))
    expect(
      await screen.findByRole("button", { name: "Close Form" })
    ).toBeInTheDocument()

    // Delete Stipend Draft -> 204 and zero GET /api/forms/10 refetch
    await user.click(screen.getByRole("button", { name: "Delete" }))
    const deleteDialog = await screen.findByRole("dialog")
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Confirm Delete" })
    )
    await waitFor(() => {
      expect(screen.queryByText("Stipend Draft")).not.toBeInTheDocument()
    })
    expect(seenRequests).not.toContain("GET /api/forms/10")

    // Server filter Publish State -> Published
    await user.click(screen.getByLabelText("Publish State"))
    await user.click(await screen.findByRole("option", { name: "Published" }))
    await waitFor(() => {
      expect(seenRequests).toContain("GET /api/forms?is_published=true")
    })
  })
})
