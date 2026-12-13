import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  Eye,
  FileSpreadsheet,
  GitBranch,
  Loader2,
  Pencil,
  Plus,
  Rocket,
  Trash2,
} from "lucide-react"
import { Link } from "react-router"
import { toast } from "sonner"

import {
  deleteForm,
  listForms,
  listWorkflowOffices,
  publishForm,
  updateFormStatus,
} from "@/api/forms"
import type { FormSummaryResponse } from "@/api/types"
import { FormLifecycleBadge } from "@/components/shared/StatusBadge"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatDateTime, getErrorMessage } from "@/lib/format"

export function OfficeFormsPage() {
  const queryClient = useQueryClient()
  const [searchTerm, setSearchTerm] = useState("")
  const [publishFilter, setPublishFilter] = useState<string>("ALL")
  const [submissionFilter, setSubmissionFilter] = useState<string>("ALL")

  const [publishTarget, setPublishTarget] =
    useState<FormSummaryResponse | null>(null)
  const [publishError, setPublishError] = useState<string | null>(null)

  const [deleteTarget, setDeleteTarget] =
    useState<FormSummaryResponse | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const [closeTarget, setCloseTarget] =
    useState<FormSummaryResponse | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [reopeningFormId, setReopeningFormId] = useState<number | null>(null)

  const officesQuery = useQuery({
    queryKey: ["office", "workflow-offices"],
    queryFn: ({ signal }) => listWorkflowOffices(signal),
  })

  const departmentNameMap = useMemo(() => {
    const map = new Map<number, string>()
    for (const office of officesQuery.data ?? []) {
      map.set(office.id, office.name)
    }
    return map
  }, [officesQuery.data])

  const formsParams = useMemo(() => {
    const is_published =
      publishFilter === "ALL" ? undefined : publishFilter === "PUBLISHED"
    const is_closed =
      submissionFilter === "ALL" ? undefined : submissionFilter === "CLOSED"
    return { is_published, is_closed }
  }, [publishFilter, submissionFilter])

  const formsQuery = useQuery({
    queryKey: ["office", "forms", formsParams],
    queryFn: ({ signal }) => listForms(formsParams, signal),
  })

  const filteredForms = useMemo(() => {
    const rows = formsQuery.data ?? []
    const q = searchTerm.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(
      (form) =>
        form.title.toLowerCase().includes(q) ||
        (form.description ?? "").toLowerCase().includes(q)
    )
  }, [formsQuery.data, searchTerm])

  const publishMutation = useMutation({
    mutationFn: (formId: number) => publishForm(formId),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["office", "forms"] }),
        queryClient.invalidateQueries({ queryKey: ["forms", updated.id] }),
      ])
      toast.success(`"${updated.title}" has been published.`)
      setPublishError(null)
      setPublishTarget(null)
    },
    onError: (err: unknown) => {
      setPublishError(getErrorMessage(err, "Failed to publish form."))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (formId: number) => deleteForm(formId),
    onSuccess: async (_data, formId) => {
      const deletedTitle = deleteTarget?.title ?? "Draft form"
      queryClient.removeQueries({ queryKey: ["forms", formId] })
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      toast.success(`Deleted "${deletedTitle}".`)
      setDeleteError(null)
      setDeleteTarget(null)
    },
    onError: (err: unknown) => {
      setDeleteError(getErrorMessage(err, "Failed to delete draft."))
    },
  })

  const statusMutation = useMutation({
    mutationFn: ({
      formId,
      isClosed,
    }: {
      formId: number
      isClosed: boolean
    }) => updateFormStatus(formId, { is_closed: isClosed }),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["office", "forms"] }),
        queryClient.invalidateQueries({ queryKey: ["forms", updated.id] }),
      ])
      toast.success(
        `"${updated.title}" is now ${updated.is_closed ? "closed" : "open for submissions"}.`
      )
      setStatusError(null)
      setCloseTarget(null)
      setReopeningFormId(null)
    },
    onError: (err: unknown) => {
      const message = getErrorMessage(err, "Failed to update form status.")
      setStatusError(message)
      setReopeningFormId(null)
      toast.error(message)
    },
  })

  function formatEligibility(form: FormSummaryResponse): string {
    const deptText =
      form.target_departments && form.target_departments.length > 0
        ? form.target_departments
            .map((id) => departmentNameMap.get(id) ?? `Dept #${id}`)
            .join(", ")
        : "All Departments"
    const yearText =
      form.target_years && form.target_years.length > 0
        ? `Years ${form.target_years.join(", ")}`
        : "All Years"
    return `${deptText} · ${yearText}`
  }

  function handleReopen(form: FormSummaryResponse) {
    setStatusError(null)
    setReopeningFormId(form.id)
    statusMutation.mutate({ formId: form.id, isClosed: false })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Office Forms</h1>
          <p className="text-sm text-muted-foreground">
            Create draft forms, configure eligibility and fields, link approval
            workflows, and manage form lifecycle.
          </p>
        </div>

        <Button asChild>
          <Link to="/office/forms/new">
            <Plus className="size-4" />
            New Form
          </Link>
        </Button>
      </div>

      {statusError && !closeTarget ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{statusError}</span>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileSpreadsheet className="size-4" />
            Forms Directory ({filteredForms.length})
          </CardTitle>
          <CardDescription>
            Published forms are immutable; draft forms can be edited or deleted
            until published.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="office-forms-search">Search Forms</Label>
              <Input
                id="office-forms-search"
                placeholder="Search by title or description..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="office-forms-publish-filter">Publish State</Label>
              <Select value={publishFilter} onValueChange={setPublishFilter}>
                <SelectTrigger
                  id="office-forms-publish-filter"
                  className="w-full"
                >
                  <SelectValue placeholder="All States" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All States</SelectItem>
                  <SelectItem value="PUBLISHED">Published</SelectItem>
                  <SelectItem value="DRAFT">Draft</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="office-forms-submission-filter">
                Submission State
              </Label>
              <Select
                value={submissionFilter}
                onValueChange={setSubmissionFilter}
              >
                <SelectTrigger
                  id="office-forms-submission-filter"
                  className="w-full"
                >
                  <SelectValue placeholder="All Submission States" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Submission States</SelectItem>
                  <SelectItem value="OPEN">Open</SelectItem>
                  <SelectItem value="CLOSED">Closed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {formsQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading forms...
            </div>
          ) : formsQuery.isError ? (
            <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(formsQuery.error, "Failed to load forms.")}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void formsQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Form</TableHead>
                  <TableHead>Eligibility</TableHead>
                  <TableHead>Fields</TableHead>
                  <TableHead>Lifecycle</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredForms.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="py-8 text-center text-muted-foreground"
                    >
                      No forms match the selected filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredForms.map((form) => (
                    <TableRow key={form.id}>
                      <TableCell>
                        <div className="max-w-xs">
                          <p className="font-medium">{form.title}</p>
                          {form.description ? (
                            <p className="truncate text-xs text-muted-foreground">
                              {form.description}
                            </p>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-xs text-xs text-muted-foreground">
                        {formatEligibility(form)}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {form.field_count}
                      </TableCell>
                      <TableCell>
                        <FormLifecycleBadge
                          isPublished={form.is_published}
                          isClosed={form.is_closed}
                        />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatDateTime(form.created_at)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {form.is_published ? (
                            <>
                              <Button asChild variant="outline" size="sm">
                                <Link to={`/office/forms/${form.id}`}>
                                  <Eye className="size-3.5" />
                                  View
                                </Link>
                              </Button>
                              <Button asChild variant="outline" size="sm">
                                <Link to={`/office/forms/${form.id}/workflow`}>
                                  <GitBranch className="size-3.5" />
                                  Workflow
                                </Link>
                              </Button>
                              {form.is_closed ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={
                                    statusMutation.isPending &&
                                    reopeningFormId === form.id
                                  }
                                  onClick={() => handleReopen(form)}
                                >
                                  {statusMutation.isPending &&
                                  reopeningFormId === form.id ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : null}
                                  Reopen Form
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setStatusError(null)
                                    setCloseTarget(form)
                                  }}
                                >
                                  Close Form
                                </Button>
                              )}
                            </>
                          ) : (
                            <>
                              <Button asChild variant="outline" size="sm">
                                <Link to={`/office/forms/${form.id}`}>
                                  <Pencil className="size-3.5" />
                                  Edit
                                </Link>
                              </Button>
                              <Button asChild variant="outline" size="sm">
                                <Link to={`/office/forms/${form.id}/workflow`}>
                                  <GitBranch className="size-3.5" />
                                  Workflow
                                </Link>
                              </Button>
                              <Button
                                type="button"
                                variant="default"
                                size="sm"
                                onClick={() => {
                                  setPublishError(null)
                                  setPublishTarget(form)
                                }}
                              >
                                <Rocket className="size-3.5" />
                                Publish
                              </Button>
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                onClick={() => {
                                  setDeleteError(null)
                                  setDeleteTarget(form)
                                }}
                              >
                                <Trash2 className="size-3.5" />
                                Delete
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={publishTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPublishTarget(null)
            setPublishError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Publish Form</DialogTitle>
            <DialogDescription>
              Publishing{" "}
              <span className="font-medium text-foreground">
                {publishTarget?.title}
              </span>{" "}
              makes both the form schema and workflow permanently immutable.
              Make sure your approval workflow and fields are finalized.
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
                setPublishTarget(null)
                setPublishError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={publishMutation.isPending}
              onClick={() => {
                if (!publishTarget) return
                setPublishError(null)
                publishMutation.mutate(publishTarget.id)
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
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTarget(null)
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
                {deleteTarget?.title}
              </span>
              ? Any saved fields and workflow nodes will also be removed.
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
                setDeleteTarget(null)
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
                if (!deleteTarget) return
                setDeleteError(null)
                deleteMutation.mutate(deleteTarget.id)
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
        open={closeTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setCloseTarget(null)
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
                {closeTarget?.title}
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
                setCloseTarget(null)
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
                if (!closeTarget) return
                setStatusError(null)
                statusMutation.mutate({
                  formId: closeTarget.id,
                  isClosed: true,
                })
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
    </div>
  )
}
