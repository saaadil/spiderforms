import { useMemo, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  ClipboardList,
  Eye,
  Loader2,
  RotateCcw,
} from "lucide-react"
import { Link, useSearchParams } from "react-router"

import {
  getStudentApplicationDetail,
  listStudentApplications,
} from "@/api/student"
import type { ApplicationStatus } from "@/api/types"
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

const PAGE_LIMIT = 20

function parsePositiveInt(raw: string | null): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function StudentApplicationsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [statusFilter, setStatusFilter] = useState<string>("ALL")
  const [offset, setOffset] = useState(0)
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null)

  const urlOpenId = parsePositiveInt(searchParams.get("open"))
  const activeDialogId = selectedAppId ?? urlOpenId
  const dialogOpen = activeDialogId !== null

  const queryParams = useMemo(() => {
    const status =
      statusFilter === "ALL" ? undefined : (statusFilter as ApplicationStatus)
    return {
      status,
      limit: PAGE_LIMIT,
      offset,
    }
  }, [statusFilter, offset])

  const appsQuery = useQuery({
    queryKey: ["student", "applications", "list", queryParams],
    queryFn: ({ signal }) => listStudentApplications(queryParams, signal),
    placeholderData: keepPreviousData,
  })

  function handleDialogOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setSelectedAppId(null)
      if (searchParams.has("open")) {
        const nextParams = new URLSearchParams(searchParams)
        nextParams.delete("open")
        setSearchParams(nextParams, { replace: true })
      }
    }
  }

  const applications = appsQuery.data?.items ?? []
  const total = appsQuery.data?.total ?? 0

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            My Applications
          </h1>
          <p className="text-sm text-muted-foreground">
            Track review stages, respond to correction requests, and inspect
            submitted documents.
          </p>
        </div>

        <Button asChild variant="outline">
          <Link to="/student/forms">Browse Forms</Link>
        </Button>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardList className="size-4" />
              Submitted Applications
            </CardTitle>
            <CardDescription>
              Applications awaiting your update are highlighted under Correction
              Required.
            </CardDescription>
          </div>

          <div className="w-full space-y-1 sm:w-56">
            <Label htmlFor="student-apps-status-filter">Status</Label>
            <Select
              value={statusFilter}
              onValueChange={(val) => {
                setStatusFilter(val)
                setOffset(0)
              }}
            >
              <SelectTrigger id="student-apps-status-filter" className="w-full">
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
                  "Failed to load applications."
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
                        colSpan={7}
                        className="py-8 text-center text-muted-foreground"
                      >
                        No applications found.
                      </TableCell>
                    </TableRow>
                  ) : (
                    applications.map((app) => (
                      <TableRow key={app.id}>
                        <TableCell className="font-mono text-xs">
                          #{app.id}
                        </TableCell>
                        <TableCell className="font-medium">
                          {app.form_title}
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
                          <div className="flex items-center justify-end gap-2">
                            {app.status === "CORRECTION_REQUIRED" ? (
                              <Button asChild size="sm">
                                <Link
                                  to={`/student/applications/${app.id}/resubmit`}
                                >
                                  <RotateCcw className="size-3.5" />
                                  Fix &amp; Resubmit
                                </Link>
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setSelectedAppId(app.id)}
                            >
                              <Eye className="size-3.5" />
                              Inspect
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>

              <PaginationBar
                total={total}
                limit={PAGE_LIMIT}
                offset={offset}
                onOffsetChange={setOffset}
                isFetching={
                  appsQuery.isPlaceholderData || appsQuery.isFetching
                }
              />
            </>
          )}
        </CardContent>
      </Card>

      <ApplicationDetailDialog
        applicationId={activeDialogId}
        open={dialogOpen}
        onOpenChange={handleDialogOpenChange}
        queryKeyPrefix={["student", "applications", "detail"]}
        fetchDetail={getStudentApplicationDetail}
        footerActions={(detail) =>
          detail.status === "CORRECTION_REQUIRED" ? (
            <Button asChild>
              <Link to={`/student/applications/${detail.id}/resubmit`}>
                <RotateCcw className="size-4" />
                Fix &amp; Resubmit
              </Link>
            </Button>
          ) : null
        }
      />
    </div>
  )
}
