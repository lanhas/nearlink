import type { Platform } from '../../../shared/types'

const DAY = 86_400_000
const startOfDay = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)
const daysAgo = (ms: number, now = Date.now()): number => Math.round((startOfDay(now) - startOfDay(ms)) / DAY)

export const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })

/** Day separator in a conversation: 今天, 昨天, 星期三, 3月8日 or 2025年3月8日. */
export function day(ms: number): string {
  const ago = daysAgo(ms)
  if (ago === 0) return '今天'
  if (ago === 1) return '昨天'
  const date = new Date(ms)
  if (ago > 1 && ago < 7) return date.toLocaleDateString('zh-CN', { weekday: 'long' })
  return date.toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {})
  })
}

/** Compact time for the conversation list. */
export function listTime(ms: number): string {
  const ago = daysAgo(ms)
  if (ago <= 0) return time(ms)
  if (ago === 1) return '昨天'
  const date = new Date(ms)
  if (ago < 7) return date.toLocaleDateString('zh-CN', { weekday: 'short' })
  if (date.getFullYear() === new Date().getFullYear()) return `${date.getMonth() + 1}/${date.getDate()}`
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

export function lastSeen(ms: number, now = Date.now()): string {
  const minutes = Math.floor((now - ms) / 60_000)
  if (minutes < 1) return '刚刚在线'
  if (minutes < 60) return `${minutes} 分钟前在线`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前在线`
  return `${listTime(ms)} 在线`
}

export function bytes(n: number): string {
  if (!n) return '0 B'
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), 4)
  const value = n / 1024 ** i
  return `${value.toFixed(i > 0 && value < 100 ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`
}

export const platformName = (platform: Platform | string): string =>
  platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux'

export const modifierKey = (platform: Platform): string => (platform === 'darwin' ? '⌘' : 'Ctrl')

const pad = (n: number): string => String(n).padStart(2, '0')
/** A file's modification time: 今天 14:03, or 2026/03/08 14:03. */
export function stamp(ms: number): string {
  if (!ms) return ''
  if (daysAgo(ms) === 0) return `今天 ${time(ms)}`
  const date = new Date(ms)
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time(ms)}`
}

/** Where a device puts deleted files. */
export const trashName = (platform: Platform | string): string =>
  platform === 'darwin' ? '废纸篓' : '回收站'
