import { useMemo, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Eye,
  Loader2,
} from "lucide-react"

import {
  getOfficeApplicationDetail,
  listOfficeApplications,
} from "@/api/office"
import type {
  ApplicationStatus,
  ApplicationSummaryResponse,
} from "@/api/types"
import { useAuth } from "@/auth/useAuth"
import { ApplicationDetailDialog } from "@/components/shared/ApplicationDetailDialog"
import { PaginationBar } from "@/components/shared/PaginationBar"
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
import { OfficeActionPanel } from "@/pages/office/OfficeActionPanel"
import { useStickyOfficeFormOptions } from "@/pages/office/useStickyOfficeFormOptions"

const PAGE_LIMIT = 20
const EMPTY_APPLICATIONS: readonly ApplicationSummaryResponse[] = []

export function OfficeApplicationsPage() {
  const { user } = useAuth()
  const [statusFilter, setStatusFilter] = useState<string>("ALL")
  const [formFilter, setFormFilter] = useState<string>("ALL")
  const [offset, setOffset] = useState(0)
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null)

  const queryParams = useMemo(() => {
    const status =
      statusFilter === "ALL" ? undefined : (statusFilter as ApplicationStatus)
    const form_id = formFilter === "ALL" ? undefined : Number(formFilter)
    return {
      status,
      form_id,
      limit: PAGE_LIMIT,
      offset,
    }
  }, [statusFilter, formFilter, offset])

  const appsQuery = useQuery({
    queryKey: ["office", "applications", "list", queryParams],
    queryFn: ({ signal }) => listOfficeApplications(queryParams, signal),
    placeholderData: keepPreviousData,
  })

  const applications = appsQuery.data?.items ?? EMPTY_APPLICATIONS
  const total = appsQuery.data?.total ?? 0
  const hasFilters = statusFilter !== "ALL" || formFilter !== "ALL"
  const currentOfficeId = user?.office_id ?? null
  const { formOptions, recordSeenForms } = useStickyOfficeFormOptions(applications)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Application Archive
        </h1>
        <p className="text-sm text-muted-foreground">
          Browse all applications issued by or routed through your office,
          newest submissions first.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardList className="size-4" />
              Office Applications
            </CardTitle>
            <CardDescription>
              Review stages assigned to your office or inspect finalized and
              downstream records.
            </CardDescription>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="office-apps-status-filter">Status</Label>
              <Select
                value={statusFilter}
                onValueChange={(val) => {
                  recordSeenForms(applications)
                  setStatusFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="office-apps-status-filter" className="w-full sm:w-48">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Statuses</SelectItem>
                  <SelectItem value="IN_PROGRESS">In Progress</SelectItem>
                  <SelectItem value="CORRECTION_REQUIRED">
                    Correction Required
                  </SelectItem>
                  <SelectItem value="APPROVED">Approved</SelectItem>
                  <SelectItem value="REJECTED">Rejected</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="office-apps-form-filter">Form</Label>
              <Select
                value={formFilter}
                onValueChange={(val) => {
                  recordSeenForms(applications)
                  setFormFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="office-apps-form-filter" className="w-full sm:w-56">
                  <SelectValue placeholder="All Forms" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Forms</SelectItem>
                  {formOptions.map((opt) => (
                    <SelectItem key={opt.id} value={String(opt.id)}>
                      {opt.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {appsQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading applications...
            </div>
          ) : appsQuery.isError ? (
            <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(
                  appsQuery.error,
                  "Failed to load office applications."
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void appsQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>ID</TableHead>
                    <TableHead>Form</TableHead>
                    <TableHead>Student</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Current Stage</TableHead>
                    <TableHead>Submitted</TableHead>
                    <TableHead>Completed</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {applications.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={8}
                        className="py-8 text-center text-muted-foreground"
                      >
                        {hasFilters ? (
                          <div className="flex flex-col items-center gap-2">
                            <span>No applications match the active filters.</span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                recordSeenForms(applications)
                                setStatusFilter("ALL")
                                setFormFilter("ALL")
                                setOffset(0)
                              }}
                            >
                              Clear Filters
                            </Button>
                          </div>
                        ) : (
                          "No applications recorded for your office yet."
                        )}
                      </TableCell>
                    </TableRow>
                  ) : (
                    applications.map((app) => {
                      const canReviewRow =
                        app.status === "IN_PROGRESS" &&
                        currentOfficeId !== null &&
                        app.current_office_id === currentOfficeId
                      return (
                        <TableRow key={app.id}>
                          <TableCell className="font-mono text-xs">
                            #{app.id}
                          </TableCell>
                          <TableCell className="font-medium">
                            {app.form_title}
                          </TableCell>
                          <TableCell>
                            <div>
                              <p className="font-medium">{app.student_name}</p>
                              <p className="text-xs text-muted-foreground">
                                {app.student_roll_number ?? "—"}
                              </p>
                            </div>
                          </TableCell>
                          <TableCell>
                            <ApplicationStatusBadge status={app.status} />
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {app.current_office_name ?? "Completed / None"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {formatDateTime(app.submitted_at)}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {formatDateTime(app.completed_at)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant={canReviewRow ? "default" : "outline"}
                              onClick={() => setSelectedAppId(app.id)}
                            >
                              {canReviewRow ? (
                                <>
                                  <CheckCircle2 className="size-3.5" />
                                  Review
                                </>
                              ) : (
                                <>
                                  <Eye className="size-3.5" />
                                  Inspect
                                </>
                              )}
                            </Button>
                          </TableCell>
                        </TableRow>
                      )
                    })
                  )}
                </TableBody>
              </Table>

              <PaginationBar
                total={total}
                limit={PAGE_LIMIT}
                offset={offset}
                onOffsetChange={(nextOffset) => {
                  recordSeenForms(applications)
                  setOffset(nextOffset)
                }}
                isFetching={
                  appsQuery.isPlaceholderData || appsQuery.isFetching
                }
              />
            </>
          )}
        </CardContent>
      </Card>

      <ApplicationDetailDialog
        applicationId={selectedAppId}
        open={selectedAppId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setSelectedAppId(null)
          }
        }}
        queryKeyPrefix={["office", "applications", "detail"]}
        fetchDetail={getOfficeApplicationDetail}
        extraContent={(detail) => (
          <OfficeActionPanel
            key={`${detail.id}-${detail.current_node_id ?? "done"}-${detail.status}`}
            detail={detail}
            currentOfficeId={currentOfficeId}
            onActionCompleted={() => recordSeenForms(applications)}
          />
        )}
      />
    </div>
  )
}
