import { useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, FileCheck2 } from "lucide-react"
import { Controller, useForm } from "react-hook-form"
import { Link, useNavigate } from "react-router"
import { toast } from "sonner"
import { z } from "zod"

import { getPublicDepartments, signupStudent } from "@/api/auth"
import { extractErrorDetail } from "@/api/client"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const signupSchema = z
  .object({
    full_name: z
      .string()
      .trim()
      .min(1, "Full name is required")
      .max(150, "Full name must be at most 150 characters"),
    roll_number: z
      .string()
      .trim()
      .min(1, "Roll number is required")
      .max(40, "Roll number must be at most 40 characters")
      .refine(
        (val) => !val.includes("@") && !/\s/.test(val),
        "Roll number must not contain '@' or whitespace"
      ),
    email: z
      .string()
      .trim()
      .min(1, "Email is required")
      .max(255, "Email must be at most 255 characters")
      .refine((val) => {
        const parts = val.split("@")
        return (
          parts.length === 2 &&
          parts[0].length > 0 &&
          parts[1].length > 0 &&
          !/\s/.test(val)
        )
      }, "Enter a valid email address"),
    department_id: z.string().min(1, "Department is required"),
    academic_year: z.enum(["1", "2", "3", "4"], {
      error: "Academic year is required",
    }),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
    confirmPassword: z.string().min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  })

type SignupFormValues = z.infer<typeof signupSchema>

export function SignupPage() {
  const navigate = useNavigate()
  const [serverError, setServerError] = useState<string | null>(null)

  const departmentsQuery = useQuery({
    queryKey: ["public", "departments"],
    queryFn: ({ signal }) => getPublicDepartments(signal),
  })

  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignupFormValues>({
    resolver: zodResolver(signupSchema),
    defaultValues: {
      full_name: "",
      roll_number: "",
      email: "",
      department_id: "",
      academic_year: "1",
      password: "",
      confirmPassword: "",
    },
  })

  const onSubmit = async (values: SignupFormValues) => {
    setServerError(null)
    try {
      const created = await signupStudent({
        full_name: values.full_name,
        roll_number: values.roll_number.toUpperCase(),
        email: values.email.toLowerCase(),
        department_id: Number.parseInt(values.department_id, 10),
        academic_year: Number.parseInt(values.academic_year, 10),
        password: values.password,
      })

      toast.success("Account created! Please sign in with your roll number.")
      navigate("/login", {
        replace: true,
        state: {
          prefilledIdentifier:
            created.roll_number ?? values.roll_number.trim().toUpperCase(),
        },
      })
    } catch (error: unknown) {
      setServerError(extractErrorDetail(error))
    }
  }

  const departments = departmentsQuery.data ?? []
  const noDepartments =
    !departmentsQuery.isLoading &&
    !departmentsQuery.isError &&
    departments.length === 0

  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/30 p-4 sm:p-6">
      <Card className="w-full max-w-lg shadow-sm">
        <CardHeader className="space-y-2 text-center">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <FileCheck2 className="size-5" />
          </div>
          <CardTitle className="text-xl">Student Registration</CardTitle>
          <CardDescription>
            Create your SpiderForms student account to submit and track departmental
            forms.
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

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="full_name">Full Name</Label>
                <Input
                  id="full_name"
                  type="text"
                  autoComplete="name"
                  placeholder="Alice Student"
                  aria-invalid={Boolean(errors.full_name)}
                  {...register("full_name")}
                />
                {errors.full_name && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.full_name.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="roll_number">Roll Number</Label>
                <Input
                  id="roll_number"
                  type="text"
                  placeholder="CS24B001"
                  aria-invalid={Boolean(errors.roll_number)}
                  {...register("roll_number")}
                />
                {errors.roll_number && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.roll_number.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  placeholder="alice@spiderforms.local"
                  aria-invalid={Boolean(errors.email)}
                  {...register("email")}
                />
                {errors.email && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.email.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="department_id">Department</Label>
                <Controller
                  control={control}
                  name="department_id"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={field.onChange}
                      disabled={
                        departmentsQuery.isLoading ||
                        departmentsQuery.isError ||
                        noDepartments
                      }
                    >
                      <SelectTrigger
                        id="department_id"
                        className="w-full"
                        aria-invalid={Boolean(errors.department_id)}
                      >
                        <SelectValue
                          placeholder={
                            departmentsQuery.isLoading
                              ? "Loading departments..."
                              : "Select department"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {departments.map((dept) => (
                          <SelectItem key={dept.id} value={String(dept.id)}>
                            {dept.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                {departmentsQuery.isError && (
                  <div className="flex items-center justify-between gap-2 text-xs text-destructive">
                    <span>
                      {extractErrorDetail(departmentsQuery.error)}
                    </span>
                    <button
                      type="button"
                      className="font-medium underline"
                      onClick={() => void departmentsQuery.refetch()}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {noDepartments && (
                  <p className="text-xs text-muted-foreground">
                    No active departments are currently available for registration.
                  </p>
                )}
                {errors.department_id && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.department_id.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="academic_year">Academic Year</Label>
                <Controller
                  control={control}
                  name="academic_year"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger
                        id="academic_year"
                        className="w-full"
                        aria-invalid={Boolean(errors.academic_year)}
                      >
                        <SelectValue placeholder="Select year" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">Year 1</SelectItem>
                        <SelectItem value="2">Year 2</SelectItem>
                        <SelectItem value="3">Year 3</SelectItem>
                        <SelectItem value="4">Year 4</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
                {errors.academic_year && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.academic_year.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Minimum 8 characters"
                  aria-invalid={Boolean(errors.password)}
                  {...register("password")}
                />
                {errors.password && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.password.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="confirmPassword">Confirm Password</Label>
                <Input
                  id="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Re-enter password"
                  aria-invalid={Boolean(errors.confirmPassword)}
                  {...register("confirmPassword")}
                />
                {errors.confirmPassword && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.confirmPassword.message}
                  </p>
                )}
              </div>
            </div>
          </CardContent>

          <CardFooter className="flex-col gap-3">
            <Button
              type="submit"
              className="w-full"
              disabled={isSubmitting || noDepartments}
            >
              {isSubmitting ? "Creating account..." : "Create student account"}
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Already registered?{" "}
              <Link
                to="/login"
                className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
              >
                Sign in
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  )
}
