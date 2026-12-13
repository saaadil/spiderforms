import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  FormDetailResponse,
  OfficeDropdownResponse,
  WorkflowSaveRequest,
} from "@/api/types"
import { OfficeWorkflowEditorPage } from "@/pages/office/OfficeWorkflowEditorPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body !== null ? { "Content-Type": "application/json" } : undefined,
  })
}

const OFFICES: OfficeDropdownResponse[] = [
  { id: 10, name: "Computer Science", office_type: "DEPARTMENT" },
  { id: 20, name: "Dean Academic", office_type: "ADMIN_OFFICE" },
]

function renderWorkflowEditor(formId: number) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter initialEntries={[`/office/forms/${formId}/workflow`]}>
        <Routes>
          <Route path="/office/forms" element={<div>Forms Directory</div>} />
          <Route
            path="/office/forms/:formId"
            element={<div>Form Editor Page</div>}
          />
          <Route
            path="/office/forms/:formId/workflow"
            element={<OfficeWorkflowEditorPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("OfficeWorkflowEditorPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("builds a branching conditional DAG from empty workflow, validates live, saves, and publishes", async () => {
    setStoredToken("office-token")
    let capturedSavePayload: WorkflowSaveRequest | null = null

    let detailState: FormDetailResponse = {
      id: 50,
      title: "Travel Grant",
      description: "Conference funding",
      issued_by_office_id: 10,
      issued_by_office_name: "Computer Science",
      fields_schema: [
        {
          id: "fee_amount",
          label: "Fee Amount",
          type: "number",
          required: true,
        },
        {
          id: "doc",
          label: "Receipt",
          type: "file",
          required: true,
        },
      ],
      target_departments: null,
      target_years: null,
      is_published: false,
      is_closed: false,
      created_at: "2026-02-01T00:00:00Z",
      nodes: [],
      edges: [],
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(OFFICES, 200)
      }
      if (url.pathname === "/api/forms/50" && req.method === "GET") {
        return jsonResponse(detailState, 200)
      }
      if (url.pathname === "/api/forms/50/workflow" && req.method === "PUT") {
        capturedSavePayload = (await req.json()) as WorkflowSaveRequest
        const nodeIdByClient = new Map<string, number>()
        const savedNodes = capturedSavePayload.nodes.map((n, idx) => {
          const dbId = 100 + idx
          nodeIdByClient.set(n.client_id, dbId)
          const officeName =
            OFFICES.find((o) => o.id === n.office_id)?.name ?? null
          return {
            id: dbId,
            office_id: n.office_id ?? null,
            office_name: officeName,
            node_type: n.node_type,
            pos_x: n.pos_x,
            pos_y: n.pos_y,
          }
        })
        const savedEdges = capturedSavePayload.edges.map((e, idx) => ({
          id: 200 + idx,
          source_node_id: nodeIdByClient.get(e.source_client_id)!,
          target_node_id: nodeIdByClient.get(e.target_client_id)!,
          priority: e.priority,
          condition:
            (e.condition as Record<string, unknown> | null | undefined) ?? null,
        }))
        detailState = {
          ...detailState,
          nodes: savedNodes,
          edges: savedEdges,
        }
        return jsonResponse(detailState, 200)
      }
      if (url.pathname === "/api/forms/50/publish" && req.method === "POST") {
        detailState = { ...detailState, is_published: true }
        return jsonResponse(detailState, 200)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWorkflowEditor(50)

    expect(
      await screen.findByText(/Workflow Designer — Travel Grant/)
    ).toBeInTheDocument()

    // Initial validation shows error badge and Save/Publish disabled
    expect(
      screen.getByText(/Workflow must include at least 1 Office/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Save Workflow" })
    ).toBeDisabled()
    expect(
      screen.getByRole("button", { name: "Publish Form" })
    ).toBeDisabled()

    // Add Office Stage 1: Computer Science (default first office)
    await user.click(screen.getByRole("button", { name: "Add Office Stage" }))

    // Add Office Stage 2: Dean Academic
    await user.click(screen.getByLabelText("Office Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic (Admin)" })
    )
    await user.click(screen.getByRole("button", { name: "Add Office Stage" }))

    // Connect START -> Computer Science
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(await screen.findByRole("option", { name: "START" }))
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Computer Science" })
    )
    await user.click(screen.getByRole("button", { name: "Connect" }))

    // Connect Computer Science -> Dean Academic (conditional)
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Computer Science" })
    )
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic" })
    )
    await user.click(screen.getByRole("button", { name: "Connect" }))

    // Configure Computer Science -> Dean Academic as Conditional fee_amount > 5000
    await user.click(screen.getByRole("button", { name: "Conditional" }))
    const priorityInput = screen.getByLabelText(/Priority/)
    await user.clear(priorityInput)
    await user.type(priorityInput, "0")

    await user.click(screen.getByLabelText("Condition Field"))
    expect(screen.queryByRole("option", { name: /Receipt/ })).toBeNull()
    await user.click(
      await screen.findByRole("option", { name: "Fee Amount (fee_amount)" })
    )

    await user.click(screen.getByLabelText("Operator"))
    await user.click(await screen.findByRole("option", { name: ">" }))

    await user.type(screen.getByLabelText("Numeric Value"), "5000")

    // Connect Computer Science -> END (fallback)
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Computer Science" })
    )
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(await screen.findByRole("option", { name: "END" }))
    await user.click(screen.getByRole("button", { name: "Connect" }))

    // Connect Dean Academic -> END (fallback)
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic" })
    )
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(await screen.findByRole("option", { name: "END" }))
    await user.click(screen.getByRole("button", { name: "Connect" }))

    // Now live validation must show Valid Workflow DAG and enable Save
    expect(await screen.findByText("Valid Workflow DAG")).toBeInTheDocument()
    const saveBtn = screen.getByRole("button", { name: "Save Workflow" })
    expect(saveBtn).toBeEnabled()
    expect(screen.getByRole("button", { name: "Publish Form" })).toBeDisabled()

    await user.click(saveBtn)

    await waitFor(() => {
      expect(capturedSavePayload).not.toBeNull()
    })

    const saved = capturedSavePayload!
    expect(saved.nodes).toHaveLength(4)
    expect(saved.edges).toHaveLength(4)
    expect(
      saved.nodes.find((n) => n.node_type === "START")?.office_id
    ).toBeNull()
    expect(
      saved.nodes.find((n) => n.node_type === "END")?.office_id
    ).toBeNull()
    const condEdge = saved.edges.find((e) => e.condition !== null)
    expect(condEdge?.priority).toBe(0)
    expect(condEdge?.condition).toEqual({
      field: "fee_amount",
      op: ">",
      value: 5000,
    })

    // After save, Publish Form becomes enabled
    const publishBtn = screen.getByRole("button", { name: "Publish Form" })
    await waitFor(() => {
      expect(publishBtn).toBeEnabled()
    })
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument()

    await user.click(publishBtn)
    const dialog = await screen.findByRole("dialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Publish" })
    )

    expect(
      await screen.findByText(/This form is published/i)
    ).toBeInTheDocument()
  }, 15000)

  it("keeps Publish enabled on existing valid workflow mount and guards unsaved navigation", async () => {
    setStoredToken("office-token")
    const savedDraft: FormDetailResponse = {
      id: 60,
      title: "Library No-Dues",
      description: null,
      issued_by_office_id: 10,
      issued_by_office_name: "Computer Science",
      fields_schema: [
        { id: "amount", label: "Amount", type: "number", required: true },
      ],
      target_departments: null,
      target_years: null,
      is_published: false,
      is_closed: false,
      created_at: "2026-02-01T00:00:00Z",
      nodes: [
        {
          id: 1,
          office_id: null,
          office_name: null,
          node_type: "START",
          pos_x: 80,
          pos_y: 180,
        },
        {
          id: 2,
          office_id: 10,
          office_name: "Computer Science",
          node_type: "OFFICE",
          pos_x: 380,
          pos_y: 180,
        },
        {
          id: 3,
          office_id: null,
          office_name: null,
          node_type: "END",
          pos_x: 680,
          pos_y: 180,
        },
      ],
      edges: [
        {
          id: 11,
          source_node_id: 1,
          target_node_id: 2,
          priority: 0,
          condition: null,
        },
        {
          id: 12,
          source_node_id: 2,
          target_node_id: 3,
          priority: 0,
          condition: null,
        },
      ],
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(OFFICES, 200)
      }
      if (url.pathname === "/api/forms/60") {
        return jsonResponse(savedDraft, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWorkflowEditor(60)

    expect(
      await screen.findByText(/Workflow Designer — Library No-Dues/)
    ).toBeInTheDocument()
    expect(screen.getByText("Valid Workflow DAG")).toBeInTheDocument()
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Publish Form" })).toBeEnabled()

    // Explicit edit (Auto Layout) marks dirty and blocks leaving without confirmation
    await user.click(screen.getByRole("button", { name: "Auto Layout" }))
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Publish Form" })).toBeDisabled()

    await user.click(screen.getByRole("button", { name: "Back to Form" }))
    expect(
      await screen.findByRole("heading", { name: "Unsaved Workflow Changes" })
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole("button", { name: "Leave Without Saving" })
    )
    expect(await screen.findByText("Form Editor Page")).toBeInTheDocument()
  })

  it("renders published workflow read-only with edge inspection and close/reopen controls", async () => {
    setStoredToken("office-token")
    let publishedForm: FormDetailResponse = {
      id: 70,
      title: "Published Form",
      description: null,
      issued_by_office_id: 10,
      issued_by_office_name: "Computer Science",
      fields_schema: [
        { id: "amount", label: "Amount", type: "number", required: true },
      ],
      target_departments: null,
      target_years: null,
      is_published: true,
      is_closed: false,
      created_at: "2026-02-01T00:00:00Z",
      nodes: [
        {
          id: 1,
          office_id: null,
          office_name: null,
          node_type: "START",
          pos_x: 80,
          pos_y: 180,
        },
        {
          id: 2,
          office_id: 10,
          office_name: "Computer Science",
          node_type: "OFFICE",
          pos_x: 380,
          pos_y: 180,
        },
        {
          id: 3,
          office_id: null,
          office_name: null,
          node_type: "END",
          pos_x: 680,
          pos_y: 180,
        },
      ],
      edges: [
        {
          id: 11,
          source_node_id: 1,
          target_node_id: 2,
          priority: 0,
          condition: null,
        },
        {
          id: 12,
          source_node_id: 2,
          target_node_id: 3,
          priority: 1,
          condition: { field: "amount", op: ">=", value: 2500 },
        },
        {
          id: 13,
          source_node_id: 2,
          target_node_id: 3,
          priority: 0,
          condition: null,
        },
      ],
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(OFFICES, 200)
      }
      if (url.pathname === "/api/forms/70" && req.method === "GET") {
        return jsonResponse(publishedForm, 200)
      }
      if (url.pathname === "/api/forms/70/status" && req.method === "PATCH") {
        const body = (await req.json()) as { is_closed: boolean }
        publishedForm = { ...publishedForm, is_closed: body.is_closed }
        return jsonResponse(publishedForm, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWorkflowEditor(70)

    expect(
      await screen.findByText(/This form is published/i)
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Add Office Stage" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Save Workflow" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Publish Form" })
    ).not.toBeInTheDocument()

    // Inspect conditional edge read-only
    await user.click(
      screen.getByRole("button", {
        name: /Computer Science → END \(P1: amount >= 2500\)/,
      })
    )
    expect(await screen.findByText("Connection Inspector")).toBeInTheDocument()
    expect(screen.getByLabelText("Numeric Value")).toHaveValue("2500")
    expect(screen.getByLabelText("Numeric Value")).toBeDisabled()
    expect(
      screen.queryByRole("button", { name: "Delete Connection" })
    ).not.toBeInTheDocument()

    // Close and reopen form
    await user.click(screen.getByRole("button", { name: "Close Form" }))
    const dialog = await screen.findByRole("dialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Close" })
    )
    expect(
      await screen.findByRole("button", { name: "Reopen Form" })
    ).toBeInTheDocument()
  })

  it("supports STUDENT_DEPARTMENT dynamic stage and compound AND/OR edge rules in the inspector", async () => {
    setStoredToken("office-token")
    let capturedSavePayload: WorkflowSaveRequest | null = null

    let detailState: FormDetailResponse = {
      id: 80,
      title: "Hostel Vacation Form",
      description: "Year 1 goes through student's department first",
      issued_by_office_id: 20,
      issued_by_office_name: "Dean Academic",
      fields_schema: [
        {
          id: "amount",
          label: "Security Deposit",
          type: "number",
          required: true,
        },
        {
          id: "notes",
          label: "Reason",
          type: "text",
          required: false,
        },
      ],
      target_departments: null,
      target_years: null,
      is_published: false,
      is_closed: false,
      created_at: "2026-02-01T00:00:00Z",
      nodes: [],
      edges: [],
    }

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/forms/offices") {
        return jsonResponse(OFFICES, 200)
      }
      if (url.pathname === "/api/forms/80" && req.method === "GET") {
        return jsonResponse(detailState, 200)
      }
      if (url.pathname === "/api/forms/80/workflow" && req.method === "PUT") {
        capturedSavePayload = (await req.json()) as WorkflowSaveRequest
        const nodeIdByClient = new Map<string, number>()
        const savedNodes = capturedSavePayload.nodes.map((n, idx) => {
          const dbId = 100 + idx
          nodeIdByClient.set(n.client_id, dbId)
          const officeName =
            n.office_id !== null
              ? (OFFICES.find((o) => o.id === n.office_id)?.name ?? null)
              : null
          return {
            id: dbId,
            office_id: n.office_id ?? null,
            office_name: officeName,
            node_type: n.node_type,
            pos_x: n.pos_x,
            pos_y: n.pos_y,
          }
        })
        const savedEdges = capturedSavePayload.edges.map((e, idx) => ({
          id: 200 + idx,
          source_node_id: nodeIdByClient.get(e.source_client_id)!,
          target_node_id: nodeIdByClient.get(e.target_client_id)!,
          priority: e.priority,
          condition:
            (e.condition as Record<string, unknown> | null | undefined) ?? null,
        }))
        detailState = {
          ...detailState,
          nodes: savedNodes,
          edges: savedEdges,
        }
        return jsonResponse(detailState, 200)
      }
      if (url.pathname === "/api/forms/80/publish" && req.method === "POST") {
        detailState = { ...detailState, is_published: true }
        return jsonResponse(detailState, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderWorkflowEditor(80)

    expect(
      await screen.findByText(/Workflow Designer — Hostel Vacation Form/)
    ).toBeInTheDocument()

    // Add Student's Department (Dynamic) node
    await user.click(
      screen.getByRole("button", { name: "Student's Department (Dynamic)" })
    )
    expect(
      await screen.findByText(/Target office is resolved dynamically/)
    ).toBeInTheDocument()

    // Add Dean Academic stage
    await user.click(screen.getByLabelText("Office Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic (Admin)" })
    )
    await user.click(screen.getByRole("button", { name: "Add Office Stage" }))

    // Connect START -> Student's Department (Dynamic) with compound OR condition
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(await screen.findByRole("option", { name: "START" }))
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(
      await screen.findByRole("option", {
        name: "Student's Department (Dynamic)",
      })
    )
    await user.click(screen.getByRole("button", { name: "Connect" }))

    await user.click(screen.getByRole("button", { name: "Conditional" }))
    const priorityInput = screen.getByLabelText(/Priority/)
    await user.clear(priorityInput)
    await user.type(priorityInput, "1")

    // Default Rule 1 is student.academic_year == 1; add Rule 2 -> Security Deposit > 500
    await user.click(screen.getByRole("button", { name: "Add Rule" }))
    const rule2 = await screen.findByTestId("condition-rule-2")
    await user.click(within(rule2).getByLabelText("Condition Field"))
    await user.click(
      await screen.findByRole("option", { name: "Security Deposit (amount)" })
    )
    await user.click(within(rule2).getByLabelText("Operator"))
    await user.click(await screen.findByRole("option", { name: ">" }))
    await user.type(within(rule2).getByLabelText("Numeric Value"), "500")

    // Switch logic from AND to OR
    await user.click(screen.getByRole("button", { name: "Match ANY (OR)" }))

    // Connect fallback START -> Dean Academic
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(await screen.findByRole("option", { name: "START" }))
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic" })
    )
    await user.click(screen.getByRole("button", { name: "Connect" }))

    // Connect Student's Department (Dynamic) -> Dean Academic
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(
      await screen.findByRole("option", {
        name: "Student's Department (Dynamic)",
      })
    )
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic" })
    )
    await user.click(screen.getByRole("button", { name: "Connect" }))

    // Connect Dean Academic -> END
    await user.click(screen.getByLabelText("From Stage"))
    await user.click(
      await screen.findByRole("option", { name: "Dean Academic" })
    )
    await user.click(screen.getByLabelText("To Stage"))
    await user.click(await screen.findByRole("option", { name: "END" }))
    await user.click(screen.getByRole("button", { name: "Connect" }))

    expect(await screen.findByText("Valid Workflow DAG")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Save Workflow" }))

    await waitFor(() => {
      expect(capturedSavePayload).not.toBeNull()
    })

    const saved = capturedSavePayload!
    const dynSaved = saved.nodes.find(
      (n) => n.node_type === "STUDENT_DEPARTMENT"
    )
    expect(dynSaved).toBeDefined()
    expect(dynSaved?.office_id).toBeNull()

    const condEdge = saved.edges.find((e) => e.condition !== null)
    expect(condEdge?.priority).toBe(1)
    expect(condEdge?.condition).toEqual({
      logic: "OR",
      rules: [
        { field: "student.academic_year", op: "==", value: 1 },
        { field: "amount", op: ">", value: 500 },
      ],
    })

    // Publish succeeds once saved
    const publishBtn = screen.getByRole("button", { name: "Publish Form" })
    await waitFor(() => {
      expect(publishBtn).toBeEnabled()
    })
    await user.click(publishBtn)
    const dialog = await screen.findByRole("dialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm Publish" })
    )
    expect(await screen.findByText(/This form is published/i)).toBeVisible()
  })
})
