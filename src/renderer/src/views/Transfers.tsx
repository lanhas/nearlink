import { useState } from 'react'
import { ArrowDownToLine, ArrowUpDown, ArrowUpFromLine, FolderOpen } from 'lucide-react'
import type { Snapshot, Transfer } from '../../../shared/types'
import { bytes } from '../lib/format'
import { Empty } from '../components/ui'
import { FileCard, type FileAction } from '../components/FileCard'

type Tab = 'all' | 'active' | 'done'
const tabs: [Tab, string][] = [
  ['all', '全部'],
  ['active', '待接收与进行中'],
  ['done', '已完成']
]
const isActive = (f: Transfer): boolean =>
  f.direction === 'receive' && f.state !== 'complete' && f.state !== 'cancelled'

export function TransfersView({
  snapshot,
  action,
  preview,
  openData
}: {
  snapshot: Snapshot
  action: (name: FileAction, id: string) => void
  preview: (file: Transfer) => void
  openData: () => void
}) {
  const [tab, setTab] = useState<Tab>('all')
  const stats = snapshot.transferStats
  const names = new Map(snapshot.peers.map((p) => [p.id, p.name]))
  const counts: Record<Tab, number> = {
    all: snapshot.transfers.length,
    active: snapshot.transfers.filter(isActive).length,
    done: snapshot.transfers.filter((f) => f.state === 'complete').length
  }
  const list = snapshot.transfers.filter((f) =>
    tab === 'all' ? true : tab === 'done' ? f.state === 'complete' : isActive(f)
  )
  return (
    <main className="page-main">
      <header className="page-head">
        <h2>
          <ArrowUpDown size={18} />
          传输
        </h2>
        <button className="text-link" onClick={openData}>
          <FolderOpen size={15} />
          打开数据目录
        </button>
      </header>
      <div className="page-content">
        <section className="stats" aria-label="传输统计">
          <div>
            <span>进行中</span>
            <strong>
              {stats.active}
              {stats.queued > 0 && <small>另有 {stats.queued} 个排队</small>}
            </strong>
          </div>
          <div>
            <span>待接收</span>
            <strong>{stats.pending}</strong>
          </div>
          <div>
            <span>已接收</span>
            <strong>
              {stats.received}
              <small>{bytes(stats.receivedBytes)}</small>
            </strong>
          </div>
          <div>
            <span>已发送</span>
            <strong>{stats.sent}</strong>
          </div>
        </section>
        <div className="tabs" role="tablist" aria-label="筛选传输">
          {tabs.map(([id, title]) => (
            <button
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'selected' : ''}
              key={id}
              onClick={() => setTab(id)}
            >
              {title}
              <span>{counts[id]}</span>
            </button>
          ))}
        </div>
        <div className="transfer-list">
          {list.map((f) => (
            <div className="transfer-list-item" key={f.id}>
              <div className="transfer-direction">
                <span className={'direction-icon ' + f.direction}>
                  {f.direction === 'send' ? <ArrowUpFromLine size={15} /> : <ArrowDownToLine size={15} />}
                </span>
                <span>
                  {f.direction === 'send' ? '发送' : '接收'}
                  <small>
                    {f.direction === 'send' ? '来自本机' : `来自 ${names.get(f.senderId) || '附近设备'}`}
                  </small>
                </span>
              </div>
              <FileCard file={f} action={action} preview={preview} compact />
            </div>
          ))}
        </div>
        {!list.length &&
          (snapshot.transfers.length ? (
            <p className="list-empty">没有符合条件的传输。</p>
          ) : (
            <Empty icon={<ArrowUpDown size={30} />} title="暂无传输记录">
              把文件拖进会话，或点击输入框旁的回形针添加文件。
            </Empty>
          ))}
        {snapshot.transfers.length >= 300 && <p className="list-note">仅显示最近 300 条记录。</p>}
      </div>
    </main>
  )
}
