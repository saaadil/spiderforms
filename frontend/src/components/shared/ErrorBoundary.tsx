import { Component, type ErrorInfo, type ReactNode } from "react"
import { AlertTriangle, Home, RefreshCw, RotateCcw } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

export interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled UI error caught by ErrorBoundary:", error, info)
  }

  private handleReset = () => {
    this.setState({ hasError: false })
  }

  private handleGoHome = () => {
    window.location.assign("/")
  }

  private handleReload = () => {
    window.location.reload()
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-background p-4">
          <Card className="w-full max-w-md" role="alert">
            <CardHeader>
              <div className="flex items-center gap-2 text-destructive">
                <AlertTriangle className="size-5 shrink-0" />
                <CardTitle>
                  <h1>Something went wrong</h1>
                </CardTitle>
              </div>
              <CardDescription>
                An unexpected error occurred while rendering this view. Your
                session data is safe — try recovering below or reloading the
                page.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              If this continues, return to the home page or refresh your browser
              window.
            </CardContent>
            <CardFooter className="flex flex-wrap gap-2">
              <Button type="button" onClick={this.handleReset}>
                <RotateCcw className="size-4" />
                Try Again
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={this.handleGoHome}
              >
                <Home className="size-4" />
                Go to Home
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={this.handleReload}
              >
                <RefreshCw className="size-4" />
                Reload Page
              </Button>
            </CardFooter>
          </Card>
        </div>
      )
    }

    return this.props.children
  }
}
