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
            <Route path="/admin" element={<RoleHomePage expectedRole="ADMIN" />} />
          </Route>

          <Route element={<RequireRole allowedRoles={["OFFICE"]} />}>
            <Route
              path="/office"
              element={<RoleHomePage expectedRole="OFFICE" />}
            />
          </Route>

          <Route element={<RequireRole allowedRoles={["STUDENT"]} />}>
            <Route
              path="/student"
              element={<RoleHomePage expectedRole="STUDENT" />}
            />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
