import { describe, expect, it } from "vitest"

import type { DocumentMetadataResponse, FormFieldSchema } from "@/api/types"
import {
  MAX_FILE_SIZE_BYTES,
  MAX_TEXT_LENGTH,
  buildSubmissionPayload,
  createInitialAnswerState,
  indexDocumentsByField,
  isValidCalendarDate,
  parseStrictNumber,
  validateStudentFormSubmission,
} from "@/pages/student/studentFormSchema"

const FULL_SCHEMA: FormFieldSchema[] = [
  { id: "title", label: "Short Title", type: "text", required: true },
  { id: "notes", label: "Optional Notes", type: "textarea", required: false },
  { id: "amount", label: "Amount", type: "number", required: true },
  {
    id: "opt_score",
    label: "Optional Score",
    type: "number",
    required: false,
  },
  {
    id: "category",
    label: "Category",
    type: "select",
    required: true,
    options: ["Standard", "Urgent"],
  },
  { id: "agree", label: "Declaration", type: "checkbox", required: true },
  { id: "travel_date", label: "Travel Date", type: "date", required: true },
  { id: "receipt", label: "Receipt PDF", type: "file", required: true },
]

describe("studentFormSchema", () => {
  it("preserves numeric zero in createInitialAnswerState and parses strict numbers/dates", () => {
    const initial = createInitialAnswerState(FULL_SCHEMA, {
      amount: 0,
      agree: false,
      title: "Claim",
    })
    expect(initial.amount).toBe("0")
    expect(initial.opt_score).toBe("")
    expect(initial.agree).toBe(false)
    expect(initial.title).toBe("Claim")
    expect("receipt" in initial).toBe(false)

    expect(parseStrictNumber("")).toBeNull()
    expect(parseStrictNumber("  ")).toBeNull()
    expect(parseStrictNumber("NaN")).toBeNull()
    expect(parseStrictNumber("Infinity")).toBeNull()
    expect(parseStrictNumber("0")).toBe(0)
    expect(parseStrictNumber("125.5")).toBe(125.5)

    expect(isValidCalendarDate("2026-02-30")).toBe(false)
    expect(isValidCalendarDate("2025-02-29")).toBe(false)
    expect(isValidCalendarDate("2024-02-29")).toBe(true)
    expect(isValidCalendarDate("20261213")).toBe(false)
  })

  it("allows checkbox false on required fields and blocks blank numbers, invalid dates, and bad files", () => {
    const emptyFile = new File([], "empty.pdf", { type: "application/pdf" })
    const badMimeFile = new File(["bin"], "script.exe", {
      type: "application/x-msdownload",
    })
    const oversizedFile = new File(["x"], "huge.pdf", {
      type: "application/pdf",
    })
    Object.defineProperty(oversizedFile, "size", {
      value: MAX_FILE_SIZE_BYTES + 1,
    })

    const errs = validateStudentFormSubmission({
      fieldsSchema: FULL_SCHEMA,
      answerState: {
        title: " ",
        notes: "x".repeat(MAX_TEXT_LENGTH + 1),
        amount: "",
        opt_score: "abc",
        category: "InvalidOption",
        agree: false,
        travel_date: "2026-02-30",
      },
      selectedFiles: {
        receipt: badMimeFile,
      },
    })

    expect(errs.title).toBeTruthy()
    expect(errs.notes).toBeTruthy()
    expect(errs.amount).toBeTruthy()
    expect(errs.opt_score).toBeTruthy()
    expect(errs.category).toBeTruthy()
    expect(errs.agree).toBeUndefined()
    expect(errs.travel_date).toBeTruthy()
    expect(errs.receipt).toBe("Only PDF, PNG, and JPEG files are allowed.")

    const zeroErrs = validateStudentFormSubmission({
      fieldsSchema: [FULL_SCHEMA[7]!],
      answerState: {},
      selectedFiles: { receipt: emptyFile },
    })
    expect(zeroErrs.receipt).toBe("Uploaded file cannot be empty (0 bytes).")

    const sizeErrs = validateStudentFormSubmission({
      fieldsSchema: [FULL_SCHEMA[7]!],
      answerState: {},
      selectedFiles: { receipt: oversizedFile },
    })
    expect(sizeErrs.receipt).toBe("File exceeds maximum size of 5 MB.")
  })

  it("allows empty file.type (browser unknown) cleanly and honors existing documents on resubmit", () => {
    const unknownMimeFile = new File(["%PDF-1.4"], "scan.pdf", { type: "" })
    const existingDocs: DocumentMetadataResponse[] = [
      {
        id: 10,
        field_id: "receipt",
        original_filename: "old.pdf",
        mime_type: "application/pdf",
        file_size: 512,
        uploaded_at: "2026-02-01T10:00:00Z",
      },
    ]

    const errsNew = validateStudentFormSubmission({
      fieldsSchema: [FULL_SCHEMA[7]!],
      answerState: {},
      selectedFiles: { receipt: unknownMimeFile },
    })
    expect(errsNew).toEqual({})

    const errsResubmit = validateStudentFormSubmission({
      fieldsSchema: [FULL_SCHEMA[7]!],
      answerState: {},
      selectedFiles: {},
      existingDocumentsByField: indexDocumentsByField(existingDocs),
    })
    expect(errsResubmit).toEqual({})
  })

  it("serializes strict answer types and excludes file fields and blank optional values", () => {
    const pdfFile = new File(["%PDF"], "doc.pdf", { type: "application/pdf" })
    const payload = buildSubmissionPayload({
      fieldsSchema: FULL_SCHEMA,
      answerState: {
        title: "  Hostel Refund  ",
        notes: "   ",
        amount: "0",
        opt_score: "",
        category: "Urgent",
        agree: false,
        travel_date: "2026-03-15",
      },
      selectedFiles: {
        receipt: pdfFile,
      },
    })

    expect(payload.answers).toEqual({
      title: "Hostel Refund",
      amount: 0,
      category: "Urgent",
      agree: false,
      travel_date: "2026-03-15",
    })
    expect("notes" in payload.answers).toBe(false)
    expect("opt_score" in payload.answers).toBe(false)
    expect("receipt" in payload.answers).toBe(false)
    expect(payload.files).toEqual([{ fieldId: "receipt", file: pdfFile }])
  })
})
