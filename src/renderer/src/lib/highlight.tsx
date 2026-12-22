import { searchExcerpt } from '../../../shared/search'

export function excerpt(text: string, query: string, context = 16) {
  return searchExcerpt(text, query, context).map((part, index) =>
    typeof part === 'string' ? part : <mark key={index}>{part.match}</mark>
  )
}
