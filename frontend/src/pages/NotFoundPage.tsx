import { Link } from "react-router"

import { getRoleHomePath } from "@/auth/roleRoutes"
import { useAuth } from "@/auth/useAuth"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

export function NotFoundPage() {
  const { user } = useAuth()
  const backPath = user ? getRoleHomePath(user.role) : "/login"
  const backLabel = user ? "Return to dashboard" : "Go to sign in"

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-6">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <CardTitle className="text-2xl">404 — Page not found</CardTitle>
          <CardDescription>
            The page you requested does not exist or has been moved.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link to={backPath}>{backLabel}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
