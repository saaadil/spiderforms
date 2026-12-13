import { apiClient, unwrap } from "./client"
import type { paths } from "./schema"
import type {
  FormDetailResponse,
  FormStatusUpdateRequest,
  FormSummaryResponse,
  FormUpsertRequest,
  OfficeDropdownResponse,
  WorkflowSaveRequest,
} from "./types"

export type ListFormsParams = NonNullable<
  paths["/api/forms"]["get"]["parameters"]["query"]
>

function compactQuery<T extends Record<string, unknown>>(
  params?: T
): T | undefined {
  if (!params) return undefined
  const cleaned = Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined)
  )
  return Object.keys(cleaned).length > 0 ? (cleaned as T) : undefined
}

export async function listWorkflowOffices(
  signal?: AbortSignal
): Promise<OfficeDropdownResponse[]> {
  return unwrap(await apiClient.GET("/api/forms/offices", { signal }))
}

export async function listForms(
  params: ListFormsParams = {},
  signal?: AbortSignal
): Promise<FormSummaryResponse[]> {
  const query = compactQuery(params)
  return unwrap(
    await apiClient.GET("/api/forms", {
      params: { query },
      signal,
    })
  )
}

export async function getFormDetail(
  formId: number,
  signal?: AbortSignal
): Promise<FormDetailResponse> {
  return unwrap(
    await apiClient.GET("/api/forms/{form_id}", {
      params: { path: { form_id: formId } },
      signal,
    })
  )
}

export async function createForm(
  body: FormUpsertRequest
): Promise<FormDetailResponse> {
  return unwrap(await apiClient.POST("/api/forms", { body }))
}

export async function updateForm(
  formId: number,
  body: FormUpsertRequest
): Promise<FormDetailResponse> {
  return unwrap(
    await apiClient.PUT("/api/forms/{form_id}", {
      params: { path: { form_id: formId } },
      body,
    })
  )
}

export async function deleteForm(formId: number): Promise<void> {
  unwrap(
    await apiClient.DELETE("/api/forms/{form_id}", {
      params: { path: { form_id: formId } },
    })
  )
}

export async function publishForm(formId: number): Promise<FormDetailResponse> {
  return unwrap(
    await apiClient.POST("/api/forms/{form_id}/publish", {
      params: { path: { form_id: formId } },
    })
  )
}

export async function updateFormStatus(
  formId: number,
  body: FormStatusUpdateRequest
): Promise<FormDetailResponse> {
  return unwrap(
    await apiClient.PATCH("/api/forms/{form_id}/status", {
      params: { path: { form_id: formId } },
      body,
    })
  )
}

export async function saveFormWorkflow(
  formId: number,
  body: WorkflowSaveRequest
): Promise<FormDetailResponse> {
  return unwrap(
    await apiClient.PUT("/api/forms/{form_id}/workflow", {
      params: { path: { form_id: formId } },
      body,
    })
  )
}
