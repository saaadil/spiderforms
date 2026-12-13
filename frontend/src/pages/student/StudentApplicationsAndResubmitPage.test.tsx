import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  ApplicationDetailResponse,
  ApplicationSummaryResponse,
} from "@/api/types"
import { StudentApplicationsPage } from "@/pages/student/StudentApplicationsPage"
import { StudentResubmitPage } from "@/pages/student/StudentResubmitPage"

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

const APPS_LIST: ApplicationSummaryResponse[] = Array.from(
  { length: 22 },
  (_, idx) => {
    const id = idx + 1
    return {
      id,
      form_id: 12,
      form_title: `Application Form ${id}`,
      student_id: 5,
      student_roll_number: "CS24B001",
      student_name: "Alice Student",
      status: id === 1 ? "CORRECTION_REQUIRED" : "IN_PROGRESS",
      current_node_id: 2,
      current_office_id: 2,
      current_office_name: "Dean Academic",
      submitted_at: "2026-02-10T10:00:00Z",
      completed_at: null,
    }
  }
)

function makeCorrectionDetail(status: ApplicationSummaryResponse["status"] = "CORRECTION_REQUIRED"): ApplicationDetailResponse {
  return {
    id: 1,
    form_id: 12,
    form_title: "Application Form 1",
    student_id: 5,
    student_roll_number: "CS24B001",
    student_name: "Alice Student",
    status,
    current_node_id: status === "CORRECTION_REQUIRED" || status === "IN_PROGRESS" ? 2 : null,
    current_office_id: status === "CORRECTION_REQUIRED" || status === "IN_PROGRESS" ? 2 : null,
    current_office_name:
      status === "CORRECTION_REQUIRED" || status === "IN_PROGRESS"
        ? "Dean Academic"
        : null,
    submitted_at: "2026-02-10T10:00:00Z",
    completed_at: status === "APPROVED" ? "2026-02-12T10:00:00Z" : null,
    fields_schema: [
      { id: "amount", label: "Amount", type: "number", required: true },
      { id: "receipt", label: "Receipt PDF", type: "file", required: true },
    ],
    answers: { amount: 0 },
    documents: [
      {
        id: 71,
        field_id: "receipt",
        original_filename: "original_receipt.pdf",
        mime_type: "application/pdf",
        file_size: 2048,
        uploaded_at: "2026-02-10T10:00:00Z",
      },
    ],
    history: [
      {
        id: 1,
        actor_user_id: 5,
        actor_name: "Alice Student",
        stage_office_id: null,
        stage_office_name: null,
        action: "SUBMITTED",
        comment: null,
        timestamp: "2026-02-10T10:00:00Z",
      },
      {
        id: 2,
        actor_user_id: 9,
        actor_name: "Dean Officer",
        stage_office_id: 2,
        stage_office_name: "Dean Academic",
        action: "CORRECTION_REQUESTED",
        comment: "First correction comment (outdated)",
        timestamp: "2026-02-10T12:00:00Z",
      },
      {
        id: 3,
        actor_user_id: 5,
        actor_name: "Alice Student",
        stage_office_id: null,
        stage_office_name: null,
        action: "RESUBMITTED",
        comment: "Updated once",
        timestamp: "2026-02-10T14:00:00Z",
      },
      {
        id: 4,
        actor_user_id: 9,
        actor_name: "Dean Officer",
        stage_office_id: 2,
        stage_office_name: "Dean Academic",
        action: "CORRECTION_REQUESTED",
        comment: "Latest correction note: please attach stamped bill",
        timestamp: "2026-02-11T09:00:00Z",
      },
    ],
  }
}

function renderStudentApps(initialPath: string) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route
            path="/student/applications"
            element={<StudentApplicationsPage />}
          />
          <Route
            path="/student/applications/:applicationId/resubmit"
            element={<StudentResubmitPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("StudentApplicationsPage & StudentResubmitPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("paginates with X-Total-Count, filters by status, inspects in modal, and navigates to Fix & Resubmit", async () => {
    setStoredToken("student-token")
    const seenListQueries: string[] = []
    const detail1 = makeCorrectionDetail("CORRECTION_REQUIRED")

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)

      if (url.pathname === "/api/student/applications") {
        seenListQueries.push(url.search)
        const statusParam = url.searchParams.get("status")
        const limit = Number(url.searchParams.get("limit") ?? "20")
        const offset = Number(url.searchParams.get("offset") ?? "0")

        const filtered = statusParam
          ? APPS_LIST.filter((a) => a.status === statusParam)
          : APPS_LIST
        return jsonResponse(filtered.slice(offset, offset + limit), 200, {
          "X-Total-Count": String(filtered.length),
        })
      }

      if (url.pathname === "/api/student/applications/1") {
        return jsonResponse(detail1, 200)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderStudentApps("/student/applications")

    expect(await screen.findByText("Showing 1–20 of 22")).toBeInTheDocument()
    expect(screen.getByText("Application Form 1")).toBeInTheDocument()

    // Pagination Next
    await user.click(screen.getByRole("button", { name: "Next" }))
    expect(await screen.findByText("Showing 21–22 of 22")).toBeInTheDocument()

    // Filter status -> CORRECTION_REQUIRED resets offset to 0
    await user.click(screen.getByLabelText("Status"))
    await user.click(
      await screen.findByRole("option", { name: "Correction Required" })
    )
    expect(await screen.findByText("Showing 1–1 of 1")).toBeInTheDocument()

    // Inspect modal shows details + Fix & Resubmit button
    await user.click(screen.getByRole("button", { name: "Inspect" }))
    const dialog = await screen.findByRole("dialog")
    const docMatches = await within(dialog).findAllByText("original_receipt.pdf")
    expect(docMatches.length).toBeGreaterThanOrEqual(1)

    await user.click(
      within(dialog).getByRole("link", { name: /fix & resubmit/i })
    )
    expect(
      await screen.findByText("Fix & Resubmit — Application #1")
    ).toBeInTheDocument()
  })

  it("displays latest correction comment, preserves numeric 0, supports keeping unchanged required files, and handles file replacement", async () => {
    setStoredToken("student-token")
    let appDetail = makeCorrectionDetail("CORRECTION_REQUIRED")
    const capturedSubmissions: FormData[] = []

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlString = input instanceof Request ? input.url : String(input)
      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET")
      const url = new URL(urlString)

      if (url.pathname === "/api/student/applications/1" && method === "GET") {
        return jsonResponse(appDetail, 200)
      }

      if (url.pathname === "/api/student/applications" && method === "GET") {
        return jsonResponse([{ ...APPS_LIST[0]!, status: appDetail.status }], 200, {
          "X-Total-Count": "1",
        })
      }

      if (
        url.pathname === "/api/student/applications/1/resubmit" &&
        method === "POST"
      ) {
        const fd = init?.body as FormData
        capturedSubmissions.push(fd)
        appDetail = {
          ...appDetail,
          status: "IN_PROGRESS",
          answers: JSON.parse(String(fd.get("answers_json"))),
        }
        return jsonResponse(appDetail, 200)
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderStudentApps("/student/applications/1/resubmit")

    // Must show LATEST CORRECTION_REQUESTED comment (not the older one)
    expect(
      await screen.findByText(
        /Latest correction note: please attach stamped bill/
      )
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/First correction comment/)
    ).not.toBeInTheDocument()

    // Numeric 0 pre-filled cleanly
    expect(screen.getByLabelText(/Amount/)).toHaveValue("0")
    expect(
      screen.getByText(/Current file: original_receipt\.pdf/)
    ).toBeInTheDocument()

    // Submit without re-uploading required file -> succeeds with empty file arrays
    await user.click(
      screen.getByRole("button", { name: "Submit Correction" })
    )

    await waitFor(() => {
      expect(capturedSubmissions).toHaveLength(1)
    })
    const firstFd = capturedSubmissions[0]!
    expect(JSON.parse(String(firstFd.get("answers_json")))).toEqual({
      amount: 0,
    })
    expect(firstFd.getAll("file_field_ids")).toEqual([])
    expect(firstFd.getAll("files")).toEqual([])
    expect(firstFd.get("comment")).toBeNull()

    // Auto-opened dialog in /student/applications after redirect
    expect(
      await screen.findByRole("dialog")
    ).toBeInTheDocument()
  })

  it("blocks resubmit UI when application status is not CORRECTION_REQUIRED", async () => {
    setStoredToken("student-token")
    const approvedDetail = makeCorrectionDetail("APPROVED")

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const url = new URL(req.url)
      if (url.pathname === "/api/student/applications/1") {
        return jsonResponse(approvedDetail, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    renderStudentApps("/student/applications/1/resubmit")

    expect(
      await screen.findByText("Resubmission Unavailable")
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Submit Correction" })
    ).not.toBeInTheDocument()
  })

  it("sends replacement file and resubmission comment in multipart FormData when provided", async () => {
    setStoredToken("student-token")
    let appDetail = makeCorrectionDetail("CORRECTION_REQUIRED")
    let capturedFd: FormData | null = null

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlString = input instanceof Request ? input.url : String(input)
      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET")
      const url = new URL(urlString)

      if (url.pathname === "/api/student/applications/1" && method === "GET") {
        return jsonResponse(appDetail, 200)
      }
      if (url.pathname === "/api/student/applications" && method === "GET") {
        return jsonResponse([APPS_LIST[0]!], 200, { "X-Total-Count": "1" })
      }
      if (
        url.pathname === "/api/student/applications/1/resubmit" &&
        method === "POST"
      ) {
        capturedFd = init?.body as FormData
        appDetail = { ...appDetail, status: "IN_PROGRESS" }
        return jsonResponse(appDetail, 200)
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderStudentApps("/student/applications/1/resubmit")

    await screen.findByLabelText(/Amount/)
    await user.clear(screen.getByLabelText(/Amount/))
    await user.type(screen.getByLabelText(/Amount/), "1500")

    const png = new File(["PNGDATA"], "stamped.png", { type: "image/png" })
    await user.upload(screen.getByLabelText(/Receipt PDF/), png)
    await user.type(
      screen.getByLabelText("Resubmission Comment (Optional)"),
      "Attached stamped bill"
    )

    await user.click(
      screen.getByRole("button", { name: "Submit Correction" })
    )

    await waitFor(() => {
      expect(capturedFd).not.toBeNull()
    })
    expect(JSON.parse(String(capturedFd!.get("answers_json")))).toEqual({
      amount: 1500,
    })
    expect(capturedFd!.getAll("file_field_ids")).toEqual(["receipt"])
    expect((capturedFd!.getAll("files") as File[])[0]!.name).toBe(
      "stamped.png"
    )
    expect(capturedFd!.get("comment")).toBe("Attached stamped bill")
  })
})
