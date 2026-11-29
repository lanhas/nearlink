import { memo } from 'react'
import { Check, Clock3, Copy } from 'lucide-react'
import type { Message, Peer, Profile, Transfer } from '../../../shared/types'
import { day, time } from '../lib/format'
import { linkify } from '../lib/linkify'
import { Avatar } from '../components/ui'
import { FileCard, type FileAction } from '../components/FileCard'

const GROUP_GAP = 5 * 60_000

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
  copy,
  openLink
}: {
  messages: Message[]
  me: Profile
  peers: Map<string, Peer>
  fileFor: (id: string) => Transfer | undefined
  highlight: string
  action: (name: FileAction, id: string) => void
  preview: (file: Transfer) => void
  copy: (text: string) => void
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
                'message-row' + (grouped ? ' grouped' : '') + (highlight === message.id ? ' highlight' : '')
              }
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
                    {mine && <span className="tag">我</span>}
                    <time dateTime={new Date(message.createdAt).toISOString()}>
                      {time(message.createdAt)}
                    </time>
                  </div>
                )}
                {message.text && <MessageText text={message.text} openLink={openLink} />}
                {message.attachments.length > 0 && (
                  <div className="message-attachments">
                    {message.attachments.map((a) => {
                      const file = fileFor(a.id)
                      return file && <FileCard key={a.id} file={file} action={action} preview={preview} />
                    })}
                  </div>
                )}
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
              {message.text && (
                <div className="message-tools">
                  <button
                    className="icon-button"
                    title="复制文本"
                    aria-label="复制文本"
                    onClick={() => copy(message.text)}
                  >
                    <Copy size={14} />
                  </button>
                </div>
              )}
            </article>
          </div>
        )
      })}
    </>
  )
})
