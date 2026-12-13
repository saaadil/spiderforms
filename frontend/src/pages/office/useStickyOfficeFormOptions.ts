import { useCallback, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"

import { listForms } from "@/api/forms"
import type { ApplicationSummaryResponse } from "@/api/types"

export interface FormFilterOption {
  id: number
  title: string
}

export function useStickyOfficeFormOptions(
  currentItems: readonly ApplicationSummaryResponse[]
) {
  const [seenForms, setSeenForms] = useState<FormFilterOption[]>([])

  const publishedFormsQuery = useQuery({
    queryKey: ["office", "forms", { is_published: true }],
    queryFn: ({ signal }) => listForms({ is_published: true }, signal),
  })

  const recordSeenForms = useCallback(
    (items: readonly ApplicationSummaryResponse[]) => {
      if (items.length === 0) return
      setSeenForms((prev) => {
        const map = new Map<number, string>(
          prev.map((item) => [item.id, item.title])
        )
        let changed = false
        for (const app of items) {
          if (map.get(app.form_id) !== app.form_title) {
            map.set(app.form_id, app.form_title)
            changed = true
          }
        }
        if (!changed) return prev
        return Array.from(map, ([id, title]) => ({ id, title }))
      })
    },
    []
  )

  const formOptions = useMemo(() => {
    const map = new Map<number, string>()
    for (const form of publishedFormsQuery.data ?? []) {
      if (form.is_published) {
        map.set(form.id, form.title)
      }
    }
    for (const app of currentItems) {
      if (!map.has(app.form_id)) {
        map.set(app.form_id, app.form_title)
      }
    }
    for (const seen of seenForms) {
      if (!map.has(seen.id)) {
        map.set(seen.id, seen.title)
      }
    }
    return Array.from(map, ([id, title]) => ({ id, title })).sort((a, b) =>
      a.title.localeCompare(b.title)
    )
  }, [publishedFormsQuery.data, currentItems, seenForms])

  return {
    formOptions,
    recordSeenForms,
  }
}
