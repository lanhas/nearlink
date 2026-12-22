import { useEffect, useId, useRef, useState } from 'react'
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
import { excerpt } from '../lib/highlight'
import { bytes, day, time } from '../lib/format'
import { previewLoaded } from '../components/ImageThumbnail'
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
        .catch((error) => live && fail(error))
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
          onChange={(e) => {
            // Never jump to stale results while the next query is debouncing.
            setResults([])
            setBusy(Boolean(e.target.value.trim()))
            setCursor(0)
            setQuery(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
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
              <p>{excerpt(result.text || files, query.trim())}</p>
              {result.text && files && (
                <small>
                  <Paperclip size={12} />
                  <span>{excerpt(files, query.trim())}</span>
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
  // An opened preview must not reuse the thumbnail's decoded resource.
  const previewId = useId()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const status =
    state === 'ready' ? '已通过 SHA-256 校验' : state === 'loading' ? '正在校验图片…' : '无法预览'
  return (
    <Modal
      title={file.name}
      subtitle={`${bytes(file.size)} · ${status}`}
      onClose={close}
      className="image-modal"
      footer={
        <>
          <button className="secondary-button" onClick={reveal}>
            <FolderOpen size={15} />
            在文件夹中显示
          </button>
          <button className="primary-button" disabled={state !== 'ready'} onClick={saveAs}>
            另存为
          </button>
        </>
      }
    >
      {state === 'error' ? (
        <p role="alert">图片可能已更改、丢失或无法读取，请检查本机文件。</p>
      ) : (
        <img
          src={`nearlink-media://file/${file.id}?preview=${encodeURIComponent(previewId)}`}
          alt={file.name}
          draggable={false}
          onLoad={() => {
            setState('ready')
            previewLoaded(file.id)
          }}
          onError={() => setState('error')}
        />
      )}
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
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const q = query.trim().toLowerCase()
  const peers = new Map(snapshot.peers.map((p) => [p.id, p]))
  const otherId = (c: Conversation) => c.members.find((id) => id !== snapshot.profile.id)
  const peerFor = (c: Conversation) => (c.kind === 'direct' ? peers.get(otherId(c) ?? '') : undefined)
  const identifier = (c: Conversation) =>
    c.kind === 'group' ? c.id.replace(/^group:/, '') : (otherId(c) ?? c.id)
  // Check the full list before filtering so both steps identify a recipient the same way.
  const prefixes = new Map<string, number>()
  for (const c of snapshot.conversations) {
    if (c.kind === 'self') continue
    const prefix = identifier(c).slice(0, 8)
    prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1)
  }
  const detail = (c: Conversation) => {
    if (c.kind === 'self') return <small>仅保存在本机</small>
    const id = identifier(c)
    const prefix = id.slice(0, 8)
    const short = id !== prefix && prefixes.get(prefix) === 1
    const peer = peerFor(c)
    let context: string
    if (c.kind === 'group') {
      const members = c.members
        .filter((member) => member !== snapshot.profile.id)
        .map((member) => peers.get(member)?.name || `设备 ${member.slice(0, 8)}`)
      context = `群聊 · ${c.members.length} 位成员 · ${members.slice(0, 3).join('、')}${members.length > 3 ? ' 等' : ''}`
    } else {
      context = peer ? `${peer.online ? '在线' : '离线，上线后送达'} · ${peer.deviceName}` : '等待发现的设备'
    }
    return (
      <>
        <small className="forward-context" title={context}>
          {context}
        </small>
        <small className="forward-identity">
          {c.kind === 'group' ? '群聊 ID' : '设备指纹'} <code title={id}>{short ? prefix : id}</code>
          {short && '…'}
        </small>
      </>
    )
  }
  const files = message.attachments.length
  const target = snapshot.conversations.find((c) => c.id === selected)
  if (target) {
    const confirm = async () => {
      if (busy) return
      setBusy(true)
      try {
        await api.forward(message.id, target.id)
        done(target)
      } catch (error) {
        setBusy(false)
        fail(error)
      }
    }
    return (
      <Modal
        key="confirm"
        title="转发整条消息"
        className={busy ? 'forward-modal busy' : 'forward-modal'}
        onClose={close}
        dismissible={!busy}
        footer={
          <>
            <button className="secondary-button" disabled={busy} onClick={() => setSelected('')}>
              重新选择
            </button>
            <button className="primary-button" disabled={busy} onClick={() => void confirm()}>
              {busy ? <Loading /> : <Forward size={15} />}
              {busy ? '正在转发…' : '确认转发'}
            </button>
          </>
        }
      >
        <div className="forward-recipient">
          <strong>转发给「{target.title}」</strong>
          {detail(target)}
        </div>
        {message.text && <p className="forward-text">{message.text}</p>}
        {files > 0 && (
          <div className="forward-attachments">
            <strong>将一并转发全部 {files} 个附件</strong>
            {message.attachments.map((file) => (
              <div key={file.id}>
                <Paperclip size={14} />
                <span>{file.name}</span>
                <small>{bytes(file.size)}</small>
              </div>
            ))}
          </div>
        )}
      </Modal>
    )
  }
  const conversations = [...snapshot.conversations]
    .sort((a, b) => (a.kind === 'self' ? -1 : b.kind === 'self' ? 1 : b.updatedAt - a.updatedAt))
    .filter((c) => !q || c.title.toLowerCase().includes(q))
  const summary = message.text
    ? message.text.length > 60
      ? message.text.slice(0, 60) + '…'
      : message.text
    : `${files} 个文件`
  return (
    <Modal
      key="choose"
      title="选择转发会话"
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
          const peer = peerFor(c)
          return (
            <button key={c.id} className="forward-target" onClick={() => setSelected(c.id)}>
              {c.kind === 'direct' ? (
                <Avatar profile={peer} size={34} online={peer?.online ?? false} />
              ) : (
                <span className={'conversation-symbol' + (c.kind === 'self' ? ' self' : '')}>
                  {c.kind === 'self' ? <Mark size={19} /> : <Hash size={17} />}
                </span>
              )}
              <span>
                <strong title={c.title}>{c.title}</strong>
                {detail(c)}
              </span>
              <ArrowRight size={15} />
            </button>
          )
        })}
        {!conversations.length && <p className="search-empty">没有找到会话</p>}
      </div>
    </Modal>
  )
}
