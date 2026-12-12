import { QueryClient } from "@tanstack/react-query"

import { ApiError } from "./client"

const NON_RETRYABLE_STATUSES = new Set([401, 403, 404])

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry(failureCount, error) {
          if (
            error instanceof ApiError &&
            NON_RETRYABLE_STATUSES.has(error.status)
          ) {
            return false
          }
          return failureCount < 2
        },
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  })
}
