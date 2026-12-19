import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, Hash, PanelRight, Search, Users } from 'lucide-react'
import {
  IMAGE_TYPES,
  type Conversation,
  type DraftFile,
  type MenuItem,
  type Message,
  type Snapshot,
  type Transfer
} from '../../../shared/types'
import { api } from '../lib/api'
import { lastSeen, modifierKey, platformName } from '../lib/format'
import type { useConversation } from '../hooks/data'
import { Avatar, Loading, Mark } from '../components/ui'
import type { FileAction } from '../components/FileCard'
import { MessageList, type MessageTarget } from './MessageList'
import { Composer, EMPTY_DRAFT, pastedKind, type Draft } from './Composer'
import { DetailsPanel, type DetailsView } from './Details'
import { ForwardModal } from '../modals/Dialogs'

function scrollToMessage(id: string, fileId?: string) {
  const message = document.getElementById('message-' + id)
  const attachment = fileId && message?.querySelector(`[data-file="${CSS.escape(fileId)}"]`)
  const target = attachment || message
  target?.scrollIntoView({ block: 'center' })
}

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
  details: DetailsView
  setDetails: (view: DetailsView) => void
  action: (name: FileAction, id: string) => void
  preview: (file: Transfer) => void
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void
  fail: (error: unknown) => void
}) {
  const { view, loadOlder, backToLatest, remove } = history
  const id = conversation.id
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const targetFile = useRef<string>(undefined)
  const stick = useRef(true)
  const restore = useRef<{ height: number; top: number } | null>(null)
  const [away, setAway] = useState(false)
  const [sending, setSending] = useState('')
  const [forwarding, setForwarding] = useState<Message | null>(null)
  const [removed, setRemoved] = useState('')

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
    restore.current = null
    setAway(false)
    if (!searchInput.current) input.current?.focus()
  }, [id])
  const openSearch = useCallback(() => {
    if (searchInput.current) {
      searchInput.current.focus()
      searchInput.current.select()
    } else setDetails('all')
  }, [setDetails])
  useEffect(() => {
    if (!visible || forwarding) return
    const find = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f' &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        event.preventDefault()
        openSearch()
      }
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [visible, forwarding, openSearch])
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
    const timer = setTimeout(() => {
      scrollToMessage(view.highlight, targetFile.current)
      targetFile.current = undefined
    }, 40)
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
  const pasteFiles = useCallback(
    (files: File[]) =>
      void api
        .pasteFiles(files)
        .then((list) => (list.length ? addFiles(id, list) : notify('无法读取复制的文件。', 'error')))
        .catch(fail),
    [id, addFiles, notify, fail]
  )
  const pasteImage = useCallback(
    () =>
      void api
        .pasteImage()
        .then((file) => file && addFiles(id, [file]))
        .catch(fail),
    [id, addFiles, fail]
  )
  // Files copied in a file manager can be pasted anywhere in the conversation, not only in the box.
  useEffect(() => {
    if (!visible) return
    const paste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.defaultPrevented ||
        !event.clipboardData ||
        target?.closest('input, textarea, [contenteditable]')
      )
        return
      const kind = pastedKind(event.clipboardData)
      if (!kind) return
      event.preventDefault()
      if (kind === 'files') pasteFiles(Array.from(event.clipboardData.files))
      else pasteImage()
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [visible, pasteFiles, pasteImage])

  const menu = useCallback(
    async (message: Message, target: MessageTarget) => {
      const file = target.file ? fileFor(target.file) : undefined
      const items: MenuItem[] = []
      if (target.selection) items.push({ id: 'copy-selection', label: '复制选中的文字' })
      if (message.text) items.push({ id: 'copy', label: target.selection ? '复制全部文字' : '复制' })
      if (target.link)
        items.push({ id: 'open-link', label: '打开链接' }, { id: 'copy-link', label: '复制链接' })
      if (file) {
        if (items.length) items.push({ type: 'separator' })
        if (file.state === 'complete') {
          items.push({ id: 'open-file', label: '打开' })
          if (IMAGE_TYPES.has(file.mime)) items.push({ id: 'copy-image', label: '复制图片' })
          items.push(
            { id: 'reveal', label: api.platform === 'darwin' ? '在访达中显示' : '在文件夹中显示' },
            { id: 'save-as', label: '另存为…' }
          )
        } else if (file.state === 'transferring' || file.queued)
          items.push({ id: 'pause', label: '暂停接收' })
        else if (file.direction === 'receive')
          items.push({ id: 'receive', label: file.progress ? '继续接收' : '接收文件' })
      }
      // Attachments still being received cannot be passed on yet.
      const ready = message.attachments.every((a) => fileFor(a.id)?.state === 'complete')
      if (items.length) items.push({ type: 'separator' })
      items.push(
        { id: 'forward', label: ready ? '转发…' : '转发…（接收附件后可用）', enabled: ready },
        { type: 'separator' },
        { id: 'delete', label: '删除' }
      )
      const choice = await api.menu(items)
      const done = (notice: string) => () => notify(notice, 'success')
      if (choice === 'copy-selection') copy(target.selection)
      else if (choice === 'copy') copy(message.text)
      else if (choice === 'open-link' && target.link) openLink(target.link)
      else if (choice === 'copy-link' && target.link) copy(target.link, '链接已复制')
      else if (choice === 'open-file' && file) void api.openFile(file.id).catch(fail)
      else if (choice === 'copy-image' && file)
        void api.copyImage(file.id).then(done('图片已复制')).catch(fail)
      else if (choice === 'reveal' && file) action('reveal', file.id)
      else if (choice === 'save-as' && file) action('saveAs', file.id)
      else if (choice === 'pause' && file) action('pause', file.id)
      else if (choice === 'receive' && file) action('receive', file.id)
      else if (choice === 'forward') setForwarding(message)
      else if (choice === 'delete')
        void api
          .deleteMessage(message.id)
          .then((deleted) => {
            if (deleted) {
              remove(message.id)
              setRemoved(message.id)
            }
          })
          .catch(fail)
    },
    [fileFor, copy, openLink, action, notify, fail, remove]
  )

  const searching = details !== null && details !== 'info'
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
            <button
              className={'icon-button' + (searching ? ' is-on' : '')}
              title={`搜索当前会话 (${modifierKey(api.platform)} F)`}
              aria-label="搜索当前会话"
              aria-pressed={searching}
              onClick={openSearch}
            >
              <Search size={18} />
            </button>
            <button
              className={'icon-button' + (details === 'info' ? ' is-on' : '')}
              title="会话详情"
              aria-label="会话详情"
              aria-pressed={details === 'info'}
              onClick={() => setDetails(details === 'info' ? null : 'info')}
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
                  menu={menu}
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
          onPasteFiles={pasteFiles}
          onPasteImage={pasteImage}
          onSend={() => void send()}
        />
      </main>
      {forwarding && (
        <ForwardModal
          snapshot={snapshot}
          message={forwarding}
          close={() => setForwarding(null)}
          fail={fail}
          done={(target) => {
            setForwarding(null)
            notify(`已转发到「${target.title}」`, 'success')
          }}
        />
      )}
      {details && (
        <DetailsPanel
          key={id}
          mode={details}
          setMode={setDetails}
          searchInput={searchInput}
          snapshot={snapshot}
          conversation={conversation}
          peer={peer}
          removed={removed}
          highlight={view.highlight}
          reveal={(fileId) => action('reveal', fileId)}
          locate={(hit, fileId) => {
            if (details === 'info') notify('在消息中接收此文件')
            // In narrow windows the drawer would cover the message we just found.
            if (matchMedia('(max-width: 1180px)').matches) setDetails(null)
            restore.current = null
            if (view.highlight === hit.id) scrollToMessage(hit.id, fileId)
            else {
              targetFile.current = fileId
              history.jumpTo(hit)
            }
          }}
          copy={copy}
        />
      )}
    </>
  )
}
