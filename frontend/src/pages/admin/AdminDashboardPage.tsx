import { useMemo, useState, type CSSProperties } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowRight,
  Building2,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  GraduationCap,
  Loader2,
} from "lucide-react"
import { Link } from "react-router"
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"

import { getAdminStats } from "@/api/admin"
import type { ApplicationStatus, FormCompletionStat } from "@/api/types"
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

type TrendWindowDays = 7 | 30 | 90

const TREND_WINDOW_OPTIONS: readonly TrendWindowDays[] = [7, 30, 90]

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

const FORM_PIE_COLORS = [
  "#0284c7",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#e11d48",
  "#0891b2",
  "#64748b",
] as const

const CHART_TOOLTIP_STYLE: CSSProperties = {
  backgroundColor: "var(--popover)",
  color: "var(--popover-foreground)",
  borderColor: "var(--border)",
  borderRadius: "var(--radius)",
  fontSize: "12px",
}

const CHART_TOOLTIP_LABEL_STYLE: CSSProperties = {
  color: "var(--popover-foreground)",
  fontWeight: 600,
}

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

const UTC_SHORT_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
})

function formatShortUtcDate(dateStr: string): string {
  const parsed = new Date(`${dateStr}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return dateStr
  return UTC_SHORT_DATE_FORMATTER.format(parsed)
}

function truncateText(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
}

export function formatProcessingTime(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) {
    return "—"
  }
  if (hours >= 24) {
    return `${(hours / 24).toFixed(1)}d`
  }
  if (hours >= 1) {
    return `${hours.toFixed(1)}h`
  }
  if (hours > 0 && hours < 1 / 60) {
    return "< 1m"
  }
  const minutes = Math.min(59, Math.max(0, Math.round(hours * 60)))
  return `${minutes}m`
}

interface FormPieSlice extends FormCompletionStat {
  color: string
}

function buildCompletedFormSlices(
  items: readonly FormCompletionStat[]
): FormPieSlice[] {
  if (items.length === 0) return []
  const topSix = items.slice(0, 6).map((item, idx) => ({
    ...item,
    color: FORM_PIE_COLORS[idx]!,
  }))
  if (items.length <= 6) return topSix

  const rest = items.slice(6)
  const otherTotals = rest.reduce(
    (acc, item) => ({
      completed_count: acc.completed_count + item.completed_count,
      approved_count: acc.approved_count + item.approved_count,
      rejected_count: acc.rejected_count + item.rejected_count,
    }),
    { completed_count: 0, approved_count: 0, rejected_count: 0 }
  )

  return [
    ...topSix,
    {
      form_id: -1,
      form_title: "Other",
      ...otherTotals,
      color: FORM_PIE_COLORS[6],
    },
  ]
}

export function AdminDashboardPage() {
  const [days, setDays] = useState<TrendWindowDays>(30)

  const statsQuery = useQuery({
    queryKey: ["admin", "stats", days],
    queryFn: ({ signal }) => getAdminStats(signal, days),
    placeholderData: keepPreviousData,
  })

  const stats = statsQuery.data

  const statusBreakdown = useMemo(() => {
    const counts = stats?.applications_by_status ?? {}
    return STATUS_ORDER.map((item) => ({
      ...item,
      count: counts[item.key] ?? 0,
    }))
  }, [stats])

  const completedFormSlices = useMemo(
    () => buildCompletedFormSlices(stats?.completed_by_form ?? []),
    [stats]
  )

  const topOffices = useMemo(
    () => (stats?.office_stats ?? []).slice(0, 10),
    [stats]
  )

  const hasOfficeActivity = useMemo(
    () =>
      (stats?.office_stats ?? []).some(
        (office) =>
          office.issued_applications > 0 ||
          office.pending_inbox > 0 ||
          office.actions_taken > 0
      ),
    [stats]
  )

  const completionSubtitle = useMemo(() => {
    if (!stats || stats.total_applications === 0) {
      return "0 completed"
    }
    const pct = Math.round(
      (stats.completed_applications / stats.total_applications) * 100
    )
    return `${stats.completed_applications} completed (${pct}%)`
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
        {statsQuery.isFetching && !statsQuery.isLoading ? (
          <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            <span>Updating analytics…</span>
          </div>
        ) : null}
      </div>

      {statsQuery.isLoading ? (
        <div
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
          aria-label="Loading system metrics"
        >
          {Array.from({ length: 5 }).map((_, index) => (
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
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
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
                  {completionSubtitle}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Avg. Processing Time
                </CardTitle>
                <Clock className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">
                  {formatProcessingTime(stats.avg_processing_time_hours)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {stats.completed_applications > 0
                    ? "Across finalized outcomes"
                    : "No finalized applications yet"}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>Submission &amp; Completion Trends</CardTitle>
                <CardDescription>
                  Daily UTC submission and completion volume over the last{" "}
                  {days} days.
                </CardDescription>
              </div>
              <div
                className="inline-flex items-center gap-1"
                role="group"
                aria-label="Trend time window"
              >
                {TREND_WINDOW_OPTIONS.map((windowDays) => (
                  <Button
                    key={windowDays}
                    type="button"
                    size="sm"
                    variant={days === windowDays ? "default" : "outline"}
                    aria-pressed={days === windowDays}
                    onClick={() => setDays(windowDays)}
                  >
                    {windowDays}d
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              <div className="h-[280px] w-full">
                <ResponsiveContainer width="100%" height={280} minWidth={1}>
                  <LineChart
                    data={stats.trends}
                    margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border)"
                    />
                    <XAxis
                      dataKey="date"
                      tickFormatter={formatShortUtcDate}
                      tickLine={false}
                      axisLine={false}
                      fontSize={12}
                      minTickGap={20}
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                      fontSize={12}
                    />
                    <Tooltip
                      contentStyle={CHART_TOOLTIP_STYLE}
                      labelStyle={CHART_TOOLTIP_LABEL_STYLE}
                      labelFormatter={(label) =>
                        `${formatShortUtcDate(String(label))} UTC`
                      }
                    />
                    <Legend />
                    <Line
                      type="monotone"
                      dataKey="submitted"
                      name="Submitted"
                      stroke="#0284c7"
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="completed"
                      name="Completed"
                      stroke="#059669"
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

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
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="var(--border)"
                      />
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
                      <Tooltip
                        contentStyle={CHART_TOOLTIP_STYLE}
                        labelStyle={CHART_TOOLTIP_LABEL_STYLE}
                      />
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
                <CardDescription>
                  Exact counts per stage outcome.
                </CardDescription>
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

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Completed Applications by Form</CardTitle>
                <CardDescription>
                  Finalized outcomes across top forms (top 6 shown individually).
                </CardDescription>
              </CardHeader>
              <CardContent>
                {completedFormSlices.length === 0 ? (
                  <div className="flex h-[260px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                    No completed applications yet.
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="h-[260px] w-full">
                      <ResponsiveContainer width="100%" height={260} minWidth={1}>
                        <PieChart>
                          <Pie
                            data={completedFormSlices}
                            dataKey="completed_count"
                            nameKey="form_title"
                            cx="50%"
                            cy="50%"
                            innerRadius={56}
                            outerRadius={92}
                            paddingAngle={2}
                          >
                            {completedFormSlices.map((slice) => (
                              <Cell key={slice.form_id} fill={slice.color} />
                            ))}
                          </Pie>
                          <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <ul className="grid gap-2 sm:grid-cols-2">
                      {completedFormSlices.map((slice) => (
                        <li
                          key={slice.form_id}
                          className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="size-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: slice.color }}
                              aria-hidden="true"
                            />
                            <span
                              className="truncate font-medium"
                              title={slice.form_title}
                            >
                              {truncateText(slice.form_title, 24)}
                            </span>
                          </div>
                          <span className="shrink-0 text-muted-foreground tabular-nums">
                            {slice.approved_count}A / {slice.rejected_count}R
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Office &amp; Department Workload</CardTitle>
                <CardDescription>
                  Issued forms, pending inbox queues, and review actions across
                  top offices.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {topOffices.length === 0 || !hasOfficeActivity ? (
                  <div className="flex h-[280px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                    No office activity recorded yet.
                  </div>
                ) : (
                  <div className="h-[280px] w-full">
                    <ResponsiveContainer width="100%" height={280} minWidth={1}>
                      <BarChart
                        data={topOffices}
                        margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--border)"
                        />
                        <XAxis
                          dataKey="office_name"
                          tickFormatter={(value: string) =>
                            truncateText(value, 14)
                          }
                          tickLine={false}
                          axisLine={false}
                          fontSize={12}
                          interval={0}
                          angle={topOffices.length > 5 ? -20 : 0}
                          textAnchor={topOffices.length > 5 ? "end" : "middle"}
                          height={topOffices.length > 5 ? 56 : 30}
                        />
                        <YAxis
                          allowDecimals={false}
                          tickLine={false}
                          axisLine={false}
                          fontSize={12}
                        />
                        <Tooltip
                          contentStyle={CHART_TOOLTIP_STYLE}
                          labelStyle={CHART_TOOLTIP_LABEL_STYLE}
                        />
                        <Legend />
                        <Bar
                          dataKey="issued_applications"
                          name="Issued Apps"
                          fill="#0284c7"
                          radius={[4, 4, 0, 0]}
                        />
                        <Bar
                          dataKey="pending_inbox"
                          name="Pending Inbox"
                          fill="#d97706"
                          radius={[4, 4, 0, 0]}
                        />
                        <Bar
                          dataKey="actions_taken"
                          name="Actions Taken"
                          fill="#059669"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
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
