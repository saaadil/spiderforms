import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useLocation } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  ApplicationDetailResponse,
  StudentFormDetailResponse,
  StudentFormSummaryResponse,
} from "@/api/types"
import { StudentFormSubmitPage } from "@/pages/student/StudentFormSubmitPage"
import { StudentFormsPage } from "@/pages/student/StudentFormsPage"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const ELIGIBLE_FORMS: StudentFormSummaryResponse[] = [
  {
    id: 12,
    title: "Travel Reimbursement",
    description: "Claim conference travel expenses",
    issued_by_office_id: 2,
    issued_by_office_name: "Dean Academic",
    target_departments: null,
    target_years: [2, 3],
    created_at: "2026-02-01T10:00:00Z",
  },
  {
    id: 13,
    title: "Library Membership",
    description: "Extended reading room access",
    issued_by_office_id: 3,
    issued_by_office_name: "Central Library",
    target_departments: null,
    target_years: null,
    created_at: "2026-02-02T10:00:00Z",
  },
]

const FORM_DETAIL_12: StudentFormDetailResponse = {
  id: 12,
  title: "Travel Reimbursement",
  description: "Claim conference travel expenses",
  issued_by_office_id: 2,
  issued_by_office_name: "Dean Academic",
  target_departments: null,
  target_years: [2, 3],
  created_at: "2026-02-01T10:00:00Z",
  fields_schema: [
    { id: "reason", label: "Trip Purpose", type: "text", required: true },
    { id: "amount", label: "Amount", type: "number", required: true },
    {
      id: "mode",
      label: "Travel Mode",
      type: "select",
      required: true,
      options: ["Train", "Flight"],
    },
    { id: "confirm", label: "I confirm accuracy", type: "checkbox", required: true },
    { id: "date", label: "Travel Date", type: "date", required: true },
    { id: "ticket", label: "Ticket PDF", type: "file", required: true },
  ],
}

function ApplicationsLocationEcho() {
  const loc = useLocation()
  return (
    <div>
      Applications Route: {loc.pathname}
      {loc.search}
    </div>
  )
}

function renderStudentFlow(initialPath: string) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/student/forms" element={<StudentFormsPage />} />
          <Route
            path="/student/forms/:formId"
            element={<StudentFormSubmitPage />}
          />
          <Route
            path="/student/applications"
            element={<ApplicationsLocationEcho />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("StudentFormsPage & StudentFormSubmitPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("filters eligible forms catalog and navigates to dynamic form submission", async () => {
    setStoredToken("student-token")

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/student/forms") {
        return jsonResponse(ELIGIBLE_FORMS, 200)
      }
      if (url.pathname === "/api/student/forms/12") {
        return jsonResponse(FORM_DETAIL_12, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderStudentFlow("/student/forms")

    expect(
      await screen.findByText("Travel Reimbursement")
    ).toBeInTheDocument()
    expect(screen.getByText("Library Membership")).toBeInTheDocument()

    await user.type(screen.getByLabelText("Search Forms"), "Travel")
    expect(screen.queryByText("Library Membership")).not.toBeInTheDocument()
    expect(screen.getByText("Travel Reimbursement")).toBeInTheDocument()

    await user.click(screen.getByRole("link", { name: /fill & submit/i }))
    expect(await screen.findByLabelText(/Trip Purpose/)).toBeInTheDocument()
  })

  it("blocks invalid submission client-side and sends exact multipart FormData on valid submit", async () => {
    setStoredToken("student-token")
    let submitCalls = 0
    let capturedFormData: FormData | null = null

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlString = input instanceof Request ? input.url : String(input)
      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET")
      const url = new URL(urlString)

      if (url.pathname === "/api/student/forms/12" && method === "GET") {
        return jsonResponse(FORM_DETAIL_12, 200)
      }

      if (url.pathname === "/api/student/forms/12/submit" && method === "POST") {
        submitCalls += 1
        capturedFormData = init?.body as FormData
        const created: ApplicationDetailResponse = {
          id: 99,
          form_id: 12,
          form_title: "Travel Reimbursement",
          student_id: 5,
          student_roll_number: "CS24B001",
          student_name: "Alice Student",
          status: "IN_PROGRESS",
          current_node_id: 2,
          current_office_id: 2,
          current_office_name: "Dean Academic",
          submitted_at: "2026-02-10T10:00:00Z",
          completed_at: null,
          fields_schema: FORM_DETAIL_12.fields_schema,
          answers: JSON.parse(String(capturedFormData.get("answers_json"))),
          documents: [],
          history: [],
        }
        return jsonResponse(created, 201)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderStudentFlow("/student/forms/12")

    expect(await screen.findByLabelText(/Trip Purpose/)).toBeInTheDocument()

    // Submit empty -> blocked client-side
    await user.click(
      screen.getByRole("button", { name: "Submit Application" })
    )
    expect(
      await screen.findByText("Please fix the highlighted validation errors.")
    ).toBeInTheDocument()
    expect(submitCalls).toBe(0)

    // Fill valid inputs including numeric 0 and PDF upload
    await user.type(screen.getByLabelText(/Trip Purpose/), "IEEE Symposium")
    await user.type(screen.getByLabelText(/Amount/), "0")
    await user.click(screen.getByLabelText(/Travel Mode/))
    await user.click(await screen.findByRole("option", { name: "Train" }))
    await user.type(screen.getByLabelText(/Travel Date/), "2026-04-10")

    const pdf = new File(["%PDF-1.4"], "ticket.pdf", {
      type: "application/pdf",
    })
    await user.upload(screen.getByLabelText(/Ticket PDF/), pdf)

    await user.click(
      screen.getByRole("button", { name: "Submit Application" })
    )

    await waitFor(() => {
      expect(submitCalls).toBe(1)
    })

    const sentFd = capturedFormData!
    const parsedAnswers = JSON.parse(String(sentFd.get("answers_json")))
    expect(parsedAnswers).toEqual({
      reason: "IEEE Symposium",
      amount: 0,
      mode: "Train",
      confirm: false,
      date: "2026-04-10",
    })
    expect("ticket" in parsedAnswers).toBe(false)
    expect(sentFd.getAll("file_field_ids")).toEqual(["ticket"])
    const sentFiles = sentFd.getAll("files") as File[]
    expect(sentFiles).toHaveLength(1)
    expect(sentFiles[0]!.name).toBe("ticket.pdf")

    expect(
      await screen.findByText("Applications Route: /student/applications?open=99")
    ).toBeInTheDocument()
  })
})
