import { useEffect, useMemo, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  Download,
  Eye,
  FileText,
  History,
  Loader2,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { downloadDocumentBlob, triggerBrowserDownload } from "@/api/documents"
import type {
  ApplicationDetailResponse,
  DocumentMetadataResponse,
} from "@/api/types"
import {
  ApplicationStatusBadge,
  HistoryActionBadge,
} from "@/components/shared/StatusBadge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { formatDateTime, formatFileSize, getErrorMessage } from "@/lib/format"

export interface ApplicationDetailDialogProps {
  applicationId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
  queryKeyPrefix: readonly unknown[]
  fetchDetail: (
    id: number,
    signal?: AbortSignal
  ) => Promise<ApplicationDetailResponse>
  footerActions?: (detail: ApplicationDetailResponse) => ReactNode
  extraContent?: (detail: ApplicationDetailResponse) => ReactNode
}

interface PreviewTarget {
  applicationId: number
  doc: DocumentMetadataResponse
}

interface PreviewAsset {
  applicationId: number
  docId: number
  url: string
  mimeType: string
  filename: string
}

function isPreviewableMimeType(mimeType: string): boolean {
  return mimeType === "application/pdf" || mimeType.startsWith("image/")
}

function formatAnswerValue(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    return "—"
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No"
  }
  if (typeof value === "number") {
    return String(value)
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map(String).join(", ") : "—"
  }
  if (typeof value === "object") {
    return JSON.stringify(value)
  }
  return String(value)
}

export function ApplicationDetailDialog({
  applicationId,
  open,
  onOpenChange,
  queryKeyPrefix,
  fetchDetail,
  footerActions,
  extraContent,
}: ApplicationDetailDialogProps) {
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const [previewAsset, setPreviewAsset] = useState<PreviewAsset | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [downloadingDocId, setDownloadingDocId] = useState<number | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  const detailQuery = useQuery({
    queryKey: [...queryKeyPrefix, applicationId],
    queryFn: ({ signal }) => {
      if (applicationId === null) {
        throw new Error("Missing application id")
      }
      return fetchDetail(applicationId, signal)
    },
    enabled: open && applicationId !== null,
  })

  const activePreviewDoc =
    open && applicationId !== null && previewTarget?.applicationId === applicationId
      ? previewTarget.doc
      : null

  useEffect(() => {
    if (!open || applicationId === null || !activePreviewDoc) {
      return
    }

    const controller = new AbortController()
    let objectUrl: string | null = null
    let cancelled = false

    void downloadDocumentBlob(activePreviewDoc.id, {
      inline: true,
      signal: controller.signal,
    })
      .then(({ blob }) => {
        if (cancelled || controller.signal.aborted) {
          return
        }
        const mimeType =
          activePreviewDoc.mime_type || blob.type || "application/octet-stream"
        const typedBlob =
          blob.type === mimeType ? blob : new Blob([blob], { type: mimeType })
        objectUrl = URL.createObjectURL(typedBlob)
        setPreviewAsset({
          applicationId,
          docId: activePreviewDoc.id,
          url: objectUrl,
          mimeType,
          filename: activePreviewDoc.original_filename,
        })
        setPreviewError(null)
        setPreviewLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) {
          return
        }
        if (err instanceof DOMException && err.name === "AbortError") {
          return
        }
        setPreviewError(getErrorMessage(err, "Failed to load document preview."))
        setPreviewLoading(false)
      })

    return () => {
      cancelled = true
      controller.abort()
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
        objectUrl = null
      }
    }
  }, [open, applicationId, activePreviewDoc])

  const activePreviewAsset =
    open &&
    applicationId !== null &&
    activePreviewDoc !== null &&
    previewAsset?.applicationId === applicationId &&
    previewAsset?.docId === activePreviewDoc.id
      ? previewAsset
      : null

  const sortedHistory = useMemo(() => {
    const entries = detailQuery.data?.history ?? []
    return [...entries].sort((a, b) => {
      const timeDiff =
        new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      if (Number.isFinite(timeDiff) && timeDiff !== 0) {
        return timeDiff
      }
      return a.id - b.id
    })
  }, [detailQuery.data])

  const answerRows = useMemo(() => {
    const detail = detailQuery.data
    if (!detail) return []

    const docsByField = new Map<string, DocumentMetadataResponse[]>()
    for (const doc of detail.documents) {
      const existing = docsByField.get(doc.field_id) ?? []
      existing.push(doc)
      docsByField.set(doc.field_id, existing)
    }

    const seenKeys = new Set<string>()
    const rows: Array<{ id: string; label: string; value: string }> = []

    for (const field of detail.fields_schema) {
      seenKeys.add(field.id)
      if (field.type === "file") {
        const docs = docsByField.get(field.id) ?? []
        rows.push({
          id: field.id,
          label: field.label,
          value:
            docs.length > 0
              ? docs.map((d) => d.original_filename).join(", ")
              : "No file uploaded",
        })
      } else {
        rows.push({
          id: field.id,
          label: field.label,
          value: formatAnswerValue(detail.answers[field.id]),
        })
      }
    }

    for (const [key, val] of Object.entries(detail.answers ?? {})) {
      if (!seenKeys.has(key)) {
        rows.push({
          id: key,
          label: key,
          value: formatAnswerValue(val),
        })
      }
    }

    return rows
  }, [detailQuery.data])

  function resetPreviewState() {
    setPreviewTarget(null)
    setPreviewAsset(null)
    setPreviewLoading(false)
    setPreviewError(null)
    setDownloadError(null)
  }

  function handleDialogOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      resetPreviewState()
    }
    onOpenChange(nextOpen)
  }

  function handleStartPreview(doc: DocumentMetadataResponse) {
    if (applicationId === null) return
    setPreviewError(null)
    setPreviewLoading(true)
    setPreviewTarget({ applicationId, doc })
  }

  function handleClosePreview() {
    setPreviewTarget(null)
    setPreviewAsset(null)
    setPreviewLoading(false)
    setPreviewError(null)
  }

  async function handleDownloadDocument(doc: DocumentMetadataResponse) {
    setDownloadError(null)
    setDownloadingDocId(doc.id)
    try {
      const { blob, filename } = await downloadDocumentBlob(doc.id)
      triggerBrowserDownload(blob, filename ?? doc.original_filename)
    } catch (err: unknown) {
      const message = getErrorMessage(err, "Failed to download document.")
      setDownloadError(message)
      toast.error(message)
    } finally {
      setDownloadingDocId(null)
    }
  }

  const detail = detailQuery.data
  const extraSlot = detail ? extraContent?.(detail) : null
  const footerContent = detail ? footerActions?.(detail) : null

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {detail
              ? `Application #${detail.id} — ${detail.form_title}`
              : applicationId !== null
                ? `Application #${applicationId}`
                : "Application Details"}
          </DialogTitle>
          <DialogDescription>
            Submitted responses, encrypted attachments, and complete audit
            history.
          </DialogDescription>
        </DialogHeader>

        {detailQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Loading application details...
          </div>
        ) : detailQuery.isError ? (
          <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="size-4 shrink-0" />
              {getErrorMessage(
                detailQuery.error,
                "Failed to load application details."
              )}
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
        ) : detail ? (
          <div className="space-y-6">
            <section className="grid gap-3 rounded-lg border bg-muted/20 p-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Student
                </p>
                <p className="text-sm font-medium">{detail.student_name}</p>
                <p className="text-xs text-muted-foreground">
                  Roll: {detail.student_roll_number ?? "—"}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Status
                </p>
                <div className="mt-1">
                  <ApplicationStatusBadge status={detail.status} />
                </div>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Current Stage
                </p>
                <p className="text-sm font-medium">
                  {detail.current_office_name ?? "Completed / None"}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Submitted At
                </p>
                <p className="text-sm">{formatDateTime(detail.submitted_at)}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Completed At
                </p>
                <p className="text-sm">{formatDateTime(detail.completed_at)}</p>
              </div>
            </section>

            <section className="space-y-3">
              <h3 className="text-sm font-semibold">Submitted Answers</h3>
              {answerRows.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No answers recorded.
                </p>
              ) : (
                <dl className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2">
                  {answerRows.map((row) => (
                    <div key={row.id} className="space-y-0.5">
                      <dt className="text-xs font-medium text-muted-foreground">
                        {row.label}
                      </dt>
                      <dd className="text-sm break-words">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>

            <section className="space-y-3">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <FileText className="size-4" />
                Encrypted Documents ({detail.documents.length})
              </h3>

              {downloadError ? (
                <p className="text-xs text-destructive" role="alert">
                  {downloadError}
                </p>
              ) : null}

              {detail.documents.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No documents uploaded.
                </p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {detail.documents.map((doc) => {
                    const canPreview = isPreviewableMimeType(doc.mime_type)
                    const isPreviewingThis = activePreviewDoc?.id === doc.id
                    return (
                      <li
                        key={doc.id}
                        className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="truncate text-sm font-medium">
                            {doc.original_filename}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {doc.mime_type} · {formatFileSize(doc.file_size)} ·{" "}
                            {formatDateTime(doc.uploaded_at)}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            type="button"
                            variant={isPreviewingThis ? "secondary" : "outline"}
                            size="sm"
                            disabled={!canPreview}
                            title={
                              canPreview
                                ? "Preview document inline"
                                : "Preview unavailable for this file type"
                            }
                            onClick={() => handleStartPreview(doc)}
                          >
                            <Eye className="size-4" />
                            Preview
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={downloadingDocId === doc.id}
                            onClick={() => void handleDownloadDocument(doc)}
                          >
                            {downloadingDocId === doc.id ? (
                              <Loader2 className="size-4 animate-spin" />
                            ) : (
                              <Download className="size-4" />
                            )}
                            Download
                          </Button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}

              {activePreviewDoc ? (
                <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        Preview: {activePreviewDoc.original_filename}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {activePreviewDoc.mime_type}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleClosePreview}
                    >
                      <X className="size-4" />
                      Close Preview
                    </Button>
                  </div>

                  {previewLoading && !activePreviewAsset ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" />
                      Loading preview...
                    </div>
                  ) : previewError ? (
                    <div
                      className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
                      role="alert"
                    >
                      {previewError}
                    </div>
                  ) : activePreviewAsset ? (
                    activePreviewAsset.mimeType.startsWith("image/") ? (
                      <img
                        src={activePreviewAsset.url}
                        alt={activePreviewAsset.filename}
                        className="max-h-[420px] w-full rounded-md border bg-background object-contain"
                      />
                    ) : (
                      <iframe
                        src={activePreviewAsset.url}
                        title={activePreviewAsset.filename}
                        className="h-[460px] w-full rounded-md border bg-background"
                      />
                    )
                  ) : null}
                </div>
              ) : null}
            </section>

            <section className="space-y-3">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <History className="size-4" />
                Audit History ({sortedHistory.length})
              </h3>
              {sortedHistory.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No history events recorded.
                </p>
              ) : (
                <ol className="space-y-3 rounded-lg border p-4">
                  {sortedHistory.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex flex-col gap-1 border-b pb-3 last:border-b-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <HistoryActionBadge action={entry.action} />
                          <span className="text-sm font-medium">
                            {entry.actor_name}
                          </span>
                          {entry.stage_office_name ? (
                            <span className="text-xs text-muted-foreground">
                              at {entry.stage_office_name}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {formatDateTime(entry.timestamp)}
                        </span>
                      </div>
                      {entry.comment ? (
                        <p className="text-sm text-muted-foreground">
                          &ldquo;{entry.comment}&rdquo;
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {extraSlot}

            {footerContent ? (
              <DialogFooter>{footerContent}</DialogFooter>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
