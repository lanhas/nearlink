import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Appearance,
  FilesState,
  HistoryPage,
  Message,
  SearchResult,
  Snapshot,
  Transfer,
  UpdateState
} from '../../../shared/types'
import { api, errorMessage } from '../lib/api'

/** Runs `work` once now and again after each request, never two at a time. */
function coalesced(work: () => Promise<void>): () => void {
  let running = false,
    again = false
  return () => {
    if (running) {
      again = true
      return
    }
    running = true
    void (async () => {
      do {
        again = false
        await work()
      } while (again)
      running = false
    })()
  }
}

/** The main process state, refreshed whenever the node reports a change. */
export function useSnapshot(onError: (error: unknown) => void): Snapshot | undefined {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  useEffect(() => {
    if (!api) return
    let alive = true
    const refresh = coalesced(async () => {
      try {
        const next = await api.snapshot()
        if (alive) setSnapshot(next)
      } catch (error) {
        if (alive) onError(error)
      }
    })
    refresh()
    const off = api.onChange(refresh)
    return () => {
      alive = false
      off()
    }
  }, [onError])
  return snapshot
}

/** Shared folders, sync pairs and file jobs; jobs report progress several times a second. */
export function useFiles(onError: (error: unknown) => void): FilesState | undefined {
  const [state, setState] = useState<FilesState>()
  useEffect(() => {
    if (!api) return
    let alive = true
    const refresh = coalesced(async () => {
      try {
        const next = await api.files.state()
        if (alive) setState(next)
      } catch (error) {
        if (alive) onError(error)
      }
    })
    refresh()
    const off = api.files.onChange(refresh)
    return () => {
      alive = false
      off()
    }
  }, [onError])
  return state
}

export function useUpdateState(): UpdateState | undefined {
  const [state, setState] = useState<UpdateState>()
  useEffect(() => {
    if (!api) return
    let alive = true
    const off = api.onUpdate((next) => {
      if (alive) setState(next)
    })
    void api
      .updateState()
      .then((next) => {
        if (alive) setState(next)
      })
      .catch(() => {})
    return () => {
      alive = false
      off()
    }
  }, [])
  return state
}

/** Applies the effective light/dark theme, following the system when asked to. */
export function useAppearance(appearance: Appearance | undefined): 'light' | 'dark' {
  const query = '(prefers-color-scheme: dark)'
  const [system, setSystem] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const listener = () => setSystem(media.matches)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [])
  const theme = appearance === 'light' || appearance === 'dark' ? appearance : system ? 'dark' : 'light'
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  return theme
}

export type ToastTone = 'info' | 'success' | 'error'
export interface Toast {
  id: number
  message: string
  tone: ToastTone
}
export function useToasts() {
  const [toast, setToast] = useState<Toast | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const dismiss = useCallback(() => {
    clearTimeout(timer.current)
    setToast(null)
  }, [])
  const show = useCallback((message: string, tone: ToastTone = 'info') => {
    clearTimeout(timer.current)
    setToast({ id: Date.now(), message, tone })
    timer.current = setTimeout(() => setToast(null), tone === 'error' ? 6000 : 3500)
  }, [])
  const fail = useCallback((error: unknown) => show(errorMessage(error), 'error'), [show])
  return { toast, show, fail, dismiss }
}

const PAGE = 100
export interface ConversationView {
  id: string
  messages: Message[]
  /** Attachment state for the loaded messages; snapshot transfers are fresher when present. */
  transfers: Map<string, Transfer>
  hasOlder: boolean
  /** Showing an older position (a search result) instead of following new messages. */
  history: boolean
  highlight: string
  loaded: boolean
}
const blank = (id: string): ConversationView => ({
  id,
  messages: [],
  transfers: new Map(),
  hasOlder: false,
  history: false,
  highlight: '',
  loaded: false
})
const withTransfers = (map: Map<string, Transfer>, page: HistoryPage): Map<string, Transfer> =>
  new Map([...map, ...page.transfers.map((f) => [f.id, f] as const)])

/** Pages of one conversation; follows new messages unless a search result is shown. */
export function useConversation(id: string, onError: (error: unknown) => void) {
  const [view, setView] = useState<ConversationView>(() => blank(id))
  const latest = useRef(view)
  latest.current = view
  const pendingJump = useRef<SearchResult | null>(null)

  useEffect(() => {
    if (!id || !api) return
    let alive = true
    const jump = pendingJump.current?.conversationId === id ? pendingJump.current : null
    pendingJump.current = null
    setView(blank(id))
    api
      .history(id, jump ? jump.seq + 1 : undefined)
      .then((page) => {
        if (!alive) return
        setView({
          ...blank(id),
          messages: page.messages,
          transfers: withTransfers(new Map(), page),
          hasOlder: page.messages.length === PAGE,
          history: Boolean(jump),
          highlight: jump?.id ?? '',
          loaded: true
        })
      })
      .catch((error) => alive && onError(error))
    const refresh = coalesced(async () => {
      const current = latest.current
      if (current.id !== id || current.history || !current.loaded) return
      try {
        const page = await api.history(id)
        if (!alive) return
        setView((v) => {
          if (v.id !== id || v.history) return v
          const first = page.messages[0]
          // A full page that starts after everything loaded would leave a gap: start over.
          const gap = first && page.messages.length === PAGE && first.seq > (v.messages.at(-1)?.seq ?? 0)
          const earlier = gap || !first ? [] : v.messages.filter((m) => m.seq < first.seq)
          return {
            ...v,
            messages: first ? [...earlier, ...page.messages] : v.messages,
            transfers: withTransfers(v.transfers, page),
            hasOlder: gap ? true : earlier.length ? v.hasOlder : page.messages.length === PAGE
          }
        })
      } catch (error) {
        if (alive) onError(error)
      }
    })
    const off = api.onChange(refresh)
    return () => {
      alive = false
      off()
    }
  }, [id, onError])

  const loadOlder = useCallback(async () => {
    const first = latest.current.messages[0]
    if (!first) return
    try {
      const page = await api.history(id, first.seq)
      setView((v) =>
        v.id !== id
          ? v
          : {
              ...v,
              messages: [...page.messages, ...v.messages],
              transfers: withTransfers(v.transfers, page),
              hasOlder: page.messages.length === PAGE
            }
      )
    } catch (error) {
      onError(error)
    }
  }, [id, onError])

  /** Shows a search result; for another conversation, call before selecting it. */
  const jumpTo = useCallback(
    async (result: SearchResult) => {
      if (result.conversationId !== id) {
        pendingJump.current = result
        return
      }
      try {
        const page = await api.history(id, result.seq + 1)
        setView((v) => ({
          ...v,
          messages: page.messages,
          transfers: withTransfers(v.transfers, page),
          hasOlder: page.messages.length === PAGE,
          history: true,
          highlight: result.id
        }))
      } catch (error) {
        onError(error)
      }
    },
    [id, onError]
  )

  const backToLatest = useCallback(async () => {
    try {
      const page = await api.history(id)
      setView((v) => ({
        ...v,
        messages: page.messages,
        transfers: withTransfers(v.transfers, page),
        hasOlder: page.messages.length === PAGE,
        history: false,
        highlight: ''
      }))
    } catch (error) {
      onError(error)
    }
  }, [id, onError])

  /** Drops a message deleted on this device. */
  const remove = useCallback(
    (messageId: string) =>
      setView((v) => ({
        ...v,
        messages: v.messages.filter((m) => m.id !== messageId),
        highlight: v.highlight === messageId ? '' : v.highlight
      })),
    []
  )

  // Until the effect above loads a newly selected conversation, never show the previous one.
  const placeholder = useMemo(() => blank(id), [id])
  return { view: view.id === id ? view : placeholder, loadOlder, jumpTo, backToLatest, remove }
}
