import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  Eye,
  FileSpreadsheet,
  GitBranch,
  Loader2,
} from "lucide-react"
import { toast } from "sonner"

import {
  getFormDetail,
  listAdminOffices,
  listForms,
  updateFormStatus,
} from "@/api/admin"
import type { FormSummaryResponse, OfficeWithUserResponse } from "@/api/types"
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

function formatWorkflowCondition(condition: Record<string, unknown> | null): string {
  if (!condition) return "Default / Fallback"
  if (Array.isArray(condition.rules)) {
    const logic = condition.logic === "OR" ? "OR" : "AND"
    const parts = condition.rules
      .filter((rule): rule is Record<string, unknown> =>
        Boolean(rule && typeof rule === "object")
      )
      .map((rule) => formatWorkflowCondition(rule))
    return parts.length > 0 ? parts.join(` ${logic} `) : "Invalid Condition"
  }
  const field = typeof condition.field === "string" ? condition.field : "field"
  const op = typeof condition.op === "string" ? condition.op : "=="
  const value = condition.value
  return `${field} ${op} ${JSON.stringify(value)}`
}

export function AdminFormsPage() {
  const queryClient = useQueryClient()
  const [officeFilter, setOfficeFilter] = useState<string>("ALL")
  const [publishFilter, setPublishFilter] = useState<string>("ALL")
  const [submissionFilter, setSubmissionFilter] = useState<string>("ALL")

  const [inspectFormId, setInspectFormId] = useState<number | null>(null)
  const [closeTarget, setCloseTarget] = useState<FormSummaryResponse | null>(
    null
  )
  const [statusError, setStatusError] = useState<string | null>(null)
  const [reopeningFormId, setReopeningFormId] = useState<number | null>(null)

  const officesQuery = useQuery({
    queryKey: ["admin", "offices"],
    queryFn: ({ signal }) => listAdminOffices(signal),
  })

  const officeMap = useMemo(() => {
    const map = new Map<number, OfficeWithUserResponse>()
    for (const office of officesQuery.data ?? []) {
      map.set(office.id, office)
    }
    return map
  }, [officesQuery.data])

  const formsParams = useMemo(() => {
    const office_id =
      officeFilter === "ALL" ? undefined : Number(officeFilter)
    const is_published =
      publishFilter === "ALL" ? undefined : publishFilter === "PUBLISHED"
    const is_closed =
      submissionFilter === "ALL" ? undefined : submissionFilter === "CLOSED"
    return { office_id, is_published, is_closed }
  }, [officeFilter, publishFilter, submissionFilter])

  const formsQuery = useQuery({
    queryKey: ["admin", "forms", formsParams],
    queryFn: ({ signal }) => listForms(formsParams, signal),
  })

  const detailQuery = useQuery({
    queryKey: ["forms", inspectFormId],
    queryFn: ({ signal }) => {
      if (inspectFormId === null) {
        throw new Error("Missing form id")
      }
      return getFormDetail(inspectFormId, signal)
    },
    enabled: inspectFormId !== null,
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
        queryClient.invalidateQueries({ queryKey: ["admin", "forms"] }),
        queryClient.invalidateQueries({ queryKey: ["forms", updated.id] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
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
    const deptNames =
      form.target_departments && form.target_departments.length > 0
        ? form.target_departments
            .map((id) => officeMap.get(id)?.name ?? `Dept #${id}`)
            .join(", ")
        : "All Departments"
    const years =
      form.target_years && form.target_years.length > 0
        ? `Years ${form.target_years.join(", ")}`
        : "All Years"
    return `${deptNames} · ${years}`
  }

  function handleReopenForm(form: FormSummaryResponse) {
    setStatusError(null)
    setReopeningFormId(form.id)
    statusMutation.mutate({ formId: form.id, isClosed: false })
  }

  const forms = formsQuery.data ?? []
  const inspectedDetail = detailQuery.data

  const inspectedNodeMap = useMemo(() => {
    const map = new Map<number, string>()
    for (const node of inspectedDetail?.nodes ?? []) {
      if (node.node_type === "START") {
        map.set(node.id, "START")
      } else if (node.node_type === "END") {
        map.set(node.id, "END")
      } else if (node.node_type === "STUDENT_DEPARTMENT") {
        map.set(node.id, "Student's Department (Dynamic)")
      } else {
        map.set(
          node.id,
          node.office_name ?? `Office #${node.office_id ?? node.id}`
        )
      }
    }
    return map
  }, [inspectedDetail])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Forms</h1>
        <p className="text-sm text-muted-foreground">
          Inspect cross-office form schemas and workflows, and close or reopen
          published forms.
        </p>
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
            All Institutional Forms ({forms.length})
          </CardTitle>
          <CardDescription>
            Closing a published form hides it from the student catalog and
            prevents new submissions without disrupting in-flight applications.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="forms-office-filter">Issuing Office</Label>
              <Select value={officeFilter} onValueChange={setOfficeFilter}>
                <SelectTrigger id="forms-office-filter" className="w-full">
                  <SelectValue placeholder="All Offices" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Offices</SelectItem>
                  {(officesQuery.data ?? []).map((office) => (
                    <SelectItem key={office.id} value={String(office.id)}>
                      {office.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="forms-publish-filter">Publish State</Label>
              <Select value={publishFilter} onValueChange={setPublishFilter}>
                <SelectTrigger id="forms-publish-filter" className="w-full">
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
              <Label htmlFor="forms-submission-filter">Submission State</Label>
              <Select
                value={submissionFilter}
                onValueChange={setSubmissionFilter}
              >
                <SelectTrigger
                  id="forms-submission-filter"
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
                  <TableHead>Issuing Office</TableHead>
                  <TableHead>Eligibility</TableHead>
                  <TableHead>Fields</TableHead>
                  <TableHead>Lifecycle</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {forms.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="py-8 text-center text-muted-foreground"
                    >
                      No forms match the selected filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  forms.map((form) => {
                    const officeName =
                      officeMap.get(form.issued_by_office_id)?.name ??
                      `Office #${form.issued_by_office_id}`
                    return (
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
                        <TableCell>{officeName}</TableCell>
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
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setInspectFormId(form.id)}
                            >
                              <Eye className="size-3.5" />
                              Inspect
                            </Button>

                            {form.is_published ? (
                              form.is_closed ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={
                                    statusMutation.isPending &&
                                    reopeningFormId === form.id
                                  }
                                  onClick={() => handleReopenForm(form)}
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
                              )
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={inspectFormId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setInspectFormId(null)
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {inspectedDetail
                ? inspectedDetail.title
                : inspectFormId !== null
                  ? `Form #${inspectFormId}`
                  : "Inspect Form"}
            </DialogTitle>
            <DialogDescription>
              Read-only inspection of form fields, target eligibility, and
              workflow routing.
            </DialogDescription>
          </DialogHeader>

          {detailQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading form definition...
            </div>
          ) : detailQuery.isError ? (
            <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(detailQuery.error, "Failed to load form.")}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void detailQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : inspectedDetail ? (
            <div className="space-y-6">
              <section className="grid gap-3 rounded-lg border bg-muted/20 p-4 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    Issuing Office
                  </p>
                  <p className="text-sm font-medium">
                    {inspectedDetail.issued_by_office_name}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    Lifecycle Status
                  </p>
                  <div className="mt-1">
                    <FormLifecycleBadge
                      isPublished={inspectedDetail.is_published}
                      isClosed={inspectedDetail.is_closed}
                    />
                  </div>
                </div>
                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    Eligibility
                  </p>
                  <p className="text-sm">
                    {formatEligibility({
                      ...inspectedDetail,
                      field_count: inspectedDetail.fields_schema.length,
                    })}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    Created At
                  </p>
                  <p className="text-sm">
                    {formatDateTime(inspectedDetail.created_at)}
                  </p>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">
                  Form Fields ({inspectedDetail.fields_schema.length})
                </h3>
                {inspectedDetail.fields_schema.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No fields defined yet.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Label</TableHead>
                        <TableHead>Field ID</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Required</TableHead>
                        <TableHead>Options</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {inspectedDetail.fields_schema.map((field) => (
                        <TableRow key={field.id}>
                          <TableCell className="font-medium">
                            {field.label}
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {field.id}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">{field.type}</Badge>
                          </TableCell>
                          <TableCell>
                            {field.required ? "Required" : "Optional"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {field.options && field.options.length > 0
                              ? field.options.join(", ")
                              : "—"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <GitBranch className="size-4" />
                  Workflow Routing ({inspectedDetail.nodes.length} nodes,{" "}
                  {inspectedDetail.edges.length} edges)
                </h3>
                {inspectedDetail.edges.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No workflow edges configured yet.
                  </p>
                ) : (
                  <ul className="space-y-2 rounded-lg border p-3">
                    {inspectedDetail.edges.map((edge) => (
                      <li
                        key={edge.id}
                        className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-sm last:border-b-0 last:pb-0"
                      >
                        <span className="font-medium">
                          {inspectedNodeMap.get(edge.source_node_id) ??
                            `Node #${edge.source_node_id}`}{" "}
                          &rarr;{" "}
                          {inspectedNodeMap.get(edge.target_node_id) ??
                            `Node #${edge.target_node_id}`}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          Priority {edge.priority} ·{" "}
                          {formatWorkflowCondition(edge.condition)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          ) : null}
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
              stops new student submissions immediately. Existing in-flight
              applications remain active until reviewed.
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
