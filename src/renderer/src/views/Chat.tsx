import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, Hash, PanelRight, Search, Users } from 'lucide-react'
import {
  canPreviewImage,
  IMAGE_TYPES,
  MAX_COPY_CHARS,
  type Conversation,
  type DraftFile,
  type MenuItem,
  type Message,
  type Snapshot,
  type Transfer
} from '../../../shared/types'
import { api } from '../lib/api'
import { lastSeen, modifierKey, platformName } from '../lib/format'
import { useChatTransfers, type useConversation } from '../hooks/data'
import { Avatar, Loading, Mark } from '../components/ui'
import type { FileAction } from '../components/FileCard'
import { MessageList, type MessageTarget } from './MessageList'
import { Composer, pastedKind, type Draft } from './Composer'
import { DetailsPanel, type DetailsView } from './Details'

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
  forward,
  draft,
  setDraft,
  sendDraft,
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
  forward: (message: Message) => void
  draft: Draft
  setDraft: (id: string, patch: Partial<Draft>) => void
  sendDraft: (id: string) => Promise<boolean>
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
  const [removed, setRemoved] = useState('')
  const [copied, setCopied] = useState<{ id: string }>()
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(undefined), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const showCopied = useCallback(
    (message: Message) => {
      const row = document.getElementById('message-' + message.id)
      const button = row?.querySelector('.message-actions')?.getBoundingClientRect()
      const viewport = scroller.current?.getBoundingClientRect()
      if (!button || !viewport || button.top < viewport.top + 20 || button.bottom > viewport.bottom)
        notify('已复制', 'success')
      else setCopied({ id: message.id })
    },
    [notify]
  )
  const canCopy = useCallback(
    (text: string) => {
      if (text.length <= MAX_COPY_CHARS) return true
      notify('选中文字过长，请分段复制。', 'error')
      return false
    },
    [notify]
  )
  const copyText = useCallback(
    (message: Message, text: string) => {
      if (!canCopy(text)) return
      setCopied(undefined)
      void api
        .copy(text)
        .then(() => showCopied(message))
        .catch(fail)
    },
    [canCopy, fail, showCopied]
  )

  const peers = useMemo(() => new Map(snapshot.peers.map((p) => [p.id, p])), [snapshot.peers])
  const fileFor = useChatTransfers(view, snapshot.transfers, fail)
  const others = conversation.members.filter((m) => m !== snapshot.profile.id)
  const peer = conversation.kind === 'direct' ? peers.get(others[0]) : undefined
  const self = conversation.kind === 'self'
  const group = conversation.kind === 'group'

  useLayoutEffect(() => {
    stick.current = !view.history
    restore.current = null
    setAway(false)
  }, [view.position, view.history])
  useLayoutEffect(() => {
    if (!searchInput.current) input.current?.focus()
  }, [id])
  const openSearch = useCallback(() => {
    if (searchInput.current) {
      searchInput.current.focus()
      searchInput.current.select()
    } else setDetails('all')
  }, [setDetails])
  useEffect(() => {
    if (!visible) return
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
  }, [visible, openSearch])
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (restore.current) {
      element.scrollTop = element.scrollHeight - restore.current.height + restore.current.top
      restore.current = null
    } else if (stick.current && !view.highlight) element.scrollTop = element.scrollHeight
  }, [view.messages, view.highlight, view.position])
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
  }, [view.highlight, view.loaded, view.position])

  // Read only through the last rendered message. Scroll intent, keyboard focus and
  // a visible route alone do not mean that the end of the conversation is on screen.
  const lastSeq = view.messages.at(-1)?.seq
  useEffect(() => {
    const el = scroller.current
    if (!el || !visible || !view.loaded || view.history || !lastSeq) return
    const narrow = matchMedia('(max-width: 1180px)')
    const read = () => {
      if (document.hidden || !document.hasFocus() || (details && narrow.matches)) return
      if (el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight <= 1)
        void api.read(id, lastSeq).catch(fail)
    }
    read()
    el.addEventListener('scroll', read)
    narrow.addEventListener('change', read)
    document.addEventListener('visibilitychange', read)
    window.addEventListener('focus', read)
    return () => {
      el.removeEventListener('scroll', read)
      narrow.removeEventListener('change', read)
      document.removeEventListener('visibilitychange', read)
      window.removeEventListener('focus', read)
    }
  }, [id, visible, view.loaded, view.history, lastSeq, details, fail])

  const send = async (): Promise<void> => {
    if (!visible || draft.sending) return
    const sent = await sendDraft(id)
    if (!input.current) return
    if (sent) {
      stick.current = true
      if (view.history) await backToLatest()
    }
    requestAnimationFrame(() => input.current?.focus())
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
        .then((file) =>
          file ? addFiles(id, [file]) : notify('无法读取剪贴板中的图片，请使用添加文件。', 'error')
        )
        .catch(fail),
    [id, addFiles, notify, fail]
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
      if (draft.sending) {
        notify('正在发送，请稍后添加附件。')
        return
      }
      if (kind === 'files') pasteFiles(Array.from(event.clipboardData.files))
      else pasteImage()
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [visible, draft.sending, notify, pasteFiles, pasteImage])

  const menu = useCallback(
    async (message: Message, target: MessageTarget) => {
      const file = target.file ? fileFor(target.file) : undefined
      const items: MenuItem[] = []
      if (target.selection) items.push({ id: 'copy-selection', label: '复制选中的文字' })
      if (message.text) items.push({ id: 'copy', label: target.selection ? '复制本条文字' : '复制' })
      if (target.link)
        items.push({ id: 'open-link', label: '打开链接' }, { id: 'copy-link', label: '复制链接' })
      if (file) {
        if (items.length) items.push({ type: 'separator' })
        items.push({ id: 'copy-name', label: '复制文件名' })
        if (file.state === 'complete') {
          items.push({ id: 'open-file', label: '打开' })
          if (IMAGE_TYPES.has(file.mime))
            items.push(
              canPreviewImage(file)
                ? { id: 'copy-image', label: '复制图片' }
                : { id: 'copy-image', label: '图片过大，无法复制，请另存为', enabled: false }
            )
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
        {
          id: 'forward',
          label: ready
            ? message.attachments.length
              ? '转发整条消息…'
              : '转发…'
            : '转发整条消息（接收附件后可用）',
          enabled: ready
        },
        { type: 'separator' },
        {
          id: 'delete',
          label: message.attachments.length
            ? `删除整条消息（含 ${message.attachments.length} 个附件）`
            : '删除'
        }
      )
      const choice = await api.menu(items).catch(fail)
      if (choice === 'copy-selection') copyText(message, target.selection)
      else if (choice === 'copy') copyText(message, message.text)
      else if (choice === 'copy-name' && file) copyText(message, file.name)
      else if (choice === 'open-link' && target.link) openLink(target.link)
      else if (choice === 'copy-link' && target.link) copyText(message, target.link)
      else if (choice === 'open-file' && file) void api.openFile(file.id).catch(fail)
      else if (choice === 'copy-image' && file && canPreviewImage(file))
        void api
          .copyImage(file.id)
          .then(() => showCopied(message))
          .catch(fail)
      else if (choice === 'reveal' && file) action('reveal', file.id)
      else if (choice === 'save-as' && file) action('saveAs', file.id)
      else if (choice === 'pause' && file) action('pause', file.id)
      else if (choice === 'receive' && file) action('receive', file.id)
      else if (choice === 'forward') forward(message)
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
    [fileFor, copyText, openLink, action, fail, remove, showCopied, forward]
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
                    {peer && (
                      <span title={peer.deviceName}>
                        · {peer.deviceName} · {platformName(peer.platform)}
                      </span>
                    )}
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
              setAway(distance >= 80)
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
                  copyText={copyText}
                  showCopied={showCopied}
                  canCopy={canCopy}
                  copied={copied?.id ?? ''}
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
                if (view.history) void backToLatest()
                else scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
              }}
            >
              <ArrowDown size={14} />
              回到最新消息
              {conversation.unread > 0 && <span className="count-badge">{conversation.unread}</span>}
            </button>
          )}
        </div>
        <Composer
          draft={draft}
          busy={Boolean(draft.sending)}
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
