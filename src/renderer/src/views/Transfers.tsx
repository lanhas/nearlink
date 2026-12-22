import { useState } from 'react'
import { ArrowDownToLine, ArrowUpDown, ArrowUpFromLine, FolderOpen, Search } from 'lucide-react'
import type { Snapshot, Transfer } from '../../../shared/types'
import { bytes } from '../lib/format'
import { transferLists, type TransferDirection } from '../lib/listFilters'
import { Empty, Segmented } from '../components/ui'
import { FileCard, type FileAction } from '../components/FileCard'

type Tab = 'all' | 'active' | 'done'
const tabs: [Tab, string][] = [
  ['all', '全部'],
  ['active', '待接收与进行中'],
  ['done', '已完成']
]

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
  const [query, setQuery] = useState('')
  const [direction, setDirection] = useState<TransferDirection>('all')
  const stats = snapshot.transferStats
  const names = new Map(snapshot.peers.map((p) => [p.id, p.name]))
  names.set(snapshot.profile.id, snapshot.profile.name)
  const lists = transferLists(snapshot.transfers, names, query, direction)
  const list = lists[tab]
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
        {snapshot.transfers.length >= 300 && (
          <p className="hint">统计涵盖全部记录。下方可查找最近 300 条记录，以及正在传输和排队的文件。</p>
        )}
        {snapshot.transfers.length > 0 && (
          <div className="list-filters">
            <label className="search-field">
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索传输记录"
                placeholder="搜索文件名或发送人"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <Segmented<TransferDirection>
              label="传输方向"
              value={direction}
              options={[
                { value: 'all', label: '全部方向' },
                { value: 'receive', label: '接收' },
                { value: 'send', label: '发送' }
              ]}
              onChange={setDirection}
            />
          </div>
        )}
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
              <span>{lists[id].length}</span>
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
            <p className="list-empty" role="status">
              没有符合条件的传输记录。{' '}
              <button
                className="text-link small"
                onClick={() => {
                  setQuery('')
                  setDirection('all')
                  setTab('all')
                }}
              >
                显示全部传输
              </button>
            </p>
          ) : (
            <Empty icon={<ArrowUpDown size={30} />} title="暂无传输记录">
              把文件拖进会话，或点击输入框旁的回形针添加文件。
            </Empty>
          ))}
      </div>
    </main>
  )
}
