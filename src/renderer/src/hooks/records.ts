import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConversationPage, ConversationSearch } from '../../../shared/types'
import { api, errorMessage } from '../lib/api'

/** The same query backs the details preview and the paginated history panel. */
export function useRecords(request: ConversationSearch, revision: string) {
  const [data, setData] = useState<{ request: ConversationSearch; page: ConversationPage }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const pages = useRef(1)
  const page = data?.request === request ? data.page : undefined

  const load = useCallback(
    async (previous?: ConversationPage) => {
      const ticket = ++sequence.current
      setBusy(true)
      setError('')
      try {
        // On refresh keep the pages the user has expanded. A different query starts at page one.
        const target = previous ? pages.current + 1 : pages.current
        let loaded = previous ? pages.current : 0
        const page: ConversationPage = { ...previous, results: [...(previous?.results ?? [])], hasMore: true }
        while (loaded < target && page.hasMore) {
          const next = await api.searchConversation({ ...request, before: page.results.at(-1)?.seq })
          if (sequence.current !== ticket) return
          page.results.push(...next.results)
          page.hasMore = next.hasMore
          page.totalFiles ??= next.totalFiles
          loaded++
        }
        pages.current = loaded
        setData({ request, page })
      } catch (reason) {
        if (sequence.current === ticket) setError(errorMessage(reason))
      } finally {
        if (sequence.current === ticket) setBusy(false)
      }
    },
    [request]
  )

  useEffect(() => {
    pages.current = 1
  }, [request])
  useEffect(() => {
    setError('')
    setBusy(true)
    const timer = setTimeout(() => void load(), request.query ? 160 : 0)
    return () => {
      clearTimeout(timer)
      sequence.current++
    }
  }, [load, revision, request.query])

  return { page, busy, error, more: () => void load(page), retry: () => void load() }
}
