import { useState } from "react"
import { Download, FileText, Loader2, Upload, X } from "lucide-react"
import { toast } from "sonner"

import { downloadDocumentBlob, triggerBrowserDownload } from "@/api/documents"
import type { DocumentMetadataResponse, FormFieldSchema } from "@/api/types"
import { Button } from "@/components/ui/button"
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
import { formatFileSize, getErrorMessage } from "@/lib/format"
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  type AnswerState,
  type AnswerValue,
  type ExistingDocumentsByField,
  type FieldValidationErrors,
  type SelectedFilesMap,
} from "@/pages/student/studentFormSchema"

const SELECT_CLEAR_SENTINEL = "__CLEAR_OPTIONAL_SELECT__"

export interface DynamicFormFieldsProps {
  fieldsSchema: readonly FormFieldSchema[]
  answerState: AnswerState
  selectedFiles: SelectedFilesMap
  existingDocumentsByField?: ExistingDocumentsByField
  errors: FieldValidationErrors
  disabled?: boolean
  onAnswerChange: (fieldId: string, value: AnswerValue) => void
  onFileSelect: (fieldId: string, file: File | undefined) => void
}

export function DynamicFormFields({
  fieldsSchema,
  answerState,
  selectedFiles,
  existingDocumentsByField,
  errors,
  disabled = false,
  onAnswerChange,
  onFileSelect,
}: DynamicFormFieldsProps) {
  const [downloadingDocId, setDownloadingDocId] = useState<number | null>(null)

  async function handleDownloadExisting(doc: DocumentMetadataResponse) {
    setDownloadingDocId(doc.id)
    try {
      const { blob, filename } = await downloadDocumentBlob(doc.id)
      triggerBrowserDownload(blob, filename ?? doc.original_filename)
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to download document."))
    } finally {
      setDownloadingDocId(null)
    }
  }

  return (
    <div className="space-y-5">
      {fieldsSchema.map((field) => {
        const inputId = `student-field-${field.id}`
        const errorMsg = errors[field.id]

        if (field.type === "file") {
          const pickedFile = selectedFiles[field.id]
          const existingDoc = existingDocumentsByField?.[field.id]

          return (
            <div key={field.id} className="space-y-2 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor={inputId} className="text-sm font-medium">
                  <span>{field.label}</span>
                  {field.required ? (
                    <span className="text-destructive" aria-hidden="true">
                      *
                    </span>
                  ) : (
                    <span className="text-xs font-normal text-muted-foreground">
                      (Optional)
                    </span>
                  )}
                </Label>
                <span className="text-xs text-muted-foreground">
                  PDF, PNG, JPEG · Max 5 MB
                </span>
              </div>

              {existingDoc ? (
                <div className="flex flex-col gap-2 rounded-md border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-0.5">
                    <p className="flex items-center gap-1.5 truncate text-xs font-medium">
                      <FileText className="size-3.5 shrink-0 text-primary" />
                      <span>Current file: {existingDoc.original_filename}</span>
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {formatFileSize(existingDoc.file_size)} · Keep existing
                      or upload a replacement below
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={downloadingDocId === existingDoc.id}
                    onClick={() => void handleDownloadExisting(existingDoc)}
                  >
                    {downloadingDocId === existingDoc.id ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Download className="size-3.5" />
                    )}
                    Download
                  </Button>
                </div>
              ) : null}

              <div className="flex flex-col gap-2">
                <Input
                  id={inputId}
                  type="file"
                  accept={ALLOWED_UPLOAD_MIME_TYPES.join(",")}
                  disabled={disabled}
                  aria-invalid={Boolean(errorMsg)}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.currentTarget.value = ""
                    if (file) {
                      onFileSelect(field.id, file)
                    }
                  }}
                />

                {pickedFile ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <Upload className="size-3.5 shrink-0 text-primary" />
                      <span className="truncate font-medium">
                        {pickedFile.name}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        ({formatFileSize(pickedFile.size)})
                      </span>
                    </div>
                    {!disabled ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={`Remove ${field.label}`}
                        onClick={() => onFileSelect(field.id, undefined)}
                      >
                        <X className="size-3.5" />
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {errorMsg ? (
                <p className="text-xs text-destructive" role="alert">
                  {errorMsg}
                </p>
              ) : null}
            </div>
          )
        }

        if (field.type === "checkbox") {
          const checked = Boolean(answerState[field.id])
          return (
            <div key={field.id} className="space-y-1.5">
              <label
                htmlFor={inputId}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm hover:bg-muted/20"
              >
                <input
                  id={inputId}
                  type="checkbox"
                  disabled={disabled}
                  checked={checked}
                  onChange={(e) => onAnswerChange(field.id, e.target.checked)}
                  className="size-4 accent-primary"
                />
                <span className="font-medium">
                  {field.label}
                  {field.required ? (
                    <span className="ml-0.5 text-destructive" aria-hidden="true">
                      *
                    </span>
                  ) : null}
                </span>
              </label>
              {errorMsg ? (
                <p className="text-xs text-destructive" role="alert">
                  {errorMsg}
                </p>
              ) : null}
            </div>
          )
        }

        const strVal =
          typeof answerState[field.id] === "string"
            ? (answerState[field.id] as string)
            : ""

        if (field.type === "select") {
          const options = field.options ?? []
          return (
            <div key={field.id} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={inputId}>
                  <span>{field.label}</span>
                  {field.required ? (
                    <span className="text-destructive" aria-hidden="true">
                      *
                    </span>
                  ) : (
                    <span className="text-xs font-normal text-muted-foreground">
                      (Optional)
                    </span>
                  )}
                </Label>
                {!field.required && strVal !== "" && !disabled ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => onAnswerChange(field.id, "")}
                  >
                    Clear
                  </Button>
                ) : null}
              </div>
              <Select
                disabled={disabled}
                value={
                  strVal || (field.required ? "" : SELECT_CLEAR_SENTINEL)
                }
                onValueChange={(nextVal) =>
                  onAnswerChange(
                    field.id,
                    nextVal === SELECT_CLEAR_SENTINEL ? "" : nextVal
                  )
                }
              >
                <SelectTrigger
                  id={inputId}
                  className="w-full"
                  aria-invalid={Boolean(errorMsg)}
                >
                  <SelectValue placeholder="Select an option..." />
                </SelectTrigger>
                <SelectContent>
                  {!field.required ? (
                    <SelectItem value={SELECT_CLEAR_SENTINEL}>
                      — None selected —
                    </SelectItem>
                  ) : null}
                  {options.map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {opt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errorMsg ? (
                <p className="text-xs text-destructive" role="alert">
                  {errorMsg}
                </p>
              ) : null}
            </div>
          )
        }

        return (
          <div key={field.id} className="space-y-1.5">
            <Label htmlFor={inputId}>
              <span>{field.label}</span>
              {field.required ? (
                <span className="text-destructive" aria-hidden="true">
                  *
                </span>
              ) : (
                <span className="text-xs font-normal text-muted-foreground">
                  (Optional)
                </span>
              )}
            </Label>

            {field.type === "textarea" ? (
              <Textarea
                id={inputId}
                disabled={disabled}
                value={strVal}
                maxLength={5000}
                aria-invalid={Boolean(errorMsg)}
                onChange={(e) => onAnswerChange(field.id, e.target.value)}
              />
            ) : field.type === "number" ? (
              <Input
                id={inputId}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                value={strVal}
                aria-invalid={Boolean(errorMsg)}
                onChange={(e) => onAnswerChange(field.id, e.target.value)}
              />
            ) : field.type === "date" ? (
              <Input
                id={inputId}
                type="date"
                disabled={disabled}
                value={strVal}
                aria-invalid={Boolean(errorMsg)}
                onChange={(e) => onAnswerChange(field.id, e.target.value)}
              />
            ) : (
              <Input
                id={inputId}
                type="text"
                disabled={disabled}
                value={strVal}
                maxLength={5000}
                aria-invalid={Boolean(errorMsg)}
                onChange={(e) => onAnswerChange(field.id, e.target.value)}
              />
            )}

            {errorMsg ? (
              <p className="text-xs text-destructive" role="alert">
                {errorMsg}
              </p>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
