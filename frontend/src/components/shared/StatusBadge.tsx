import type { ApplicationHistoryAction, ApplicationStatus } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { cn } from "cn"

const APPLICATION_STATUS_CONFIG: Record<
  ApplicationStatus,
  { label: string; className: string }
> = {
  IN_PROGRESS: {
    label: "In Progress",
    className:
      "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  CORRECTION_REQUIRED: {
    label: "Correction Required",
    className:
      "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  APPROVED: {
    label: "Approved",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  REJECTED: {
    label: "Rejected",
    className:
      "border-destructive/30 bg-destructive/10 text-destructive dark:bg-destructive/20",
  },
}

const HISTORY_ACTION_CONFIG: Record<
  ApplicationHistoryAction,
  { label: string; className: string }
> = {
  SUBMITTED: {
    label: "Submitted",
    className:
      "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  APPROVED: {
    label: "Approved",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  REJECTED: {
    label: "Rejected",
    className:
      "border-destructive/30 bg-destructive/10 text-destructive dark:bg-destructive/20",
  },
  CORRECTION_REQUESTED: {
    label: "Correction Requested",
    className:
      "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  RESUBMITTED: {
    label: "Resubmitted",
    className:
      "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  },
}

export function ApplicationStatusBadge({
  status,
  className,
}: {
  status: ApplicationStatus
  className?: string
}) {
  const config = APPLICATION_STATUS_CONFIG[status]
  return (
    <Badge variant="outline" className={cn(config.className, className)}>
      {config.label}
    </Badge>
  )
}

export function ActiveStatusBadge({
  isActive,
  className,
}: {
  isActive: boolean
  className?: string
}) {
  return (
    <Badge
      variant="outline"
      className={cn(
        isActive
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : "border-border bg-muted text-muted-foreground",
        className
      )}
    >
      {isActive ? "Active" : "Inactive"}
    </Badge>
  )
}

export function FormLifecycleBadge({
  isPublished,
  isClosed,
  className,
}: {
  isPublished: boolean
  isClosed: boolean
  className?: string
}) {
  if (!isPublished) {
    return (
      <Badge
        variant="outline"
        className={cn(
          "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
          className
        )}
      >
        Draft
      </Badge>
    )
  }

  if (isClosed) {
    return (
      <Badge
        variant="outline"
        className={cn(
          "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
          className
        )}
      >
        Closed
      </Badge>
    )
  }

  return (
    <Badge
      variant="outline"
      className={cn(
        "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        className
      )}
    >
      Published
    </Badge>
  )
}

export function HistoryActionBadge({
  action,
  className,
}: {
  action: ApplicationHistoryAction
  className?: string
}) {
  const config = HISTORY_ACTION_CONFIG[action]
  return (
    <Badge variant="outline" className={cn(config.className, className)}>
      {config.label}
    </Badge>
  )
}
