import { useMemo, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { AlertCircle, ClipboardList, Eye, Loader2 } from "lucide-react"

import {
  getAdminApplicationDetail,
  listAdminApplications,
  listAdminOffices,
  listForms,
} from "@/api/admin"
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
import { useDebouncedSearch } from "@/hooks/useDebouncedSearch"
import { formatDateTime, getErrorMessage } from "@/lib/format"

const PAGE_LIMIT = 20

export function AdminApplicationsPage() {
  const [statusFilter, setStatusFilter] = useState<string>("ALL")
  const [officeFilter, setOfficeFilter] = useState<string>("ALL")
  const [formFilter, setFormFilter] = useState<string>("ALL")
  const [offset, setOffset] = useState(0)

  const { searchInput, debouncedSearch, setSearchInput } = useDebouncedSearch({
    delayMs: 300,
    onSettled: () => setOffset(0),
  })

  const [selectedApplicationId, setSelectedApplicationId] = useState<
    number | null
  >(null)
  const [detailOpen, setDetailOpen] = useState(false)

  const officesQuery = useQuery({
    queryKey: ["admin", "offices"],
    queryFn: ({ signal }) => listAdminOffices(signal),
  })

  const formsFilterQuery = useQuery({
    queryKey: ["admin", "forms", "filter-options"],
    queryFn: ({ signal }) => listForms({}, signal),
  })

  const queryParams = useMemo(() => {
    const status =
      statusFilter === "ALL" ? undefined : (statusFilter as ApplicationStatus)
    const office_id =
      officeFilter === "ALL" ? undefined : Number(officeFilter)
    const form_id = formFilter === "ALL" ? undefined : Number(formFilter)
    const search = debouncedSearch.trim() || undefined
    return {
      status,
      office_id,
      form_id,
      search,
      limit: PAGE_LIMIT,
      offset,
    }
  }, [statusFilter, officeFilter, formFilter, debouncedSearch, offset])

  const applicationsQuery = useQuery({
    queryKey: ["admin", "applications", queryParams],
    queryFn: ({ signal }) => listAdminApplications(queryParams, signal),
    placeholderData: keepPreviousData,
  })

  const applications = applicationsQuery.data?.items ?? []
  const total = applicationsQuery.data?.total ?? 0

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Applications</h1>
        <p className="text-sm text-muted-foreground">
          Audit every student submission across offices, inspect form responses,
          and preview or download encrypted attachments.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="size-4" />
            Global Applications Audit
          </CardTitle>
          <CardDescription>
            Filter by workflow status, involved office, form template, or student
            search terms.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="apps-search">Search Applications</Label>
              <Input
                id="apps-search"
                placeholder="Student name, roll, email, or form..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="apps-status-filter">Status</Label>
              <Select
                value={statusFilter}
                onValueChange={(val) => {
                  setStatusFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="apps-status-filter" className="w-full">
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
              <Label htmlFor="apps-office-filter">Office</Label>
              <Select
                value={officeFilter}
                onValueChange={(val) => {
                  setOfficeFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="apps-office-filter" className="w-full">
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
              <Label htmlFor="apps-form-filter">Form</Label>
              <Select
                value={formFilter}
                onValueChange={(val) => {
                  setFormFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="apps-form-filter" className="w-full">
                  <SelectValue placeholder="All Forms" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Forms</SelectItem>
                  {(formsFilterQuery.data ?? []).map((form) => (
                    <SelectItem key={form.id} value={String(form.id)}>
                      {form.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {applicationsQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading applications...
            </div>
          ) : applicationsQuery.isError ? (
            <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(
                  applicationsQuery.error,
                  "Failed to load applications."
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void applicationsQuery.refetch()}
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
                        No applications match the selected filters.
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
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setSelectedApplicationId(app.id)
                              setDetailOpen(true)
                            }}
                          >
                            <Eye className="size-3.5" />
                            View Details
                          </Button>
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
                  applicationsQuery.isPlaceholderData ||
                  applicationsQuery.isFetching
                }
              />
            </>
          )}
        </CardContent>
      </Card>

      <ApplicationDetailDialog
        applicationId={selectedApplicationId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        queryKeyPrefix={["admin", "application-detail"]}
        fetchDetail={getAdminApplicationDetail}
      />
    </div>
  )
}
