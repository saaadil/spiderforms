import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Calendar,
  FileSpreadsheet,
  Loader2,
} from "lucide-react"
import { Link } from "react-router"

import { listStudentForms } from "@/api/student"
import { Badge } from "@/components/ui/badge"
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
import { formatDateTime, getErrorMessage } from "@/lib/format"

export function StudentFormsPage() {
  const [searchTerm, setSearchTerm] = useState("")

  const formsQuery = useQuery({
    queryKey: ["student", "forms"],
    queryFn: ({ signal }) => listStudentForms(signal),
  })

  const filteredForms = useMemo(() => {
    const forms = formsQuery.data ?? []
    const q = searchTerm.trim().toLowerCase()
    if (!q) return forms
    return forms.filter(
      (form) =>
        form.title.toLowerCase().includes(q) ||
        (form.description ?? "").toLowerCase().includes(q) ||
        form.issued_by_office_name.toLowerCase().includes(q)
    )
  }, [formsQuery.data, searchTerm])

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Available Forms
          </h1>
          <p className="text-sm text-muted-foreground">
            Open institutional forms matching your department and academic year.
          </p>
        </div>

        <div className="w-full sm:w-72">
          <Label htmlFor="student-forms-search" className="sr-only">
            Search Forms
          </Label>
          <Input
            id="student-forms-search"
            placeholder="Search by title or office..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      {formsQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-14 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading available forms...
        </div>
      ) : formsQuery.isError ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                {getErrorMessage(
                  formsQuery.error,
                  "Failed to load available forms."
                )}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void formsQuery.refetch()}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : filteredForms.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            {(formsQuery.data ?? []).length === 0
              ? "No forms are currently open for your department and year."
              : "No forms match your search criteria."}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredForms.map((form) => (
            <Card key={form.id} className="flex flex-col justify-between">
              <CardHeader className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <FileSpreadsheet className="size-4 shrink-0 text-primary" />
                    <span>{form.title}</span>
                  </CardTitle>
                  <Badge variant="secondary" className="shrink-0 text-[11px]">
                    {form.target_years && form.target_years.length > 0
                      ? `Years ${form.target_years.join(", ")}`
                      : "All Years"}
                  </Badge>
                </div>
                {form.description ? (
                  <CardDescription className="line-clamp-3">
                    {form.description}
                  </CardDescription>
                ) : (
                  <CardDescription>
                    Complete and submit this form for review.
                  </CardDescription>
                )}
              </CardHeader>

              <CardContent className="space-y-1.5 text-xs text-muted-foreground">
                <p className="flex items-center gap-1.5">
                  <Building2 className="size-3.5 shrink-0" />
                  <span>Issued by {form.issued_by_office_name}</span>
                </p>
                <p className="flex items-center gap-1.5">
                  <Calendar className="size-3.5 shrink-0" />
                  <span>Published {formatDateTime(form.created_at)}</span>
                </p>
              </CardContent>

              <CardFooter className="border-t pt-4">
                <Button asChild className="w-full">
                  <Link to={`/student/forms/${form.id}`}>
                    Fill &amp; Submit
                    <ArrowRight className="size-4" />
                  </Link>
                </Button>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
