import { ArrowDownToLine, FolderOpen, Hourglass, Pause, RotateCw, Save, X } from 'lucide-react'
import { canPreviewImage, type Transfer } from '../../../shared/types'
import { bytes } from '../lib/format'
import { ImageThumbnail } from './ImageThumbnail'
import { FileIcon, fileKind } from './ui'

export type FileAction = 'receive' | 'pause' | 'cancel' | 'reveal' | 'saveAs'

function caption(file: Transfer): string {
  const size = bytes(file.size)
  if (file.direction === 'send') {
    const receipts = file.receipts
    const complete = receipts.filter((r) => r.state === 'complete').length
    if (receipts.some((r) => r.state === 'transferring')) return `${size} · 对方正在接收`
    const paused = receipts.filter((r) => r.state === 'paused')
    if (receipts.length === 1 && paused.length) {
      const progress = file.size ? ' · ' + Math.floor((100 * paused[0].progress) / file.size) + '%' : ''
      return `${size} · 对方接收已暂停${progress}`
    }
    const failed = receipts.filter((r) => r.state === 'failed').length
    const cancelled = receipts.filter((r) => r.state === 'cancelled').length
    if (receipts.length === 1 && failed) return `${size} · 对方接收失败`
    if (receipts.length === 1 && cancelled) return `${size} · 对方已取消接收`
    if (paused.length || failed || cancelled) {
      const summary = [
        `${complete} 台已接收`,
        paused.length && `${paused.length} 台暂停`,
        failed && `${failed} 台失败`,
        cancelled && `${cancelled} 台取消`
      ]
      return `${size} · ${summary.filter(Boolean).join('，')}`
    }
    if (complete) return `${size} · ${complete > 1 ? `${complete} 台设备` : '对方'}已接收`
    return `${size} · 已分享，原文件保留在本机`
  }
  if (file.queued) return `${size} · 排队等待接收`
  switch (file.state) {
    case 'transferring':
      if (file.error) return file.error
      return `${bytes(file.progress)} / ${size}${file.speed ? ` · ${bytes(file.speed)}/s` : ''}`
    case 'complete':
      return `${size} · 已接收 · 接收时校验通过`
    case 'paused':
      return `${bytes(file.progress)} / ${size} · 已暂停`
    case 'failed':
      return `${size} · 接收失败`
    case 'cancelled':
      return `${size} · 已取消`
    default:
      return `${size} · 点击接收`
  }
}

export function FileCard({
  file,
  action,
  preview,
  compact = false
}: {
  file: Transfer
  action: (name: FileAction, id: string) => void
  preview?: (file: Transfer) => void
  compact?: boolean
}) {
  const incoming = file.direction === 'receive'
  const done = file.state === 'complete'
  const active = file.state === 'transferring'
  const image = done && canPreviewImage(file)
  const peersReceiving = !incoming && file.receipts.some((r) => r.state === 'transferring')
  const percent = file.size ? Math.min(100, (file.progress / file.size) * 100) : done ? 100 : 0
  const receiptPercent = file.receipts.length
    ? file.receipts.reduce((n, r) => n + (file.size ? r.progress / file.size : 1), 0) *
      (100 / file.receipts.length)
    : 0
  const showProgress = active || peersReceiving || (incoming && (file.state === 'paused' || file.queued))
  const { tone } = fileKind(file.mime, file.name)
  return (
    <div
      className={'attachment' + (compact ? ' compact' : '') + (image && !compact ? ' has-image' : '')}
      data-file={file.id}
    >
      {image && !compact && preview && (
        <button className="image-preview" aria-label={'预览 ' + file.name} onClick={() => preview(file)}>
          <ImageThumbnail key={file.id} id={file.id} alt={file.name} />
        </button>
      )}
      <div className="file-card">
        <span className={'file-icon tone-' + tone}>
          <FileIcon mime={file.mime} name={file.name} />
        </span>
        <div className="file-info">
          <strong title={file.name}>{file.name}</strong>
          <span className={file.state === 'failed' ? 'text-danger' : ''}>{caption(file)}</span>
        </div>
        <div className="file-actions">
          {incoming && !done && !active && !file.queued && (
            <button
              className="icon-button"
              title={file.progress ? '继续接收' : '接收文件'}
              aria-label={file.progress ? '继续接收' : '接收文件'}
              onClick={() => action('receive', file.id)}
            >
              {file.state === 'offered' ? <ArrowDownToLine size={17} /> : <RotateCw size={16} />}
            </button>
          )}
          {(active || file.queued) && (
            <button
              className="icon-button"
              title={file.queued ? '取消排队' : '暂停'}
              aria-label={file.queued ? '取消排队' : '暂停传输'}
              onClick={() => action('pause', file.id)}
            >
              {file.queued ? <Hourglass size={16} /> : <Pause size={16} />}
            </button>
          )}
          {(done || !incoming) && (
            <button
              className="icon-button"
              title="在文件夹中显示"
              aria-label="在文件夹中显示"
              onClick={() => action('reveal', file.id)}
            >
              <FolderOpen size={16} />
            </button>
          )}
          {done && (
            <button
              className="icon-button hover-action"
              title="另存为"
              aria-label="另存为"
              onClick={() => action('saveAs', file.id)}
            >
              <Save size={15} />
            </button>
          )}
          {incoming && !done && file.state !== 'cancelled' && (
            <button
              className="icon-button hover-action"
              title="取消接收"
              aria-label="取消接收"
              onClick={() => action('cancel', file.id)}
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>
      {showProgress && (
        <div
          className={'progress-track' + (file.queued ? ' waiting' : '')}
          role="progressbar"
          aria-label={file.name + ' 传输进度'}
          aria-valuenow={Math.round(peersReceiving ? receiptPercent : percent)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: (peersReceiving ? receiptPercent : percent) + '%' }} />
        </div>
      )}
      {file.error && !active && <div className="file-error">{file.error}</div>}
    </div>
  )
}
