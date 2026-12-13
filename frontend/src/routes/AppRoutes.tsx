import { Suspense, lazy, type ReactNode } from "react"
import { Loader2 } from "lucide-react"
import { Route, Routes } from "react-router"

import { AppShell } from "@/components/layout/AppShell"
import { AccountSecurityPage } from "@/pages/AccountSecurityPage"
import { LoginPage } from "@/pages/LoginPage"
import { NotFoundPage } from "@/pages/NotFoundPage"
import { RoleHomePage } from "@/pages/RoleHomePage"
import { SignupPage } from "@/pages/SignupPage"
import {
  HomeRedirect,
  PublicOnlyRoute,
  RequireAuth,
  RequireRole,
} from "@/routes/RouteGuards"

const AdminDashboardPage = lazy(() =>
  import("@/pages/admin/AdminDashboardPage").then((m) => ({
    default: m.AdminDashboardPage,
  }))
)
const AdminOfficesPage = lazy(() =>
  import("@/pages/admin/AdminOfficesPage").then((m) => ({
    default: m.AdminOfficesPage,
  }))
)
const AdminUsersPage = lazy(() =>
  import("@/pages/admin/AdminUsersPage").then((m) => ({
    default: m.AdminUsersPage,
  }))
)
const AdminFormsPage = lazy(() =>
  import("@/pages/admin/AdminFormsPage").then((m) => ({
    default: m.AdminFormsPage,
  }))
)
const AdminApplicationsPage = lazy(() =>
  import("@/pages/admin/AdminApplicationsPage").then((m) => ({
    default: m.AdminApplicationsPage,
  }))
)
const OfficeFormsPage = lazy(() =>
  import("@/pages/office/OfficeFormsPage").then((m) => ({
    default: m.OfficeFormsPage,
  }))
)
const OfficeFormEditorPage = lazy(() =>
  import("@/pages/office/OfficeFormEditorPage").then((m) => ({
    default: m.OfficeFormEditorPage,
  }))
)
const OfficeWorkflowEditorPage = lazy(() =>
  import("@/pages/office/OfficeWorkflowEditorPage").then((m) => ({
    default: m.OfficeWorkflowEditorPage,
  }))
)
const OfficeInboxPage = lazy(() =>
  import("@/pages/office/OfficeInboxPage").then((m) => ({
    default: m.OfficeInboxPage,
  }))
)
const OfficeApplicationsPage = lazy(() =>
  import("@/pages/office/OfficeApplicationsPage").then((m) => ({
    default: m.OfficeApplicationsPage,
  }))
)
const StudentFormsPage = lazy(() =>
  import("@/pages/student/StudentFormsPage").then((m) => ({
    default: m.StudentFormsPage,
  }))
)
const StudentFormSubmitPage = lazy(() =>
  import("@/pages/student/StudentFormSubmitPage").then((m) => ({
    default: m.StudentFormSubmitPage,
  }))
)
const StudentApplicationsPage = lazy(() =>
  import("@/pages/student/StudentApplicationsPage").then((m) => ({
    default: m.StudentApplicationsPage,
  }))
)
const StudentResubmitPage = lazy(() =>
  import("@/pages/student/StudentResubmitPage").then((m) => ({
    default: m.StudentResubmitPage,
  }))
)

function PageLoader({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[240px] items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading view...
        </div>
      }
    >
      {children}
    </Suspense>
  )
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<HomeRedirect />} />

      <Route element={<PublicOnlyRoute />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
      </Route>

      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route path="/account/security" element={<AccountSecurityPage />} />

          <Route element={<RequireRole allowedRoles={["ADMIN"]} />}>
            <Route
              path="/admin"
              element={
                <PageLoader>
                  <AdminDashboardPage />
                </PageLoader>
              }
            />
            <Route
              path="/admin/offices"
              element={
                <PageLoader>
                  <AdminOfficesPage />
                </PageLoader>
              }
            />
            <Route
              path="/admin/users"
              element={
                <PageLoader>
                  <AdminUsersPage />
                </PageLoader>
              }
            />
            <Route
              path="/admin/forms"
              element={
                <PageLoader>
                  <AdminFormsPage />
                </PageLoader>
              }
            />
            <Route
              path="/admin/applications"
              element={
                <PageLoader>
                  <AdminApplicationsPage />
                </PageLoader>
              }
            />
          </Route>

          <Route element={<RequireRole allowedRoles={["OFFICE"]} />}>
            <Route
              path="/office"
              element={<RoleHomePage expectedRole="OFFICE" />}
            />
            <Route
              path="/office/inbox"
              element={
                <PageLoader>
                  <OfficeInboxPage />
                </PageLoader>
              }
            />
            <Route
              path="/office/applications"
              element={
                <PageLoader>
                  <OfficeApplicationsPage />
                </PageLoader>
              }
            />
            <Route
              path="/office/forms"
              element={
                <PageLoader>
                  <OfficeFormsPage />
                </PageLoader>
              }
            />
            <Route
              path="/office/forms/new"
              element={
                <PageLoader>
                  <OfficeFormEditorPage />
                </PageLoader>
              }
            />
            <Route
              path="/office/forms/:formId"
              element={
                <PageLoader>
                  <OfficeFormEditorPage />
                </PageLoader>
              }
            />
            <Route
              path="/office/forms/:formId/workflow"
              element={
                <PageLoader>
                  <OfficeWorkflowEditorPage />
                </PageLoader>
              }
            />
          </Route>

          <Route element={<RequireRole allowedRoles={["STUDENT"]} />}>
            <Route
              path="/student"
              element={<RoleHomePage expectedRole="STUDENT" />}
            />
            <Route
              path="/student/forms"
              element={
                <PageLoader>
                  <StudentFormsPage />
                </PageLoader>
              }
            />
            <Route
              path="/student/forms/:formId"
              element={
                <PageLoader>
                  <StudentFormSubmitPage />
                </PageLoader>
              }
            />
            <Route
              path="/student/applications"
              element={
                <PageLoader>
                  <StudentApplicationsPage />
                </PageLoader>
              }
            />
            <Route
              path="/student/applications/:applicationId/resubmit"
              element={
                <PageLoader>
                  <StudentResubmitPage />
                </PageLoader>
              }
            />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
