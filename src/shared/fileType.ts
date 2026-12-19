export const FILE_TYPES = [
  'document',
  'sheet',
  'slides',
  'archive',
  'audio',
  'executable',
  'other',
  'image',
  'video'
] as const
export type FileType = (typeof FILE_TYPES)[number]

/** For filtering and icons only. Nearlink stores many formats as application/octet-stream. */
export function fileType(mime: string, name: string): FileType {
  const type = mime.split(';', 1)[0].trim().toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === 'application/pdf') return 'document'

  if (/\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?|ico)$/i.test(name)) return 'image'
  if (/\.(mp4|mov|mkv|avi|webm|m4v|mpe?g|wmv|flv|3gp|rmvb)$/i.test(name)) return 'video'
  if (/\.(mp3|wav|flac|aac|m4a|ogg|opus|wma|aiff?|amr|mid|midi)$/i.test(name)) return 'audio'
  if (/\.(doc[xm]?|dot[xm]?|pdf|odt|wps|pages|md|txt|rtf|epub)$/i.test(name)) return 'document'
  if (/\.(xls[xmb]?|ods|et|numbers|csv|tsv)$/i.test(name)) return 'sheet'
  if (/\.(ppt[xm]?|pps[xm]?|odp|dps|key)$/i.test(name)) return 'slides'
  if (/\.(zip|rar|7z|tar|gz|tgz|bz2|tbz2|xz|txz|zst|iso)$/i.test(name)) return 'archive'
  if (/\.(exe|msi|bat|cmd|ps1|sh|apk|deb|rpm|dmg|pkg|appimage)$/i.test(name)) return 'executable'

  if (/^(text\/(csv|tab-separated-values)|application\/vnd\.(ms-excel|.*\.spreadsheet))/.test(type))
    return 'sheet'
  if (/^application\/vnd\.(ms-powerpoint|.*\.presentation)/.test(type)) return 'slides'
  if (/^(text\/|application\/(msword|rtf|vnd\..*\.(wordprocessingml|text)))/.test(type)) return 'document'
  if (/^application\/(zip|gzip|x-7z-compressed|x-tar|x-rar-compressed|vnd\.rar)$/.test(type)) return 'archive'
  if (
    /^application\/(x-msdownload|x-msdos-program|x-executable|vnd\.microsoft\.portable-executable)$/.test(
      type
    )
  )
    return 'executable'
  return 'other'
}
