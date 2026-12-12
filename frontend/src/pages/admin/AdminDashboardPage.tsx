import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowRight,
  Building2,
  ClipboardList,
  FileSpreadsheet,
  GraduationCap,
} from "lucide-react"
import { Link } from "react-router"
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"

import { getAdminStats } from "@/api/admin"
import type { ApplicationStatus } from "@/api/types"
import { ApplicationStatusBadge } from "@/components/shared/StatusBadge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { getErrorMessage } from "@/lib/format"

const STATUS_ORDER: Array<{
  key: ApplicationStatus
  label: string
  color: string
}> = [
  { key: "IN_PROGRESS", label: "In Progress", color: "#0284c7" },
  {
    key: "CORRECTION_REQUIRED",
    label: "Correction Required",
    color: "#d97706",
  },
  { key: "APPROVED", label: "Approved", color: "#059669" },
  { key: "REJECTED", label: "Rejected", color: "#dc2626" },
]

const QUICK_LINKS = [
  {
    to: "/admin/offices",
    title: "Manage Offices",
    description:
      "Create departments or admin offices and control office account status.",
    icon: Building2,
  },
  {
    to: "/admin/users",
    title: "User Directory",
    description:
      "Search students, officers, and admins, reset passwords, or toggle student access.",
    icon: GraduationCap,
  },
  {
    to: "/admin/forms",
    title: "Forms & Workflows",
    description:
      "Inspect cross-office schemas and workflows or close/reopen published forms.",
    icon: FileSpreadsheet,
  },
  {
    to: "/admin/applications",
    title: "Global Applications Audit",
    description:
      "Filter all student submissions, inspect answers, and review encrypted attachments.",
    icon: ClipboardList,
  },
] as const

export function AdminDashboardPage() {
  const statsQuery = useQuery({
    queryKey: ["admin", "stats"],
    queryFn: ({ signal }) => getAdminStats(signal),
  })

  const stats = statsQuery.data

  const statusBreakdown = useMemo(() => {
    const counts = stats?.applications_by_status ?? {}
    return STATUS_ORDER.map((item) => ({
      ...item,
      count: counts[item.key] ?? 0,
    }))
  }, [stats])

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            System Administration
          </h1>
          <p className="text-sm text-muted-foreground">
            Monitor institutional offices, user adoption, published forms, and
            application throughput.
          </p>
        </div>
      </div>

      {statsQuery.isLoading ? (
        <div
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          aria-label="Loading system metrics"
        >
          {Array.from({ length: 4 }).map((_, index) => (
            <Card key={index}>
              <CardHeader className="pb-2">
                <div className="h-4 w-24 animate-pulse rounded bg-muted" />
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="h-8 w-16 animate-pulse rounded bg-muted" />
                <div className="h-3 w-32 animate-pulse rounded bg-muted" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : statsQuery.isError ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                {getErrorMessage(
                  statsQuery.error,
                  "Failed to load system statistics."
                )}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void statsQuery.refetch()}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : stats ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Offices
                </CardTitle>
                <Building2 className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{stats.total_offices}</p>
                <p className="text-xs text-muted-foreground">
                  {stats.active_offices} active offices
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Students
                </CardTitle>
                <GraduationCap className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{stats.total_students}</p>
                <p className="text-xs text-muted-foreground">
                  Registered student accounts
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Forms
                </CardTitle>
                <FileSpreadsheet className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{stats.total_forms}</p>
                <p className="text-xs text-muted-foreground">
                  {stats.published_forms} published forms
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Applications
                </CardTitle>
                <ClipboardList className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{stats.total_applications}</p>
                <p className="text-xs text-muted-foreground">
                  Across all workflows
                </p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Applications by Status</CardTitle>
                <CardDescription>
                  Distribution across active review, correction, and finalized
                  outcomes.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-[280px] w-full">
                  <ResponsiveContainer width="100%" height={280} minWidth={1}>
                    <BarChart
                      data={statusBreakdown}
                      margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tickLine={false}
                        axisLine={false}
                        fontSize={12}
                      />
                      <YAxis
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        fontSize={12}
                      />
                      <Tooltip />
                      <Bar dataKey="count" name="Applications" radius={[6, 6, 0, 0]}>
                        {statusBreakdown.map((entry) => (
                          <Cell key={entry.key} fill={entry.color} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Status Summary</CardTitle>
                <CardDescription>Exact counts per stage outcome.</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="space-y-3">
                  {statusBreakdown.map((item) => (
                    <li
                      key={item.key}
                      className="flex items-center justify-between rounded-md border px-3 py-2"
                    >
                      <ApplicationStatusBadge status={item.key} />
                      <span className="text-sm font-semibold tabular-nums">
                        {item.count}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold tracking-tight">
          Administration Tools
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {QUICK_LINKS.map((item) => {
            const Icon = item.icon
            return (
              <Card
                key={item.to}
                className="transition-colors hover:border-primary/40"
              >
                <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                  <div className="space-y-1">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Icon className="size-4 text-primary" />
                      {item.title}
                    </CardTitle>
                    <CardDescription>{item.description}</CardDescription>
                  </div>
                  <Button asChild variant="outline" size="sm">
                    <Link to={item.to}>
                      Open
                      <ArrowRight className="size-4" />
                    </Link>
                  </Button>
                </CardHeader>
              </Card>
            )
          })}
        </div>
      </section>
    </div>
  )
}
