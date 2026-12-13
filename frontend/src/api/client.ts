import createClient from "openapi-fetch"

import type { paths } from "./schema"

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000"
).replace(/\/+$/, "")

export const TOKEN_STORAGE_KEY = "spiderforms_access_token"

export const PUBLIC_SCHEMA_PATHS = new Set<string>([
  "/api/auth/login",
  "/api/auth/signup/student",
  "/api/public/departments",
  "/health",
])

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY)
  } catch {
    return null
  }
}

export function setStoredToken(token: string): void {
  window.localStorage.setItem(TOKEN_STORAGE_KEY, token)
}

export function clearStoredToken(): void {
  window.localStorage.removeItem(TOKEN_STORAGE_KEY)
}

export class ApiError extends Error {
  readonly status: number
  readonly detail: string
  readonly raw: unknown

  constructor(status: number, detail: string, raw?: unknown) {
    super(detail)
    this.name = "ApiError"
    this.status = status
    this.detail = detail
    this.raw = raw
  }
}

export function extractErrorDetail(
  raw: unknown,
  fallbackStatus?: number
): string {
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim()
  }

  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>
    if (typeof record.detail === "string" && record.detail.trim()) {
      return record.detail.trim()
    }
    if (Array.isArray(record.detail)) {
      const parts = record.detail
        .map((item) => {
          if (typeof item !== "object" || item === null) return null
          const entry = item as Record<string, unknown>
          const msg = typeof entry.msg === "string" ? entry.msg.trim() : ""
          if (!msg) return null
          if (Array.isArray(entry.loc)) {
            const locParts = entry.loc
              .filter(
                (seg): seg is string | number =>
                  typeof seg === "string" || typeof seg === "number"
              )
              .map(String)
            const cleanedLoc =
              locParts.length > 1 &&
              ["body", "query", "path", "header"].includes(locParts[0])
                ? locParts.slice(1)
                : locParts
            if (cleanedLoc.length > 0) {
              return `${cleanedLoc.join(".")}: ${msg}`
            }
          }
          return msg
        })
        .filter((part): part is string => Boolean(part))

      if (parts.length > 0) {
        return parts.join("; ")
      }
    }
  }

  if (raw instanceof Error && raw.message.trim()) {
    return raw.message.trim()
  }

  return fallbackStatus
    ? `Request failed with status ${fallbackStatus}`
    : "An unexpected error occurred"
}

type UnauthorizedHandler = () => void
let unauthorizedHandler: UnauthorizedHandler | null = null

export function registerUnauthorizedHandler(
  handler: UnauthorizedHandler | null
): void {
  unauthorizedHandler = handler
}

export const apiClient = createClient<paths>({
  baseUrl: API_BASE_URL,
  fetch: (request) => globalThis.fetch(request),
})

apiClient.use({
  onRequest({ request, schemaPath }) {
    if (!PUBLIC_SCHEMA_PATHS.has(schemaPath)) {
      const token = getStoredToken()
      if (token && !request.headers.has("Authorization")) {
        request.headers.set("Authorization", `Bearer ${token}`)
      }
    }
    return request
  },
  onResponse({ request, response, schemaPath }) {
    if (
      response.status === 401 &&
      request.headers.has("Authorization") &&
      schemaPath !== "/api/auth/login"
    ) {
      unauthorizedHandler?.()
    }
    return response
  },
})

export function unwrap<T>(result: {
  data?: T
  error?: unknown
  response: Response
}): T {
  if (!result.response.ok || result.error !== undefined) {
    throw new ApiError(
      result.response.status,
      extractErrorDetail(result.error, result.response.status),
      result.error
    )
  }
  return result.data as T
}

export function extractTotalCount(response: Response): number {
  const raw = response.headers.get("X-Total-Count")
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

export function parseContentDispositionFilename(
  header: string | null
): string | null {
  if (!header) return null

  const extMatch =
    /filename\*\s*=\s*(?:UTF-8|utf-8)?'[^']*'([^;\r\n]+)/i.exec(header)
  if (extMatch?.[1]) {
    const rawValue = extMatch[1].trim().replace(/^"(.*)"$/, "$1")
    try {
      return decodeURIComponent(rawValue)
    } catch {
      return rawValue
    }
  }

  const quotedMatch = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header)
  if (quotedMatch?.[1]) {
    const unescaped = quotedMatch[1].replace(/\\(.)/g, "$1").trim()
    return unescaped || null
  }

  const plainMatch = /filename\s*=\s*([^;\r\n"]+)/i.exec(header)
  if (plainMatch?.[1]) {
    return plainMatch[1].trim() || null
  }

  return null
}

async function buildFetchHeadersAndAuth(): Promise<{
  headers: Headers
  sentBearer: boolean
}> {
  const headers = new Headers()
  const token = getStoredToken()
  let sentBearer = false
  if (token) {
    headers.set("Authorization", `Bearer ${token}`)
    sentBearer = true
  }
  return { headers, sentBearer }
}

async function throwIfFetchFailed(
  response: Response,
  sentBearer: boolean
): Promise<void> {
  if (response.status === 401 && sentBearer) {
    unauthorizedHandler?.()
  }

  if (!response.ok) {
    let rawError: unknown
    const contentType = response.headers.get("Content-Type") ?? ""
    if (contentType.includes("application/json")) {
      rawError = await response.json().catch(() => undefined)
    } else {
      rawError = await response.text().catch(() => undefined)
    }
    throw new ApiError(
      response.status,
      extractErrorDetail(rawError, response.status),
      rawError
    )
  }
}

function normalizeApiPath(path: string): string {
  return path.startsWith("http")
    ? path
    : `${API_BASE_URL}/${path.replace(/^\/+/, "")}`
}

export async function apiDownloadBlob(
  path: string,
  signal?: AbortSignal
): Promise<{ blob: Blob; filename: string | null }> {
  const normalizedPath = normalizeApiPath(path)
  const { headers, sentBearer } = await buildFetchHeadersAndAuth()

  const response = await globalThis.fetch(normalizedPath, {
    method: "GET",
    headers,
    signal,
  })

  await throwIfFetchFailed(response, sentBearer)

  const blob = await response.blob()
  const filename = parseContentDispositionFilename(
    response.headers.get("Content-Disposition")
  )
  return { blob, filename }
}

export async function apiPostMultipart<T>(
  path: string,
  formData: FormData,
  signal?: AbortSignal
): Promise<T> {
  const normalizedPath = normalizeApiPath(path)
  const { headers, sentBearer } = await buildFetchHeadersAndAuth()
  headers.delete("Content-Type")

  const response = await globalThis.fetch(normalizedPath, {
    method: "POST",
    headers,
    body: formData,
    signal,
  })

  await throwIfFetchFailed(response, sentBearer)
  return (await response.json()) as T
}
