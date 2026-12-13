import { useState, type FormEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Loader2,
  Send,
} from "lucide-react"
import { Link, useNavigate, useParams } from "react-router"
import { toast } from "sonner"

import { getStudentFormDetail, submitStudentForm } from "@/api/student"
import type { StudentFormDetailResponse } from "@/api/types"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { formatDateTime, getErrorMessage } from "@/lib/format"
import { DynamicFormFields } from "@/pages/student/DynamicFormFields"
import {
  buildSubmissionPayload,
  createInitialAnswerState,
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

function StudentFormSubmitInner({
  formDetail,
}: {
  formDetail: StudentFormDetailResponse
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [answerState, setAnswerState] = useState<AnswerState>(() =>
    createInitialAnswerState(formDetail.fields_schema)
  )
  const [selectedFiles, setSelectedFiles] = useState<SelectedFilesMap>({})
  const [fieldErrors, setFieldErrors] = useState<FieldValidationErrors>({})
  const [submitError, setSubmitError] = useState<string | null>(null)

  const submitMutation = useMutation({
    mutationFn: (payload: {
      answers: Record<string, unknown>
      files: Array<{ fieldId: string; file: File }>
    }) => submitStudentForm(formDetail.id, payload),
    onSuccess: async (created) => {
      queryClient.setQueryData(
        ["student", "applications", "detail", created.id],
        created
      )
      await queryClient.invalidateQueries({
        queryKey: ["student", "applications", "list"],
      })
      if (created.status === "APPROVED") {
        toast.success("Application approved automatically.")
      } else {
        toast.success(
          `Application submitted and routed to ${created.current_office_name ?? "review stage"}.`
        )
      }
      navigate(`/student/applications?open=${created.id}`, { replace: true })
    },
    onError: (err: unknown) => {
      setSubmitError(getErrorMessage(err, "Failed to submit application."))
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

    const validationErrors = validateStudentFormSubmission({
      fieldsSchema: formDetail.fields_schema,
      answerState,
      selectedFiles,
    })

    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors)
      setSubmitError("Please fix the highlighted validation errors.")
      return
    }

    setFieldErrors({})
    const payload = buildSubmissionPayload({
      fieldsSchema: formDetail.fields_schema,
      answerState,
      selectedFiles,
    })
    submitMutation.mutate(payload)
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-2">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/student/forms">
            <ArrowLeft className="size-4" />
            Back to Available Forms
          </Link>
        </Button>

        <h1 className="text-2xl font-semibold tracking-tight">
          {formDetail.title}
        </h1>
        {formDetail.description ? (
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">
            {formDetail.description}
          </p>
        ) : null}
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Building2 className="size-3.5" />
          <span>Issued by {formDetail.issued_by_office_name}</span>
          <span>·</span>
          <span>Published {formatDateTime(formDetail.created_at)}</span>
        </p>
      </div>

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
          <CardTitle className="text-base">Application Form</CardTitle>
          <CardDescription>
            Fields marked with * are required. Files are encrypted immediately
            upon submission.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-6" onSubmit={handleSubmit} noValidate>
            <DynamicFormFields
              fieldsSchema={formDetail.fields_schema}
              answerState={answerState}
              selectedFiles={selectedFiles}
              errors={fieldErrors}
              disabled={submitMutation.isPending}
              onAnswerChange={handleAnswerChange}
              onFileSelect={handleFileSelect}
            />

            <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
              <Button asChild variant="outline">
                <Link to="/student/forms">Cancel</Link>
              </Button>
              <Button type="submit" disabled={submitMutation.isPending}>
                {submitMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
                Submit Application
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}

export function StudentFormSubmitPage() {
  const { formId } = useParams<{ formId: string }>()
  const parsedFormId = parsePositiveId(formId)

  const formQuery = useQuery({
    queryKey: ["student", "forms", parsedFormId],
    queryFn: ({ signal }) => {
      if (parsedFormId === null) {
        throw new Error("Invalid form ID")
      }
      return getStudentFormDetail(parsedFormId, signal)
    },
    enabled: parsedFormId !== null,
  })

  if (parsedFormId === null) {
    return (
      <Card className="mx-auto max-w-2xl border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle>Invalid Form ID</CardTitle>
          <CardDescription>
            The requested form identifier is not valid.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/student/forms">
              <ArrowLeft className="size-4" />
              Back to Available Forms
            </Link>
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (formQuery.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Loading form...
      </div>
    )
  }

  if (formQuery.isError || !formQuery.data) {
    return (
      <Card className="mx-auto max-w-2xl border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            Form Unavailable
          </CardTitle>
          <CardDescription>
            {getErrorMessage(
              formQuery.error,
              "This form is unavailable or you are not eligible to submit it."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to="/student/forms">
              <ArrowLeft className="size-4" />
              Back to Available Forms
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void formQuery.refetch()}
          >
            Retry
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <StudentFormSubmitInner
      key={formQuery.data.id}
      formDetail={formQuery.data}
    />
  )
}
