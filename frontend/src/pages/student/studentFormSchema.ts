import type { FileUploadItem } from "@/api/student"
import type { DocumentMetadataResponse, FormFieldSchema } from "@/api/types"

export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 // 5 MB
export const MAX_TEXT_LENGTH = 5000
export const MAX_RESUBMIT_COMMENT_LENGTH = 2000

export const ALLOWED_UPLOAD_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
] as const

export type AnswerValue = string | boolean
export type AnswerState = Record<string, AnswerValue>
export type SelectedFilesMap = Record<string, File | undefined>
export type ExistingDocumentsByField = Record<
  string,
  DocumentMetadataResponse | undefined
>
export type FieldValidationErrors = Record<string, string>

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseStrictNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === "") {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export function isValidCalendarDate(raw: string): boolean {
  const trimmed = raw.trim()
  const match = CALENDAR_DATE_PATTERN.exec(trimmed)
  if (!match) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const utc = new Date(Date.UTC(year, month - 1, day))
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  )
}

export function createInitialAnswerState(
  fieldsSchema: readonly FormFieldSchema[],
  existingAnswers?: Record<string, unknown>
): AnswerState {
  const state: AnswerState = {}
  for (const field of fieldsSchema) {
    if (field.type === "file") {
      continue
    }
    const existing = existingAnswers?.[field.id]
    if (field.type === "checkbox") {
      state[field.id] = Boolean(existing)
    } else if (field.type === "number") {
      state[field.id] =
        existing !== undefined && existing !== null ? String(existing) : ""
    } else {
      state[field.id] = typeof existing === "string" ? existing : ""
    }
  }
  return state
}

export function indexDocumentsByField(
  documents: readonly DocumentMetadataResponse[]
): ExistingDocumentsByField {
  const mapped: ExistingDocumentsByField = {}
  for (const doc of documents) {
    mapped[doc.field_id] = doc
  }
  return mapped
}

export function validateStudentFormSubmission({
  fieldsSchema,
  answerState,
  selectedFiles,
  existingDocumentsByField,
}: {
  fieldsSchema: readonly FormFieldSchema[]
  answerState: AnswerState
  selectedFiles: SelectedFilesMap
  existingDocumentsByField?: ExistingDocumentsByField
}): FieldValidationErrors {
  const errors: FieldValidationErrors = {}

  for (const field of fieldsSchema) {
    if (field.type === "file") {
      const selectedFile = selectedFiles[field.id]
      const existingDoc = existingDocumentsByField?.[field.id]

      if (selectedFile) {
        if (selectedFile.size === 0) {
          errors[field.id] = "Uploaded file cannot be empty (0 bytes)."
        } else if (selectedFile.size > MAX_FILE_SIZE_BYTES) {
          errors[field.id] = "File exceeds maximum size of 5 MB."
        } else if (
          selectedFile.type &&
          !(ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(
            selectedFile.type
          )
        ) {
          errors[field.id] = "Only PDF, PNG, and JPEG files are allowed."
        }
      } else if (field.required && !existingDoc) {
        errors[field.id] = "Please upload a file for this required field."
      }
      continue
    }

    const rawVal = answerState[field.id]

    if (field.type === "checkbox") {
      if (typeof rawVal !== "boolean") {
        errors[field.id] = "Checkbox value must be boolean."
      }
      continue
    }

    const strVal = typeof rawVal === "string" ? rawVal : ""
    const trimmed = strVal.trim()

    if (field.type === "number") {
      if (trimmed === "") {
        if (field.required) {
          errors[field.id] = "This number field is required."
        }
      } else if (parseStrictNumber(trimmed) === null) {
        errors[field.id] = "Enter a valid finite number."
      }
      continue
    }

    if (field.type === "select") {
      const allowedOptions = field.options ?? []
      if (trimmed === "") {
        if (field.required) {
          errors[field.id] = "Please select an option."
        }
      } else if (!allowedOptions.includes(trimmed)) {
        errors[field.id] = "Please choose one of the valid options."
      }
      continue
    }

    if (field.type === "date") {
      if (trimmed === "") {
        if (field.required) {
          errors[field.id] = "Please enter a date."
        }
      } else if (!isValidCalendarDate(trimmed)) {
        errors[field.id] = "Enter a valid calendar date (YYYY-MM-DD)."
      }
      continue
    }

    // text / textarea
    if (trimmed === "") {
      if (field.required) {
        errors[field.id] = "This field is required."
      }
    } else if (trimmed.length > MAX_TEXT_LENGTH) {
      errors[field.id] =
        `Response must be at most ${MAX_TEXT_LENGTH} characters.`
    }
  }

  return errors
}

export function buildSubmissionPayload({
  fieldsSchema,
  answerState,
  selectedFiles,
}: {
  fieldsSchema: readonly FormFieldSchema[]
  answerState: AnswerState
  selectedFiles: SelectedFilesMap
}): {
  answers: Record<string, unknown>
  files: FileUploadItem[]
} {
  const answers: Record<string, unknown> = {}
  const files: FileUploadItem[] = []

  for (const field of fieldsSchema) {
    if (field.type === "file") {
      const selected = selectedFiles[field.id]
      if (selected) {
        files.push({ fieldId: field.id, file: selected })
      }
      continue
    }

    const rawVal = answerState[field.id]

    if (field.type === "checkbox") {
      answers[field.id] = Boolean(rawVal)
      continue
    }

    const strVal = typeof rawVal === "string" ? rawVal : ""

    if (field.type === "number") {
      const parsed = parseStrictNumber(strVal)
      if (parsed !== null) {
        answers[field.id] = parsed
      }
      continue
    }

    const trimmed = strVal.trim()
    if (trimmed !== "") {
      answers[field.id] = trimmed
    }
  }

  return { answers, files }
}
