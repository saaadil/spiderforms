import { useMemo, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { AlertCircle, KeyRound, Loader2, Users } from "lucide-react"
import { useForm } from "react-hook-form"
import { Link } from "react-router"
import { toast } from "sonner"
import { z } from "zod"

import {
  listAdminOffices,
  listAdminUsers,
  resetAdminUserPassword,
  updateAdminUserStatus,
} from "@/api/admin"
import type {
  OfficeWithUserResponse,
  UserResponse,
  UserRole,
} from "@/api/types"
import { PaginationBar } from "@/components/shared/PaginationBar"
import { ActiveStatusBadge } from "@/components/shared/StatusBadge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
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
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useDebouncedSearch } from "@/hooks/useDebouncedSearch"
import { getErrorMessage } from "@/lib/format"

const PAGE_LIMIT = 20

const resetPasswordSchema = z.object({
  new_password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
})

type ResetPasswordFormValues = z.infer<typeof resetPasswordSchema>

export function AdminUsersPage() {
  const queryClient = useQueryClient()
  const [roleFilter, setRoleFilter] = useState<string>("ALL")
  const [statusFilter, setStatusFilter] = useState<string>("ALL")
  const [departmentFilter, setDepartmentFilter] = useState<string>("ALL")
  const [offset, setOffset] = useState(0)

  const { searchInput, debouncedSearch, setSearchInput } = useDebouncedSearch({
    delayMs: 300,
    onSettled: () => setOffset(0),
  })

  const [resetTarget, setResetTarget] = useState<UserResponse | null>(null)
  const [resetError, setResetError] = useState<string | null>(null)

  const [deactivateTarget, setDeactivateTarget] = useState<UserResponse | null>(
    null
  )
  const [statusError, setStatusError] = useState<string | null>(null)
  const [activatingUserId, setActivatingUserId] = useState<number | null>(null)

  const officesQuery = useQuery({
    queryKey: ["admin", "offices"],
    queryFn: ({ signal }) => listAdminOffices(signal),
  })

  const { officeMap, departmentOptions } = useMemo(() => {
    const map = new Map<number, OfficeWithUserResponse>()
    const departments: OfficeWithUserResponse[] = []
    for (const office of officesQuery.data ?? []) {
      map.set(office.id, office)
      if (office.office_type === "DEPARTMENT") {
        departments.push(office)
      }
    }
    return { officeMap: map, departmentOptions: departments }
  }, [officesQuery.data])

  const queryParams = useMemo(() => {
    const role =
      roleFilter === "ALL" ? undefined : (roleFilter as UserRole)
    const is_active =
      statusFilter === "ALL" ? undefined : statusFilter === "ACTIVE"
    const department_id =
      departmentFilter === "ALL" ? undefined : Number(departmentFilter)
    const search = debouncedSearch.trim() || undefined
    return {
      role,
      is_active,
      department_id,
      search,
      limit: PAGE_LIMIT,
      offset,
    }
  }, [roleFilter, statusFilter, departmentFilter, debouncedSearch, offset])

  const usersQuery = useQuery({
    queryKey: ["admin", "users", queryParams],
    queryFn: ({ signal }) => listAdminUsers(queryParams, signal),
    placeholderData: keepPreviousData,
  })

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: {
      new_password: "",
    },
  })

  const resetPasswordMutation = useMutation({
    mutationFn: ({
      userId,
      newPassword,
    }: {
      userId: number
      newPassword: string
    }) => resetAdminUserPassword(userId, { new_password: newPassword }),
    onSuccess: () => {
      toast.success(
        `Password reset for ${resetTarget?.full_name ?? "user"}. Active sessions have been revoked.`
      )
      setResetError(null)
      setResetTarget(null)
      reset()
    },
    onError: (err: unknown) => {
      setResetError(getErrorMessage(err, "Failed to reset password."))
    },
  })

  const statusMutation = useMutation({
    mutationFn: ({ userId, isActive }: { userId: number; isActive: boolean }) =>
      updateAdminUserStatus(userId, { is_active: isActive }),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
      ])
      toast.success(
        `${updated.full_name} is now ${updated.is_active ? "active" : "inactive"}.`
      )
      setStatusError(null)
      setDeactivateTarget(null)
      setActivatingUserId(null)
    },
    onError: (err: unknown) => {
      const message = getErrorMessage(err, "Failed to update user status.")
      setStatusError(message)
      setActivatingUserId(null)
      toast.error(message)
    },
  })

  function formatAffiliation(user: UserResponse): string {
    if (user.role === "STUDENT") {
      const deptName =
        user.department_id !== null
          ? (officeMap.get(user.department_id)?.name ??
            `Dept #${user.department_id}`)
          : "No department"
      const yearLabel =
        user.academic_year !== null ? ` · Year ${user.academic_year}` : ""
      return `${deptName}${yearLabel}`
    }
    if (user.role === "OFFICE") {
      if (user.office_id !== null) {
        return officeMap.get(user.office_id)?.name ?? `Office #${user.office_id}`
      }
      return "Unlinked office"
    }
    return "System Administrator"
  }

  function handleOpenResetDialog(user: UserResponse) {
    setResetError(null)
    reset()
    setResetTarget(user)
  }

  function handleActivateStudent(user: UserResponse) {
    setStatusError(null)
    setActivatingUserId(user.id)
    statusMutation.mutate({ userId: user.id, isActive: true })
  }

  const users = usersQuery.data?.items ?? []
  const total = usersQuery.data?.total ?? 0

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
        <p className="text-sm text-muted-foreground">
          Browse students, office accounts, and admins, reset user credentials,
          and manage student access.
        </p>
      </div>

      {statusError && !deactivateTarget ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{statusError}</span>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="size-4" />
            User Directory
          </CardTitle>
          <CardDescription>
            Admin passwords can only be changed from Account Security. Office
            account activation is managed from the Offices page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="users-search">Search Users</Label>
              <Input
                id="users-search"
                placeholder="Name, email, or roll number..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="users-role-filter">Role</Label>
              <Select
                value={roleFilter}
                onValueChange={(val) => {
                  setRoleFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="users-role-filter" className="w-full">
                  <SelectValue placeholder="All Roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Roles</SelectItem>
                  <SelectItem value="STUDENT">Student</SelectItem>
                  <SelectItem value="OFFICE">Office</SelectItem>
                  <SelectItem value="ADMIN">Admin</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="users-status-filter">Status</Label>
              <Select
                value={statusFilter}
                onValueChange={(val) => {
                  setStatusFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="users-status-filter" className="w-full">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Statuses</SelectItem>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="INACTIVE">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="users-dept-filter">Department</Label>
              <Select
                value={departmentFilter}
                onValueChange={(val) => {
                  setDepartmentFilter(val)
                  setOffset(0)
                }}
              >
                <SelectTrigger id="users-dept-filter" className="w-full">
                  <SelectValue placeholder="All Departments" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Departments</SelectItem>
                  {departmentOptions.map((dept) => (
                    <SelectItem key={dept.id} value={String(dept.id)}>
                      {dept.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {usersQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading users...
            </div>
          ) : usersQuery.isError ? (
            <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(usersQuery.error, "Failed to load users.")}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void usersQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Affiliation</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={5}
                        className="py-8 text-center text-muted-foreground"
                      >
                        No users match the selected filters.
                      </TableCell>
                    </TableRow>
                  ) : (
                    users.map((user) => (
                      <TableRow key={user.id}>
                        <TableCell>
                          <div>
                            <p className="font-medium">{user.full_name}</p>
                            <p className="text-xs text-muted-foreground">
                              {user.email}
                              {user.roll_number ? ` · ${user.roll_number}` : ""}
                            </p>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{user.role}</Badge>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {formatAffiliation(user)}
                        </TableCell>
                        <TableCell>
                          <ActiveStatusBadge isActive={user.is_active} />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={user.role === "ADMIN"}
                              title={
                                user.role === "ADMIN"
                                  ? "Admins must change their own password in Account Security"
                                  : "Reset user password"
                              }
                              onClick={() => handleOpenResetDialog(user)}
                            >
                              <KeyRound className="size-3.5" />
                              Reset Password
                            </Button>

                            {user.role === "STUDENT" ? (
                              user.is_active ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setStatusError(null)
                                    setDeactivateTarget(user)
                                  }}
                                >
                                  Deactivate
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={
                                    statusMutation.isPending &&
                                    activatingUserId === user.id
                                  }
                                  onClick={() => handleActivateStudent(user)}
                                >
                                  {statusMutation.isPending &&
                                  activatingUserId === user.id ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : null}
                                  Activate
                                </Button>
                              )
                            ) : user.role === "OFFICE" ? (
                              <Button asChild variant="ghost" size="sm">
                                <Link to="/admin/offices">
                                  Manage in Offices
                                </Link>
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled
                                title="Admin account status cannot be modified"
                              >
                                Protected
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>

              <PaginationBar
                total={total}
                limit={PAGE_LIMIT}
                offset={offset}
                onOffsetChange={setOffset}
                isFetching={
                  usersQuery.isPlaceholderData || usersQuery.isFetching
                }
              />
            </>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={resetTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setResetTarget(null)
            setResetError(null)
            reset()
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset Password</DialogTitle>
            <DialogDescription>
              Set a new password for{" "}
              <span className="font-medium text-foreground">
                {resetTarget?.full_name}
              </span>
              . All existing sessions for this account will be revoked.
            </DialogDescription>
          </DialogHeader>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              void handleSubmit((values) => {
                if (!resetTarget) return
                setResetError(null)
                resetPasswordMutation.mutate({
                  userId: resetTarget.id,
                  newPassword: values.new_password,
                })
              })(e)
            }}
          >
            {resetError ? (
              <div
                className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                role="alert"
              >
                <AlertCircle className="size-4 shrink-0" />
                <span>{resetError}</span>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="admin-reset-new-password">New Password</Label>
              <Input
                id="admin-reset-new-password"
                type="password"
                placeholder="Minimum 8 characters"
                aria-invalid={Boolean(errors.new_password)}
                {...register("new_password")}
              />
              {errors.new_password ? (
                <p className="text-xs text-destructive">
                  {errors.new_password.message}
                </p>
              ) : null}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setResetTarget(null)
                  setResetError(null)
                  reset()
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={resetPasswordMutation.isPending}>
                {resetPasswordMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Save New Password
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deactivateTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeactivateTarget(null)
            setStatusError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Deactivate Student Account</DialogTitle>
            <DialogDescription>
              Are you sure you want to deactivate{" "}
              <span className="font-medium text-foreground">
                {deactivateTarget?.full_name}
              </span>
              ? Their active tokens will be revoked immediately.
            </DialogDescription>
          </DialogHeader>

          {statusError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{statusError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeactivateTarget(null)
                setStatusError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={statusMutation.isPending}
              onClick={() => {
                if (!deactivateTarget) return
                setStatusError(null)
                statusMutation.mutate({
                  userId: deactivateTarget.id,
                  isActive: false,
                })
              }}
            >
              {statusMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Deactivation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
