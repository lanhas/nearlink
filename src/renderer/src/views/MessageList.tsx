import { memo } from 'react'
import { Check, Clock3, Copy, Ellipsis } from 'lucide-react'
import type { Message, Peer, Profile, Transfer } from '../../../shared/types'
import { day, time } from '../lib/format'
import { linkify } from '../../../shared/linkify'
import { Avatar } from '../components/ui'
import { FileCard, type FileAction } from '../components/FileCard'

const GROUP_GAP = 5 * 60_000

/** What was right-clicked in a message. */
export interface MessageTarget {
  /** Text selected inside the message. */
  selection: string
  link?: string
  /** The attachment under the pointer, or the only one. */
  file?: string
}

/** The range is ordered even when the user drags backwards across multiple messages. */
function selectedText(row: HTMLElement): string {
  const selection = window.getSelection()
  const list = row.closest('.chat-content')
  if (!selection?.rangeCount || selection.isCollapsed || !list) return ''
  const range = selection.getRangeAt(0)
  if (!list.contains(range.commonAncestorContainer) || !range.intersectsNode(row)) return ''
  const parts: string[] = []
  for (const text of list.querySelectorAll('.message-text, .file-info strong')) {
    if (!range.intersectsNode(text)) continue
    const part = document.createRange()
    part.selectNodeContents(text)
    if (text.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset)
    if (text.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset)
    if (!part.collapsed) parts.push(part.toString())
  }
  return parts.length ? parts.join('\n') : selection.toString()
}

function MessageText({ text, openLink }: { text: string; openLink: (url: string) => void }) {
  return (
    <div className="message-text">
      {linkify(text).map((segment, index) =>
        segment.url ? (
          <a
            key={index}
            href={segment.url}
            title={segment.url}
            onClick={(e) => {
              e.preventDefault()
              openLink(segment.url)
            }}
          >
            {segment.text}
          </a>
        ) : (
          segment.text
        )
      )}
    </div>
  )
}

export const MessageList = memo(function MessageList({
  messages,
  me,
  peers,
  fileFor,
  highlight,
  action,
  preview,
  menu,
  copyText,
  showCopied,
  canCopy,
  copied,
  openLink
}: {
  messages: Message[]
  me: Profile
  peers: Map<string, Peer>
  fileFor: (id: string) => Transfer | undefined
  highlight: string
  action: (name: FileAction, id: string) => void
  preview: (file: Transfer) => void
  menu: (message: Message, target: MessageTarget) => void
  copyText: (message: Message, text: string) => void
  showCopied: (message: Message) => void
  canCopy: (text: string) => boolean
  copied: string
  openLink: (url: string) => void
}) {
  return (
    <>
      {messages.map((message, index) => {
        const previous = messages[index - 1]
        const newDay = !previous || day(previous.createdAt) !== day(message.createdAt)
        const grouped =
          !newDay &&
          previous.senderId === message.senderId &&
          Math.abs(message.createdAt - previous.createdAt) < GROUP_GAP
        const mine = message.senderId === me.id
        const sender = mine ? me : peers.get(message.senderId)
        const onlyFile = message.attachments.length === 1 ? message.attachments[0].id : undefined
        const success = copied === message.id
        return (
          <div key={message.id} className="message-block">
            {newDay && (
              <div className="day-divider" role="separator">
                <span>{day(message.createdAt)}</span>
              </div>
            )}
            <article
              id={'message-' + message.id}
              className={
                'message-row' +
                (mine ? ' mine' : '') +
                (grouped ? ' grouped' : '') +
                (highlight === message.id ? ' highlight' : '')
              }
              onCopy={(event) => {
                const text = selectedText(event.currentTarget)
                if (!text) return
                event.preventDefault()
                if (!canCopy(text)) return
                event.clipboardData.setData('text/plain', text)
                showCopied(message)
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                const element = event.target as HTMLElement
                menu(message, {
                  selection: selectedText(event.currentTarget),
                  link: element.closest('a')?.getAttribute('href') ?? undefined,
                  file: element.closest<HTMLElement>('[data-file]')?.dataset.file ?? onlyFile
                })
              }}
            >
              <div className="message-gutter">
                {grouped ? (
                  <time className="hover-time">{time(message.createdAt)}</time>
                ) : (
                  <Avatar profile={sender} size={36} />
                )}
              </div>
              <div className="message-content">
                {!grouped && (
                  <div className="message-meta">
                    <strong>{sender?.name || '设备 ' + message.senderId.slice(0, 6)}</strong>
                    <time dateTime={new Date(message.createdAt).toISOString()}>
                      {time(message.createdAt)}
                    </time>
                  </div>
                )}
                <div className={'message-body' + (message.attachments.length > 1 ? ' bundle' : '')}>
                  {message.text && <MessageText text={message.text} openLink={openLink} />}
                  {message.attachments.length > 0 && (
                    <div
                      className="message-attachments"
                      role="group"
                      aria-label={`本条消息的 ${message.attachments.length} 个附件`}
                    >
                      {message.attachments.map((a) => {
                        const file = fileFor(a.id)
                        return file && <FileCard key={a.id} file={file} action={action} preview={preview} />
                      })}
                    </div>
                  )}
                  <div className={'message-actions' + (success ? ' copied' : '')}>
                    {success && (
                      <span role="status">
                        <Check size={13} />
                        已复制
                      </span>
                    )}
                    {message.text && (
                      <button
                        className="icon-button small"
                        aria-label="复制本条文字"
                        title="复制本条文字"
                        onClick={() => copyText(message, message.text)}
                      >
                        <Copy size={15} />
                      </button>
                    )}
                    <button
                      className="icon-button small"
                      aria-label="更多消息操作"
                      title="更多消息操作"
                      onClick={() => menu(message, { selection: '', file: onlyFile })}
                    >
                      <Ellipsis size={16} />
                    </button>
                  </div>
                </div>
                {mine && message.delivery === 'pending' && (
                  <div className="delivery pending">
                    <Clock3 size={12} />
                    {message.delivered
                      ? `已送达 ${message.delivered}/${message.recipients}，其余设备上线后送达`
                      : '等待设备上线后送达'}
                  </div>
                )}
                {mine && message.delivery === 'sent' && index === messages.length - 1 && (
                  <div className="delivery">
                    <Check size={12} />
                    {message.recipients > 1 ? `已送达 ${message.delivered} 台设备` : '已送达'}
                  </div>
                )}
              </div>
            </article>
          </div>
        )
      })}
    </>
  )
})
