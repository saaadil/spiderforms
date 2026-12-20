import { useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, KeyRound, ShieldAlert } from "lucide-react"
import { useForm } from "react-hook-form"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { z } from "zod"

import { changePassword } from "@/api/auth"
import { extractErrorDetail } from "@/api/client"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const changePasswordSchema = z
  .object({
    current_password: z
      .string()
      .min(1, "Current password is required")
      .max(128, "Password must be at most 128 characters"),
    new_password: z
      .string()
      .min(8, "New password must be at least 8 characters")
      .max(128, "New password must be at most 128 characters"),
    confirm_new_password: z
      .string()
      .min(1, "Please confirm your new password"),
  })
  .refine((data) => data.new_password !== data.current_password, {
    message: "New password must be different from current password",
    path: ["new_password"],
  })
  .refine((data) => data.new_password === data.confirm_new_password, {
    message: "Passwords do not match",
    path: ["confirm_new_password"],
  })

type ChangePasswordValues = z.infer<typeof changePasswordSchema>

export function AccountSecurityPage() {
  const { user, setSession, logoutAll } = useAuth()
  const navigate = useNavigate()
  const [serverError, setServerError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isRevoking, setIsRevoking] = useState(false)

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: {
      current_password: "",
      new_password: "",
      confirm_new_password: "",
    },
  })

  const onChangePasswordSubmit = async (values: ChangePasswordValues) => {
    setServerError(null)
    try {
      const updatedSession = await changePassword({
        current_password: values.current_password,
        new_password: values.new_password,
      })
      setSession(updatedSession)
      reset()
      toast.success(
        "Password updated. All other active sessions have been signed out."
      )
    } catch (error: unknown) {
      setServerError(extractErrorDetail(error))
    }
  }

  const handleLogoutAllConfirm = async () => {
    setIsRevoking(true)
    try {
      await logoutAll()
      setConfirmOpen(false)
      toast.success("Signed out of all devices.")
      navigate("/login", { replace: true })
    } catch (error: unknown) {
      toast.error(extractErrorDetail(error))
    } finally {
      setIsRevoking(false)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Account Security
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Update your password and manage active authentication sessions across
          devices.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-muted-foreground" />
              <CardTitle>Change Password</CardTitle>
            </div>
            <CardDescription>
              Rotating your password automatically revokes older tokens while keeping
              this browser signed in.
            </CardDescription>
          </CardHeader>

          <form onSubmit={handleSubmit(onChangePasswordSubmit)} noValidate>
            <input
              type="text"
              name="username"
              autoComplete="username"
              value={user?.email ?? ""}
              readOnly
              hidden
            />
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
                <Label htmlFor="current_password">Current Password</Label>
                <Input
                  id="current_password"
                  type="password"
                  autoComplete="current-password"
                  aria-invalid={Boolean(errors.current_password)}
                  {...register("current_password")}
                />
                {errors.current_password && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.current_password.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="new_password">New Password</Label>
                <Input
                  id="new_password"
                  type="password"
                  autoComplete="new-password"
                  aria-invalid={Boolean(errors.new_password)}
                  {...register("new_password")}
                />
                {errors.new_password && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.new_password.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="confirm_new_password">Confirm New Password</Label>
                <Input
                  id="confirm_new_password"
                  type="password"
                  autoComplete="new-password"
                  aria-invalid={Boolean(errors.confirm_new_password)}
                  {...register("confirm_new_password")}
                />
                {errors.confirm_new_password && (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.confirm_new_password.message}
                  </p>
                )}
              </div>
            </CardContent>

            <CardFooter>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? "Updating password..." : "Update password"}
              </Button>
            </CardFooter>
          </form>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <ShieldAlert className="size-4 text-muted-foreground" />
              <CardTitle>Active Sessions</CardTitle>
            </div>
            <CardDescription>
              Immediately invalidate every JWT issued for your account across all
              browsers and devices, including this session.
            </CardDescription>
          </CardHeader>

          <CardContent className="text-sm text-muted-foreground">
            Use this if you signed in on a shared workstation or suspect unauthorized
            access to an active session.
          </CardContent>

          <CardFooter>
            <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
              <DialogTrigger asChild>
                <Button type="button" variant="destructive">
                  Sign out of all devices
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Sign out of all devices?</DialogTitle>
                  <DialogDescription>
                    This increments your token version and invalidates every active
                    session immediately. You will need to sign in again.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isRevoking}
                    onClick={() => setConfirmOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={isRevoking}
                    onClick={handleLogoutAllConfirm}
                  >
                    {isRevoking ? "Revoking sessions..." : "Confirm sign out"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </CardFooter>
        </Card>
      </div>
    </div>
  )
}
