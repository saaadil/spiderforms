import { z } from "zod"

import type {
  FormDetailResponse,
  FormFieldSchema,
  FormFieldType,
  FormUpsertRequest,
} from "@/api/types"

export const FIELD_ID_REGEX = /^[a-z][a-z0-9_]{0,63}$/

export const RESERVED_CONTEXT_FIELD_IDS = new Set([
  "student.academic_year",
  "student.department_id",
])

export const FORM_FIELD_TYPE_OPTIONS: ReadonlyArray<{
  value: FormFieldType
  label: string
}> = [
  { value: "text", label: "Short Text" },
  { value: "textarea", label: "Long Text" },
  { value: "number", label: "Number" },
  { value: "select", label: "Dropdown Select" },
  { value: "checkbox", label: "Checkbox" },
  { value: "date", label: "Date" },
  { value: "file", label: "File Upload" },
]

export const ACADEMIC_YEARS = [1, 2, 3, 4] as const

export function slugifyFieldLabel(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  if (!cleaned) {
    return ""
  }
  const prefixed = /^[0-9]/.test(cleaned) ? `f_${cleaned}` : cleaned
  return prefixed.slice(0, 64).replace(/_+$/g, "")
}

export const formFieldEditorSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1, "Field ID is required")
      .max(64, "Field ID must be at most 64 characters")
      .refine(
        (val) => !RESERVED_CONTEXT_FIELD_IDS.has(val),
        "This ID is reserved for student routing context"
      )
      .refine(
        (val) => FIELD_ID_REGEX.test(val),
        "Field ID must start with a lowercase letter and contain only lowercase letters, digits, or underscores"
      ),
    label: z
      .string()
      .trim()
      .min(1, "Field label is required")
      .max(150, "Label must be at most 150 characters"),
    type: z.enum([
      "text",
      "textarea",
      "number",
      "select",
      "checkbox",
      "date",
      "file",
    ]),
    required: z.boolean(),
    options: z.array(z.string()),
    idLocked: z.boolean(),
  })
  .superRefine((field, ctx) => {
    if (field.type !== "select") {
      return
    }

    if (field.options.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Select fields must define at least one option",
      })
      return
    }

    if (field.options.length > 50) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Select fields cannot exceed 50 options",
      })
    }

    const seen = new Set<string>()
    field.options.forEach((rawOpt, optIdx) => {
      const trimmed = rawOpt.trim()
      if (!trimmed) {
        ctx.addIssue({
          code: "custom",
          path: ["options", optIdx],
          message: "Option cannot be empty",
        })
        return
      }
      if (trimmed.length > 120) {
        ctx.addIssue({
          code: "custom",
          path: ["options", optIdx],
          message: "Option must be at most 120 characters",
        })
        return
      }
      if (seen.has(trimmed)) {
        ctx.addIssue({
          code: "custom",
          path: ["options", optIdx],
          message: "Options must be unique",
        })
        return
      }
      seen.add(trimmed)
    })
  })

export const formEditorSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(200, "Title must be at most 200 characters"),
    description: z
      .string()
      .trim()
      .max(2000, "Description must be at most 2000 characters"),
    targetDepartmentsMode: z.enum(["ALL", "SPECIFIC"]),
    targetDepartments: z.array(z.number().int().positive()),
    targetYearsMode: z.enum(["ALL", "SPECIFIC"]),
    targetYears: z.array(z.number().int().min(1).max(4)),
    fields: z
      .array(formFieldEditorSchema)
      .max(100, "Forms cannot exceed 100 fields"),
  })
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>()
    data.fields.forEach((field, idx) => {
      const normalizedId = field.id.trim()
      if (!normalizedId) return
      if (seenIds.has(normalizedId)) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", idx, "id"],
          message: "Field ID must be unique within this form",
        })
      } else {
        seenIds.add(normalizedId)
      }
    })

    if (
      data.targetDepartmentsMode === "SPECIFIC" &&
      data.targetDepartments.length === 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["targetDepartments"],
        message: "Select at least one department or choose All Departments",
      })
    }

    if (data.targetDepartments.length > 100) {
      ctx.addIssue({
        code: "custom",
        path: ["targetDepartments"],
        message: "Cannot target more than 100 departments",
      })
    }

    if (data.targetYearsMode === "SPECIFIC" && data.targetYears.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["targetYears"],
        message: "Select at least one academic year or choose All Years",
      })
    }
  })

export type FormFieldEditorValue = z.infer<typeof formFieldEditorSchema>
export type FormEditorValues = z.infer<typeof formEditorSchema>

export const DEFAULT_FORM_EDITOR_VALUES: FormEditorValues = {
  title: "",
  description: "",
  targetDepartmentsMode: "ALL",
  targetDepartments: [],
  targetYearsMode: "ALL",
  targetYears: [],
  fields: [],
}

export function mapDetailToFormValues(
  detail: FormDetailResponse
): FormEditorValues {
  return {
    title: detail.title,
    description: detail.description ?? "",
    targetDepartmentsMode:
      detail.target_departments && detail.target_departments.length > 0
        ? "SPECIFIC"
        : "ALL",
    targetDepartments: detail.target_departments
      ? [...detail.target_departments]
      : [],
    targetYearsMode:
      detail.target_years && detail.target_years.length > 0
        ? "SPECIFIC"
        : "ALL",
    targetYears: detail.target_years ? [...detail.target_years] : [],
    fields: detail.fields_schema.map((field) => ({
      id: field.id,
      label: field.label,
      type: field.type,
      required: field.required,
      options: field.type === "select" ? [...(field.options ?? [])] : [],
      idLocked: true,
    })),
  }
}

export function serializeFormEditorValues(
  values: FormEditorValues
): FormUpsertRequest {
  const fieldsSchema: FormFieldSchema[] = values.fields.map((field) => {
    const base: FormFieldSchema = {
      id: field.id.trim(),
      label: field.label.trim(),
      type: field.type,
      required: field.required,
    }
    if (field.type === "select") {
      base.options = field.options.map((opt) => opt.trim())
    }
    return base
  })

  const targetDepartments =
    values.targetDepartmentsMode === "ALL"
      ? null
      : Array.from(new Set(values.targetDepartments)).sort((a, b) => a - b)

  const targetYears =
    values.targetYearsMode === "ALL"
      ? null
      : Array.from(new Set(values.targetYears)).sort((a, b) => a - b)

  return {
    title: values.title.trim(),
    description: values.description.trim() || null,
    fields_schema: fieldsSchema,
    target_departments:
      targetDepartments && targetDepartments.length > 0
        ? targetDepartments
        : null,
    target_years:
      targetYears && targetYears.length > 0 ? targetYears : null,
  }
}
