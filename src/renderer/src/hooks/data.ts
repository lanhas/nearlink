import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TRANSFER_BATCH } from '../../../shared/types'
import type {
  Appearance,
  FilesState,
  HistoryPage,
  Message,
  Snapshot,
  Transfer,
  UpdateState
} from '../../../shared/types'
import { api, errorMessage } from '../lib/api'

/** Run at most one request at a time. Awaiting the first need not wait for subsequent refreshes. */
function coalesced(work: () => Promise<void>): () => Promise<void> {
  let running = false,
    again = false
  return async function run() {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      await work()
    } finally {
      running = false
      if (again) {
        again = false
        void run()
      }
    }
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
type MessageLocation = Pick<Message, 'id' | 'conversationId' | 'seq'>
export interface ConversationView {
  id: string
  /** Changes on explicit navigation, never on a background refresh or a prepend. */
  position: number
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
  position: 0,
  messages: [],
  transfers: new Map(),
  hasOlder: false,
  history: false,
  highlight: '',
  loaded: false
})
const withTransfers = (map: Map<string, Transfer>, page: HistoryPage): Map<string, Transfer> =>
  new Map([...map, ...page.transfers.map((f) => [f.id, f] as const)])

// Older loaded pages can outlive the recent-transfer window. Refresh their
// missing attachments even after a paused file leaves the active snapshot.
export function useChatTransfers(
  view: ConversationView,
  transfers: Transfer[],
  onError: (error: unknown) => void
) {
  const recent = useMemo(() => new Map(transfers.map((f) => [f.id, f])), [transfers])
  // Attachment IDs are UUIDs. An identical snapshot must not restart an in-flight query.
  const key = useMemo(
    () =>
      view.messages.flatMap((m) => m.attachments.filter((a) => !recent.has(a.id)).map((a) => a.id)).join(','),
    [view.messages, recent]
  )
  const request = useMemo(() => ({ conversation: view.id, ids: key ? key.split(',') : [] }), [view.id, key])
  const [older, setOlder] = useState<{ request: typeof request; files: Map<string, Transfer> }>()

  useEffect(() => {
    if (!request.ids.length) {
      setOlder(undefined)
      return
    }
    let alive = true
    const refresh = coalesced(async () => {
      const files = new Map<string, Transfer>()
      try {
        for (let i = 0; alive && i < request.ids.length; i += TRANSFER_BATCH) {
          const batch = request.ids.slice(i, i + TRANSFER_BATCH)
          for (const file of await api.transferStates(request.conversation, batch)) files.set(file.id, file)
        }
        if (alive) setOlder({ request, files })
      } catch (error) {
        if (alive) onError(error)
      }
    })
    const off = api.onChange(refresh)
    void refresh()
    return () => {
      alive = false
      off()
    }
  }, [request, onError])

  return useCallback(
    (id: string) => recent.get(id) ?? (older?.request === request ? older.files : view.transfers).get(id),
    [recent, older, request, view.transfers]
  )
}

/** Pages of one conversation; follows new messages unless a search result is shown. */
export function useConversation(id: string, onError: (error: unknown) => void) {
  const [view, setView] = useState<ConversationView>(() => blank(id))
  const latest = useRef(view)
  latest.current = view
  const pendingJump = useRef<MessageLocation | null>(null)
  // A slower history request must not replace a newer jump or a different conversation.
  const position = useRef(0)

  const refresh = useRef<() => void>(undefined)
  // Each position has its own queue. Changes during an opening request must
  // trigger a follow-up even if React hasn't rendered the first page yet.
  const showPage = useCallback(
    async (target?: MessageLocation) => {
      if (latest.current.id !== id) return
      const request = ++position.current
      let opening = true
      const load = coalesced(async () => {
        if (request !== position.current) return
        const current = latest.current
        // Pinned search results keep their timeline. useChatTransfers refreshes their files.
        if (!opening && current.history) return
        const before = opening ? target : undefined
        try {
          const page = await api.history(id, before ? before.seq + 1 : undefined)
          if (request !== position.current) return
          if (opening) {
            opening = false
            const next: ConversationView = {
              id,
              position: request,
              loaded: true,
              messages: page.messages,
              transfers: withTransfers(new Map(), page),
              hasOlder: page.messages.length === PAGE,
              history: Boolean(target),
              highlight: target?.id ?? ''
            }
            latest.current = next
            setView(next)
            return
          }
          setView((v) => {
            if (v.id !== id || v.history !== current.history) return v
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
          if (request !== position.current) return
          // Retry an initial failure on the next change. A failed jump keeps the previous view.
          if (current.loaded) opening = false
          onError(error)
        }
      })
      refresh.current = load
      await load()
    },
    [id, onError]
  )

  useEffect(() => {
    if (!id || !api) return
    const jump = pendingJump.current?.conversationId === id ? pendingJump.current : undefined
    pendingJump.current = null
    latest.current = blank(id)
    setView(latest.current)
    const off = api.onChange(() => refresh.current?.())
    void showPage(jump)
    return () => {
      position.current++
      refresh.current = undefined
      off()
    }
  }, [id, showPage])

  const loadOlder = useCallback(async () => {
    const first = latest.current.messages[0]
    const at = position.current
    if (!first) return
    try {
      const page = await api.history(id, first.seq)
      if (at !== position.current) return
      setView((v) =>
        v.id !== id || v.messages[0]?.seq !== first.seq
          ? v
          : {
              ...v,
              messages: [...page.messages, ...v.messages],
              transfers: withTransfers(v.transfers, page),
              hasOlder: page.messages.length === PAGE
            }
      )
    } catch (error) {
      if (at === position.current) onError(error)
    }
  }, [id, onError])

  /** For a global result in another conversation, call before selecting it. */
  const jumpTo = useCallback(
    (result: MessageLocation) => {
      if (result.conversationId !== id) pendingJump.current = result
      else void showPage(result)
    },
    [id, showPage]
  )
  const backToLatest = useCallback(() => showPage(), [showPage])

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
