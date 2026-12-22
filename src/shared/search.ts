/** Fold both Greek sigma forms alike, including the contextual final sigma produced by lowercasing. */
export const searchFold = (text: string): string => text.toLowerCase().replaceAll('ς', 'σ')

type Part = string | { match: string }

/** Bound the preview, never its first hit. All slices refer to the original, unmodified text. */
export function searchExcerpt(text: string, query: string, context = 16): Part[] {
  const needle = searchFold(query.trim())
  const folded = needle ? searchFold(text) : text
  let found = needle ? folded.indexOf(needle) : -1
  const boundary = (i: number) => (/[\udc00-\udfff]/.test(text.charAt(i)) ? i - 1 : i)
  if (found < 0) return [text.length > 140 ? text.slice(0, boundary(140)) + '…' : text]

  // For expansions such as İ → i + combining dot, walk the source only once, in match order.
  let source = 0
  let offset = 0
  function original(index: number, end = false) {
    if (folded.length === text.length) return index
    while (offset < index) {
      const char = String.fromCodePoint(text.codePointAt(source)!)
      const next = offset + char.toLowerCase().length
      if (!end && next > index) break
      source += char.length
      offset = next
    }
    return source
  }

  let cursor = boundary(Math.max(0, original(found) - context))
  const parts: Part[] = cursor ? ['…'] : []
  let limit = boundary(cursor + 140)
  for (let n = 0; found >= 0 && n < 20; n++) {
    const start = original(found)
    const end = original(found + needle.length, true)
    if (n === 0) limit = Math.max(limit, end)
    if (end > limit) break
    parts.push(text.slice(cursor, start), { match: text.slice(start, end) })
    cursor = end
    found = folded.indexOf(needle, found + needle.length)
  }
  parts.push(text.slice(cursor, limit) + (limit < text.length ? '…' : ''))
  return parts
}
