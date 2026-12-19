import { useMemo, useState, type RefObject } from 'react'
import { ArrowLeft, ChevronRight, FolderOpen, Link2, Paperclip, Search, X } from 'lucide-react'
import { FILE_TYPES, type FileType } from '../../../shared/fileType'
import { linkify } from '../../../shared/linkify'
import {
  IMAGE_TYPES,
  type Conversation,
  type ConversationFile,
  type ConversationHit,
  type ConversationSearch,
  type Snapshot
} from '../../../shared/types'
import { FileIcon, fileKind, Loading } from '../components/ui'
import { useRecords } from '../hooks/records'
import { bytes, day, time } from '../lib/format'
import { highlight } from '../lib/highlight'
import type { DetailsView } from './Details'

const tabs: [ConversationSearch['tab'], string][] = [
  ['all', '全部'],
  ['files', '文件'],
  ['media', '图片与视频'],
  ['links', '链接']
]
const types: Record<FileType, string> = {
  document: '文档',
  sheet: '表格',
  slides: '演示文稿',
  archive: '压缩文件',
  audio: '音频',
  executable: '可执行文件',
  other: '其他',
  image: '图片',
  video: '视频'
}

// Use local calendar boundaries, including days shorter or longer than 24 hours.
function dateRange(date: string) {
  if (!date) return {}
  const start = new Date(date + 'T00:00:00')
  const from = start.getTime()
  const until = start.setDate(start.getDate() + 1)
  return { from, until }
}

/** Keep the match visible even when it is far into a long message or filename. */
function excerpt(text: string, query: string, context = 16) {
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : 0
  const start = Math.max(0, index - context)
  const end = start + query.length + 140
  return highlight((start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''), query)
}

export function FileResult({
  file,
  query = '',
  preview = false,
  locate,
  reveal
}: {
  file: ConversationFile
  query?: string
  preview?: boolean
  locate: () => void
  reveal: (id: string) => void
}) {
  const available = file.direction === 'send' || file.state === 'complete'
  // In details a local file opens its folder directly. In search the main action always locates the hit.
  const showFolder = preview && available
  return (
    <div className="record-file">
      <button
        className="shared-file"
        onClick={showFolder ? () => reveal(file.id) : locate}
        title={file.name + (showFolder ? ' · 在文件夹中显示' : ' · 定位到消息')}
      >
        <span className={'file-icon small tone-' + fileKind(file.mime, file.name).tone}>
          <FileIcon mime={file.mime} name={file.name} size={16} />
          {available && IMAGE_TYPES.has(file.mime) && file.size <= 50 * 1024 * 1024 && (
            <img
              src={`nearlink-media://file/${file.id}`}
              alt=""
              loading="lazy"
              draggable={false}
              onError={(event) => {
                event.currentTarget.hidden = true
              }}
            />
          )}
        </span>
        <span className="shared-file-text">
          <strong>{query ? excerpt(file.name, query, 6) : file.name}</strong>
          <small>
            {bytes(file.size)}
            {!available && ' · 未接收'}
          </small>
        </span>
        {preview && <ChevronRight size={14} />}
      </button>
      {available && !preview && (
        <button
          className="icon-button small"
          title="在文件夹中显示"
          aria-label={'在文件夹中显示 ' + file.name}
          onClick={() => reveal(file.id)}
        >
          <FolderOpen size={15} />
        </button>
      )}
    </div>
  )
}

export function RecordSearch({
  snapshot,
  conversation,
  tab,
  setMode,
  input,
  revision,
  selected,
  locate,
  reveal
}: {
  snapshot: Snapshot
  conversation: Conversation
  tab: ConversationSearch['tab']
  setMode: (mode: DetailsView) => void
  input: RefObject<HTMLInputElement | null>
  revision: string
  selected: string
  locate: (hit: ConversationHit, fileId?: string) => void
  reveal: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [sender, setSender] = useState('')
  const [date, setDate] = useState('')
  const [fileType, setFileType] = useState<FileType | ''>('')
  const files = tab === 'files' || tab === 'media'
  const keyword = query.trim()
  const request = useMemo<ConversationSearch>(
    () => ({
      conversationId: conversation.id,
      tab,
      query: keyword,
      fileType: (tab === 'files' && fileType) || undefined,
      senderId: sender || undefined,
      ...dateRange(date)
    }),
    [conversation.id, tab, keyword, fileType, sender, date]
  )
  const { page, busy, error, more, retry } = useRecords(request, revision)
  const names = new Map(snapshot.peers.map((peer) => [peer.id, peer.name]))
  names.set(snapshot.profile.id, '我')
  const senderName = (id: string) =>
    names.get(id) || (conversation.kind === 'direct' ? conversation.title : '设备 ' + id.slice(0, 6))
  const filtered = Boolean(sender || date || request.fileType)
  const results = page?.results ?? []
  const count = files ? results.reduce((n, hit) => n + hit.attachments.length, 0) : results.length
  const summary =
    (page?.hasMore && page.totalFiles === undefined ? '已显示 ' : '共 ') +
    (page?.totalFiles ?? count) +
    (files ? ' 个文件' : ' 条记录')
  return (
    <aside className="details-panel record-search" aria-label="查找聊天记录">
      <div className="details-head">
        <button
          className="icon-button small"
          title="返回会话详情"
          aria-label="返回会话详情"
          onClick={() => setMode('info')}
        >
          <ArrowLeft size={16} />
        </button>
        <span>查找聊天记录</span>
        <button
          className="icon-button small"
          title="关闭搜索"
          aria-label="关闭搜索"
          onClick={() => setMode(null)}
        >
          <X size={16} />
        </button>
      </div>
      <div className="record-tools">
        <div className="search-field">
          <Search size={16} />
          <input
            ref={input}
            autoFocus
            aria-label="搜索当前会话"
            placeholder={
              files ? '搜索文件名' : tab === 'links' ? '搜索链接或消息文字' : '搜索当前会话的文字和文件名'
            }
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter' && results[0] && !busy)
                locate(results[0], files ? results[0].attachments[0]?.id : undefined)
              if (event.key === 'Escape') {
                if (query) setQuery('')
                else setMode(null)
              }
            }}
          />
          {query && (
            <button
              className="icon-button small"
              aria-label="清空关键词"
              onClick={() => {
                setQuery('')
                input.current?.focus()
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="tabs" role="tablist" aria-label="聊天记录分类">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'selected' : ''}
              onClick={() => setMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="record-filters">
          {tab === 'files' && (
            <select
              aria-label="文件类型"
              className="record-type"
              title="文件类型"
              value={fileType}
              onChange={(e) => setFileType(e.target.value as FileType | '')}
            >
              <option value="">全部类型</option>
              {FILE_TYPES.map((key) => (
                <option value={key} key={key}>
                  {types[key]}
                </option>
              ))}
            </select>
          )}
          {conversation.kind !== 'self' && (
            <select
              aria-label="发送人"
              title={sender ? senderName(sender) : '发送人'}
              value={sender}
              onChange={(e) => setSender(e.target.value)}
            >
              <option value="">发送人</option>
              {conversation.members.map((id) => (
                <option key={id} value={id}>
                  {senderName(id)}
                </option>
              ))}
            </select>
          )}
          <label className="record-date">
            {!date && <span>日期</span>}
            <input
              type="date"
              aria-label="日期"
              title="日期"
              value={date}
              onClick={(e) => {
                if (!date) e.currentTarget.showPicker()
              }}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
        </div>
        <div className="record-summary">
          <span role="status">{page ? summary : busy && <Loading size={13} />}</span>
          {filtered && (
            <button
              className="text-link small"
              onClick={() => {
                setSender('')
                setDate('')
                setFileType('')
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      </div>
      <div className="record-results" role="tabpanel" key={JSON.stringify(request)}>
        {results.map((hit) => {
          const meta = (
            <span className="record-meta">
              <strong>{senderName(hit.senderId)}</strong>
              <time>
                {day(hit.createdAt)} {time(hit.createdAt)}
              </time>
            </span>
          )
          const attached = hit.attachments.map((a) => a.name).join('、')
          const links =
            tab === 'links'
              ? linkify(hit.text)
                  .flatMap((s) => (s.url ? [s.url] : []))
                  .join(' · ')
              : ''
          return (
            <div className={'record-item' + (selected === hit.id ? ' selected' : '')} key={hit.id}>
              {files ? (
                <>
                  {meta}
                  {hit.attachments.map((file) => (
                    <FileResult
                      file={file}
                      key={file.id}
                      query={keyword}
                      locate={() => locate(hit, file.id)}
                      reveal={reveal}
                    />
                  ))}
                </>
              ) : (
                <button className="record-message" title="定位到消息" onClick={() => locate(hit)}>
                  {meta}
                  {hit.text && (!links || hit.text.trim() !== links) && (
                    <span className="record-text">{excerpt(hit.text, keyword)}</span>
                  )}
                  {(attached || links) && (
                    <span className="record-reference">
                      {links ? <Link2 size={13} /> : <Paperclip size={13} />}
                      <span>{excerpt(links || attached, keyword, 7)}</span>
                    </span>
                  )}
                </button>
              )}
            </div>
          )
        })}
        {error ? (
          <div className="detail-empty" role="alert">
            <span>加载失败</span>
            <button className="text-link" title={error} onClick={retry}>
              重试
            </button>
          </div>
        ) : page?.hasMore ? (
          <button className="older-button" disabled={busy} onClick={more}>
            {busy ? '加载中…' : '加载更多'}
          </button>
        ) : (
          !busy &&
          !count && (
            <div className="search-empty">
              {keyword || filtered ? '没有找到符合条件的记录' : '暂无相关记录'}
            </div>
          )
        )}
      </div>
    </aside>
  )
}
