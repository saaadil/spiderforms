import { ChevronLeft, ChevronRight } from "lucide-react"

import { Button } from "@/components/ui/button"

export interface PaginationBarProps {
  total: number
  limit: number
  offset: number
  onOffsetChange: (nextOffset: number) => void
  isFetching?: boolean
}

export function PaginationBar({
  total,
  limit,
  offset,
  onOffsetChange,
  isFetching = false,
}: PaginationBarProps) {
  const safeLimit = Math.max(1, limit)
  const totalPages = Math.max(1, Math.ceil(total / safeLimit))
  const currentPage =
    total === 0 ? 1 : Math.min(totalPages, Math.floor(offset / safeLimit) + 1)

  const rangeText =
    total === 0
      ? "0 results"
      : `Showing ${Math.min(offset + 1, total)}–${Math.min(offset + safeLimit, total)} of ${total}`

  const canGoPrev = offset > 0 && !isFetching
  const canGoNext = offset + safeLimit < total && !isFetching

  return (
    <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {rangeText}
        {isFetching ? " · Updating..." : ""}
      </p>

      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          Page {currentPage} of {totalPages}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canGoPrev}
          onClick={() => onOffsetChange(Math.max(0, offset - safeLimit))}
        >
          <ChevronLeft className="size-4" />
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canGoNext}
          onClick={() => onOffsetChange(offset + safeLimit)}
        >
          Next
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}
