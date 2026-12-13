import { useState, type FormEvent } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  RotateCcw,
  XCircle,
} from "lucide-react"
import { toast } from "sonner"

import { ApiError } from "@/api/client"
import { actOnOfficeApplication } from "@/api/office"
import type {
  ApplicationDetailResponse,
  OfficeActionRequest,
  OfficeActionType,
} from "@/api/types"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage } from "@/lib/format"

export const MAX_OFFICE_ACTION_COMMENT_LENGTH = 2000

export function validateOfficeAction(
  action: OfficeActionType,
  rawComment: string
): { comment: string | null; error: string | null } {
  const trimmed = rawComment.trim()
  const comment = trimmed ? trimmed : null

  if (comment !== null && comment.length > MAX_OFFICE_ACTION_COMMENT_LENGTH) {
    return {
      comment: null,
      error: `Comment must be at most ${MAX_OFFICE_ACTION_COMMENT_LENGTH} characters.`,
    }
  }

  if (
    (action === "REJECT" || action === "REQUEST_CORRECTION") &&
    comment === null
  ) {
    return {
      comment: null,
      error: "Comment is required for Reject and Request Correction actions.",
    }
  }

  return { comment, error: null }
}

export interface OfficeActionPanelProps {
  detail: ApplicationDetailResponse
  currentOfficeId: number | null
  onActionCompleted?: (
    updated: ApplicationDetailResponse,
    action: OfficeActionType
  ) => void
}

function getReadOnlyReason(detail: ApplicationDetailResponse): string {
  if (detail.status === "CORRECTION_REQUIRED") {
    return "Awaiting student correction before further office review."
  }
  if (detail.status === "APPROVED" || detail.status === "REJECTED") {
    return `Application finalized (${detail.status === "APPROVED" ? "Approved" : "Rejected"}).`
  }
  if (detail.current_office_name) {
    return `Currently assigned to ${detail.current_office_name}.`
  }
  return "This application is not currently assigned to your office."
}

function getSubmitLabel(selectedAction: OfficeActionType | null): string {
  switch (selectedAction) {
    case "APPROVE":
      return "Confirm Approval"
    case "REQUEST_CORRECTION":
      return "Send Correction Request"
    case "REJECT":
      return "Confirm Rejection"
    default:
      return "Select an Action"
  }
}

export function OfficeActionPanel({
  detail,
  currentOfficeId,
  onActionCompleted,
}: OfficeActionPanelProps) {
  const queryClient = useQueryClient()
  const [selectedAction, setSelectedAction] =
    useState<OfficeActionType | null>(null)
  const [commentText, setCommentText] = useState("")
  const [validationError, setValidationError] = useState<string | null>(null)

  const canAct =
    detail.status === "IN_PROGRESS" &&
    currentOfficeId !== null &&
    detail.current_office_id === currentOfficeId

  const actionMutation = useMutation({
    mutationFn: (payload: OfficeActionRequest) =>
      actOnOfficeApplication(detail.id, payload),
    onSuccess: (updated, variables) => {
      queryClient.setQueryData(
        ["office", "applications", "detail", updated.id],
        updated
      )
      void queryClient.invalidateQueries({
        queryKey: ["office", "inbox", "list"],
      })
      void queryClient.invalidateQueries({
        queryKey: ["office", "applications", "list"],
      })

      if (variables.action === "APPROVE") {
        if (updated.status === "APPROVED") {
          toast.success(`Application #${updated.id} has been fully approved.`)
        } else {
          toast.success(
            `Application #${updated.id} approved and routed to ${updated.current_office_name ?? "the next office"}.`
          )
        }
      } else if (variables.action === "REQUEST_CORRECTION") {
        toast.success(`Correction requested for Application #${updated.id}.`)
      } else {
        toast.success(`Application #${updated.id} has been rejected.`)
      }

      onActionCompleted?.(updated, variables.action)
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError && (err.status === 409 || err.status === 403)) {
        toast.error(
          getErrorMessage(
            err,
            "Application status changed. Refreshing latest state."
          )
        )
        void queryClient.invalidateQueries({
          queryKey: ["office", "inbox", "list"],
        })
        void queryClient.invalidateQueries({
          queryKey: ["office", "applications", "list"],
        })
        void queryClient.invalidateQueries({
          queryKey: ["office", "applications", "detail", detail.id],
        })
      }
    },
  })

  if (!canAct) {
    return (
      <section className="rounded-lg border bg-muted/30 p-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Lock className="size-4 text-muted-foreground" />
          <span>Review Actions Unavailable</span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {getReadOnlyReason(detail)}
        </p>
      </section>
    )
  }

  function handleSelectAction(action: OfficeActionType) {
    setSelectedAction(action)
    setValidationError(null)
    actionMutation.reset()
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (selectedAction === null) return

    const validated = validateOfficeAction(selectedAction, commentText)
    if (validated.error) {
      setValidationError(validated.error)
      return
    }

    setValidationError(null)
    actionMutation.mutate({
      action: selectedAction,
      comment: validated.comment,
    })
  }

  const commentRequired =
    selectedAction === "REJECT" || selectedAction === "REQUEST_CORRECTION"
  const activeError =
    validationError ??
    (actionMutation.isError
      ? getErrorMessage(
          actionMutation.error,
          "Failed to submit review decision."
        )
      : null)

  return (
    <section className="space-y-4 rounded-lg border bg-muted/20 p-4">
      <div>
        <h3 className="text-sm font-semibold">Review Decision</h3>
        <p className="text-xs text-muted-foreground">
          Choose an outcome for this stage. Comments are recorded in the
          permanent audit trail.
        </p>
      </div>

      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div className="grid gap-2 sm:grid-cols-3">
          <Button
            type="button"
            variant={selectedAction === "APPROVE" ? "default" : "outline"}
            aria-pressed={selectedAction === "APPROVE"}
            disabled={actionMutation.isPending}
            onClick={() => handleSelectAction("APPROVE")}
          >
            <CheckCircle2 className="size-4" />
            Approve
          </Button>
          <Button
            type="button"
            variant={
              selectedAction === "REQUEST_CORRECTION" ? "default" : "outline"
            }
            aria-pressed={selectedAction === "REQUEST_CORRECTION"}
            disabled={actionMutation.isPending}
            onClick={() => handleSelectAction("REQUEST_CORRECTION")}
          >
            <RotateCcw className="size-4" />
            Request Correction
          </Button>
          <Button
            type="button"
            variant={selectedAction === "REJECT" ? "destructive" : "outline"}
            aria-pressed={selectedAction === "REJECT"}
            disabled={actionMutation.isPending}
            onClick={() => handleSelectAction("REJECT")}
          >
            <XCircle className="size-4" />
            Reject
          </Button>
        </div>

        {selectedAction === "REJECT" ? (
          <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertTriangle className="size-4 shrink-0" />
            <span>
              Rejecting permanently closes this application and cannot be undone.
            </span>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="office-review-comment">
            Review Comment{" "}
            <span className="text-xs font-normal text-muted-foreground">
              {commentRequired ? "(Required)" : "(Optional for Approve)"}
            </span>
          </Label>
          <Textarea
            id="office-review-comment"
            placeholder={
              commentRequired
                ? "Provide clear instructions or rejection reasons..."
                : "Optional remarks for downstream reviewers or the student..."
            }
            maxLength={MAX_OFFICE_ACTION_COMMENT_LENGTH}
            disabled={actionMutation.isPending}
            value={commentText}
            aria-invalid={Boolean(activeError)}
            onChange={(e) => {
              setCommentText(e.target.value)
              if (validationError) setValidationError(null)
            }}
          />
        </div>

        {activeError ? (
          <div
            className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
            role="alert"
          >
            <AlertCircle className="size-4 shrink-0" />
            <span>{activeError}</span>
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button
            type="submit"
            variant={selectedAction === "REJECT" ? "destructive" : "default"}
            disabled={selectedAction === null || actionMutation.isPending}
          >
            {actionMutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : null}
            {getSubmitLabel(selectedAction)}
          </Button>
        </div>
      </form>
    </section>
  )
}
