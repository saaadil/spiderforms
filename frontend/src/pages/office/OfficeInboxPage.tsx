import { useMemo, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { AlertCircle, CheckCircle2, Inbox, Loader2 } from "lucide-react"

import { getOfficeApplicationDetail, listOfficeInbox } from "@/api/office"
import type { ApplicationSummaryResponse } from "@/api/types"
import { useAuth } from "@/auth/useAuth"
import { ApplicationDetailDialog } from "@/components/shared/ApplicationDetailDialog"
import { PaginationBar } from "@/components/shared/PaginationBar"
import { ApplicationStatusBadge } from "@/components/shared/StatusBadge"
import { Badge } from "@/components/ui/badge"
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

export function OfficeInboxPage() {
  const { user } = useAuth()
  const [formFilter, setFormFilter] = useState<string>("ALL")
  const [offset, setOffset] = useState(0)
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null)

  const queryParams = useMemo(() => {
    const form_id = formFilter === "ALL" ? undefined : Number(formFilter)
    return {
      form_id,
      limit: PAGE_LIMIT,
      offset,
    }
  }, [formFilter, offset])

  const inboxQuery = useQuery({
    queryKey: ["office", "inbox", "list", queryParams],
    queryFn: ({ signal }) => listOfficeInbox(queryParams, signal),
    placeholderData: keepPreviousData,
  })

  const applications = inboxQuery.data?.items ?? EMPTY_APPLICATIONS
  const total = inboxQuery.data?.total ?? 0
  const isFiltered = formFilter !== "ALL"
  const { formOptions, recordSeenForms } = useStickyOfficeFormOptions(applications)

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              Review Inbox
            </h1>
            {!inboxQuery.isLoading && !inboxQuery.isError ? (
              <Badge variant="secondary">
                {isFiltered
                  ? `${total} matching`
                  : `${total} awaiting review`}
              </Badge>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            Oldest pending submissions appear first (FIFO queue) for stage
            approval, rejection, or correction requests.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Inbox className="size-4" />
              Pending Queue
            </CardTitle>
            <CardDescription>
              Select an application to review submitted answers, encrypted
              files, and record a stage decision.
            </CardDescription>
          </div>

          <div className="w-full space-y-1 sm:w-64">
            <Label htmlFor="office-inbox-form-filter">Form</Label>
            <Select
              value={formFilter}
              onValueChange={(val) => {
                recordSeenForms(applications)
                setFormFilter(val)
                setOffset(0)
              }}
            >
              <SelectTrigger id="office-inbox-form-filter" className="w-full">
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
        </CardHeader>

        <CardContent className="space-y-4">
          {inboxQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading inbox queue...
            </div>
          ) : inboxQuery.isError ? (
            <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(
                  inboxQuery.error,
                  "Failed to load office inbox."
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void inboxQuery.refetch()}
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
                    <TableHead>Submitted</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {applications.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-8 text-center text-muted-foreground"
                      >
                        {isFiltered ? (
                          <div className="flex flex-col items-center gap-2">
                            <span>No pending applications match this form.</span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                recordSeenForms(applications)
                                setFormFilter("ALL")
                                setOffset(0)
                              }}
                            >
                              Clear Filters
                            </Button>
                          </div>
                        ) : (
                          "Your inbox is clear — no submissions awaiting review."
                        )}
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
                        <TableCell className="text-xs text-muted-foreground">
                          {formatDateTime(app.submitted_at)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => setSelectedAppId(app.id)}
                          >
                            <CheckCircle2 className="size-3.5" />
                            Review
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
                onOffsetChange={(nextOffset) => {
                  recordSeenForms(applications)
                  setOffset(nextOffset)
                }}
                isFetching={
                  inboxQuery.isPlaceholderData || inboxQuery.isFetching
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
            currentOfficeId={user?.office_id ?? null}
            onActionCompleted={(updated) => {
              recordSeenForms(applications)
              const leftInbox =
                updated.status !== "IN_PROGRESS" ||
                updated.current_office_id !== (user?.office_id ?? null)
              if (leftInbox) {
                setSelectedAppId((curr) =>
                  curr === updated.id ? null : curr
                )
                if (applications.length === 1 && offset > 0) {
                  setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))
                }
              }
            }}
          />
        )}
      />
    </div>
  )
}
