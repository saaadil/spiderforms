import { useCallback, useEffect, useRef, useState } from "react"

export interface UseDebouncedSearchOptions {
  delayMs?: number
  initialValue?: string
  onSettled?: (settledValue: string) => void
}

export function useDebouncedSearch({
  delayMs = 300,
  initialValue = "",
  onSettled,
}: UseDebouncedSearchOptions = {}) {
  const [searchInput, setSearchInputState] = useState(initialValue)
  const [debouncedSearch, setDebouncedSearch] = useState(initialValue)
  const timerRef = useRef<number | null>(null)
  const onSettledRef = useRef(onSettled)

  useEffect(() => {
    onSettledRef.current = onSettled
  }, [onSettled])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        globalThis.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const setSearchInput = useCallback(
    (nextValue: string) => {
      setSearchInputState(nextValue)
      if (timerRef.current !== null) {
        globalThis.clearTimeout(timerRef.current)
      }
      timerRef.current = globalThis.setTimeout(() => {
        timerRef.current = null
        setDebouncedSearch(nextValue)
        onSettledRef.current?.(nextValue)
      }, delayMs)
    },
    [delayMs]
  )

  const clearSearch = useCallback(() => {
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setSearchInputState("")
    setDebouncedSearch("")
    onSettledRef.current?.("")
  }, [])

  return {
    searchInput,
    debouncedSearch,
    setSearchInput,
    clearSearch,
  }
}
