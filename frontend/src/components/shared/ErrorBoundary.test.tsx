import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ErrorBoundary } from "@/components/shared/ErrorBoundary"

function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("Simulated render crash")
  }
  return <div>Healthy child content</div>
}

describe("ErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("renders children normally when no render error occurs", () => {
    render(
      <ErrorBoundary>
        <ThrowingChild shouldThrow={false} />
      </ErrorBoundary>
    )

    expect(screen.getByText("Healthy child content")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("catches render errors, shows accessible fallback UI, and recovers via Try Again", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {})

    const { rerender } = render(
      <ErrorBoundary>
        <ThrowingChild shouldThrow={true} />
      </ErrorBoundary>
    )

    const alert = screen.getByRole("alert")
    expect(alert).toBeInTheDocument()
    expect(
      screen.getByRole("heading", { name: "Something went wrong" })
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Try Again" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Go to Home" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Reload Page" })).toBeEnabled()
    expect(consoleErrorSpy).toHaveBeenCalled()

    rerender(
      <ErrorBoundary>
        <ThrowingChild shouldThrow={false} />
      </ErrorBoundary>
    )

    expect(screen.getByRole("alert")).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Try Again" }))

    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.getByText("Healthy child content")).toBeInTheDocument()
  })
})
