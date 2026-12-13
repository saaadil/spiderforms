import { apiClient, extractTotalCount, unwrap } from "./client"
import {
  getFormDetail,
  listForms,
  updateFormStatus,
  type ListFormsParams,
} from "./forms"
import type { paths } from "./schema"
import type {
  AdminResetPasswordRequest,
  AdminStatsResponse,
  ApplicationDetailResponse,
  ApplicationSummaryResponse,
  CreateOfficeRequest,
  OfficeStatusUpdateRequest,
  OfficeWithUserResponse,
  UserResponse,
  UserStatusUpdateRequest,
} from "./types"

export { getFormDetail, listForms, updateFormStatus, type ListFormsParams }

export type ListAdminUsersParams = NonNullable<
  paths["/api/admin/users"]["get"]["parameters"]["query"]
>

export type ListAdminApplicationsParams = NonNullable<
  paths["/api/admin/applications"]["get"]["parameters"]["query"]
>

export interface PaginatedResult<T> {
  items: T[]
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

export async function getAdminStats(
  signal?: AbortSignal,
  days?: number
): Promise<AdminStatsResponse> {
  return unwrap(
    await apiClient.GET("/api/admin/stats", {
      params: { query: days ? { days } : undefined },
      signal,
    })
  )
}

export async function listAdminOffices(
  signal?: AbortSignal
): Promise<OfficeWithUserResponse[]> {
  return unwrap(await apiClient.GET("/api/admin/offices", { signal }))
}

export async function createAdminOffice(
  body: CreateOfficeRequest
): Promise<OfficeWithUserResponse> {
  return unwrap(await apiClient.POST("/api/admin/offices", { body }))
}

export async function updateAdminOfficeStatus(
  officeId: number,
  body: OfficeStatusUpdateRequest
): Promise<OfficeWithUserResponse> {
  return unwrap(
    await apiClient.PATCH("/api/admin/offices/{office_id}/status", {
      params: { path: { office_id: officeId } },
      body,
    })
  )
}

export async function deleteAdminOffice(officeId: number): Promise<void> {
  unwrap(
    await apiClient.DELETE("/api/admin/offices/{office_id}", {
      params: { path: { office_id: officeId } },
    })
  )
}

export async function listAdminUsers(
  params: ListAdminUsersParams = {},
  signal?: AbortSignal
): Promise<PaginatedResult<UserResponse>> {
  const query = compactQuery(params)
  const result = await apiClient.GET("/api/admin/users", {
    params: { query },
    signal,
  })
  return {
    items: unwrap(result),
    total: extractTotalCount(result.response),
  }
}

export async function resetAdminUserPassword(
  userId: number,
  body: AdminResetPasswordRequest
): Promise<void> {
  unwrap(
    await apiClient.POST("/api/admin/users/{user_id}/reset-password", {
      params: { path: { user_id: userId } },
      body,
    })
  )
}

export async function updateAdminUserStatus(
  userId: number,
  body: UserStatusUpdateRequest
): Promise<UserResponse> {
  return unwrap(
    await apiClient.PATCH("/api/admin/users/{user_id}/status", {
      params: { path: { user_id: userId } },
      body,
    })
  )
}

export async function listAdminApplications(
  params: ListAdminApplicationsParams = {},
  signal?: AbortSignal
): Promise<PaginatedResult<ApplicationSummaryResponse>> {
  const query = compactQuery(params)
  const result = await apiClient.GET("/api/admin/applications", {
    params: { query },
    signal,
  })
  return {
    items: unwrap(result),
    total: extractTotalCount(result.response),
  }
}

export async function getAdminApplicationDetail(
  applicationId: number,
  signal?: AbortSignal
): Promise<ApplicationDetailResponse> {
  return unwrap(
    await apiClient.GET("/api/admin/applications/{application_id}", {
      params: { path: { application_id: applicationId } },
      signal,
    })
  )
}
