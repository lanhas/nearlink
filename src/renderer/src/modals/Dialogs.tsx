import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, CircleHelp, FolderOpen, Forward, Hash, Paperclip, Search, Users } from 'lucide-react'
import {
  DEFAULT_PORT,
  type Conversation,
  type Message,
  type SearchResult,
  type Snapshot,
  type Transfer
} from '../../../shared/types'
import { api } from '../lib/api'
import { bytes, day, time } from '../lib/format'
import { Avatar, Loading, Mark, Modal } from '../components/ui'

export function ConnectModal({
  close,
  fail,
  connected
}: {
  close: () => void
  fail: (error: unknown) => void
  connected: (id: string) => void
}) {
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title="通过地址连接"
      subtitle="在对方的「设备」页面复制连接地址，粘贴到这里。"
      onClose={close}
      footer={
        <>
          <button type="button" className="secondary-button" onClick={close}>
            取消
          </button>
          <button
            className="primary-button"
            type="submit"
            form="connect-form"
            disabled={busy || !address.trim()}
          >
            {busy ? (
              <>
                <Loading />
                正在连接
              </>
            ) : (
              <>
                连接设备
                <ArrowRight size={15} />
              </>
            )}
          </button>
        </>
      }
    >
      <form
        id="connect-form"
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          void api
            .connect(address)
            .then(connected)
            .catch(fail)
            .finally(() => setBusy(false))
        }}
      >
        <label className="field">
          <span>对方的连接地址</span>
          <input
            autoFocus
            required
            placeholder={`192.168.1.8:${DEFAULT_PORT}`}
            spellCheck={false}
            inputMode="url"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <small>省略端口时使用 {DEFAULT_PORT}。支持私有网络 IPv4 地址。</small>
        </label>
        <div className="notice">
          <CircleHelp size={16} />
          <span>
            连接失败时，请确认两台设备在同一网络，并允许 Nearlink 通过防火墙。访客 Wi-Fi
            的设备隔离也会阻止通信。
          </span>
        </div>
      </form>
    </Modal>
  )
}

export function GroupModal({
  snapshot,
  close,
  fail,
  created
}: {
  snapshot: Snapshot
  close: () => void
  fail: (error: unknown) => void
  created: (id: string) => void
}) {
  const [title, setTitle] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const peers = [...snapshot.peers].sort((a, b) => Number(b.online) - Number(a.online))
  return (
    <Modal
      title="创建群聊"
      subtitle="选择要加入的设备。你会自动加入，群成员创建后固定。"
      onClose={close}
      footer={
        <>
          <button type="button" className="secondary-button" onClick={close}>
            取消
          </button>
          <button
            className="primary-button"
            type="submit"
            form="group-form"
            disabled={busy || !title.trim() || chosen.length < 1}
          >
            {busy ? (
              <Loading />
            ) : (
              <>
                <Users size={15} />
                创建群聊
              </>
            )}
          </button>
        </>
      }
    >
      <form
        id="group-form"
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          void api
            .createGroup(title, chosen)
            .then(created)
            .catch(fail)
            .finally(() => setBusy(false))
        }}
      >
        <label className="field">
          <span>群聊名称</span>
          <span className="input-with-icon">
            <Hash size={16} />
            <input
              required
              maxLength={80}
              placeholder="例如：我的设备"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </span>
        </label>
        <div className="field">
          <span className="field-label">
            选择成员 <small>已选 {chosen.length} 台</small>
          </span>
          <div className="group-choices">
            {peers.map((peer) => (
              <label className="group-choice" key={peer.id}>
                <Avatar profile={peer} size={34} online={peer.online} />
                <span>
                  <strong>{peer.name}</strong>
                  <small>
                    {peer.deviceName}
                    {peer.online ? '' : ' · 离线，上线后收到邀请'}
                  </small>
                </span>
                <input
                  type="checkbox"
                  checked={chosen.includes(peer.id)}
                  onChange={(e) =>
                    setChosen((ids) =>
                      e.target.checked ? [...ids, peer.id] : ids.filter((id) => id !== peer.id)
                    )
                  }
                />
              </label>
            ))}
            {!peers.length && <p className="group-empty">还没有其他设备。请先在「设备」中发现或连接设备。</p>}
          </div>
        </div>
      </form>
    </Modal>
  )
}

/** Wraps case-insensitive matches of the query in <mark>. */
function highlight(text: string, query: string): ReactNode {
  const q = query.trim().toLowerCase()
  if (!q) return text
  const parts: ReactNode[] = []
  const lower = text.toLowerCase()
  let index = 0
  for (let found = lower.indexOf(q); found >= 0 && parts.length < 40; found = lower.indexOf(q, index)) {
    parts.push(text.slice(index, found), <mark key={found}>{text.slice(found, found + q.length)}</mark>)
    index = found + q.length
  }
  parts.push(text.slice(index))
  return parts
}

export function SearchModal({
  close,
  fail,
  jump
}: {
  close: () => void
  fail: (error: unknown) => void
  jump: (result: SearchResult) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [busy, setBusy] = useState(false)
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      if (!query.trim()) {
        setResults([])
        setBusy(false)
        return
      }
      setBusy(true)
      void api
        .search(query)
        .then((items) => {
          if (!live) return
          setResults(items)
          setCursor(0)
        })
        .catch(fail)
        .finally(() => live && setBusy(false))
    }, 160)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, fail])
  useEffect(() => {
    list.current?.querySelector('.search-result.active')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])
  return (
    <Modal title="搜索消息与文件" onClose={close} className="search-modal">
      <div className="search-field">
        <Search size={18} />
        <input
          autoFocus
          placeholder="输入关键词…"
          aria-label="搜索关键词"
          maxLength={200}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const step = e.key === 'ArrowDown' ? 1 : -1
              setCursor((c) => (results.length ? (c + step + results.length) % results.length : 0))
            } else if (e.key === 'Enter' && results[cursor] && !e.nativeEvent.isComposing) {
              e.preventDefault()
              jump(results[cursor])
            }
          }}
        />
        {busy && <Loading />}
      </div>
      <div className="search-results" ref={list}>
        {results.map((result, index) => {
          const files = result.attachments.map((a) => a.name).join('、')
          return (
            <button
              key={result.id}
              className={'search-result' + (index === cursor ? ' active' : '')}
              onMouseEnter={() => setCursor(index)}
              onClick={() => jump(result)}
            >
              <div>
                <span>
                  <Hash size={12} />
                  {result.conversationTitle}
                </span>
                <time>
                  {day(result.createdAt)} {time(result.createdAt)}
                </time>
              </div>
              <p>{highlight(result.text || files, query)}</p>
              {result.text && files && (
                <small>
                  <Paperclip size={12} />
                  <span>{highlight(files, query)}</span>
                </small>
              )}
            </button>
          )
        })}
        {!results.length && (
          <div className="search-empty">
            {query.trim() ? (busy ? '正在搜索…' : '没有找到相关消息') : '搜索所有会话中的文字和文件名'}
          </div>
        )}
      </div>
      {results.length > 0 && (
        <p className="search-foot">
          <kbd>↑</kbd> <kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 打开
        </p>
      )}
    </Modal>
  )
}

export function ImagePreview({
  file,
  close,
  reveal,
  saveAs
}: {
  file: Transfer
  close: () => void
  reveal: () => void
  saveAs: () => void
}) {
  return (
    <Modal
      title={file.name}
      subtitle={`${bytes(file.size)} · 已通过 SHA-256 校验`}
      onClose={close}
      className="image-modal"
      footer={
        <>
          <button className="secondary-button" onClick={reveal}>
            <FolderOpen size={15} />
            在文件夹中显示
          </button>
          <button className="primary-button" onClick={saveAs}>
            另存为
          </button>
        </>
      }
    >
      <img src={`nearlink-media://file/${file.id}`} alt={file.name} draggable={false} />
    </Modal>
  )
}

export function ForwardModal({
  snapshot,
  message,
  close,
  fail,
  done
}: {
  snapshot: Snapshot
  message: Message
  close: () => void
  fail: (error: unknown) => void
  done: (conversation: Conversation) => void
}) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const q = query.trim().toLowerCase()
  const peers = new Map(snapshot.peers.map((p) => [p.id, p]))
  const conversations = [...snapshot.conversations]
    .sort((a, b) => (a.kind === 'self' ? -1 : b.kind === 'self' ? 1 : b.updatedAt - a.updatedAt))
    .filter((c) => !q || c.title.toLowerCase().includes(q))
  const files = message.attachments.length
  const summary = message.text
    ? message.text.length > 60
      ? message.text.slice(0, 60) + '…'
      : message.text
    : `${files} 个文件`
  return (
    <Modal
      title="转发到"
      subtitle={files && message.text ? `${summary}（含 ${files} 个文件）` : summary}
      className="forward-modal"
      onClose={close}
    >
      <div className="search-field">
        <Search size={16} />
        <input
          autoFocus
          placeholder="搜索会话"
          aria-label="搜索会话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="forward-list">
        {conversations.map((c) => {
          const peer =
            c.kind === 'direct'
              ? peers.get(c.members.find((id) => id !== snapshot.profile.id) ?? '')
              : undefined
          return (
            <button
              key={c.id}
              className="forward-target"
              disabled={Boolean(busy)}
              onClick={() => {
                setBusy(c.id)
                void api
                  .forward(message.id, c.id)
                  .then(() => done(c))
                  .catch(fail)
                  .finally(() => setBusy(''))
              }}
            >
              {c.kind === 'direct' ? (
                <Avatar profile={peer} size={34} online={peer?.online ?? false} />
              ) : (
                <span className={'conversation-symbol' + (c.kind === 'self' ? ' self' : '')}>
                  {c.kind === 'self' ? <Mark size={19} /> : <Hash size={17} />}
                </span>
              )}
              <span>
                <strong>{c.title}</strong>
                <small>
                  {c.kind === 'self'
                    ? '仅保存在本机'
                    : c.kind === 'group'
                      ? `群聊 · ${c.members.length} 位成员`
                      : peer
                        ? `${peer.deviceName}${peer.online ? ' · 在线' : ' · 离线，上线后送达'}`
                        : '设备'}
                </small>
              </span>
              {busy === c.id ? <Loading /> : <Forward size={15} />}
            </button>
          )
        })}
        {!conversations.length && <p className="search-empty">没有找到会话</p>}
      </div>
    </Modal>
  )
}
