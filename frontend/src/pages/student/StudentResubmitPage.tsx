import { useMemo, useState, type FormEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Loader2,
  Send,
} from "lucide-react"
import { Link, useNavigate, useParams } from "react-router"
import { toast } from "sonner"

import {
  getStudentApplicationDetail,
  resubmitStudentApplication,
} from "@/api/student"
import type {
  ApplicationDetailResponse,
  ApplicationHistoryResponse,
} from "@/api/types"
import { ApplicationStatusBadge } from "@/components/shared/StatusBadge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime, getErrorMessage } from "@/lib/format"
import { DynamicFormFields } from "@/pages/student/DynamicFormFields"
import {
  MAX_RESUBMIT_COMMENT_LENGTH,
  buildSubmissionPayload,
  createInitialAnswerState,
  indexDocumentsByField,
  validateStudentFormSubmission,
  type AnswerState,
  type AnswerValue,
  type FieldValidationErrors,
  type SelectedFilesMap,
} from "@/pages/student/studentFormSchema"

function parsePositiveId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function findLatestCorrectionEntry(
  history: readonly ApplicationHistoryResponse[]
): ApplicationHistoryResponse | null {
  const sorted = [...history].sort((a, b) => {
    const timeDiff =
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    if (Number.isFinite(timeDiff) && timeDiff !== 0) {
      return timeDiff
    }
    return a.id - b.id
  })
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const entry = sorted[i]
    if (entry?.action === "CORRECTION_REQUESTED") {
      return entry
    }
  }
  return null
}

function StudentResubmitInner({
  detail,
}: {
  detail: ApplicationDetailResponse
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const existingDocumentsByField = useMemo(
    () => indexDocumentsByField(detail.documents),
    [detail.documents]
  )

  const latestCorrection = useMemo(
    () => findLatestCorrectionEntry(detail.history),
    [detail.history]
  )

  const [answerState, setAnswerState] = useState<AnswerState>(() =>
    createInitialAnswerState(detail.fields_schema, detail.answers)
  )
  const [selectedFiles, setSelectedFiles] = useState<SelectedFilesMap>({})
  const [fieldErrors, setFieldErrors] = useState<FieldValidationErrors>({})
  const [comment, setComment] = useState("")
  const [commentError, setCommentError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const resubmitMutation = useMutation({
    mutationFn: (payload: {
      answers: Record<string, unknown>
      files: Array<{ fieldId: string; file: File }>
      comment?: string
    }) => resubmitStudentApplication(detail.id, payload),
    onSuccess: async (updated) => {
      queryClient.setQueryData(
        ["student", "applications", "detail", updated.id],
        updated
      )
      await queryClient.invalidateQueries({
        queryKey: ["student", "applications", "list"],
      })
      toast.success(
        `Application #${updated.id} resubmitted to ${updated.current_office_name ?? "the reviewing office"}.`
      )
      navigate(`/student/applications?open=${updated.id}`, { replace: true })
    },
    onError: (err: unknown) => {
      setSubmitError(getErrorMessage(err, "Failed to resubmit application."))
    },
  })

  function handleAnswerChange(fieldId: string, value: AnswerValue) {
    setAnswerState((prev) => ({ ...prev, [fieldId]: value }))
    if (fieldErrors[fieldId]) {
      setFieldErrors((prev) => {
        const next = { ...prev }
        delete next[fieldId]
        return next
      })
    }
  }

  function handleFileSelect(fieldId: string, file: File | undefined) {
    setSelectedFiles((prev) => ({ ...prev, [fieldId]: file }))
    if (fieldErrors[fieldId]) {
      setFieldErrors((prev) => {
        const next = { ...prev }
        delete next[fieldId]
        return next
      })
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSubmitError(null)
    setCommentError(null)

    const validationErrors = validateStudentFormSubmission({
      fieldsSchema: detail.fields_schema,
      answerState,
      selectedFiles,
      existingDocumentsByField,
    })

    const trimmedComment = comment.trim()
    let hasCommentErr = false
    if (trimmedComment.length > MAX_RESUBMIT_COMMENT_LENGTH) {
      setCommentError(
        `Comment must be at most ${MAX_RESUBMIT_COMMENT_LENGTH} characters.`
      )
      hasCommentErr = true
    }

    if (Object.keys(validationErrors).length > 0 || hasCommentErr) {
      setFieldErrors(validationErrors)
      setSubmitError("Please fix the highlighted validation errors.")
      return
    }

    setFieldErrors({})
    const payload = buildSubmissionPayload({
      fieldsSchema: detail.fields_schema,
      answerState,
      selectedFiles,
    })

    resubmitMutation.mutate({
      ...payload,
      comment: trimmedComment || undefined,
    })
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-2">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/student/applications">
            <ArrowLeft className="size-4" />
            Back to My Applications
          </Link>
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            Fix &amp; Resubmit — Application #{detail.id}
          </h1>
          <ApplicationStatusBadge status={detail.status} />
        </div>
        <p className="text-sm text-muted-foreground">{detail.form_title}</p>
      </div>

      {latestCorrection ? (
        <div
          className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
          role="region"
          aria-label="Correction Requested"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-4 shrink-0" />
            <span>Correction Requested</span>
          </div>
          <p className="text-xs text-amber-800/80 dark:text-amber-200/80">
            Requested by {latestCorrection.actor_name}
            {latestCorrection.stage_office_name
              ? ` (${latestCorrection.stage_office_name})`
              : ""}{" "}
            on {formatDateTime(latestCorrection.timestamp)}
          </p>
          {latestCorrection.comment ? (
            <p className="font-medium text-foreground">
              &ldquo;{latestCorrection.comment}&rdquo;
            </p>
          ) : null}
        </div>
      ) : null}

      {submitError ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{submitError}</span>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Update Answers &amp; Files</CardTitle>
          <CardDescription>
            Update the requested fields below. Existing uploaded documents
            remain intact unless you choose a replacement file.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-6" onSubmit={handleSubmit} noValidate>
            <DynamicFormFields
              fieldsSchema={detail.fields_schema}
              answerState={answerState}
              selectedFiles={selectedFiles}
              existingDocumentsByField={existingDocumentsByField}
              errors={fieldErrors}
              disabled={resubmitMutation.isPending}
              onAnswerChange={handleAnswerChange}
              onFileSelect={handleFileSelect}
            />

            <div className="space-y-1.5 border-t pt-4">
              <Label htmlFor="resubmit-comment">
                Resubmission Comment (Optional)
              </Label>
              <Textarea
                id="resubmit-comment"
                placeholder="Explain the updates made for the reviewing office..."
                maxLength={MAX_RESUBMIT_COMMENT_LENGTH}
                disabled={resubmitMutation.isPending}
                value={comment}
                aria-invalid={Boolean(commentError)}
                onChange={(e) => {
                  setComment(e.target.value)
                  if (commentError) setCommentError(null)
                }}
              />
              {commentError ? (
                <p className="text-xs text-destructive" role="alert">
                  {commentError}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
              <Button asChild variant="outline">
                <Link to="/student/applications">Cancel</Link>
              </Button>
              <Button type="submit" disabled={resubmitMutation.isPending}>
                {resubmitMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
                Submit Correction
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}

export function StudentResubmitPage() {
  const { applicationId } = useParams<{ applicationId: string }>()
  const parsedAppId = parsePositiveId(applicationId)

  const detailQuery = useQuery({
    queryKey: ["student", "applications", "detail", parsedAppId],
    queryFn: ({ signal }) => {
      if (parsedAppId === null) {
        throw new Error("Invalid application ID")
      }
      return getStudentApplicationDetail(parsedAppId, signal)
    },
    enabled: parsedAppId !== null,
  })

  if (parsedAppId === null) {
    return (
      <Card className="mx-auto max-w-2xl border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle>Invalid Application ID</CardTitle>
          <CardDescription>
            The requested application identifier is not valid.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/student/applications">
              <ArrowLeft className="size-4" />
              Back to My Applications
            </Link>
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (detailQuery.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Loading application details...
      </div>
    )
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <Card className="mx-auto max-w-2xl border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            Unable to Load Application
          </CardTitle>
          <CardDescription>
            {getErrorMessage(
              detailQuery.error,
              "Failed to load application details."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to="/student/applications">
              <ArrowLeft className="size-4" />
              Back to My Applications
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void detailQuery.refetch()}
          >
            Retry
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (detailQuery.data.status !== "CORRECTION_REQUIRED") {
    return (
      <Card className="mx-auto max-w-2xl">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Resubmission Unavailable</CardTitle>
            <ApplicationStatusBadge status={detailQuery.data.status} />
          </div>
          <CardDescription>
            Application #{detailQuery.data.id} ({detailQuery.data.form_title})
            does not currently require correction and cannot be resubmitted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/student/applications">
              <ArrowLeft className="size-4" />
              Back to My Applications
            </Link>
          </Button>
        </CardContent>
      </Card>
    )
  }

  return <StudentResubmitInner key={detailQuery.data.id} detail={detailQuery.data} />
}
