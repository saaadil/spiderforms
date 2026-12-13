import {
  apiClient,
  apiPostMultipart,
  extractTotalCount,
  unwrap,
} from "./client"
import type { paths } from "./schema"
import type {
  ApplicationDetailResponse,
  ApplicationSummaryResponse,
  StudentFormDetailResponse,
  StudentFormSummaryResponse,
} from "./types"

export type ListStudentApplicationsParams = NonNullable<
  paths["/api/student/applications"]["get"]["parameters"]["query"]
>

export interface PaginatedApplicationsResult {
  items: ApplicationSummaryResponse[]
  total: number
}

export interface FileUploadItem {
  fieldId: string
  file: File
}

function compactQuery<T extends Record<string, unknown>>(
  params?: T
): T | undefined {
  if (!params) return undefined
  const cleaned = Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined)
  )
  return Object.keys(cleaned).length > 0 ? (cleaned as T) : undefined
}

export async function listStudentForms(
  signal?: AbortSignal
): Promise<StudentFormSummaryResponse[]> {
  return unwrap(await apiClient.GET("/api/student/forms", { signal }))
}

export async function getStudentFormDetail(
  formId: number,
  signal?: AbortSignal
): Promise<StudentFormDetailResponse> {
  return unwrap(
    await apiClient.GET("/api/student/forms/{form_id}", {
      params: { path: { form_id: formId } },
      signal,
    })
  )
}

export async function submitStudentForm(
  formId: number,
  payload: {
    answers: Record<string, unknown>
    files: FileUploadItem[]
  },
  signal?: AbortSignal
): Promise<ApplicationDetailResponse> {
  const formData = new FormData()
  formData.append("answers_json", JSON.stringify(payload.answers))
  for (const item of payload.files) {
    formData.append("file_field_ids", item.fieldId)
    formData.append("files", item.file)
  }
  return apiPostMultipart<ApplicationDetailResponse>(
    `/api/student/forms/${formId}/submit`,
    formData,
    signal
  )
}

export async function listStudentApplications(
  params: ListStudentApplicationsParams = {},
  signal?: AbortSignal
): Promise<PaginatedApplicationsResult> {
  const query = compactQuery(params)
  const result = await apiClient.GET("/api/student/applications", {
    params: { query },
    signal,
  })
  return {
    items: unwrap(result),
    total: extractTotalCount(result.response),
  }
}

export async function getStudentApplicationDetail(
  applicationId: number,
  signal?: AbortSignal
): Promise<ApplicationDetailResponse> {
  return unwrap(
    await apiClient.GET("/api/student/applications/{application_id}", {
      params: { path: { application_id: applicationId } },
      signal,
    })
  )
}

export async function resubmitStudentApplication(
  applicationId: number,
  payload: {
    answers: Record<string, unknown>
    files: FileUploadItem[]
    comment?: string
  },
  signal?: AbortSignal
): Promise<ApplicationDetailResponse> {
  const formData = new FormData()
  formData.append("answers_json", JSON.stringify(payload.answers))
  for (const item of payload.files) {
    formData.append("file_field_ids", item.fieldId)
    formData.append("files", item.file)
  }
  const trimmedComment = payload.comment?.trim()
  if (trimmedComment) {
    formData.append("comment", trimmedComment)
  }
  return apiPostMultipart<ApplicationDetailResponse>(
    `/api/student/applications/${applicationId}/resubmit`,
    formData,
    signal
  )
}
