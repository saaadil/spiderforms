import { QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { afterEach, describe, expect, it, vi } from "vitest"

import { TOKEN_STORAGE_KEY, apiClient, getStoredToken, setStoredToken } from "@/api/client"
import { createAppQueryClient } from "@/api/queryClient"
import type { UserResponse } from "@/api/types"

import { AuthProvider } from "./AuthProvider"
import { useAuth } from "./useAuth"

const SAMPLE_STUDENT: UserResponse = {
  id: 10,
  roll_number: "CS24B010",
  email: "student10@spiderforms.local",
  full_name: "Alice Student",
  role: "STUDENT",
  office_id: null,
  department_id: 1,
  academic_year: 2,
  is_active: true,
}

const SECOND_USER: UserResponse = {
  id: 22,
  roll_number: null,
  email: "office22@spiderforms.local",
  full_name: "Dean Office",
  role: "OFFICE",
  office_id: 3,
  department_id: null,
  academic_year: null,
  is_active: true,
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function AuthHarness() {
  const { user, isBootstrapping, logout, logoutAll } = useAuth()
  return (
    <div>
      <div data-testid="boot">{isBootstrapping ? "bootstrapping" : "ready"}</div>
      <div data-testid="user-email">{user ? user.email : "none"}</div>
      <button type="button" onClick={() => void logout()}>
        Logout
      </button>
      <button
        type="button"
        onClick={() => {
          void logoutAll().catch(() => {
            // Surface failure via test assertion below
          })
        }}
      >
        LogoutAll
      </button>
      <button
        type="button"
        onClick={() => {
          void Promise.all([
            apiClient.GET("/api/forms"),
            apiClient.GET("/api/student/applications"),
            apiClient.GET("/api/office/inbox"),
            apiClient.GET("/api/admin/stats"),
          ])
        }}
      >
        ParallelRequests
      </button>
    </div>
  )
}

describe("AuthProvider lifecycle and concurrency guards", () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it("clears stored token silently without a toast when bootstrap /api/auth/me returns 401", async () => {
    setStoredToken("expired-boot-token")
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "")
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ detail: "Invalid or expired token" }, 401)
    )

    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId("boot")).toHaveTextContent("ready")
    })
    expect(screen.getByTestId("user-email")).toHaveTextContent("none")
    expect(getStoredToken()).toBeNull()
    expect(toastErrorSpy).not.toHaveBeenCalled()
  })

  it("deduplicates toast.error when 4 parallel mid-session requests return 401", async () => {
    setStoredToken("valid-mid-session-token")
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "")

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      if (req.url.endsWith("/api/auth/me")) {
        return jsonResponse(SAMPLE_STUDENT, 200)
      }
      return jsonResponse({ detail: "Token has been revoked" }, 401)
    })

    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent(
        SAMPLE_STUDENT.email
      )
    })

    await user.click(screen.getByRole("button", { name: "ParallelRequests" }))

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent("none")
    })
    expect(getStoredToken()).toBeNull()
    expect(toastErrorSpy).toHaveBeenCalledTimes(1)
    expect(toastErrorSpy).toHaveBeenCalledWith(
      "Your session expired. Please sign in again."
    )
  })

  it("ignores stale in-flight getMe() resolving after logout()", async () => {
    setStoredToken("slow-bootstrap-token")
    let resolveMe: ((res: Response) => void) | null = null

    vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveMe = resolve
        })
    )

    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>
      </QueryClientProvider>
    )

    expect(screen.getByTestId("boot")).toHaveTextContent("bootstrapping")
    await user.click(screen.getByRole("button", { name: "Logout" }))

    expect(screen.getByTestId("boot")).toHaveTextContent("ready")
    expect(screen.getByTestId("user-email")).toHaveTextContent("none")

    // Resolve delayed getMe response after logout() already ran
    await act(async () => {
      resolveMe?.(jsonResponse(SAMPLE_STUDENT, 200))
      await Promise.resolve()
    })

    expect(screen.getByTestId("user-email")).toHaveTextContent("none")
    expect(getStoredToken()).toBeNull()
  })

  it("syncs cross-tab storage removal and token switching with cache invalidation", async () => {
    setStoredToken("token-user-1")
    const queryClient = createAppQueryClient()
    queryClient.setQueryData(["private-data"], { secret: true })

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      const auth = req.headers.get("Authorization")
      if (auth === "Bearer token-user-2") {
        return jsonResponse(SECOND_USER, 200)
      }
      return jsonResponse(SAMPLE_STUDENT, 200)
    })

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent(
        SAMPLE_STUDENT.email
      )
    })

    // Cross-tab account switch -> clears QueryClient cache & fetches new user
    await act(async () => {
      setStoredToken("token-user-2")
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: TOKEN_STORAGE_KEY,
          oldValue: "token-user-1",
          newValue: "token-user-2",
        })
      )
    })

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent(
        SECOND_USER.email
      )
    })
    expect(queryClient.getQueryData(["private-data"])).toBeUndefined()

    // Cross-tab token removal -> logs current tab out
    await act(async () => {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY)
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: TOKEN_STORAGE_KEY,
          oldValue: "token-user-2",
          newValue: null,
        })
      )
    })

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent("none")
    })
  })

  it("logoutAll revokes cleanly without false session-expired toast and keeps local session on 500", async () => {
    setStoredToken("active-token")
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "")
    let failLogoutAll = true

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input as Request
      if (req.url.endsWith("/api/auth/me")) {
        return jsonResponse(SAMPLE_STUDENT, 200)
      }
      if (req.url.endsWith("/api/auth/logout-all")) {
        return failLogoutAll
          ? jsonResponse({ detail: "Internal server error" }, 500)
          : new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })

    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent(
        SAMPLE_STUDENT.email
      )
    })

    // 500 failure keeps local session intact
    await user.click(screen.getByRole("button", { name: "LogoutAll" }))
    await waitFor(() => {
      expect(getStoredToken()).toBe("active-token")
    })
    expect(screen.getByTestId("user-email")).toHaveTextContent(
      SAMPLE_STUDENT.email
    )

    // Retry succeeding with 204 clears session cleanly without firing toast.error
    failLogoutAll = false
    await user.click(screen.getByRole("button", { name: "LogoutAll" }))

    await waitFor(() => {
      expect(screen.getByTestId("user-email")).toHaveTextContent("none")
    })
    expect(getStoredToken()).toBeNull()
    expect(toastErrorSpy).not.toHaveBeenCalled()
  })
})
