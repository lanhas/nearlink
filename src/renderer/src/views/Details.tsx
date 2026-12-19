import { useMemo, type RefObject } from 'react'
import { ChevronRight, Copy, FolderOpen, Hash, Search, ShieldCheck, X } from 'lucide-react'
import type { Conversation, ConversationHit, ConversationSearch, Peer, Snapshot } from '../../../shared/types'
import { api } from '../lib/api'
import { lastSeen, modifierKey, platformName } from '../lib/format'
import { Avatar, Loading } from '../components/ui'
import { useRecords } from '../hooks/records'
import { FileResult, RecordSearch } from './RecordSearch'

export type DetailsView = 'info' | ConversationSearch['tab'] | null

/** Groups a SHA-256 fingerprint for comparing by eye. */
const fingerprint = (id: string): string => id.match(/.{1,8}/g)!.join(' ')

export function DetailsPanel({
  snapshot,
  conversation,
  peer,
  mode,
  setMode,
  searchInput,
  removed,
  highlight,
  reveal,
  locate,
  copy
}: {
  snapshot: Snapshot
  conversation: Conversation
  peer?: Peer
  mode: NonNullable<DetailsView>
  setMode: (mode: DetailsView) => void
  searchInput: RefObject<HTMLInputElement | null>
  removed: string
  highlight: string
  reveal: (fileId: string) => void
  locate: (hit: ConversationHit, fileId?: string) => void
  copy: (text: string, notice: string) => void
}) {
  // Transfer progress and presence updates should not repeat a full history search.
  const revision = [conversation.lastSeq, removed, snapshot.transferStats.received].join(':')
  if (mode !== 'info')
    return (
      <RecordSearch
        conversation={conversation}
        snapshot={snapshot}
        tab={mode}
        setMode={setMode}
        input={searchInput}
        revision={revision}
        selected={highlight}
        locate={locate}
        reveal={reveal}
      />
    )

  const self = conversation.kind === 'self'
  const group = conversation.kind === 'group'
  return (
    <aside className="details-panel" aria-label="会话详情">
      <div className="details-head">
        <span>会话详情</span>
        <button
          className="icon-button small"
          title="关闭详情"
          aria-label="关闭详情"
          onClick={() => setMode(null)}
        >
          <X size={16} />
        </button>
      </div>
      <div className="details-profile">
        {group ? (
          <span className="group-symbol large">
            <Hash size={28} />
          </span>
        ) : (
          <Avatar profile={self ? snapshot.profile : peer} size={64} self={self} />
        )}
        <h3>{conversation.title}</h3>
        <p>
          {self
            ? '只保存在这台设备上，不会发送给其他设备。'
            : group
              ? `${conversation.members.length} 位成员`
              : peer?.status || (peer?.online ? '在线' : peer ? lastSeen(peer.lastSeen) : '')}
        </p>
      </div>
      <button className="detail-find" aria-label="查找聊天记录" onClick={() => setMode('all')}>
        <Search size={16} />
        查找聊天记录
        <kbd>{modifierKey(api.platform)} F</kbd>
      </button>
      <SharedFiles
        id={conversation.id}
        revision={revision}
        showAll={() => setMode('files')}
        reveal={reveal}
        locate={locate}
      />
      {group && (
        <section className="detail-section">
          <h4>
            成员<span>{conversation.members.length}</span>
          </h4>
          {conversation.members.map((id) => {
            const me = id === snapshot.profile.id
            const member = me ? snapshot.profile : snapshot.peers.find((p) => p.id === id)
            return (
              <div className="member-row" key={id}>
                <Avatar
                  profile={member}
                  size={30}
                  online={me || Boolean((member as Peer | undefined)?.online)}
                />
                <div>
                  <strong>
                    {member?.name || '等待发现的设备'}
                    {me && <small>（你）</small>}
                  </strong>
                  <span>{member?.deviceName || id.slice(0, 12)}</span>
                </div>
                {id === conversation.createdBy && <span className="tag">创建者</span>}
              </div>
            )
          })}
        </section>
      )}
      {!self && !group && (
        <section className="detail-section">
          <h4>设备信息</h4>
          <dl className="facts">
            <div>
              <dt>设备名称</dt>
              <dd>{peer?.deviceName || '等待发现'}</dd>
            </div>
            <div>
              <dt>系统</dt>
              <dd>{peer ? platformName(peer.platform) : '—'}</dd>
            </div>
            <div>
              <dt>地址</dt>
              <dd>
                <code>{peer ? `${peer.host}:${peer.port}` : '—'}</code>
              </dd>
            </div>
          </dl>
        </section>
      )}
      {peer && !group && (
        <section className="detail-section">
          <h4>
            设备指纹
            <ShieldCheck size={14} />
          </h4>
          <button
            className="fingerprint"
            title="复制完整指纹"
            onClick={() => copy(peer.id, '完整设备指纹已复制')}
          >
            <code>{fingerprint(peer.id.slice(0, 32))} …</code>
            <Copy size={13} />
          </button>
          <p className="hint">首次连接时自动信任。如需确认，可在两台设备的「个人资料」中核对完整指纹。</p>
        </section>
      )}
    </aside>
  )
}

function SharedFiles({
  id,
  revision,
  showAll,
  reveal,
  locate
}: {
  id: string
  revision: string
  showAll: () => void
  reveal: (fileId: string) => void
  locate: (hit: ConversationHit, fileId?: string) => void
}) {
  const request = useMemo(() => ({ conversationId: id, tab: 'files' as const, query: '' }), [id])
  const { page, busy, error, retry } = useRecords(request, revision)
  const shared = page?.results.flatMap((hit) => hit.attachments.map((file) => ({ hit, file }))) ?? []
  return (
    <section className="detail-section">
      <h4>
        共享文件
        <button className="text-link small" aria-label="查看全部文件" onClick={showAll}>
          查看全部{page && ` (${page.totalFiles})`} <ChevronRight size={14} />
        </button>
      </h4>
      {shared.slice(0, 6).map(({ hit, file }) => (
        <FileResult preview key={file.id} file={file} locate={() => locate(hit, file.id)} reveal={reveal} />
      ))}
      {!page && busy && (
        <div className="detail-empty">
          <Loading />
        </div>
      )}
      {error && (
        <button className="text-link small" title={error} onClick={retry}>
          加载失败，重试
        </button>
      )}
      {page && !shared.length && (
        <div className="detail-empty">
          <FolderOpen size={18} />
          <span>这里会列出会话中的文件</span>
        </div>
      )}
    </section>
  )
}
