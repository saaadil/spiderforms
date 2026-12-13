import { ArrowRight } from "lucide-react"
import { Link } from "react-router"

import type { UserRole } from "@/api/types"
import { useAuth } from "@/auth/useAuth"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

interface PortalModule {
  title: string
  description: string
  to?: string
  actionLabel?: string
}

const ROLE_PORTAL_META: Record<
  UserRole,
  { heading: string; subtitle: string; modules: PortalModule[] }
> = {
  ADMIN: {
    heading: "System Administration",
    subtitle: "University-wide directory, form governance, and audit oversight.",
    modules: [
      {
        title: "Offices & Departments",
        description: "Provision departments and administrative review offices.",
      },
      {
        title: "Users & Access Control",
        description: "Audit user accounts, reset credentials, and manage activation status.",
      },
      {
        title: "Global Audit & Stats",
        description: "Inspect cross-office application history and throughput metrics.",
      },
    ],
  },
  OFFICE: {
    heading: "Office Workspace",
    subtitle: "Manage approval workflows, pending reviews, and issued forms.",
    modules: [
      {
        title: "Review Inbox",
        description: "Process FIFO submissions with approve, reject, or correction actions.",
        to: "/office/inbox",
        actionLabel: "Open Inbox",
      },
      {
        title: "Form Builder & DAG Workflows",
        description: "Design fields, conditional approval stages, and form lifecycle status.",
        to: "/office/forms",
        actionLabel: "Open Forms",
      },
      {
        title: "Application Archive",
        description: "Inspect issued forms and prior stages your office reviewed.",
        to: "/office/applications",
        actionLabel: "View Archive",
      },
    ],
  },
  STUDENT: {
    heading: "Student Portal",
    subtitle: "Discover eligible forms, submit documents securely, and track approvals.",
    modules: [
      {
        title: "Available Forms",
        description: "Browse active forms tailored to your department and academic year.",
        to: "/student/forms",
        actionLabel: "Browse Forms",
      },
      {
        title: "Application Tracking",
        description: "Monitor live workflow stages, office comments, and timeline history.",
        to: "/student/applications",
        actionLabel: "My Applications",
      },
      {
        title: "Resubmissions & Downloads",
        description: "Respond to correction requests and retrieve encrypted attachments.",
        to: "/student/applications",
        actionLabel: "View Submissions",
      },
    ],
  },
}

export function RoleHomePage({ expectedRole }: { expectedRole: UserRole }) {
  const { user } = useAuth()

  if (!user) {
    return null
  }

  const meta = ROLE_PORTAL_META[expectedRole]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {meta.heading}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{meta.subtitle}</p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{user.full_name}</CardTitle>
              <CardDescription>{user.email}</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge>{user.role}</Badge>
              <Badge variant={user.is_active ? "secondary" : "destructive"}>
                {user.is_active ? "Active" : "Inactive"}
              </Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            {user.roll_number && (
              <div>
                <dt className="text-muted-foreground">Roll Number</dt>
                <dd className="font-medium">{user.roll_number}</dd>
              </div>
            )}
            {user.department_id !== null && (
              <div>
                <dt className="text-muted-foreground">Department ID</dt>
                <dd className="font-medium">{user.department_id}</dd>
              </div>
            )}
            {user.academic_year !== null && (
              <div>
                <dt className="text-muted-foreground">Academic Year</dt>
                <dd className="font-medium">Year {user.academic_year}</dd>
              </div>
            )}
            {user.office_id !== null && (
              <div>
                <dt className="text-muted-foreground">Assigned Office ID</dt>
                <dd className="font-medium">{user.office_id}</dd>
              </div>
            )}
          </dl>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-3">
        {meta.modules.map((mod) => (
          <Card key={mod.title}>
            <CardHeader>
              <CardTitle className="text-base">{mod.title}</CardTitle>
              <CardDescription>{mod.description}</CardDescription>
            </CardHeader>
            <CardContent>
              {mod.to ? (
                <Button asChild variant="outline" size="sm">
                  <Link to={mod.to}>
                    {mod.actionLabel ?? "Open"}
                    <ArrowRight className="size-4" />
                  </Link>
                </Button>
              ) : (
                <Badge variant="outline">Upcoming Module</Badge>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}
