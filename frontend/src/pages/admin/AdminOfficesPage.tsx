import { useMemo, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, Building2, Loader2, Plus, Trash2 } from "lucide-react"
import { Controller, useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"

import {
  createAdminOffice,
  deleteAdminOffice,
  listAdminOffices,
  updateAdminOfficeStatus,
} from "@/api/admin"
import type { OfficeWithUserResponse } from "@/api/types"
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
import { formatDateTime, getErrorMessage } from "@/lib/format"

const createOfficeSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Office name is required")
    .max(120, "Office name must be at most 120 characters"),
  office_type: z.enum(["DEPARTMENT", "ADMIN_OFFICE"]),
  full_name: z
    .string()
    .trim()
    .min(1, "Officer full name is required")
    .max(150, "Full name must be at most 150 characters"),
  email: z
    .string()
    .trim()
    .min(1, "Officer email is required")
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
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
})

type CreateOfficeFormValues = z.infer<typeof createOfficeSchema>

function formatOfficeType(officeType: string): string {
  if (officeType === "DEPARTMENT") return "Department"
  if (officeType === "ADMIN_OFFICE") return "Admin Office"
  return officeType
}

export function AdminOfficesPage() {
  const queryClient = useQueryClient()
  const [searchTerm, setSearchTerm] = useState("")
  const [typeFilter, setTypeFilter] = useState<string>("ALL")
  const [statusFilter, setStatusFilter] = useState<string>("ALL")

  const [createOpen, setCreateOpen] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const [deactivateTarget, setDeactivateTarget] =
    useState<OfficeWithUserResponse | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [activatingOfficeId, setActivatingOfficeId] = useState<number | null>(
    null
  )
  const [deleteTarget, setDeleteTarget] =
    useState<OfficeWithUserResponse | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const officesQuery = useQuery({
    queryKey: ["admin", "offices"],
    queryFn: ({ signal }) => listAdminOffices(signal),
  })

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CreateOfficeFormValues>({
    resolver: zodResolver(createOfficeSchema),
    defaultValues: {
      name: "",
      office_type: "DEPARTMENT",
      full_name: "",
      email: "",
      password: "",
    },
  })

  const createMutation = useMutation({
    mutationFn: createAdminOffice,
    onSuccess: async (created) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "offices"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
      ])
      toast.success(`Office "${created.name}" created.`)
      setCreateError(null)
      setCreateOpen(false)
      reset()
    },
    onError: (err: unknown) => {
      setCreateError(getErrorMessage(err, "Failed to create office."))
    },
  })

  const statusMutation = useMutation({
    mutationFn: ({
      officeId,
      isActive,
    }: {
      officeId: number
      isActive: boolean
    }) => updateAdminOfficeStatus(officeId, { is_active: isActive }),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "offices"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
      ])
      toast.success(
        `${updated.name} is now ${updated.is_active ? "active" : "inactive"}.`
      )
      setStatusError(null)
      setDeactivateTarget(null)
      setActivatingOfficeId(null)
    },
    onError: (err: unknown) => {
      const message = getErrorMessage(err, "Failed to update office status.")
      setStatusError(message)
      setActivatingOfficeId(null)
      toast.error(message)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: ({ officeId }: { officeId: number; name: string }) =>
      deleteAdminOffice(officeId),
    onSuccess: async (_data, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "offices"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
      ])
      toast.success(`Office "${variables.name}" removed.`)
      setDeleteError(null)
      setDeleteTarget(null)
    },
    onError: (err: unknown) => {
      const message = getErrorMessage(err, "Failed to remove office.")
      setDeleteError(message)
      toast.error(message)
    },
  })

  const filteredOffices = useMemo(() => {
    const list = officesQuery.data ?? []
    const q = searchTerm.trim().toLowerCase()
    return list.filter((office) => {
      if (typeFilter !== "ALL" && office.office_type !== typeFilter) {
        return false
      }
      if (statusFilter === "ACTIVE" && !office.is_active) {
        return false
      }
      if (statusFilter === "INACTIVE" && office.is_active) {
        return false
      }
      if (q) {
        const haystacks = [
          office.name,
          office.office_user?.full_name ?? "",
          office.office_user?.email ?? "",
        ]
        if (!haystacks.some((item) => item.toLowerCase().includes(q))) {
          return false
        }
      }
      return true
    })
  }, [officesQuery.data, searchTerm, typeFilter, statusFilter])

  function handleOpenCreateDialog(nextOpen: boolean) {
    setCreateOpen(nextOpen)
    if (!nextOpen) {
      setCreateError(null)
      reset()
    }
  }

  function handleActivate(office: OfficeWithUserResponse) {
    setStatusError(null)
    setActivatingOfficeId(office.id)
    statusMutation.mutate({ officeId: office.id, isActive: true })
  }

  function handleOpenDeactivate(office: OfficeWithUserResponse) {
    setStatusError(null)
    setDeactivateTarget(office)
  }

  function handleOpenDelete(office: OfficeWithUserResponse) {
    setDeleteError(null)
    setDeleteTarget(office)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Offices</h1>
          <p className="text-sm text-muted-foreground">
            Provision departments and administrative offices with linked
            officer accounts.
          </p>
        </div>

        <Button
          type="button"
          onClick={() => {
            setCreateError(null)
            setCreateOpen(true)
          }}
        >
          <Plus className="size-4" />
          Create Office
        </Button>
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
            <Building2 className="size-4" />
            Institutional Offices ({filteredOffices.length})
          </CardTitle>
          <CardDescription>
            Unreferenced offices can be removed permanently; offices referenced
            by students, forms, workflows, or audit history must be deactivated
            instead.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="office-search">Search Offices</Label>
              <Input
                id="office-search"
                placeholder="Search by office or officer..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="office-type-filter">Office Type</Label>
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger id="office-type-filter" className="w-full">
                  <SelectValue placeholder="All Types" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Types</SelectItem>
                  <SelectItem value="DEPARTMENT">Department</SelectItem>
                  <SelectItem value="ADMIN_OFFICE">Admin Office</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="office-status-filter">Status</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger id="office-status-filter" className="w-full">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Statuses</SelectItem>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="INACTIVE">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {officesQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading offices...
            </div>
          ) : officesQuery.isError ? (
            <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4 shrink-0" />
                {getErrorMessage(officesQuery.error, "Failed to load offices.")}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void officesQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Office Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Linked Officer</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredOffices.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="py-8 text-center text-muted-foreground"
                    >
                      No offices match the selected filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredOffices.map((office) => (
                    <TableRow key={office.id}>
                      <TableCell className="font-medium">{office.name}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">
                          {formatOfficeType(office.office_type)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {office.office_user ? (
                          <div>
                            <p className="font-medium">
                              {office.office_user.full_name}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {office.office_user.email}
                            </p>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">Unlinked</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <ActiveStatusBadge isActive={office.is_active} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatDateTime(office.created_at)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          {office.is_active ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenDeactivate(office)}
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
                                activatingOfficeId === office.id
                              }
                              onClick={() => handleActivate(office)}
                            >
                              {statusMutation.isPending &&
                              activatingOfficeId === office.id ? (
                                <Loader2 className="size-4 animate-spin" />
                              ) : null}
                              Activate
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            aria-label={`Remove ${office.name}`}
                            onClick={() => handleOpenDelete(office)}
                          >
                            <Trash2 className="size-3.5" />
                            Remove
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={handleOpenCreateDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create Office</DialogTitle>
            <DialogDescription>
              Create a department or admin office along with its primary officer
              login account.
            </DialogDescription>
          </DialogHeader>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              void handleSubmit((values) => {
                setCreateError(null)
                createMutation.mutate(values)
              })(e)
            }}
          >
            {createError ? (
              <div
                className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                role="alert"
              >
                <AlertCircle className="size-4 shrink-0" />
                <span>{createError}</span>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="create-office-name">Office Name</Label>
              <Input
                id="create-office-name"
                placeholder="e.g. Mechanical Engineering"
                aria-invalid={Boolean(errors.name)}
                {...register("name")}
              />
              {errors.name ? (
                <p className="text-xs text-destructive">{errors.name.message}</p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-office-type">Office Type</Label>
              <Controller
                name="office_type"
                control={control}
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="create-office-type" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="DEPARTMENT">Department</SelectItem>
                      <SelectItem value="ADMIN_OFFICE">Admin Office</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              {errors.office_type ? (
                <p className="text-xs text-destructive">
                  {errors.office_type.message}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-office-fullname">Officer Full Name</Label>
              <Input
                id="create-office-fullname"
                placeholder="e.g. Mechanical Coordinator"
                aria-invalid={Boolean(errors.full_name)}
                {...register("full_name")}
              />
              {errors.full_name ? (
                <p className="text-xs text-destructive">
                  {errors.full_name.message}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-office-email">Officer Email</Label>
              <Input
                id="create-office-email"
                type="text"
                inputMode="email"
                placeholder="e.g. mech@spiderforms.local"
                aria-invalid={Boolean(errors.email)}
                {...register("email")}
              />
              {errors.email ? (
                <p className="text-xs text-destructive">
                  {errors.email.message}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-office-password">Initial Password</Label>
              <Input
                id="create-office-password"
                type="password"
                placeholder="Minimum 8 characters"
                aria-invalid={Boolean(errors.password)}
                {...register("password")}
              />
              {errors.password ? (
                <p className="text-xs text-destructive">
                  {errors.password.message}
                </p>
              ) : null}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenCreateDialog(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Create Office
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
            <DialogTitle>Deactivate Office</DialogTitle>
            <DialogDescription>
              Are you sure you want to deactivate{" "}
              <span className="font-medium text-foreground">
                {deactivateTarget?.name}
              </span>
              ? The linked officer will be logged out immediately and unable to
              sign in until reactivated.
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
                  officeId: deactivateTarget.id,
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

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Remove Office</DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently remove{" "}
              <span className="font-medium text-foreground">
                {deleteTarget?.name}
              </span>{" "}
              and its linked officer account? Unreferenced offices are deleted;
              referenced offices must be deactivated instead to preserve audit
              integrity.
            </DialogDescription>
          </DialogHeader>

          {deleteError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{deleteError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeleteTarget(null)
                setDeleteError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (!deleteTarget) return
                setDeleteError(null)
                deleteMutation.mutate({
                  officeId: deleteTarget.id,
                  name: deleteTarget.name,
                })
              }}
            >
              {deleteMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Removal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
