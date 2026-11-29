import { useLayoutEffect, type RefObject } from 'react'
import { ArrowUp, Paperclip, X } from 'lucide-react'
import type { DraftFile } from '../../../shared/types'
import { bytes } from '../lib/format'
import { FileIcon, fileKind, Loading } from '../components/ui'

export interface Draft {
  text: string
  files: DraftFile[]
}
export const EMPTY_DRAFT: Draft = { text: '', files: [] }
const MAX_HEIGHT = 220

export function Composer({
  draft,
  busy,
  placeholder,
  input,
  onText,
  onAttach,
  onRemove,
  onPasteImage,
  onSend
}: {
  draft: Draft
  busy: boolean
  placeholder: string
  input: RefObject<HTMLTextAreaElement | null>
  onText: (text: string) => void
  onAttach: () => void
  onRemove: (file: DraftFile) => void
  onPasteImage: () => void
  onSend: () => void
}) {
  const empty = !draft.text.trim() && !draft.files.length
  useLayoutEffect(() => {
    const textarea = input.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_HEIGHT)}px`
    // Below the maximum the field grows instead of scrolling; HiDPI rounding must not
    // show a scrollbar for a fraction of a pixel.
    textarea.style.overflowY = textarea.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
  }, [draft.text, input])
  return (
    <div className="composer-area">
      <div className={'composer' + (busy ? ' busy' : '')}>
        {draft.files.length > 0 && (
          <div className="draft-files">
            {draft.files.map((file) => (
              <div className={'draft-file tone-' + fileKind(file.mime, file.name).tone} key={file.token}>
                <FileIcon name={file.name} mime={file.mime} size={18} />
                <span>
                  <strong title={file.name}>{file.name}</strong>
                  <small>{bytes(file.size)}</small>
                </span>
                <button
                  className="icon-button small"
                  title="移除附件"
                  aria-label="移除附件"
                  disabled={busy}
                  onClick={() => onRemove(file)}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-row">
          <button
            className="icon-button"
            title="添加文件"
            aria-label="添加文件"
            disabled={busy}
            onClick={onAttach}
          >
            <Paperclip size={18} />
          </button>
          <textarea
            ref={input}
            value={draft.text}
            disabled={busy}
            maxLength={64000}
            rows={1}
            aria-label="消息"
            placeholder={placeholder}
            onChange={(e) => onText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                onSend()
              }
            }}
            onPaste={(e) => {
              const types = Array.from(e.clipboardData.items).map((item) => item.type)
              // Screenshots and copied images arrive without text; keep text pastes untouched.
              if (types.some((type) => type.startsWith('image/')) && !types.includes('text/plain')) {
                e.preventDefault()
                onPasteImage()
              }
            }}
          />
          <button
            className="send-button"
            aria-label="发送消息"
            title="发送消息 (Enter)"
            disabled={empty || busy}
            onClick={onSend}
          >
            {busy ? <Loading /> : <ArrowUp size={18} />}
          </button>
        </div>
      </div>
      <div className="composer-hint">
        {busy && draft.files.length > 0 && <span>正在校验附件…</span>}
        <span className="keys">
          <kbd>Enter</kbd> 发送 <span aria-hidden="true">·</span> <kbd>Shift</kbd> + <kbd>Enter</kbd> 换行
        </span>
      </div>
    </div>
  )
}
