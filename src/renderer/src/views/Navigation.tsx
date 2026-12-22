import {
  ArrowUpDown,
  Download,
  FolderSync,
  Hash,
  MessagesSquare,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Wifi
} from 'lucide-react'
import type { Conversation, Peer, Snapshot, UpdateState } from '../../../shared/types'
import { lastSeen, listTime, modifierKey } from '../lib/format'
import { api } from '../lib/api'
import type { Draft } from './Composer'
import { Avatar, CountBadge, Mark, PlatformIcon } from '../components/ui'

export type View = 'chat' | 'files' | 'devices' | 'transfers'
export type Panel = 'profile' | 'settings' | 'connect' | 'group' | 'search' | 'updates' | null

export function Rail({
  snapshot,
  view,
  setView,
  update,
  jobs,
  openPanel
}: {
  snapshot: Snapshot
  view: View
  setView: (view: View) => void
  update?: UpdateState
  /** File transfers and syncs in progress. */
  jobs: number
  openPanel: (panel: Panel) => void
}) {
  const unread = snapshot.conversations.reduce((n, c) => n + c.unread, 0)
  const moving = snapshot.transferStats.active + snapshot.transferStats.queued
  const updateReady = update?.status === 'available' || update?.status === 'ready'
  const nav: [View, string, typeof MessagesSquare, number, string][] = [
    ['chat', '会话', MessagesSquare, unread, '条未读'],
    ['files', '文件', FolderSync, jobs, '个文件任务'],
    ['devices', '设备', Monitor, 0, ''],
    ['transfers', '传输', ArrowUpDown, moving, '个传输']
  ]
  return (
    <nav className="rail" aria-label="主导航">
      <div className="rail-mark" aria-hidden="true">
        <Mark size={26} />
      </div>
      {nav.map(([id, label, Icon, count, unit]) => (
        <button
          key={id}
          className={'rail-button' + (view === id ? ' active' : '')}
          title={label}
          aria-label={label}
          aria-current={view === id ? 'page' : undefined}
          onClick={() => setView(id)}
        >
          <Icon size={20} />
          <CountBadge count={count} label={unit} />
        </button>
      ))}
      <div className="rail-spacer" />
      <button
        className={'rail-button subtle' + (updateReady ? ' attention' : '')}
        title={updateReady ? `新版本 v${update?.latestVersion} 可用` : '检查更新'}
        aria-label="检查更新"
        onClick={() => {
          openPanel('updates')
          if (!updateReady && update?.status !== 'downloading') void api.checkUpdate()
        }}
      >
        {updateReady ? <Download size={18} /> : <RefreshCw size={18} />}
        {updateReady && <i className="dot" aria-hidden="true" />}
      </button>
      <button
        className="rail-button subtle"
        title="设置"
        aria-label="设置"
        onClick={() => openPanel('settings')}
      >
        <Settings size={18} />
      </button>
      <button
        className="rail-profile"
        title="个人资料"
        aria-label="个人资料"
        onClick={() => openPanel('profile')}
      >
        <Avatar profile={snapshot.profile} size={32} />
      </button>
    </nav>
  )
}

function preview(conversation: Conversation, snapshot: Snapshot): string {
  if (!conversation.lastText)
    return conversation.kind === 'self' ? '记录文字、链接和文件，仅保存在本机' : '暂无消息'
  const sender = conversation.lastSenderId
  if (conversation.kind === 'self' || !sender) return conversation.lastText
  if (sender === snapshot.profile.id) return `我：${conversation.lastText}`
  if (conversation.kind === 'group') {
    const name = snapshot.peers.find((p) => p.id === sender)?.name
    return name ? `${name}：${conversation.lastText}` : conversation.lastText
  }
  return conversation.lastText
}

export function Sidebar({
  snapshot,
  selected,
  drafts,
  active,
  openConversation,
  openPeer,
  openPanel,
  showDevices
}: {
  snapshot: Snapshot
  selected: string
  drafts: Record<string, Draft>
  active: boolean
  openConversation: (id: string) => void
  openPeer: (peer: Peer) => void
  openPanel: (panel: Panel) => void
  showDevices: () => void
}) {
  const conversations = [...snapshot.conversations].sort((a, b) =>
    a.kind === 'self' ? -1 : b.kind === 'self' ? 1 : b.updatedAt - a.updatedAt
  )
  const peers = [...snapshot.peers].sort(
    (a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen
  )
  const online = peers.filter((p) => p.online).length
  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <h1>会话</h1>
        <button
          className="icon-button"
          title="创建群聊"
          aria-label="创建群聊"
          onClick={() => openPanel('group')}
        >
          <Plus size={18} />
        </button>
      </div>
      <button className="search-trigger" onClick={() => openPanel('search')}>
        <Search size={15} />
        <span>搜索消息与文件</span>
        <kbd>{modifierKey(api.platform)} K</kbd>
      </button>
      <div className="sidebar-scroll">
        <div className="conversation-list">
          {conversations.map((c) => {
            const peer =
              c.kind === 'direct' ? snapshot.peers.find((p) => c.members.includes(p.id)) : undefined
            const current = active && selected === c.id
            const draft = drafts[c.id]
            const pending = !current && draft && (draft.text.trim() || draft.files.length > 0)
            return (
              <button
                className={'conversation' + (current ? ' selected' : '') + (c.unread ? ' has-unread' : '')}
                aria-current={current ? 'true' : undefined}
                key={c.id}
                onClick={() => openConversation(c.id)}
              >
                {c.kind === 'direct' ? (
                  <Avatar profile={peer} size={38} online={peer?.online ?? false} />
                ) : (
                  <span className={'conversation-symbol' + (c.kind === 'self' ? ' self' : '')}>
                    {c.kind === 'self' ? <Mark size={21} /> : <Hash size={19} />}
                  </span>
                )}
                <span className="conversation-text">
                  <span className="conversation-line">
                    <strong>{c.title}</strong>
                    {c.kind === 'self' && <em className="tag">仅自己</em>}
                    {c.lastText && <time>{listTime(c.updatedAt)}</time>}
                  </span>
                  <span className="conversation-line">
                    {pending && <span className="draft-label">草稿</span>}
                    <span className="conversation-preview">{preview(c, snapshot)}</span>
                    <CountBadge count={c.unread} label="条未读" />
                  </span>
                </span>
              </button>
            )
          })}
        </div>
        <div className="section-head">
          <span>
            附近设备
            <small>{online ? `${online} 台在线` : snapshot.peers.length ? '均离线' : ''}</small>
          </span>
          <button
            className="icon-button small"
            title="通过地址连接"
            aria-label="通过地址连接"
            onClick={() => openPanel('connect')}
          >
            <Plus size={15} />
          </button>
        </div>
        {peers.slice(0, 8).map((peer) => (
          <button
            className="nearby"
            key={peer.id}
            onClick={() => openPeer(peer)}
            title={`与 ${peer.name} 对话`}
          >
            <span className={'nearby-icon' + (peer.online ? ' online' : '')}>
              <PlatformIcon platform={peer.platform} />
            </span>
            <span className="nearby-text">
              <strong>{peer.deviceName}</strong>
              <small>
                {peer.online ? `在线 · ${peer.name}` : `${lastSeen(peer.lastSeen)} · ${peer.name}`}
              </small>
            </span>
          </button>
        ))}
        {peers.length > 8 && (
          <button className="text-link sidebar-more" onClick={showDevices}>
            查看全部 {peers.length} 台设备
          </button>
        )}
        {!peers.length && (
          <div className="sidebar-empty">
            <Wifi size={18} />
            <p>还没有发现设备</p>
            <span>
              {!snapshot.addresses.length
                ? '请先连接局域网，再查看附近的设备。'
                : snapshot.discoveryError
                  ? '自动发现暂时不可用，可以使用对方的连接地址。'
                  : '在同一局域网的另一台设备上打开 Nearlink，会自动出现在这里。'}
            </span>
            <button className="secondary-button small" onClick={() => openPanel('connect')}>
              <Plus size={14} />
              通过地址连接
            </button>
          </div>
        )}
      </div>
    </aside>
  )
}
