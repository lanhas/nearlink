export type Segment = { text: string; url?: undefined } | { text: string; url: string }

// Stops at whitespace and at full-width punctuation, which commonly follows a link in Chinese text.
const LINK = /\bhttps?:\/\/[^\s<>"'`，。！？、；：「」『』（）【】《》]+/gi
const TRAILING = /[.,;:!?)\]}'"]+$/

/** Splits plain text into text and http(s) link segments. Nothing is interpreted as HTML. */
export function linkify(text: string): Segment[] {
  const segments: Segment[] = []
  let last = 0
  for (const match of text.matchAll(LINK)) {
    const url = match[0].replace(TRAILING, '')
    const start = match.index
    if (start > last) segments.push({ text: text.slice(last, start) })
    segments.push({ text: url, url })
    last = start + url.length
  }
  if (last < text.length) segments.push({ text: text.slice(last) })
  return segments
}
