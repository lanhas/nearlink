import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, Info, Paperclip, X } from 'lucide-react'
import type { DraftFile, Message, Peer, SearchResult, Transfer } from '../../shared/types'
import { api } from './lib/api'
import {
  useAppearance,
  useConversation,
  useFiles,
  useSnapshot,
  useToasts,
  useUpdateState
} from './hooks/data'
import { Loading, Mark } from './components/ui'
import type { FileAction } from './components/FileCard'
import { Rail, Sidebar, type Panel, type View } from './views/Navigation'
import { ChatView } from './views/Chat'
import type { DetailsView } from './views/Details'
import { EMPTY_DRAFT, type Draft } from './views/Composer'
import { DevicesView } from './views/Devices'
import { activeJob, FilesView } from './views/Files'
import { TransfersView } from './views/Transfers'
import { ProfileModal } from './modals/Profile'
import { SettingsModal } from './modals/Settings'
import { UpdateModal } from './modals/Update'
import { ConnectModal, ForwardModal, GroupModal, ImagePreview, SearchModal } from './modals/Dialogs'

const MAX_ATTACHMENTS = 32

export default function App() {
  const { toast, show, fail, dismiss } = useToasts()
  const snapshot = useSnapshot(fail)
  const files = useFiles(fail)
  const update = useUpdateState()
  useAppearance(snapshot?.preferences.appearance)
  const [view, setView] = useState<View>('chat')
  const [selected, setSelected] = useState('')
  const [panel, setPanel] = useState<Panel>(null)
  const [details, setDetails] = useState<DetailsView>(null)
  const [preview, setPreview] = useState<Transfer | null>(null)
  const [forwarding, setForwarding] = useState<Message | null>(null)
  const modalOpen = Boolean(panel || preview || forwarding)
  const [fileDialogOpen, setFileDialogOpen] = useState(false)
  const [pendingRoute, setPendingRoute] = useState<{ panel: 'settings' | 'updates' } | { id: string }>()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [dragging, setDragging] = useState(false)
  const draftsRef = useRef(drafts)
  const dragDepth = useRef(0)
  const migrated = useRef(false)
  const history = useConversation(selected, fail)
  // Only a committed view with a snapshot and a loaded conversation is ready for update rollback checks.
  const ready = Boolean(snapshot && history.view.loaded)
  const reportedReady = useRef(false)
  useEffect(() => {
    if (!ready || reportedReady.current) return
    reportedReady.current = true
    void api.rendererReady?.().catch(() => {})
  }, [ready])
  const close = useCallback(() => setPanel(null), [])

  useEffect(() => {
    if (!snapshot) return
    // Start in 随手记. A newly created conversation can be selected a moment before the
    // snapshot lists it, so never override an existing selection.
    if (!selected) {
      const self = snapshot.conversations.find((c) => c.kind === 'self')
      if (self) setSelected(self.id)
    }
    // Versions up to 0.1.2 kept an explicit dark theme in localStorage; carry it over once.
    if (!migrated.current) {
      migrated.current = true
      try {
        const legacy = localStorage.getItem('nearlink-theme')
        localStorage.removeItem('nearlink-theme')
        if (legacy === 'dark' && snapshot.preferences.appearance === 'system')
          void api.setPreferences({ appearance: 'dark' })
      } catch {
        /* Storage may be unavailable; the preference simply stays at its default. */
      }
    }
  }, [snapshot, selected])
  // Native menu and notification events bypass the DOM. Defer the most recent
  // navigation until the user finishes editing or dismisses the current dialog.
  useEffect(() => api?.onOpenPanel((panel) => setPendingRoute({ panel })), [])
  useEffect(() => api?.onOpenConversation((id) => setPendingRoute({ id })), [])
  useEffect(() => {
    if (!pendingRoute || modalOpen || fileDialogOpen) return
    setPendingRoute(undefined)
    if ('panel' in pendingRoute) setPanel(pendingRoute.panel)
    else {
      // A notification always opens the latest page, even from a pinned search result.
      if (pendingRoute.id === selected) void history.backToLatest()
      if (matchMedia('(max-width: 1180px)').matches) setDetails(null)
      setSelected(pendingRoute.id)
      setView('chat')
    }
  }, [pendingRoute, modalOpen, fileDialogOpen, selected, history.backToLatest])
  useEffect(() => {
    if (!modalOpen && !pendingRoute) return
    dragDepth.current = 0
    setDragging(false)
  }, [modalOpen, pendingRoute])
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.isComposing ||
        document.querySelector('[aria-modal="true"]')
      )
        return
      const key = e.key.toLowerCase()
      if (key === 'k' && !e.shiftKey) {
        e.preventDefault()
        setPanel('search')
      } else if (key === 'n' && e.shiftKey) {
        e.preventDefault()
        setPanel('group')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // A send can outlive ChatView. Reserve its draft synchronously, per conversation.
  const setDraft = useCallback((id: string, patch: Partial<Draft>) => {
    const all = draftsRef.current
    draftsRef.current = { ...all, [id]: { ...(all[id] ?? EMPTY_DRAFT), ...patch } }
    setDrafts(draftsRef.current)
  }, [])
  const sendDraft = useCallback(
    async (id: string) => {
      const draft = draftsRef.current[id]
      if (!draft || draft.sending || (!draft.text.trim() && !draft.files.length)) return false
      setDraft(id, { sending: true })
      const tokens = draft.files.map((f) => f.token)
      try {
        await api.send(id, draft.text, tokens)
        // A previous file picker, drop or paste may have resolved while hashing.
        const current = draftsRef.current[id]
        setDraft(id, {
          sending: false,
          text: current.text === draft.text ? '' : current.text,
          files: current.files.filter((file) => !tokens.includes(file.token))
        })
        return true
      } catch (error) {
        setDraft(id, { sending: false })
        fail(error)
        return false
      }
    },
    [setDraft, fail]
  )
  const addFiles = useCallback(
    (id: string, files: DraftFile[]) => {
      if (!files.length) return
      const current = draftsRef.current[id] ?? EMPTY_DRAFT
      if (current.files.length + files.length > MAX_ATTACHMENTS) {
        void api.discardFiles(files.map((f) => f.token))
        show(`每条消息最多添加 ${MAX_ATTACHMENTS} 个附件。`, 'error')
        return
      }
      setDraft(id, { files: [...current.files, ...files] })
    },
    [show, setDraft]
  )
  const action = useCallback(
    (name: FileAction, id: string) => {
      void api[name](id).catch(fail)
    },
    [fail]
  )
  const copy = useCallback(
    (text: string, notice: string) => {
      void api
        .copy(text)
        .then(() => show(notice, 'success'))
        .catch(fail)
    },
    [show, fail]
  )
  const openConversation = (id: string): void => {
    setSelected(id)
    setView('chat')
  }
  const openPeer = (peer: Peer): void => {
    void api.direct(peer.id).then(openConversation).catch(fail)
  }
  const jump = (result: SearchResult): void => {
    setPanel(null)
    setView('chat')
    if (matchMedia('(max-width: 1180px)').matches) setDetails(null)
    history.jumpTo(result)
    setSelected(result.conversationId)
  }

  if (!api)
    return (
      <div className="boot">
        <Mark size={44} />
        <h2>请通过 Nearlink 桌面应用打开</h2>
      </div>
    )
  if (!snapshot)
    return (
      <div className="boot">
        <Mark size={44} />
        <Loading size={20} />
      </div>
    )
  const conversation = snapshot.conversations.find((c) => c.id === selected)
  const chatVisible = !modalOpen && !pendingRoute
  const chatOpen = view === 'chat' && Boolean(conversation) && chatVisible
  const droppable = chatOpen && !drafts[selected]?.sending

  return (
    <div
      className={'app-shell platform-' + api.platform}
      onDragEnter={(e) => {
        if (!droppable || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragLeave={(e) => {
        e.preventDefault()
        if (--dragDepth.current <= 0) {
          dragDepth.current = 0
          setDragging(false)
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        const id = selected
        if (!chatOpen || !e.dataTransfer.files.length) return
        if (draftsRef.current[id]?.sending) {
          show('正在发送，请稍后添加附件。')
          return
        }
        void api
          .dropFiles(Array.from(e.dataTransfer.files))
          .then((files) => addFiles(id, files))
          .catch(fail)
      }}
    >
      {api.platform !== 'linux' && (
        <header className="titlebar">
          <div className="titlebar-brand">
            <Mark size={16} />
            <strong>Nearlink</strong>
          </div>
        </header>
      )}
      <div
        inert={modalOpen}
        className={
          'workspace' + (view === 'files' ? ' wide' : view === 'chat' && details ? ' with-details' : '')
        }
      >
        <Rail
          snapshot={snapshot}
          view={view}
          setView={setView}
          update={update}
          jobs={files?.jobs.filter(activeJob).length ?? 0}
          openPanel={setPanel}
        />
        {view !== 'files' && (
          <Sidebar
            snapshot={snapshot}
            selected={selected}
            drafts={drafts}
            active={view === 'chat'}
            openConversation={openConversation}
            openPeer={openPeer}
            openPanel={setPanel}
            showDevices={() => setView('devices')}
          />
        )}
        {view === 'chat' && conversation && (
          <ChatView
            key={conversation.id}
            snapshot={snapshot}
            conversation={conversation}
            history={history}
            visible={chatVisible && !dragging}
            forward={setForwarding}
            draft={drafts[conversation.id] ?? EMPTY_DRAFT}
            setDraft={setDraft}
            sendDraft={sendDraft}
            addFiles={addFiles}
            details={details}
            setDetails={setDetails}
            action={action}
            preview={setPreview}
            notify={show}
            fail={fail}
          />
        )}
        {view === 'files' &&
          (files ? (
            <FilesView
              snapshot={snapshot}
              files={files}
              notify={show}
              fail={fail}
              onDialogChange={setFileDialogOpen}
              allowAutoReview={!modalOpen && !pendingRoute}
            />
          ) : (
            <main className="files-main">
              <div className="pane-empty">
                <Loading size={20} />
              </div>
            </main>
          ))}
        {view === 'devices' && (
          <DevicesView
            snapshot={snapshot}
            openPeer={openPeer}
            editProfile={() => setPanel('profile')}
            connect={() => setPanel('connect')}
            copy={copy}
          />
        )}
        {view === 'transfers' && (
          <TransfersView
            snapshot={snapshot}
            action={action}
            preview={setPreview}
            openData={() => void api.openData().catch(fail)}
          />
        )}
      </div>
      {dragging && droppable && (
        <div className="drop-overlay">
          <div>
            <Paperclip size={34} />
            <h2>松开以添加文件</h2>
            {conversation && <p>添加到「{conversation.title}」</p>}
          </div>
        </div>
      )}
      {toast && (
        <div
          className={'toast ' + toast.tone}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          key={toast.id}
        >
          {toast.tone === 'success' ? (
            <CircleCheck size={16} />
          ) : toast.tone === 'error' ? (
            <CircleAlert size={16} />
          ) : (
            <Info size={16} />
          )}
          <span>{toast.message}</span>
          <button aria-label="关闭提示" onClick={dismiss}>
            <X size={14} />
          </button>
        </div>
      )}
      {panel === 'profile' && (
        <ProfileModal
          snapshot={snapshot}
          close={close}
          fail={fail}
          copy={copy}
          saved={() => {
            setPanel(null)
            show('个人资料已更新', 'success')
          }}
        />
      )}
      {panel === 'settings' && (
        <SettingsModal
          snapshot={snapshot}
          close={close}
          fail={fail}
          checkUpdates={() => {
            setPanel('updates')
            void api.checkUpdate().catch(fail)
          }}
        />
      )}
      {panel === 'updates' && (
        <UpdateModal state={update} currentVersion={snapshot.version} close={close} fail={fail} />
      )}
      {panel === 'connect' && (
        <ConnectModal
          close={close}
          fail={fail}
          connected={(id) => {
            setPanel(null)
            show('设备已连接', 'success')
            void api.direct(id).then(openConversation).catch(fail)
          }}
        />
      )}
      {panel === 'group' && (
        <GroupModal
          snapshot={snapshot}
          close={close}
          fail={fail}
          created={(id) => {
            setPanel(null)
            openConversation(id)
          }}
        />
      )}
      {panel === 'search' && <SearchModal close={close} fail={fail} jump={jump} />}
      {forwarding && (
        <ForwardModal
          snapshot={snapshot}
          message={forwarding}
          close={() => setForwarding(null)}
          fail={fail}
          done={(target) => {
            setForwarding(null)
            show(`已转发到「${target.title}」`, 'success')
          }}
        />
      )}
      {preview && (
        <ImagePreview
          file={preview}
          close={() => setPreview(null)}
          reveal={() => action('reveal', preview.id)}
          saveAs={() => action('saveAs', preview.id)}
        />
      )}
    </div>
  )
}
