import { ChevronRight, Copy, FolderOpen, Hash, ShieldCheck, X } from 'lucide-react'
import type { Conversation, Peer, Snapshot, Transfer } from '../../../shared/types'
import { bytes, lastSeen, platformName } from '../lib/format'
import { Avatar, FileIcon, fileKind } from '../components/ui'

/** Groups a SHA-256 fingerprint for comparing by eye. */
const fingerprint = (id: string): string => id.match(/.{1,8}/g)!.join(' ')

export function DetailsPanel({
  snapshot,
  conversation,
  peer,
  shared,
  close,
  reveal,
  locate,
  copy
}: {
  snapshot: Snapshot
  conversation: Conversation
  peer?: Peer
  shared: Transfer[]
  close: () => void
  reveal: (file: Transfer) => void
  locate: (file: Transfer) => void
  copy: (text: string, notice: string) => void
}) {
  const self = conversation.kind === 'self'
  const group = conversation.kind === 'group'
  return (
    <aside className="details-panel" aria-label="会话详情">
      <div className="details-head">
        <span>会话详情</span>
        <button className="icon-button small" title="关闭详情" aria-label="关闭详情" onClick={close}>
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
      <section className="detail-section">
        <h4>
          共享文件<span>{shared.length}</span>
        </h4>
        {shared.slice(0, 6).map((file) => (
          <button
            className="shared-file"
            key={file.id}
            title={file.state === 'complete' || file.direction === 'send' ? '在文件夹中显示' : '定位到消息'}
            onClick={() =>
              file.state === 'complete' || file.direction === 'send' ? reveal(file) : locate(file)
            }
          >
            <span className={'file-icon small tone-' + fileKind(file.mime, file.name).tone}>
              <FileIcon mime={file.mime} name={file.name} size={16} />
            </span>
            <span className="shared-file-text">
              <strong>{file.name}</strong>
              <small>
                {bytes(file.size)}
                {file.direction === 'receive' && file.state !== 'complete' ? ' · 未接收' : ''}
              </small>
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
        {!shared.length && (
          <div className="detail-empty">
            <FolderOpen size={18} />
            <span>这里会列出会话中的文件</span>
          </div>
        )}
      </section>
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
