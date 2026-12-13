import { useEffect, useMemo, useRef, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Eye,
  GitBranch,
  Loader2,
  Lock,
  Plus,
  Rocket,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form"
import { Link, useNavigate, useParams } from "react-router"
import { toast } from "sonner"

import {
  createForm,
  deleteForm,
  getFormDetail,
  listWorkflowOffices,
  publishForm,
  updateForm,
  updateFormStatus,
} from "@/api/forms"
import { FormLifecycleBadge } from "@/components/shared/StatusBadge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage } from "@/lib/format"
import {
  ACADEMIC_YEARS,
  DEFAULT_FORM_EDITOR_VALUES,
  FORM_FIELD_TYPE_OPTIONS,
  formEditorSchema,
  mapDetailToFormValues,
  serializeFormEditorValues,
  slugifyFieldLabel,
  type FormEditorValues,
} from "@/pages/office/formBuilderSchema"

function parsePositiveFormId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function StudentPreviewCard({ values }: { values: FormEditorValues }) {
  const fields = values.fields ?? []

  return (
    <Card className="lg:sticky lg:top-20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Eye className="size-4 text-primary" />
          Student Preview
        </CardTitle>
        <CardDescription>
          Read-only preview of how this form appears to eligible students.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1 border-b pb-3">
          <h3 className="text-base font-semibold">
            {values.title?.trim() || "Untitled Form"}
          </h3>
          {values.description?.trim() ? (
            <p className="text-xs whitespace-pre-wrap text-muted-foreground">
              {values.description.trim()}
            </p>
          ) : null}
        </div>

        {fields.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">
            Add fields to preview the student submission layout.
          </p>
        ) : (
          <div className="space-y-4">
            {fields.map((field, idx) => {
              const displayLabel =
                field.label?.trim() || `Field ${idx + 1}`
              const previewId = `preview-${field.id || idx}`

              return (
                <div key={`${field.id}-${idx}`} className="space-y-1.5">
                  <Label htmlFor={previewId} className="text-xs font-medium">
                    <span>{displayLabel}</span>
                    {field.required ? (
                      <span className="text-destructive" aria-hidden="true">
                        *
                      </span>
                    ) : null}
                  </Label>

                  {field.type === "textarea" ? (
                    <Textarea
                      id={previewId}
                      readOnly
                      disabled
                      placeholder="Student response..."
                    />
                  ) : field.type === "number" ? (
                    <Input
                      id={previewId}
                      type="number"
                      readOnly
                      disabled
                      placeholder="0"
                    />
                  ) : field.type === "date" ? (
                    <Input id={previewId} type="date" readOnly disabled />
                  ) : field.type === "checkbox" ? (
                    <div className="flex items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                      <input
                        id={previewId}
                        type="checkbox"
                        disabled
                        className="size-4 accent-primary"
                      />
                      <span>Yes / Confirm</span>
                    </div>
                  ) : field.type === "select" ? (
                    <select
                      id={previewId}
                      disabled
                      className="flex h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-muted-foreground opacity-70"
                    >
                      <option>
                        {field.options.filter((o) => o.trim()).length > 0
                          ? "Select an option..."
                          : "No options defined yet"}
                      </option>
                      {field.options
                        .filter((o) => o.trim())
                        .map((opt, optIdx) => (
                          <option key={`${opt}-${optIdx}`}>{opt}</option>
                        ))}
                    </select>
                  ) : field.type === "file" ? (
                    <div className="flex items-center gap-2 rounded-lg border border-dashed bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                      <Upload className="size-3.5" />
                      <span>Upload encrypted document (PDF, PNG, JPEG)</span>
                    </div>
                  ) : (
                    <Input
                      id={previewId}
                      type="text"
                      readOnly
                      disabled
                      placeholder="Short answer..."
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function OfficeFormEditorPage() {
  const { formId } = useParams<{ formId?: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const isCreateMode = formId === undefined
  const parsedFormId = isCreateMode ? null : parsePositiveFormId(formId)
  const routeKey = isCreateMode ? "new" : String(parsedFormId ?? "invalid")

  const hydratedKeyRef = useRef<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [publishDialogOpen, setPublishDialogOpen] = useState(false)
  const [publishError, setPublishError] = useState<string | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [closeDialogOpen, setCloseDialogOpen] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [leaveWorkflowOpen, setLeaveWorkflowOpen] = useState(false)

  const officesQuery = useQuery({
    queryKey: ["office", "workflow-offices"],
    queryFn: ({ signal }) => listWorkflowOffices(signal),
  })

  const detailQuery = useQuery({
    queryKey: ["forms", parsedFormId],
    queryFn: ({ signal }) => {
      if (parsedFormId === null) {
        throw new Error("Invalid form ID")
      }
      return getFormDetail(parsedFormId, signal)
    },
    enabled: !isCreateMode && parsedFormId !== null,
  })

  const {
    register,
    control,
    handleSubmit,
    reset,
    getValues,
    setValue,
    formState: { errors, isDirty },
  } = useForm<FormEditorValues>({
    resolver: zodResolver(formEditorSchema),
    defaultValues: DEFAULT_FORM_EDITOR_VALUES,
  })

  const {
    fields: fieldRows,
    append,
    remove,
    move,
  } = useFieldArray({
    control,
    name: "fields",
    keyName: "fieldKey",
  })

  const watchedValues = useWatch({ control }) as FormEditorValues

  useEffect(() => {
    if (isCreateMode) {
      if (hydratedKeyRef.current !== "new") {
        reset(DEFAULT_FORM_EDITOR_VALUES)
        hydratedKeyRef.current = "new"
      }
      return
    }

    if (detailQuery.data && hydratedKeyRef.current !== String(detailQuery.data.id)) {
      reset(mapDetailToFormValues(detailQuery.data))
      hydratedKeyRef.current = String(detailQuery.data.id)
    }
  }, [isCreateMode, detailQuery.data, reset])

  const activeDepartments = useMemo(() => {
    return (officesQuery.data ?? []).filter(
      (office) => office.office_type === "DEPARTMENT"
    )
  }, [officesQuery.data])

  const activeDepartmentIds = useMemo(
    () => new Set(activeDepartments.map((d) => d.id)),
    [activeDepartments]
  )

  const selectedDepartmentIds = useMemo(
    () => watchedValues.targetDepartments ?? [],
    [watchedValues.targetDepartments]
  )
  const inactiveSelectedDepartmentIds = useMemo(() => {
    if (officesQuery.isLoading || officesQuery.isError) {
      return []
    }
    return selectedDepartmentIds.filter((id) => !activeDepartmentIds.has(id))
  }, [
    officesQuery.isLoading,
    officesQuery.isError,
    selectedDepartmentIds,
    activeDepartmentIds,
  ])

  const detail = !isCreateMode ? detailQuery.data : undefined
  const isReadOnly = Boolean(detail?.is_published)

  const createMutation = useMutation({
    mutationFn: createForm,
    onSuccess: async (created) => {
      queryClient.setQueryData(["forms", created.id], created)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      hydratedKeyRef.current = String(created.id)
      reset(mapDetailToFormValues(created))
      setServerError(null)
      toast.success(`Draft "${created.title}" created.`)
      navigate(`/office/forms/${created.id}`, { replace: true })
    },
    onError: (err: unknown) => {
      setServerError(getErrorMessage(err, "Failed to create draft form."))
    },
  })

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: number
      payload: ReturnType<typeof serializeFormEditorValues>
    }) => updateForm(id, payload),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["forms", updated.id], updated)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      hydratedKeyRef.current = String(updated.id)
      reset(mapDetailToFormValues(updated))
      setServerError(null)
      toast.success("Draft changes saved.")
    },
    onError: (err: unknown) => {
      setServerError(getErrorMessage(err, "Failed to save draft changes."))
    },
  })

  const publishMutation = useMutation({
    mutationFn: (id: number) => publishForm(id),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["forms", updated.id], updated)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      hydratedKeyRef.current = String(updated.id)
      reset(mapDetailToFormValues(updated))
      setPublishError(null)
      setPublishDialogOpen(false)
      toast.success(`"${updated.title}" has been published.`)
    },
    onError: (err: unknown) => {
      setPublishError(getErrorMessage(err, "Failed to publish form."))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteForm(id),
    onSuccess: async (_data, deletedId) => {
      queryClient.removeQueries({ queryKey: ["forms", deletedId] })
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      setDeleteError(null)
      setDeleteDialogOpen(false)
      toast.success("Draft form deleted.")
      navigate("/office/forms", { replace: true })
    },
    onError: (err: unknown) => {
      setDeleteError(getErrorMessage(err, "Failed to delete draft form."))
    },
  })

  const statusMutation = useMutation({
    mutationFn: ({ id, isClosed }: { id: number; isClosed: boolean }) =>
      updateFormStatus(id, { is_closed: isClosed }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["forms", updated.id], updated)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      setStatusError(null)
      setCloseDialogOpen(false)
      toast.success(
        `"${updated.title}" is now ${updated.is_closed ? "closed" : "open for submissions"}.`
      )
    },
    onError: (err: unknown) => {
      const message = getErrorMessage(err, "Failed to update form status.")
      setStatusError(message)
      toast.error(message)
    },
  })

  if (!isCreateMode && parsedFormId === null) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle>Invalid Form ID</CardTitle>
          <CardDescription>
            The requested form identifier is invalid.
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

  if (!isCreateMode && detailQuery.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Loading form builder...
      </div>
    )
  }

  if (!isCreateMode && detailQuery.isError) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            Unable to Load Form
          </CardTitle>
          <CardDescription>
            {getErrorMessage(detailQuery.error, "Failed to load form details.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to="/office/forms">
              <ArrowLeft className="size-4" />
              Back to Forms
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

  function handleToggleDepartment(deptId: number) {
    if (isReadOnly) return
    const current = getValues("targetDepartments")
    const next = current.includes(deptId)
      ? current.filter((id) => id !== deptId)
      : [...current, deptId]
    setValue("targetDepartments", next, {
      shouldDirty: true,
      shouldValidate: true,
    })
  }

  function handleToggleYear(year: number) {
    if (isReadOnly) return
    const current = getValues("targetYears")
    const next = current.includes(year)
      ? current.filter((y) => y !== year)
      : [...current, year].sort((a, b) => a - b)
    setValue("targetYears", next, {
      shouldDirty: true,
      shouldValidate: true,
    })
  }

  function handleAddField() {
    if (isReadOnly) return
    append({
      id: "",
      label: "",
      type: "text",
      required: true,
      options: [],
      idLocked: false,
    })
  }

  function handleOpenWorkflow() {
    if (parsedFormId === null) return
    if (!isReadOnly && isDirty) {
      setLeaveWorkflowOpen(true)
      return
    }
    navigate(`/office/forms/${parsedFormId}/workflow`)
  }

  const onSubmit = handleSubmit((values) => {
    setServerError(null)
    const payload = serializeFormEditorValues(values)
    if (isCreateMode) {
      createMutation.mutate(payload)
    } else if (parsedFormId !== null) {
      updateMutation.mutate({ id: parsedFormId, payload })
    }
  })

  const isSaving = createMutation.isPending || updateMutation.isPending

  return (
    <div key={routeKey} className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="ghost" size="sm" className="-ml-2">
              <Link to="/office/forms">
                <ArrowLeft className="size-4" />
                Back to Forms
              </Link>
            </Button>
            {detail ? (
              <FormLifecycleBadge
                isPublished={detail.is_published}
                isClosed={detail.is_closed}
              />
            ) : (
              <Badge variant="outline">New Draft</Badge>
            )}
            {!isCreateMode && !isReadOnly && isDirty ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              >
                Unsaved changes
              </Badge>
            ) : null}
          </div>

          <h1 className="text-2xl font-semibold tracking-tight">
            {isCreateMode
              ? "Create Form"
              : isReadOnly
                ? detail?.title
                : `Edit Draft — ${detail?.title ?? ""}`}
          </h1>
          <p className="text-sm text-muted-foreground">
            {isCreateMode
              ? "Define metadata, target student eligibility, and input fields to start your workflow draft."
              : isReadOnly
                ? "Inspect this published form's immutable fields, targeting rules, and submission availability."
                : "Edit fields and eligibility, save your draft, configure the DAG workflow, and publish when ready."}
          </p>
        </div>

        {!isCreateMode && detail ? (
          <div className="flex flex-wrap items-center gap-2">
            {isReadOnly ? (
              <>
                <Button asChild variant="outline">
                  <Link to={`/office/forms/${detail.id}/workflow`}>
                    <GitBranch className="size-4" />
                    Open Workflow ({detail.nodes.length} nodes /{" "}
                    {detail.edges.length} edges)
                  </Link>
                </Button>
                {detail.is_closed ? (
                  <Button
                    type="button"
                    disabled={statusMutation.isPending}
                    onClick={() => {
                      setStatusError(null)
                      statusMutation.mutate({
                        id: detail.id,
                        isClosed: false,
                      })
                    }}
                  >
                    {statusMutation.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : null}
                    Reopen Form
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      setStatusError(null)
                      setCloseDialogOpen(true)
                    }}
                  >
                    Close Form
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleOpenWorkflow}
                >
                  <GitBranch className="size-4" />
                  Workflow ({detail.nodes.length} nodes / {detail.edges.length}{" "}
                  edges)
                </Button>
                <div className="flex flex-col items-end gap-1">
                  <Button
                    type="button"
                    disabled={isDirty || publishMutation.isPending}
                    title={
                      isDirty
                        ? "Save draft before publishing"
                        : "Publish form"
                    }
                    onClick={() => {
                      setPublishError(null)
                      setPublishDialogOpen(true)
                    }}
                  >
                    <Rocket className="size-4" />
                    Publish Form
                  </Button>
                  {isDirty ? (
                    <span className="text-[11px] text-amber-700 dark:text-amber-300">
                      Save draft before publishing
                    </span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    setDeleteError(null)
                    setDeleteDialogOpen(true)
                  }}
                >
                  <Trash2 className="size-4" />
                  Delete Draft
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>

      {isReadOnly ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-sky-800 dark:text-sky-200"
          role="status"
        >
          <Lock className="size-4 shrink-0" />
          <span>
            This form is published and permanently immutable. Field definitions,
            eligibility rules, and workflow transitions cannot be modified.
          </span>
        </div>
      ) : null}

      {serverError ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{serverError}</span>
        </div>
      ) : null}

      {statusError && !closeDialogOpen ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{statusError}</span>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <form
          className="space-y-6 lg:col-span-7 xl:col-span-8"
          onSubmit={(e) => {
            void onSubmit(e)
          }}
        >
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Basic Details</CardTitle>
              <CardDescription>
                Give students a clear title and instructions for completing this
                form.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="form-title">Form Title</Label>
                <Input
                  id="form-title"
                  placeholder="e.g. Bonafide Certificate Request"
                  disabled={isReadOnly}
                  aria-invalid={Boolean(errors.title)}
                  {...register("title")}
                />
                {errors.title ? (
                  <p className="text-xs text-destructive">
                    {errors.title.message}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="form-description">Description</Label>
                <Textarea
                  id="form-description"
                  placeholder="Optional guidelines or required document instructions..."
                  disabled={isReadOnly}
                  aria-invalid={Boolean(errors.description)}
                  {...register("description")}
                />
                {errors.description ? (
                  <p className="text-xs text-destructive">
                    {errors.description.message}
                  </p>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Student Eligibility Targeting
              </CardTitle>
              <CardDescription>
                Restrict availability to specific departments or academic years,
                or leave open to all students.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-3">
                <Label>Target Departments</Label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isReadOnly}
                    variant={
                      watchedValues.targetDepartmentsMode === "ALL"
                        ? "default"
                        : "outline"
                    }
                    onClick={() => {
                      setValue("targetDepartmentsMode", "ALL", {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                      setValue("targetDepartments", [], {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                    }}
                  >
                    All Departments
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isReadOnly}
                    variant={
                      watchedValues.targetDepartmentsMode === "SPECIFIC"
                        ? "default"
                        : "outline"
                    }
                    onClick={() =>
                      setValue("targetDepartmentsMode", "SPECIFIC", {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                    }
                  >
                    Specific Departments
                  </Button>
                </div>

                {watchedValues.targetDepartmentsMode === "SPECIFIC" ? (
                  <div className="space-y-3 rounded-lg border p-3">
                    {inactiveSelectedDepartmentIds.length > 0 ? (
                      <div className="space-y-1.5">
                        <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                          Inactive Departments Referenced
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {inactiveSelectedDepartmentIds.map((deptId) => (
                            <Badge
                              key={deptId}
                              variant="outline"
                              className="gap-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                            >
                              <span>Inactive Department #{deptId}</span>
                              {!isReadOnly ? (
                                <button
                                  type="button"
                                  aria-label={`Remove Inactive Department #${deptId}`}
                                  className="ml-1 rounded-full hover:bg-amber-500/20"
                                  onClick={() => handleToggleDepartment(deptId)}
                                >
                                  <X className="size-3" />
                                </button>
                              ) : null}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {officesQuery.isLoading ? (
                      <p className="text-xs text-muted-foreground">
                        Loading active departments...
                      </p>
                    ) : activeDepartments.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        No active department offices available.
                      </p>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {activeDepartments.map((dept) => {
                          const checked = selectedDepartmentIds.includes(dept.id)
                          return (
                            <label
                              key={dept.id}
                              className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted/30"
                            >
                              <input
                                type="checkbox"
                                disabled={isReadOnly}
                                checked={checked}
                                onChange={() => handleToggleDepartment(dept.id)}
                                className="size-4 accent-primary"
                              />
                              <span>{dept.name}</span>
                            </label>
                          )
                        })}
                      </div>
                    )}

                    {errors.targetDepartments ? (
                      <p className="text-xs text-destructive">
                        {errors.targetDepartments.message}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="space-y-3">
                <Label>Target Academic Years</Label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isReadOnly}
                    variant={
                      watchedValues.targetYearsMode === "ALL"
                        ? "default"
                        : "outline"
                    }
                    onClick={() => {
                      setValue("targetYearsMode", "ALL", {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                      setValue("targetYears", [], {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                    }}
                  >
                    All Academic Years
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isReadOnly}
                    variant={
                      watchedValues.targetYearsMode === "SPECIFIC"
                        ? "default"
                        : "outline"
                    }
                    onClick={() =>
                      setValue("targetYearsMode", "SPECIFIC", {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                    }
                  >
                    Specific Years
                  </Button>
                </div>

                {watchedValues.targetYearsMode === "SPECIFIC" ? (
                  <div className="space-y-2 rounded-lg border p-3">
                    <div className="flex flex-wrap gap-3">
                      {ACADEMIC_YEARS.map((year) => {
                        const checked = (watchedValues.targetYears ?? []).includes(
                          year
                        )
                        return (
                          <label
                            key={year}
                            className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted/30"
                          >
                            <input
                              type="checkbox"
                              disabled={isReadOnly}
                              checked={checked}
                              onChange={() => handleToggleYear(year)}
                              className="size-4 accent-primary"
                            />
                            <span>Year {year}</span>
                          </label>
                        )
                      })}
                    </div>
                    {errors.targetYears ? (
                      <p className="text-xs text-destructive">
                        {errors.targetYears.message}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
              <div>
                <CardTitle className="text-base">
                  Form Fields ({fieldRows.length})
                </CardTitle>
                <CardDescription>
                  Define the inputs and file attachments collected from
                  students. Field IDs become fixed identifiers for workflow
                  routing rules.
                </CardDescription>
              </div>
              {!isReadOnly ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleAddField}
                >
                  <Plus className="size-4" />
                  Add Field
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-4">
              {errors.fields?.root ? (
                <p className="text-xs text-destructive">
                  {errors.fields.root.message}
                </p>
              ) : null}

              {fieldRows.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No fields added yet. Click &ldquo;Add Field&rdquo; to define
                  your first question.
                </div>
              ) : (
                <div className="space-y-4">
                  {fieldRows.map((row, index) => {
                    const currentField = watchedValues.fields?.[index]
                    const currentType = currentField?.type ?? row.type
                    const currentOptions = currentField?.options ?? row.options
                    const fieldError = errors.fields?.[index]
                    const labelField = register(`fields.${index}.label`)
                    const idField = register(`fields.${index}.id`)

                    return (
                      <div
                        key={row.fieldKey}
                        className="space-y-3 rounded-lg border bg-muted/10 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                            Field #{index + 1}
                          </span>
                          {!isReadOnly ? (
                            <div className="flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Move field ${index + 1} up`}
                                disabled={index === 0}
                                onClick={() => move(index, index - 1)}
                              >
                                <ArrowUp className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Move field ${index + 1} down`}
                                disabled={index === fieldRows.length - 1}
                                onClick={() => move(index, index + 1)}
                              >
                                <ArrowDown className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Remove field ${index + 1}`}
                                onClick={() => remove(index)}
                              >
                                <Trash2 className="size-3.5 text-destructive" />
                              </Button>
                            </div>
                          ) : null}
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor={`field-${index}-label`}>
                              Field Label
                            </Label>
                            <Input
                              id={`field-${index}-label`}
                              placeholder="e.g. Fee Amount"
                              disabled={isReadOnly}
                              aria-invalid={Boolean(fieldError?.label)}
                              {...labelField}
                              onChange={(e) => {
                                void labelField.onChange(e)
                                const latest = getValues(`fields.${index}`)
                                if (latest && !latest.idLocked) {
                                  setValue(
                                    `fields.${index}.id`,
                                    slugifyFieldLabel(e.target.value),
                                    { shouldDirty: true }
                                  )
                                }
                              }}
                            />
                            {fieldError?.label ? (
                              <p className="text-xs text-destructive">
                                {fieldError.label.message}
                              </p>
                            ) : null}
                          </div>

                          <div className="space-y-1.5">
                            <Label htmlFor={`field-${index}-id`}>Field ID</Label>
                            <Input
                              id={`field-${index}-id`}
                              placeholder="e.g. fee_amount"
                              disabled={isReadOnly}
                              aria-invalid={Boolean(fieldError?.id)}
                              {...idField}
                              onChange={(e) => {
                                void idField.onChange(e)
                                setValue(`fields.${index}.idLocked`, true, {
                                  shouldDirty: false,
                                })
                              }}
                            />
                            {fieldError?.id ? (
                              <p className="text-xs text-destructive">
                                {fieldError.id.message}
                              </p>
                            ) : null}
                          </div>

                          <div className="space-y-1.5">
                            <Label htmlFor={`field-${index}-type`}>Type</Label>
                            <Controller
                              name={`fields.${index}.type`}
                              control={control}
                              render={({ field }) => (
                                <Select
                                  disabled={isReadOnly}
                                  value={field.value}
                                  onValueChange={(nextType) => {
                                    field.onChange(nextType)
                                    if (nextType === "select") {
                                      const existingOpts = getValues(
                                        `fields.${index}.options`
                                      )
                                      if (existingOpts.length === 0) {
                                        setValue(
                                          `fields.${index}.options`,
                                          [""],
                                          { shouldDirty: true }
                                        )
                                      }
                                    } else {
                                      setValue(`fields.${index}.options`, [], {
                                        shouldDirty: true,
                                      })
                                    }
                                  }}
                                >
                                  <SelectTrigger
                                    id={`field-${index}-type`}
                                    className="w-full"
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {FORM_FIELD_TYPE_OPTIONS.map((opt) => (
                                      <SelectItem
                                        key={opt.value}
                                        value={opt.value}
                                      >
                                        {opt.label}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              )}
                            />
                          </div>

                          <div className="flex items-end pb-1.5">
                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                disabled={isReadOnly}
                                {...register(`fields.${index}.required`)}
                                className="size-4 accent-primary"
                              />
                              <span>Required field</span>
                            </label>
                          </div>
                        </div>

                        {currentType === "select" ? (
                          <div className="space-y-2 rounded-md border bg-background p-3">
                            <div className="flex items-center justify-between gap-2">
                              <Label className="text-xs font-medium">
                                Select Options
                              </Label>
                              {!isReadOnly ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  onClick={() => {
                                    const nextOpts = [
                                      ...(getValues(
                                        `fields.${index}.options`
                                      ) ?? []),
                                      "",
                                    ]
                                    setValue(
                                      `fields.${index}.options`,
                                      nextOpts,
                                      { shouldDirty: true }
                                    )
                                  }}
                                >
                                  <Plus className="size-3" />
                                  Add Option
                                </Button>
                              ) : null}
                            </div>

                            {typeof fieldError?.options?.message === "string" ? (
                              <p className="text-xs text-destructive">
                                {fieldError.options.message}
                              </p>
                            ) : null}

                            {currentOptions.length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                Add at least one option.
                              </p>
                            ) : (
                              <div className="space-y-2">
                                {currentOptions.map((optValue, optIdx) => {
                                  const optErr =
                                    Array.isArray(fieldError?.options)
                                      ? fieldError.options[optIdx]?.message
                                      : undefined
                                  return (
                                    <div key={optIdx} className="space-y-1">
                                      <div className="flex items-center gap-2">
                                        <Input
                                          aria-label={`Field ${index + 1} option ${optIdx + 1}`}
                                          placeholder={`Option ${optIdx + 1}`}
                                          disabled={isReadOnly}
                                          value={optValue}
                                          aria-invalid={Boolean(optErr)}
                                          onChange={(e) => {
                                            const nextOpts = [
                                              ...(getValues(
                                                `fields.${index}.options`
                                              ) ?? []),
                                            ]
                                            nextOpts[optIdx] = e.target.value
                                            setValue(
                                              `fields.${index}.options`,
                                              nextOpts,
                                              { shouldDirty: true }
                                            )
                                          }}
                                        />
                                        {!isReadOnly ? (
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            aria-label={`Remove field ${index + 1} option ${optIdx + 1}`}
                                            onClick={() => {
                                              const nextOpts = (
                                                getValues(
                                                  `fields.${index}.options`
                                                ) ?? []
                                              ).filter((_, i) => i !== optIdx)
                                              setValue(
                                                `fields.${index}.options`,
                                                nextOpts,
                                                { shouldDirty: true }
                                              )
                                            }}
                                          >
                                            <X className="size-3.5" />
                                          </Button>
                                        ) : null}
                                      </div>
                                      {optErr ? (
                                        <p className="text-xs text-destructive">
                                          {optErr}
                                        </p>
                                      ) : null}
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {!isReadOnly ? (
            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button asChild variant="outline">
                <Link to="/office/forms">Cancel</Link>
              </Button>
              <Button type="submit" disabled={isSaving}>
                {isSaving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                {isCreateMode ? "Create Draft" : "Save Draft"}
              </Button>
            </div>
          ) : null}
        </form>

        <div className="lg:col-span-5 xl:col-span-4">
          <StudentPreviewCard values={watchedValues} />
        </div>
      </div>

      <Dialog
        open={publishDialogOpen}
        onOpenChange={(nextOpen) => {
          setPublishDialogOpen(nextOpen)
          if (!nextOpen) {
            setPublishError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Publish Form</DialogTitle>
            <DialogDescription>
              Publishing permanently freezes{" "}
              <span className="font-medium text-foreground">
                {detail?.title}
              </span>
              , its fields schema, and its workflow graph. Published forms
              cannot be edited or deleted.
            </DialogDescription>
          </DialogHeader>

          {publishError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{publishError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPublishDialogOpen(false)
                setPublishError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={publishMutation.isPending}
              onClick={() => {
                if (parsedFormId === null) return
                setPublishError(null)
                publishMutation.mutate(parsedFormId)
              }}
            >
              {publishMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Publish
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(nextOpen) => {
          setDeleteDialogOpen(nextOpen)
          if (!nextOpen) {
            setDeleteError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Draft Form</DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently delete{" "}
              <span className="font-medium text-foreground">
                {detail?.title}
              </span>
              ? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>

          {deleteError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{deleteError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeleteDialogOpen(false)
                setDeleteError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (parsedFormId === null) return
                setDeleteError(null)
                deleteMutation.mutate(parsedFormId)
              }}
            >
              {deleteMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={closeDialogOpen}
        onOpenChange={(nextOpen) => {
          setCloseDialogOpen(nextOpen)
          if (!nextOpen) {
            setStatusError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Close Form Submissions</DialogTitle>
            <DialogDescription>
              Closing{" "}
              <span className="font-medium text-foreground">
                {detail?.title}
              </span>{" "}
              hides it from students and blocks new submissions while keeping
              existing in-flight applications active.
            </DialogDescription>
          </DialogHeader>

          {statusError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{statusError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCloseDialogOpen(false)
                setStatusError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={statusMutation.isPending}
              onClick={() => {
                if (parsedFormId === null) return
                setStatusError(null)
                statusMutation.mutate({ id: parsedFormId, isClosed: true })
              }}
            >
              {statusMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={leaveWorkflowOpen} onOpenChange={setLeaveWorkflowOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Unsaved Draft Changes</DialogTitle>
            <DialogDescription>
              You have unsaved changes on this draft. Navigating to the workflow
              editor now will discard your unsaved edits.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setLeaveWorkflowOpen(false)}
            >
              Stay and Save
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setLeaveWorkflowOpen(false)
                if (parsedFormId !== null) {
                  navigate(`/office/forms/${parsedFormId}/workflow`)
                }
              }}
            >
              Leave Without Saving
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
