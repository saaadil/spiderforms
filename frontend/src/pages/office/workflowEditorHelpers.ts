import type { OfficeDropdownResponse } from "@/api/types"
import type {
  ConditionFieldOption,
  WorkflowConditionDraft,
} from "@/pages/office/workflowGraph"

export const ACADEMIC_YEARS_OPTIONS = [1, 2, 3, 4] as const

export function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function defaultConditionForField(
  meta: ConditionFieldOption,
  activeDepartments: readonly OfficeDropdownResponse[]
): WorkflowConditionDraft {
  if (meta.valueKind === "checkbox") {
    return { field: meta.id, op: "==", value: true }
  }
  if (meta.valueKind === "student_year") {
    return { field: meta.id, op: "==", value: 1 }
  }
  if (meta.valueKind === "student_department") {
    return {
      field: meta.id,
      op: "==",
      value: activeDepartments[0]?.id ?? 1,
    }
  }
  if (meta.valueKind === "select") {
    const firstOpt = meta.options?.[0] ?? ""
    return { field: meta.id, op: "==", value: firstOpt, rawValue: firstOpt }
  }
  if (meta.valueKind === "number") {
    return { field: meta.id, op: "==", value: "", rawValue: "" }
  }
  return { field: meta.id, op: "==", value: "", rawValue: "" }
}
