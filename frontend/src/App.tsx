import { useState } from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { BrowserRouter } from "react-router"
import { Toaster } from "sonner"

import { createAppQueryClient } from "@/api/queryClient"
import { AuthProvider } from "@/auth/AuthProvider"
import { ErrorBoundary } from "@/components/shared/ErrorBoundary"
import { AppRoutes } from "@/routes/AppRoutes"

export function App() {
  const [queryClient] = useState(() => createAppQueryClient())

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <AppRoutes />
            <Toaster position="top-right" richColors />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  )
}

export default App
