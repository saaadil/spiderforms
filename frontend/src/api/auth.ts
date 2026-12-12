import { apiClient, unwrap } from "./client"
import type {
  ChangePasswordRequest,
  DepartmentPublicResponse,
  HealthResponse,
  LoginRequest,
  StudentSignupRequest,
  TokenResponse,
  UserResponse,
} from "./types"

export async function getPublicDepartments(
  signal?: AbortSignal
): Promise<DepartmentPublicResponse[]> {
  return unwrap(await apiClient.GET("/api/public/departments", { signal }))
}

export async function login(body: LoginRequest): Promise<TokenResponse> {
  return unwrap(await apiClient.POST("/api/auth/login", { body }))
}

export async function signupStudent(
  body: StudentSignupRequest
): Promise<UserResponse> {
  return unwrap(await apiClient.POST("/api/auth/signup/student", { body }))
}

export async function getMe(signal?: AbortSignal): Promise<UserResponse> {
  return unwrap(await apiClient.GET("/api/auth/me", { signal }))
}

export async function changePassword(
  body: ChangePasswordRequest
): Promise<TokenResponse> {
  return unwrap(await apiClient.POST("/api/auth/change-password", { body }))
}

export async function logoutAll(): Promise<void> {
  unwrap(await apiClient.POST("/api/auth/logout-all"))
}

export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return unwrap(await apiClient.GET("/health", { signal }))
}
