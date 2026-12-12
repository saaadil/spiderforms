import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  FormDetailResponse,
  FormSummaryResponse,
  OfficeWithUserResponse,
} from "@/api/types"
import { AdminFormsPage } from "@/pages/admin/AdminFormsPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const OFFICES: OfficeWithUserResponse[] = [
  {
    id: 1,
    name: "Dean Academic",
    office_type: "ADMIN_OFFICE",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    office_user: null,
  },
  {
    id: 2,
    name: "Computer Science",
    office_type: "DEPARTMENT",
    is_active: true,
    created_at: "2026-01-02T00:00:00Z",
    office_user: null,
  },
]

const FORMS: FormSummaryResponse[] = [
  {
    id: 101,
    title: "Bonafide Certificate",
    description: "Official enrollment verification",
    issued_by_office_id: 1,
    target_departments: [2],
    target_years: [1, 2],
    is_published: true,
    is_closed: false,
    field_count: 2,
    created_at: "2026-02-01T08:00:00Z",
  },
  {
    id: 102,
    title: "Lab Access Draft",
    description: "Draft form",
    issued_by_office_id: 2,
    target_departments: null,
    target_years: null,
    is_published: false,
    is_closed: false,
    field_count: 1,
    created_at: "2026-02-02T08:00:00Z",
  },
]

const FORM_DETAIL_101: FormDetailResponse = {
  id: 101,
  title: "Bonafide Certificate",
  description: "Official enrollment verification",
  issued_by_office_id: 1,
  issued_by_office_name: "Dean Academic",
  fields_schema: [
    {
      id: "purpose",
      label: "Purpose",
      type: "select",
      required: true,
      options: ["Passport", "Visa"],
    },
    {
      id: "amount",
      label: "Fee Amount",
      type: "number",
      required: true,
      options: null,
    },
  ],
  target_departments: [2],
  target_years: [1, 2],
  is_published: true,
  is_closed: false,
  created_at: "2026-02-01T08:00:00Z",
  nodes: [
    {
      id: 1,
      office_id: null,
      office_name: null,
      node_type: "START",
      pos_x: 0,
      pos_y: 0,
    },
    {
      id: 2,
      office_id: 1,
      office_name: "Dean Academic",
      node_type: "OFFICE",
      pos_x: 200,
      pos_y: 0,
    },
    {
      id: 3,
      office_id: null,
      office_name: null,
      node_type: "END",
      pos_x: 400,
      pos_y: 0,
    },
  ],
  edges: [
    {
      id: 11,
      source_node_id: 1,
      target_node_id: 2,
      priority: 1,
      condition: null,
    },
    {
      id: 12,
      source_node_id: 2,
      target_node_id: 3,
      priority: 1,
      condition: { field: "amount", op: ">=", value: 0 },
    },
  ],
}

function renderFormsPage() {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <AdminFormsPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("AdminFormsPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("resolves office names, filters forms, inspects details, and closes/reopens published forms", async () => {
    setStoredToken("admin-token")
    let formsState = [...FORMS]
    const seenFormsQueries: string[] = []

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/admin/offices") {
        return jsonResponse(OFFICES, 200)
      }

      if (url.pathname === "/api/forms" && req.method === "GET") {
        seenFormsQueries.push(url.search)
        const isPublishedParam = url.searchParams.get("is_published")
        const filtered =
          isPublishedParam === null
            ? formsState
            : formsState.filter(
                (f) => String(f.is_published) === isPublishedParam
              )
        return jsonResponse(filtered, 200)
      }

      if (url.pathname === "/api/forms/101" && req.method === "GET") {
        return jsonResponse(FORM_DETAIL_101, 200)
      }

      if (url.pathname === "/api/forms/101/status" && req.method === "PATCH") {
        const body = (await req.json()) as { is_closed: boolean }
        formsState = formsState.map((f) =>
          f.id === 101 ? { ...f, is_closed: body.is_closed } : f
        )
        return jsonResponse(
          { ...FORM_DETAIL_101, is_closed: body.is_closed },
          200
        )
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderFormsPage()

    expect(
      await screen.findByText("Bonafide Certificate")
    ).toBeInTheDocument()
    expect(screen.getByText("Lab Access Draft")).toBeInTheDocument()
    expect(screen.getByText("Dean Academic")).toBeInTheDocument()
    expect(screen.getByText("Computer Science · Years 1, 2")).toBeInTheDocument()
    expect(screen.getByText("All Departments · All Years")).toBeInTheDocument()

    // Draft form should not offer Close Form button
    expect(screen.getAllByRole("button", { name: "Close Form" })).toHaveLength(
      1
    )

    // Inspect Bonafide Certificate
    const inspectButtons = screen.getAllByRole("button", { name: "Inspect" })
    await user.click(inspectButtons[0]!)
    expect(await screen.findByText("Purpose")).toBeInTheDocument()
    expect(screen.getByText("Passport, Visa")).toBeInTheDocument()
    expect(screen.getByText(/START.*Dean Academic/)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Close" }))

    // Close published form (confirmation dialog)
    await user.click(screen.getByRole("button", { name: "Close Form" }))
    expect(
      await screen.findByRole("heading", { name: "Close Form Submissions" })
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Confirm Close" }))

    expect(
      await screen.findByRole("button", { name: "Reopen Form" })
    ).toBeInTheDocument()

    // Reopen published form
    await user.click(screen.getByRole("button", { name: "Reopen Form" }))
    expect(
      await screen.findByRole("button", { name: "Close Form" })
    ).toBeInTheDocument()

    // Filter by Publish State -> Published
    await user.click(screen.getByLabelText("Publish State"))
    await user.click(await screen.findByRole("option", { name: "Published" }))

    await waitFor(() => {
      expect(seenFormsQueries).toContain("?is_published=true")
      expect(screen.queryByText("Lab Access Draft")).not.toBeInTheDocument()
    })
  })
})
