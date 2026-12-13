import { useQuery } from "@tanstack/react-query"
import { AlertCircle, ArrowLeft, GitBranch, Loader2 } from "lucide-react"
import { Link, useParams } from "react-router"

import { getFormDetail } from "@/api/forms"
import { FormLifecycleBadge } from "@/components/shared/StatusBadge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { getErrorMessage } from "@/lib/format"

function parsePositiveFormId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function OfficeWorkflowPlaceholderPage() {
  const { formId } = useParams<{ formId: string }>()
  const parsedFormId = parsePositiveFormId(formId)

  const formQuery = useQuery({
    queryKey: ["forms", parsedFormId],
    queryFn: ({ signal }) => {
      if (parsedFormId === null) {
        throw new Error("Invalid form ID")
      }
      return getFormDetail(parsedFormId, signal)
    },
    enabled: parsedFormId !== null,
  })

  if (parsedFormId === null) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle>Invalid Form ID</CardTitle>
          <CardDescription>
            The requested form identifier is not valid.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/office/forms">
              <ArrowLeft className="size-4" />
              Back to Forms
            </Link>
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="outline" size="sm">
          <Link to={`/office/forms/${parsedFormId}`}>
            <ArrowLeft className="size-4" />
            Back to Form
          </Link>
        </Button>
        <Button asChild variant="ghost" size="sm">
          <Link to="/office/forms">All Forms</Link>
        </Button>
      </div>

      {formQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading workflow summary...
        </div>
      ) : formQuery.isError ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                {getErrorMessage(
                  formQuery.error,
                  "Failed to load workflow details."
                )}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void formQuery.refetch()}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : formQuery.data ? (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <GitBranch className="size-4 text-primary" />
                  Workflow Editor — {formQuery.data.title}
                </CardTitle>
                <CardDescription>
                  The interactive visual DAG workflow designer will mount at this
                  route in the next milestone.
                </CardDescription>
              </div>
              <FormLifecycleBadge
                isPublished={formQuery.data.is_published}
                isClosed={formQuery.data.is_closed}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-lg border p-4">
                <p className="text-xs font-medium text-muted-foreground">
                  Saved Workflow Nodes
                </p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {formQuery.data.nodes.length}
                </p>
              </div>
              <div className="rounded-lg border p-4">
                <p className="text-xs font-medium text-muted-foreground">
                  Saved Workflow Edges
                </p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {formQuery.data.edges.length}
                </p>
              </div>
            </div>

            <Button asChild variant="outline">
              <Link to={`/office/forms/${formQuery.data.id}`}>
                <ArrowLeft className="size-4" />
                Back to Form
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
