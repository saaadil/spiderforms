import { afterEach, describe, expect, it, vi } from "vitest"

import {
  API_BASE_URL,
  TOKEN_STORAGE_KEY,
  apiClient,
  apiDownloadBlob,
  apiPostMultipart,
  clearStoredToken,
  extractErrorDetail,
  extractTotalCount,
  parseContentDispositionFilename,
  registerUnauthorizedHandler,
  setStoredToken,
} from "./client"

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  })
}

describe("api client utilities", () => {
  afterEach(() => {
    registerUnauthorizedHandler(null)
    clearStoredToken()
    vi.restoreAllMocks()
  })

  it("extractErrorDetail handles string detail, Pydantic 422 arrays, and fallbacks", () => {
    expect(extractErrorDetail({ detail: "Invalid credentials" }, 401)).toBe(
      "Invalid credentials"
    )
    expect(extractErrorDetail("Bad Gateway", 502)).toBe("Bad Gateway")

    expect(
      extractErrorDetail(
        {
          detail: [
            {
              loc: ["body", "new_password"],
              msg: "String should have at least 8 characters",
              type: "string_too_short",
            },
            {
              loc: ["query", "limit"],
              msg: "Input should be greater than or equal to 1",
              type: "greater_than_equal",
            },
          ],
        },
        422
      )
    ).toBe(
      "new_password: String should have at least 8 characters; limit: Input should be greater than or equal to 1"
    )

    expect(extractErrorDetail(new Error("Network error"))).toBe("Network error")
    expect(extractErrorDetail(undefined, 503)).toBe("Request failed with status 503")
    expect(extractErrorDetail(null)).toBe("An unexpected error occurred")
  })

  it("parseContentDispositionFilename handles RFC 5987 and quoted filenames", () => {
    const encoded = encodeURIComponent("रसीद.pdf")
    expect(
      parseContentDispositionFilename(
        `attachment; filename="____.pdf"; filename*=UTF-8''${encoded}`
      )
    ).toBe("रसीद.pdf")

    expect(
      parseContentDispositionFilename('inline; filename="receipt-01.pdf"')
    ).toBe("receipt-01.pdf")

    expect(parseContentDispositionFilename("attachment; filename=plain.png")).toBe(
      "plain.png"
    )

    expect(parseContentDispositionFilename(null)).toBeNull()
    expect(parseContentDispositionFilename("attachment")).toBeNull()
  })

  it("extractTotalCount parses valid and missing X-Total-Count headers", () => {
    expect(
      extractTotalCount(
        new Response("[]", { headers: { "X-Total-Count": "42" } })
      )
    ).toBe(42)
    expect(
      extractTotalCount(new Response("[]", { headers: { "X-Total-Count": "0" } }))
    ).toBe(0)
    expect(extractTotalCount(new Response("[]"))).toBe(0)
    expect(
      extractTotalCount(
        new Response("[]", { headers: { "X-Total-Count": "invalid" } })
      )
    ).toBe(0)
  })

  it("middleware injects Bearer on protected calls, skips public paths, and fires onUnauthorized only on non-login 401", async () => {
    setStoredToken("jwt-secret-token")
    const onUnauthorized = vi.fn()
    registerUnauthorizedHandler(onUnauthorized)

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const req = input as Request
        if (req.url.endsWith("/api/auth/me")) {
          return jsonResponse({ detail: "Token has been revoked" }, 401)
        }
        if (req.url.endsWith("/api/auth/login")) {
          return jsonResponse({ detail: "Invalid credentials" }, 401)
        }
        return jsonResponse([])
      })

    // 1. Public login skips Authorization and never calls onUnauthorized even on 401
    await apiClient.POST("/api/auth/login", {
      body: { identifier: "admin@spiderforms.local", password: "wrong" },
    })
    const loginReq = fetchSpy.mock.calls[0]?.[0] as Request
    expect(loginReq.url).toBe(`${API_BASE_URL}/api/auth/login`)
    expect(loginReq.headers.has("Authorization")).toBe(false)
    expect(onUnauthorized).not.toHaveBeenCalled()

    // 2. Public departments skips Authorization
    await apiClient.GET("/api/public/departments")
    const deptsReq = fetchSpy.mock.calls[1]?.[0] as Request
    expect(deptsReq.headers.has("Authorization")).toBe(false)

    // 3. Protected /api/auth/me injects Authorization and fires onUnauthorized on 401
    await apiClient.GET("/api/auth/me")
    const meReq = fetchSpy.mock.calls[2]?.[0] as Request
    expect(meReq.headers.get("Authorization")).toBe("Bearer jwt-secret-token")
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it("apiDownloadBlob sends Bearer, parses filename, and raises ApiError on error responses", async () => {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, "dl-token")
    const onUnauthorized = vi.fn()
    registerUnauthorizedHandler(onUnauthorized)

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("pdf-bytes", {
          status: 200,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": 'inline; filename="fee.pdf"',
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ detail: "Not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ detail: "Expired" }, 401))

    const ok = await apiDownloadBlob("/api/documents/5/download?inline=true")
    expect(ok.filename).toBe("fee.pdf")
    expect(ok.blob.size).toBe(9)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      `${API_BASE_URL}/api/documents/5/download?inline=true`
    )
    const initHeaders = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers)
    expect(initHeaders.get("Authorization")).toBe("Bearer dl-token")

    await expect(apiDownloadBlob("/api/documents/999/download")).rejects.toMatchObject({
      status: 404,
      detail: "Not found",
    })
    expect(onUnauthorized).not.toHaveBeenCalled()

    await expect(apiDownloadBlob("/api/documents/5/download")).rejects.toMatchObject({
      status: 401,
      detail: "Expired",
    })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    const controller = new AbortController()
    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": 'inline; filename="aborted.pdf"',
        },
      })
    )
    await apiDownloadBlob("/api/documents/7/download?inline=true", controller.signal)
    expect(fetchSpy.mock.calls[3]?.[1]?.signal).toBe(controller.signal)
  })

  it("apiPostMultipart sends Bearer, omits Content-Type, triggers onUnauthorized on 401, and throws ApiError", async () => {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, "multipart-token")
    const onUnauthorized = vi.fn()
    registerUnauthorizedHandler(onUnauthorized)

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ id: 42, status: "IN_PROGRESS" }, 201))
      .mockResolvedValueOnce(jsonResponse({ detail: "Invalid attachment" }, 400))
      .mockResolvedValueOnce(jsonResponse({ detail: "Token revoked" }, 401))

    const fd = new FormData()
    fd.append("answers_json", '{"amount":100}')

    const created = await apiPostMultipart<{ id: number; status: string }>(
      "/api/student/forms/3/submit",
      fd
    )
    expect(created).toEqual({ id: 42, status: "IN_PROGRESS" })
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      `${API_BASE_URL}/api/student/forms/3/submit`
    )
    const sentInit = fetchSpy.mock.calls[0]?.[1]
    expect(sentInit?.method).toBe("POST")
    expect(sentInit?.body).toBe(fd)
    const sentHeaders = new Headers(sentInit?.headers)
    expect(sentHeaders.get("Authorization")).toBe("Bearer multipart-token")
    expect(sentHeaders.has("Content-Type")).toBe(false)

    await expect(
      apiPostMultipart("/api/student/forms/3/submit", fd)
    ).rejects.toMatchObject({
      status: 400,
      detail: "Invalid attachment",
    })
    expect(onUnauthorized).not.toHaveBeenCalled()

    await expect(
      apiPostMultipart("/api/student/forms/3/submit", fd)
    ).rejects.toMatchObject({
      status: 401,
      detail: "Token revoked",
    })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })
})
