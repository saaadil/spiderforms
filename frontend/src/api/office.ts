import { apiClient, extractTotalCount, unwrap } from "./client"
import type { paths } from "./schema"
import type {
  ApplicationDetailResponse,
  ApplicationSummaryResponse,
  OfficeActionRequest,
} from "./types"

export type ListOfficeInboxParams = NonNullable<
  paths["/api/office/inbox"]["get"]["parameters"]["query"]
>

export type ListOfficeApplicationsParams = NonNullable<
  paths["/api/office/applications"]["get"]["parameters"]["query"]
>

export interface PaginatedOfficeApplicationsResult {
  items: ApplicationSummaryResponse[]
  total: number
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

export async function listOfficeInbox(
  params: ListOfficeInboxParams = {},
  signal?: AbortSignal
): Promise<PaginatedOfficeApplicationsResult> {
  const query = compactQuery(params)
  const result = await apiClient.GET("/api/office/inbox", {
    params: { query },
    signal,
  })
  return {
    items: unwrap(result),
    total: extractTotalCount(result.response),
  }
}

export async function listOfficeApplications(
  params: ListOfficeApplicationsParams = {},
  signal?: AbortSignal
): Promise<PaginatedOfficeApplicationsResult> {
  const query = compactQuery(params)
  const result = await apiClient.GET("/api/office/applications", {
    params: { query },
    signal,
  })
  return {
    items: unwrap(result),
    total: extractTotalCount(result.response),
  }
}

export async function getOfficeApplicationDetail(
  applicationId: number,
  signal?: AbortSignal
): Promise<ApplicationDetailResponse> {
  return unwrap(
    await apiClient.GET("/api/office/applications/{application_id}", {
      params: { path: { application_id: applicationId } },
      signal,
    })
  )
}

export async function actOnOfficeApplication(
  applicationId: number,
  body: OfficeActionRequest
): Promise<ApplicationDetailResponse> {
  return unwrap(
    await apiClient.POST("/api/office/applications/{application_id}/action", {
      params: { path: { application_id: applicationId } },
      body,
    })
  )
}
