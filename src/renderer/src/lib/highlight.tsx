import type { ReactNode } from 'react'

/** Wraps case-insensitive matches of the query in <mark>. */
export function highlight(text: string, query: string): ReactNode {
  const q = query.trim().toLowerCase()
  if (!q) return text
  const parts: ReactNode[] = []
  const lower = text.toLowerCase()
  let index = 0
  for (let found = lower.indexOf(q); found >= 0 && parts.length < 40; found = lower.indexOf(q, index)) {
    parts.push(text.slice(index, found), <mark key={found}>{text.slice(found, found + q.length)}</mark>)
    index = found + q.length
  }
  parts.push(text.slice(index))
  return parts
}
