import { QueryClientProvider } from "@tanstack/react-query"
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type {
  ApplicationDetailResponse,
  ApplicationSummaryResponse,
  FormSummaryResponse,
  OfficeWithUserResponse,
} from "@/api/types"
import { AdminApplicationsPage } from "@/pages/admin/AdminApplicationsPage"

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

const OFFICES: OfficeWithUserResponse[] = [
  {
    id: 1,
    name: "Dean Academic",
    office_type: "ADMIN_OFFICE",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    office_user: null,
  },
]

const FORMS: FormSummaryResponse[] = [
  {
    id: 10,
    title: "Scholarship Claim",
    description: "Merit scholarship",
    issued_by_office_id: 1,
    target_departments: null,
    target_years: null,
    is_published: true,
    is_closed: false,
    field_count: 2,
    created_at: "2026-01-05T00:00:00Z",
  },
]

const ALL_APPLICATIONS: ApplicationSummaryResponse[] = Array.from(
  { length: 22 },
  (_, i) => {
    const id = i + 1
    return {
      id,
      form_id: 10,
      form_title: "Scholarship Claim",
      student_id: 100 + id,
      student_roll_number: `CS24B${String(id).padStart(3, "0")}`,
      student_name: id === 22 ? "Zoya Khan" : `Student ${id}`,
      status: id % 2 === 0 ? "IN_PROGRESS" : "APPROVED",
      current_node_id: id % 2 === 0 ? 5 : null,
      current_office_id: id % 2 === 0 ? 1 : null,
      current_office_name: id % 2 === 0 ? "Dean Academic" : null,
      submitted_at: "2026-02-10T10:00:00Z",
      completed_at: id % 2 === 0 ? null : "2026-02-11T10:00:00Z",
    }
  }
)

const APP_DETAIL_1: ApplicationDetailResponse = {
  id: 1,
  form_id: 10,
  form_title: "Scholarship Claim",
  student_id: 101,
  student_roll_number: "CS24B001",
  student_name: "Student 1",
  status: "IN_PROGRESS",
  current_node_id: 5,
  current_office_id: 1,
  current_office_name: "Dean Academic",
  submitted_at: "2026-02-10T10:00:00Z",
  completed_at: null,
  fields_schema: [
    {
      id: "amount",
      label: "Claim Amount",
      type: "number",
      required: true,
      options: null,
    },
    {
      id: "urgent",
      label: "Urgent Request",
      type: "checkbox",
      required: false,
      options: null,
    },
    {
      id: "notes",
      label: "Optional Notes",
      type: "text",
      required: false,
      options: null,
    },
  ],
  answers: {
    amount: 1500,
    urgent: true,
  },
  documents: [
    {
      id: 501,
      field_id: "receipt_pdf",
      original_filename: "receipt.pdf",
      mime_type: "application/pdf",
      file_size: 2048,
      uploaded_at: "2026-02-10T10:00:00Z",
    },
    {
      id: 502,
      field_id: "id_card",
      original_filename: "id_card.png",
      mime_type: "image/png",
      file_size: 1024,
      uploaded_at: "2026-02-10T10:00:00Z",
    },
    {
      id: 503,
      field_id: "raw_log",
      original_filename: "notes.txt",
      mime_type: "text/plain",
      file_size: 128,
      uploaded_at: "2026-02-10T10:00:00Z",
    },
  ],
  history: [
    {
      id: 2,
      actor_user_id: 2,
      actor_name: "Dean Officer",
      stage_office_id: 1,
      stage_office_name: "Dean Academic",
      action: "CORRECTION_REQUESTED",
      comment: "Please clarify receipt amount",
      timestamp: "2026-02-11T09:00:00Z",
    },
    {
      id: 1,
      actor_user_id: 101,
      actor_name: "Student 1",
      stage_office_id: null,
      stage_office_name: null,
      action: "SUBMITTED",
      comment: null,
      timestamp: "2026-02-10T10:00:00Z",
    },
  ],
}

function renderApplicationsPage() {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <AdminApplicationsPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("AdminApplicationsPage", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("paginates, filters with debounced search offset reset, and supports abortable detail preview/download", async () => {
    setStoredToken("admin-token")
    const listQueries: string[] = []
    let pendingAbortSignal: AbortSignal | undefined
    let urlCounter = 0

    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => {
        urlCounter += 1
        return `blob:mock-${urlCounter}`
      })
    const revokeObjectUrlSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {})
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {})

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlString = input instanceof Request ? input.url : String(input)
      const reqMethod =
        input instanceof Request ? input.method : (init?.method ?? "GET")
      const url = new URL(urlString)

      if (url.pathname === "/api/admin/offices") {
        return jsonResponse(OFFICES, 200)
      }

      if (url.pathname === "/api/forms") {
        return jsonResponse(FORMS, 200)
      }

      if (url.pathname === "/api/admin/applications" && reqMethod === "GET") {
        listQueries.push(url.search)
        const search = url.searchParams.get("search")?.toLowerCase() ?? ""
        const limit = Number(url.searchParams.get("limit") ?? "20")
        const offset = Number(url.searchParams.get("offset") ?? "0")

        const filtered = search
          ? ALL_APPLICATIONS.filter(
              (a) =>
                a.student_name.toLowerCase().includes(search) ||
                (a.student_roll_number ?? "").toLowerCase().includes(search)
            )
          : ALL_APPLICATIONS

        return jsonResponse(filtered.slice(offset, offset + limit), 200, {
          "X-Total-Count": String(filtered.length),
        })
      }

      if (url.pathname === "/api/admin/applications/1") {
        return jsonResponse(APP_DETAIL_1, 200)
      }

      if (url.pathname === "/api/documents/501/download") {
        const isInline = url.searchParams.get("inline") === "true"
        if (isInline) {
          // Hold PDF preview request pending until aborted by switching/closing
          pendingAbortSignal = init?.signal ?? undefined
          return await new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted", "AbortError"))
            })
          })
        }
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": 'attachment; filename="receipt.pdf"',
          },
        })
      }

      if (url.pathname === "/api/documents/502/download") {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Content-Disposition": 'inline; filename="id_card.png"',
          },
        })
      }

      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    renderApplicationsPage()

    expect(await screen.findByText("Showing 1–20 of 22")).toBeInTheDocument()

    // Open detail modal for #1
    const viewButtons = screen.getAllByRole("button", { name: "View Details" })
    await user.click(viewButtons[0]!)

    const dialog = await screen.findByRole("dialog")
    expect(
      await within(dialog).findByText("Claim Amount")
    ).toBeInTheDocument()
    expect(within(dialog).getByText("1500")).toBeInTheDocument()
    expect(within(dialog).getByText("Urgent Request")).toBeInTheDocument()
    expect(within(dialog).getByText("Yes")).toBeInTheDocument()
    expect(within(dialog).getByText("Optional Notes")).toBeInTheDocument()
    expect(
      within(dialog).getByText("Please clarify receipt amount", { exact: false })
    ).toBeInTheDocument()

    // Preview disabled on text/plain doc (3rd doc)
    const previewButtons = within(dialog).getAllByRole("button", {
      name: "Preview",
    })
    expect(previewButtons[0]).toBeEnabled()
    expect(previewButtons[1]).toBeEnabled()
    expect(previewButtons[2]).toBeDisabled()

    // Download triggers browser download + creates object URL
    const downloadButtons = within(dialog).getAllByRole("button", {
      name: "Download",
    })
    await user.click(downloadButtons[0]!)
    await waitFor(() => {
      expect(anchorClickSpy).toHaveBeenCalledTimes(1)
    })
    expect(createObjectUrlSpy).toHaveBeenCalled()

    // Start inline preview of PDF (pending), then immediately switch to PNG -> aborts PDF fetch!
    await user.click(previewButtons[0]!)
    await waitFor(() => {
      expect(pendingAbortSignal).toBeDefined()
      expect(pendingAbortSignal?.aborted).toBe(false)
    })

    await user.click(previewButtons[1]!)
    expect(pendingAbortSignal?.aborted).toBe(true)

    const previewImg = await within(dialog).findByAltText("id_card.png")
    expect(previewImg).toHaveAttribute("src", expect.stringMatching(/^blob:/))

    // Close dialog -> revokes active preview blob URL
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() => {
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith(
        previewImg.getAttribute("src")
      )
    })

    // Pagination + debounced search reset offset=0 cleanly
    await user.click(screen.getByRole("button", { name: "Next" }))
    expect(await screen.findByText("Showing 21–22 of 22")).toBeInTheDocument()

    const beforeSearch = listQueries.length
    fireEvent.change(screen.getByLabelText("Search Applications"), {
      target: { value: "zoya" },
    })
    expect(listQueries).toHaveLength(beforeSearch)

    await waitFor(
      () => {
        expect(listQueries.length).toBe(beforeSearch + 1)
      },
      { timeout: 1500 }
    )
    const searchParams = new URLSearchParams(listQueries[listQueries.length - 1])
    expect(searchParams.get("search")).toBe("zoya")
    expect(searchParams.get("offset")).toBe("0")
    expect(await screen.findByText("Showing 1–1 of 1")).toBeInTheDocument()
  })

  it("renders iframe for application/pdf inline preview and cleans up on unmount", async () => {
    setStoredToken("admin-token")
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:pdf-url")
    const revokeSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {})

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const urlString = input instanceof Request ? input.url : String(input)
      const url = new URL(urlString)
      if (url.pathname === "/api/admin/offices") return jsonResponse(OFFICES, 200)
      if (url.pathname === "/api/forms") return jsonResponse(FORMS, 200)
      if (url.pathname === "/api/admin/applications") {
        return jsonResponse(ALL_APPLICATIONS.slice(0, 1), 200, {
          "X-Total-Count": "1",
        })
      }
      if (url.pathname === "/api/admin/applications/1") {
        return jsonResponse(APP_DETAIL_1, 200)
      }
      if (url.pathname === "/api/documents/501/download") {
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        })
      }
      return jsonResponse({ detail: "Unhandled" }, 404)
    })

    const user = userEvent.setup()
    const view = renderApplicationsPage()

    await user.click(await screen.findByRole("button", { name: "View Details" }))
    const dialog = await screen.findByRole("dialog")
    const previewButtons = await within(dialog).findAllByRole("button", {
      name: "Preview",
    })
    await user.click(previewButtons[0]!)

    const frame = await within(dialog).findByTitle("receipt.pdf")
    expect(frame.tagName).toBe("IFRAME")
    expect(frame).toHaveAttribute("src", "blob:pdf-url")

    view.unmount()
    expect(revokeSpy).toHaveBeenCalledWith("blob:pdf-url")
  })
})
