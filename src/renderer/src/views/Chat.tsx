import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, Hash, PanelRight, Search, Users } from 'lucide-react'
import type { Conversation, DraftFile, Snapshot, Transfer } from '../../../shared/types'
import { api } from '../lib/api'
import { lastSeen, platformName } from '../lib/format'
import type { useConversation } from '../hooks/data'
import { Avatar, Loading, Mark } from '../components/ui'
import type { FileAction } from '../components/FileCard'
import { MessageList } from './MessageList'
import { Composer, EMPTY_DRAFT, type Draft } from './Composer'
import { DetailsPanel } from './Details'

export function ChatView({
  snapshot,
  conversation,
  history,
  visible,
  draft,
  setDraft,
  addFiles,
  details,
  setDetails,
  openSearch,
  action,
  preview,
  notify,
  fail
}: {
  snapshot: Snapshot
  conversation: Conversation
  history: ReturnType<typeof useConversation>
  visible: boolean
  draft: Draft
  setDraft: (id: string, patch: Partial<Draft>) => void
  addFiles: (id: string, files: DraftFile[]) => void
  details: boolean
  setDetails: (open: boolean) => void
  openSearch: () => void
  action: (name: FileAction, id: string) => void
  preview: (file: Transfer) => void
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void
  fail: (error: unknown) => void
}) {
  const { view, loadOlder, backToLatest } = history
  const id = conversation.id
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const restore = useRef<{ height: number; top: number } | null>(null)
  const [away, setAway] = useState(false)
  const [sending, setSending] = useState('')

  const peers = useMemo(() => new Map(snapshot.peers.map((p) => [p.id, p])), [snapshot.peers])
  const recent = useMemo(() => new Map(snapshot.transfers.map((f) => [f.id, f])), [snapshot.transfers])
  const fileFor = useCallback(
    (fileId: string) => recent.get(fileId) ?? view.transfers.get(fileId),
    [recent, view.transfers]
  )
  const others = conversation.members.filter((m) => m !== snapshot.profile.id)
  const peer = conversation.kind === 'direct' ? peers.get(others[0]) : undefined
  const self = conversation.kind === 'self'
  const group = conversation.kind === 'group'

  useLayoutEffect(() => {
    stick.current = true
    setAway(false)
    input.current?.focus()
  }, [id])
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (restore.current) {
      element.scrollTop = element.scrollHeight - restore.current.height + restore.current.top
      restore.current = null
    } else if (stick.current && !view.highlight) element.scrollTop = element.scrollHeight
  }, [view.messages, view.highlight])
  // Images and progress bars change the height after render; stay at the bottom if there.
  useEffect(() => {
    const element = scroller.current
    if (!element || !content.current) return
    const observer = new ResizeObserver(() => {
      if (stick.current) element.scrollTop = element.scrollHeight
    })
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!view.highlight || !view.loaded) return
    stick.current = false
    const timer = setTimeout(
      () => document.getElementById('message-' + view.highlight)?.scrollIntoView({ block: 'center' }),
      40
    )
    return () => clearTimeout(timer)
  }, [view.highlight, view.loaded])

  // Mark as read only while the conversation is actually on screen.
  useEffect(() => {
    const read = () => {
      if (visible && view.loaded && !view.history && document.hasFocus()) void api.read(id)
    }
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [id, visible, view.loaded, view.history, view.messages])

  const send = async (): Promise<void> => {
    if ((!draft.text.trim() && !draft.files.length) || sending === id) return
    setSending(id)
    try {
      await api.send(
        id,
        draft.text,
        draft.files.map((f) => f.token)
      )
      setDraft(id, EMPTY_DRAFT)
      stick.current = true
      if (view.history) await backToLatest()
    } catch (error) {
      fail(error)
    } finally {
      setSending('')
      requestAnimationFrame(() => input.current?.focus())
    }
  }
  const copy = useCallback(
    (text: string, notice = '已复制') => {
      void api
        .copy(text)
        .then(() => notify(notice, 'success'))
        .catch(fail)
    },
    [notify, fail]
  )
  const openLink = useCallback((url: string) => void api.openExternal(url).catch(fail), [fail])

  const shared = useMemo(
    () =>
      view.messages
        .flatMap((m) => m.attachments.map((a) => fileFor(a.id)))
        .filter((f): f is Transfer => Boolean(f))
        .reverse(),
    [view.messages, fileFor]
  )
  const online = others.filter((m) => peers.get(m)?.online).length

  return (
    <>
      <main className="chat-main">
        <header className="chat-header">
          <div className="chat-identity">
            {group ? (
              <span className="group-symbol">
                <Hash size={19} />
              </span>
            ) : (
              <Avatar profile={self ? snapshot.profile : peer} size={36} self={self} />
            )}
            <div>
              <h2>{conversation.title}</h2>
              <p>
                {self ? (
                  '仅保存在本机'
                ) : group ? (
                  <>
                    <Users size={13} />
                    {conversation.members.length} 位成员 · {online + 1} 位在线
                  </>
                ) : (
                  <>
                    <i className={'status-dot' + (peer?.online ? ' online' : '')} aria-hidden="true" />
                    {peer?.online ? '在线' : peer ? lastSeen(peer.lastSeen) : '等待发现'}
                    {peer && <> · {platformName(peer.platform)}</>}
                  </>
                )}
              </p>
            </div>
          </div>
          <div className="header-actions">
            <button className="icon-button" title="搜索" aria-label="搜索" onClick={openSearch}>
              <Search size={18} />
            </button>
            <button
              className={'icon-button' + (details ? ' is-on' : '')}
              title="会话详情"
              aria-label="会话详情"
              aria-pressed={details}
              onClick={() => setDetails(!details)}
            >
              <PanelRight size={18} />
            </button>
          </div>
        </header>
        <div className="chat-body">
          <div
            className="chat-scroll"
            ref={scroller}
            onScroll={() => {
              const element = scroller.current!
              const distance = element.scrollHeight - element.scrollTop - element.clientHeight
              stick.current = distance < 80 && !view.history
              setAway(distance > 480)
            }}
          >
            <div className="chat-content" ref={content}>
              {view.hasOlder && (
                <button
                  className="older-button"
                  onClick={() => {
                    const element = scroller.current!
                    restore.current = { height: element.scrollHeight, top: element.scrollTop }
                    void loadOlder()
                  }}
                >
                  加载更早的消息
                </button>
              )}
              {!view.loaded ? (
                <div className="chat-empty">
                  <Loading />
                </div>
              ) : !view.messages.length ? (
                <div className="chat-empty">
                  <span className="chat-empty-icon">
                    {self ? (
                      <Mark size={30} />
                    ) : group ? (
                      <Hash size={28} />
                    ) : (
                      <Avatar profile={peer} size={48} />
                    )}
                  </span>
                  <h3>{self ? '随手记' : group ? `# ${conversation.title}` : conversation.title}</h3>
                  <p>
                    {self
                      ? '只保存在这台设备上。适合暂存文字、链接和文件。'
                      : group
                        ? '群聊已创建。发出的消息会分别送达每位成员，离线成员上线后补发。'
                        : '消息和文件经加密直连发送，不经过任何服务器。'}
                  </p>
                </div>
              ) : (
                <MessageList
                  messages={view.messages}
                  me={snapshot.profile}
                  peers={peers}
                  fileFor={fileFor}
                  highlight={view.highlight}
                  action={action}
                  preview={preview}
                  copy={copy}
                  openLink={openLink}
                />
              )}
            </div>
          </div>
          {(view.history || away) && (
            <button
              className="latest-button"
              onClick={() => {
                stick.current = true
                setAway(false)
                if (view.history) void backToLatest()
                else scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
              }}
            >
              <ArrowDown size={14} />
              回到最新消息
            </button>
          )}
        </div>
        <Composer
          draft={draft}
          busy={sending === id}
          input={input}
          placeholder={self ? '记点什么…' : `发送给${group ? ' # ' : ' '}${conversation.title}`}
          onText={(text) => setDraft(id, { text })}
          onAttach={() => {
            void api
              .chooseFiles()
              .then((files) => addFiles(id, files))
              .catch(fail)
          }}
          onRemove={(file) => {
            setDraft(id, { files: draft.files.filter((f) => f.token !== file.token) })
            void api.discardFiles([file.token])
          }}
          onPasteImage={() => {
            void api
              .pasteImage()
              .then((file) => file && addFiles(id, [file]))
              .catch(fail)
          }}
          onSend={() => void send()}
        />
      </main>
      {details && (
        <DetailsPanel
          snapshot={snapshot}
          conversation={conversation}
          peer={peer}
          shared={shared}
          close={() => setDetails(false)}
          reveal={(file) => action('reveal', file.id)}
          locate={(file) => {
            notify('在消息中接收此文件')
            document
              .getElementById('message-' + file.messageId)
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }}
          copy={copy}
        />
      )}
    </>
  )
}
