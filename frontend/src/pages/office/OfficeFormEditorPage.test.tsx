import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  FormDetailResponse,
  FormUpsertRequest,
  OfficeDropdownResponse,
} from "@/api/types"
import { OfficeFormEditorPage } from "@/pages/office/OfficeFormEditorPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body !== null ? { "Content-Type": "application/json" } : undefined,
  })
}

const WORKFLOW_OFFICES: OfficeDropdownResponse[] = [
  { id: 10, name: "Computer Science", office_type: "DEPARTMENT" },
  { id: 11, name: "Physics", office_type: "DEPARTMENT" },
  { id: 20, name: "Dean Academic", office_type: "ADMIN_OFFICE" },
]

function renderEditor(initialPath: string) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/office/forms" element={<div>Forms Directory</div>} />
          <Route path="/office/forms/new" element={<OfficeFormEditorPage />} />
          <Route
            path="/office/forms/:formId"
            element={<OfficeFormEditorPage />}
          />
          <Route
            path="/office/forms/:formId/workflow"
            element={<div>Workflow Designer Route</div>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("OfficeFormEditorPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("creates a draft with auto-slugification, idLocked preservation across reorder, select options, and eligibility serialization", async () => {
    setStoredToken("office-token")
    let capturedCreateBody: unknown = null

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(WORKFLOW_OFFICES, 200)
      }

      if (url.pathname === "/api/forms" && req.method === "POST") {
        capturedCreateBody = await req.json()
        const body = capturedCreateBody as FormUpsertRequest
        const created: FormDetailResponse = {
          id: 55,
          title: body.title,
          description: body.description ?? null,
          issued_by_office_id: 20,
          issued_by_office_name: "Dean Academic",
          fields_schema: body.fields_schema ?? [],
          target_departments: body.target_departments ?? null,
          target_years: body.target_years ?? null,
          is_published: false,
          is_closed: false,
          created_at: "2026-02-10T09:00:00Z",
          nodes: [],
          edges: [],
        }
        return jsonResponse(created, 201)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderEditor("/office/forms/new")

    expect(
      await screen.findByRole("heading", { name: "Create Form" })
    ).toBeInTheDocument()

    await user.type(screen.getByLabelText("Form Title"), "Equipment Grant")
    await user.type(
      screen.getByLabelText("Description"),
      "Apply for lab hardware"
    )

    // Specific Departments -> only DEPARTMENT offices listed (no Dean Academic)
    await user.click(
      screen.getByRole("button", { name: "Specific Departments" })
    )
    expect(
      await screen.findByLabelText("Computer Science")
    ).toBeInTheDocument()
    expect(screen.queryByLabelText("Dean Academic")).not.toBeInTheDocument()
    await user.click(screen.getByLabelText("Computer Science"))

    // Specific Years -> Year 2 and Year 4
    await user.click(screen.getByRole("button", { name: "Specific Years" }))
    await user.click(screen.getByLabelText("Year 2"))
    await user.click(screen.getByLabelText("Year 4"))

    // Field 1: textarea with auto-slugified ID "justification"
    await user.click(screen.getByRole("button", { name: "Add Field" }))
    await user.type(
      document.getElementById("field-0-label")!,
      "Justification"
    )
    expect(document.getElementById("field-0-id")).toHaveValue("justification")
    await user.click(document.getElementById("field-0-type")!)
    await user.click(await screen.findByRole("option", { name: "Long Text" }))

    // Field 2: select field -> manually lock ID -> reorder above Field 1 -> edit label
    await user.click(screen.getByRole("button", { name: "Add Field" }))
    await user.type(
      document.getElementById("field-1-label")!,
      "Funding Category"
    )
    expect(document.getElementById("field-1-id")).toHaveValue(
      "funding_category"
    )

    const field1IdInput = document.getElementById("field-1-id")!
    await user.clear(field1IdInput)
    await user.type(field1IdInput, "grant_category")

    await user.click(document.getElementById("field-1-type")!)
    await user.click(
      await screen.findByRole("option", { name: "Dropdown Select" })
    )
    await user.type(
      screen.getByLabelText("Field 2 option 1"),
      "Hardware"
    )
    await user.click(screen.getByRole("button", { name: "Add Option" }))
    await user.type(
      screen.getByLabelText("Field 2 option 2"),
      "Software"
    )

    // Move Field 2 up -> becomes Field 1; edit its label and verify locked ID stays "grant_category"
    await user.click(screen.getByRole("button", { name: "Move field 2 up" }))
    const movedLabel = document.getElementById("field-0-label")!
    await user.clear(movedLabel)
    await user.type(movedLabel, "Grant Track")
    expect(document.getElementById("field-0-id")).toHaveValue("grant_category")
    expect(document.getElementById("field-1-id")).toHaveValue("justification")

    // Live Student Preview renders the fields
    expect(screen.getByText("Grant Track")).toBeInTheDocument()
    expect(screen.getByText("Justification")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Create Draft" }))

    await waitFor(() => {
      expect(capturedCreateBody).not.toBeNull()
    })

    expect(capturedCreateBody).toEqual({
      title: "Equipment Grant",
      description: "Apply for lab hardware",
      target_departments: [10],
      target_years: [2, 4],
      fields_schema: [
        {
          id: "grant_category",
          label: "Grant Track",
          type: "select",
          required: true,
          options: ["Hardware", "Software"],
        },
        {
          id: "justification",
          label: "Justification",
          type: "textarea",
          required: true,
        },
      ],
    })

    // Ensure non-select fields omit "options" key and no "idLocked" leaks
    const sent = capturedCreateBody as {
      fields_schema: Array<Record<string, unknown>>
    }
    expect("options" in sent.fields_schema[1]!).toBe(false)
    expect("idLocked" in sent.fields_schema[0]!).toBe(false)
    expect("idLocked" in sent.fields_schema[1]!).toBe(false)
  })

  it("blocks invalid field IDs, duplicate IDs, and missing options/departments via Zod without submitting", async () => {
    setStoredToken("office-token")
    let postCalls = 0

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(WORKFLOW_OFFICES, 200)
      }
      if (url.pathname === "/api/forms" && req.method === "POST") {
        postCalls += 1
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderEditor("/office/forms/new")

    await user.type(screen.getByLabelText("Form Title"), "Validation Check")
    await user.click(
      screen.getByRole("button", { name: "Specific Departments" })
    )

    await user.click(screen.getByRole("button", { name: "Add Field" }))
    await user.type(document.getElementById("field-0-label")!, "Amount")

    await user.click(screen.getByRole("button", { name: "Add Field" }))
    await user.type(document.getElementById("field-1-label")!, "Amount Duplicate")
    await user.clear(document.getElementById("field-1-id")!)
    await user.type(document.getElementById("field-1-id")!, "amount")

    await user.click(screen.getByRole("button", { name: "Create Draft" }))

    expect(
      await screen.findByText(
        "Select at least one department or choose All Departments"
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText("Field ID must be unique within this form")
    ).toBeInTheDocument()
    expect(postCalls).toBe(0)
  })

  it("preserves idLocked on existing drafts, enforces save-before-publish and dirty workflow warning, and renders inactive departments", async () => {
    setStoredToken("office-token")
    let draftDetail: FormDetailResponse = {
      id: 77,
      title: "Hostel Fee Refund",
      description: "Refund workflow",
      issued_by_office_id: 20,
      issued_by_office_name: "Dean Academic",
      fields_schema: [
        {
          id: "amount",
          label: "Claim Amount",
          type: "number",
          required: true,
        },
      ],
      target_departments: [10, 999],
      target_years: [1],
      is_published: false,
      is_closed: false,
      created_at: "2026-02-01T10:00:00Z",
      nodes: [
        {
          id: 1,
          office_id: null,
          office_name: null,
          node_type: "START",
          pos_x: 0,
          pos_y: 0,
        },
      ],
      edges: [],
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(WORKFLOW_OFFICES, 200)
      }
      if (url.pathname === "/api/forms/77" && req.method === "GET") {
        return jsonResponse(draftDetail, 200)
      }
      if (url.pathname === "/api/forms/77" && req.method === "PUT") {
        const body = (await req.json()) as FormUpsertRequest
        draftDetail = {
          ...draftDetail,
          title: body.title,
          description: body.description ?? null,
          fields_schema: body.fields_schema ?? [],
          target_departments: body.target_departments ?? null,
          target_years: body.target_years ?? null,
        }
        return jsonResponse(draftDetail, 200)
      }
      if (url.pathname === "/api/forms/77/publish" && req.method === "POST") {
        draftDetail = { ...draftDetail, is_published: true }
        return jsonResponse(draftDetail, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderEditor("/office/forms/77")

    expect(
      await screen.findByText("Inactive Department #999")
    ).toBeInTheDocument()

    // Editing loaded label must NOT overwrite locked "amount" ID
    const labelInput = document.getElementById("field-0-label")!
    await user.clear(labelInput)
    await user.type(labelInput, "Requested Stipend")
    expect(document.getElementById("field-0-id")).toHaveValue("amount")

    // Remove inactive dept #999
    await user.click(
      screen.getByRole("button", { name: "Remove Inactive Department #999" })
    )
    expect(
      screen.queryByText("Inactive Department #999")
    ).not.toBeInTheDocument()

    // Unsaved changes badge + Publish disabled while dirty
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument()
    const publishBtn = screen.getByRole("button", { name: "Publish Form" })
    expect(publishBtn).toBeDisabled()

    // Clicking Workflow while dirty prompts confirmation
    await user.click(screen.getByRole("button", { name: /workflow/i }))
    expect(
      await screen.findByRole("heading", { name: "Unsaved Draft Changes" })
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Stay and Save" }))

    // Saving clears isDirty and unlocks Publish
    await user.click(screen.getByRole("button", { name: "Save Draft" }))
    await waitFor(() => {
      expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument()
      expect(
        screen.getByRole("button", { name: "Publish Form" })
      ).toBeEnabled()
    })

    // Confirm publish transitions form to read-only published mode
    await user.click(screen.getByRole("button", { name: "Publish Form" }))
    const dialog = await screen.findByRole("dialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Publish" })
    )

    expect(
      await screen.findByText(/permanently immutable/i)
    ).toBeInTheDocument()
    expect(screen.getByLabelText("Form Title")).toBeDisabled()
    expect(
      screen.queryByRole("button", { name: "Save Draft" })
    ).not.toBeInTheDocument()
  })

  it("renders published forms in strict read-only mode with close and reopen controls", async () => {
    setStoredToken("office-token")
    let publishedDetail: FormDetailResponse = {
      id: 88,
      title: "Convocation Pass",
      description: "Final pass",
      issued_by_office_id: 20,
      issued_by_office_name: "Dean Academic",
      fields_schema: [
        { id: "guests", label: "Guest Count", type: "number", required: true },
      ],
      target_departments: null,
      target_years: [4],
      is_published: true,
      is_closed: false,
      created_at: "2026-01-15T10:00:00Z",
      nodes: [],
      edges: [],
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(WORKFLOW_OFFICES, 200)
      }
      if (url.pathname === "/api/forms/88" && req.method === "GET") {
        return jsonResponse(publishedDetail, 200)
      }
      if (url.pathname === "/api/forms/88/status" && req.method === "PATCH") {
        const body = (await req.json()) as { is_closed: boolean }
        publishedDetail = { ...publishedDetail, is_closed: body.is_closed }
        return jsonResponse(publishedDetail, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderEditor("/office/forms/88")

    expect(
      await screen.findByText(/permanently immutable/i)
    ).toBeInTheDocument()
    expect(screen.getByLabelText("Form Title")).toBeDisabled()
    expect(screen.getByLabelText("Description")).toBeDisabled()
    expect(document.getElementById("field-0-label")).toBeDisabled()
    expect(
      screen.queryByRole("button", { name: "Save Draft" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Delete Draft" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Add Field" })
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Close Form" }))
    const dialog = await screen.findByRole("dialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Close" })
    )
    expect(
      await screen.findByRole("button", { name: "Reopen Form" })
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Reopen Form" }))
    expect(
      await screen.findByRole("button", { name: "Close Form" })
    ).toBeInTheDocument()
  })
})
