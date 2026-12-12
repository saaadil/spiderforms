import { useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, FileCheck2 } from "lucide-react"
import { useForm } from "react-hook-form"
import { Link, useLocation, useNavigate } from "react-router"
import { z } from "zod"

import { login as apiLogin } from "@/api/auth"
import { extractErrorDetail } from "@/api/client"
import { getRoleHomePath, isPathAllowedForRole } from "@/auth/roleRoutes"
import { useAuth } from "@/auth/useAuth"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, "Email or roll number is required")
    .max(255, "Identifier must be at most 255 characters"),
  password: z
    .string()
    .min(1, "Password is required")
    .max(128, "Password must be at most 128 characters"),
})

type LoginFormValues = z.infer<typeof loginSchema>

function readLocationState(state: unknown): {
  from?: string
  prefilledIdentifier?: string
} {
  if (typeof state !== "object" || state === null) {
    return {}
  }
  const record = state as Record<string, unknown>
  return {
    from: typeof record.from === "string" ? record.from : undefined,
    prefilledIdentifier:
      typeof record.prefilledIdentifier === "string"
        ? record.prefilledIdentifier
        : undefined,
  }
}

export function LoginPage() {
  const { setSession } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [serverError, setServerError] = useState<string | null>(null)

  const locationState = readLocationState(location.state)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      identifier: locationState.prefilledIdentifier ?? "",
      password: "",
    },
  })

  const onSubmit = async (values: LoginFormValues) => {
    setServerError(null)
    try {
      const session = await apiLogin({
        identifier: values.identifier,
        password: values.password,
      })
      setSession(session)

      const target =
        locationState.from &&
        isPathAllowedForRole(locationState.from, session.user.role)
          ? locationState.from
          : getRoleHomePath(session.user.role)
      navigate(target, { replace: true })
    } catch (error: unknown) {
      setServerError(extractErrorDetail(error))
    }
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/30 p-4 sm:p-6">
      <Card className="w-full max-w-md shadow-sm">
        <CardHeader className="space-y-2 text-center">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <FileCheck2 className="size-5" />
          </div>
          <CardTitle className="text-xl">Sign in to SpiderForms</CardTitle>
          <CardDescription>
            Students sign in with their roll number. Offices and administrators sign in
            with email.
          </CardDescription>
        </CardHeader>

        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <CardContent className="space-y-4">
            {serverError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <span>{serverError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="identifier">Email or Roll Number</Label>
              <Input
                id="identifier"
                type="text"
                autoComplete="username"
                placeholder="e.g. CS24B001 or office@spiderforms.local"
                aria-invalid={Boolean(errors.identifier)}
                {...register("identifier")}
              />
              {errors.identifier && (
                <p role="alert" className="text-xs text-destructive">
                  {errors.identifier.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                aria-invalid={Boolean(errors.password)}
                {...register("password")}
              />
              {errors.password && (
                <p role="alert" className="text-xs text-destructive">
                  {errors.password.message}
                </p>
              )}
            </div>
          </CardContent>

          <CardFooter className="flex-col gap-3">
            <Button
              type="submit"
              className="w-full"
              disabled={isSubmitting}
            >
              {isSubmitting ? "Signing in..." : "Sign in"}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              New student?{" "}
              <Link
                to="/signup"
                className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
              >
                Create a student account
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  )
}
