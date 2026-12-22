import { useLayoutEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react'
import {
  FileArchive,
  FileAudio,
  FileChartColumn,
  FileCode,
  FileCog,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  File as FileGeneric,
  Laptop,
  LoaderCircle,
  Monitor,
  X
} from 'lucide-react'
import type { Platform, Profile } from '../../../shared/types'
import { fileType } from '../../../shared/fileType'

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M7.8 22.5V12c0-2.2 2.7-3.3 4.2-1.7l8 8.4c1.5 1.6 4.2.5 4.2-1.7V6.5"
        stroke="currentColor"
        strokeWidth="2.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="7.8" cy="27" r="1.1" fill="currentColor" />
      <circle cx="24.2" cy="2" r="1.1" fill="currentColor" />
    </svg>
  )
}

export function Avatar({
  profile,
  size = 36,
  online,
  self = false
}: {
  profile?: Pick<Profile, 'name' | 'avatar' | 'color'>
  size?: number
  online?: boolean
  self?: boolean
}) {
  return (
    <span
      className={'avatar' + (self ? ' avatar-self' : '')}
      style={
        {
          width: size,
          height: size,
          '--avatar-color': profile?.color || '#818b75',
          fontSize: Math.round(size * 0.4)
        } as CSSProperties
      }
    >
      {profile?.avatar ? (
        <img src={profile.avatar} alt="" draggable={false} />
      ) : self ? (
        <Mark size={Math.round(size * 0.62)} />
      ) : (
        <span>{Array.from(profile?.name || '?')[0].toUpperCase()}</span>
      )}
      {online !== undefined && <i className={'presence' + (online ? ' online' : '')} aria-hidden="true" />}
    </span>
  )
}

export const Loading = ({ size = 16 }: { size?: number }) => (
  <LoaderCircle className="spin" size={size} aria-label="正在加载" />
)

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <h2>{title}</h2>
      {children && <div className="empty-body">{children}</div>}
    </div>
  )
}

/** File type icon and tint class for an attachment. */
export function fileKind(mime: string, name: string): { Icon: typeof FileText; tone: string } {
  const type = fileType(mime, name)
  if (type === 'image') return { Icon: FileImage, tone: 'image' }
  if (type === 'video') return { Icon: FileVideo, tone: 'video' }
  if (type === 'audio') return { Icon: FileAudio, tone: 'audio' }
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return { Icon: FileText, tone: 'pdf' }
  if (type === 'archive' || /\.(deb|rpm|dmg|appimage)$/i.test(name))
    return { Icon: FileArchive, tone: 'archive' }
  if (/\.(js|ts|tsx|jsx|py|rs|go|c|cpp|h|java|kt|swift|sh|json|ya?ml|toml|html|css)$/i.test(name))
    return { Icon: FileCode, tone: 'code' }
  if (type === 'sheet') return { Icon: FileSpreadsheet, tone: 'doc' }
  if (type === 'slides') return { Icon: FileChartColumn, tone: 'doc' }
  if (type === 'executable') return { Icon: FileCog, tone: 'other' }
  if (type === 'document') return { Icon: FileText, tone: 'doc' }
  return { Icon: FileGeneric, tone: 'other' }
}
export function FileIcon({ mime, name, size = 20 }: { mime: string; name: string; size?: number }) {
  const { Icon } = fileKind(mime, name)
  return <Icon size={size} strokeWidth={1.6} />
}

export function PlatformIcon({ platform, size = 16 }: { platform: Platform; size?: number }) {
  const Icon = platform === 'darwin' ? Laptop : Monitor
  return <Icon size={size} strokeWidth={1.7} />
}

export function Modal({
  title,
  subtitle,
  children,
  onClose,
  dismissible = true,
  className = '',
  footer
}: {
  title: string
  subtitle?: ReactNode
  children: ReactNode
  onClose: () => void
  dismissible?: boolean
  className?: string
  footer?: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const heading = useId()
  // Snapshot refreshes replace inline handlers. Keep focus in the user's current field.
  const close = useRef(onClose)
  close.current = dismissible ? onClose : () => {}
  // Capture before React autoFocus moves focus into the newly mounted dialog.
  const opener = useRef(document.activeElement as HTMLElement | null)
  useLayoutEffect(() => {
    const dialog = box.current!
    const previous = opener.current
    const items = () =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button, input, textarea, select, summary, a[href], [tabindex="0"]'
        )
      ).filter((item) => !item.matches(':disabled') && item.tabIndex >= 0 && item.getClientRects().length)
    const initial = () => {
      const list = items()
      return (
        list.find((el) => el.matches('input:not([type=checkbox]), textarea')) ??
        list.find((el) => !el.closest('.modal-head')) ??
        list[0] ??
        dialog
      )
    }
    let current = initial()
    current.focus()
    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return
      if (dialog.contains(event.target)) current = event.target
      else if (dialog.isConnected) {
        if (!dialog.contains(current) || current.matches(':disabled')) current = initial()
        current.focus()
      }
    }
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        close.current()
      }
      if (event.key !== 'Tab') return
      const list = items()
      const index = list.indexOf(document.activeElement as HTMLElement)
      if (index < 0 || (event.shiftKey ? index === 0 : index === list.length - 1)) {
        event.preventDefault()
        const next = event.shiftKey ? list.at(-1) : list[0]
        ;(next ?? dialog).focus()
      }
    }
    document.addEventListener('focusin', focus)
    document.addEventListener('keydown', handle)
    return () => {
      document.removeEventListener('focusin', focus)
      document.removeEventListener('keydown', handle)
      // The workspace is still inert until React finishes this commit.
      queueMicrotask(() => {
        if (
          !document.querySelector('[aria-modal="true"]') &&
          previous?.isConnected &&
          document.activeElement === document.body
        )
          previous.focus({ preventScroll: true })
      })
    }
  }, [])
  useLayoutEffect(() => {
    // Busy dialogs can lose their last enabled control without unmounting.
    const dialog = box.current!
    if (!dialog.contains(document.activeElement) || document.activeElement?.matches(':disabled'))
      dialog.focus()
  }, [dismissible])
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          close.current()
        }
      }}
    >
      <div
        ref={box}
        className={'modal ' + className}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={heading}
      >
        <header className="modal-head">
          <div>
            <h2 id={heading}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-button" aria-label="关闭" disabled={!dismissible} onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  disabled
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label
}: {
  value: T
  options: { value: T; label: string; icon?: ReactNode; disabled?: boolean }[]
  onChange: (value: T) => void
  label: string
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          role="radio"
          key={option.value}
          disabled={option.disabled}
          aria-checked={value === option.value}
          className={value === option.value ? 'selected' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function CountBadge({ count, label }: { count: number; label?: string }) {
  if (!count) return null
  return (
    <span className="count-badge" aria-label={label ? `${count} ${label}` : undefined}>
      {count > 99 ? '99+' : count}
    </span>
  )
}
