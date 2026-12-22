import { canPreviewImage, IMAGE_TYPES, type Transfer } from '../../shared/types'
import { readVerifiedImage, saveVerifiedImage, SourceChanged } from './files'

type Lookup = (id: string) => Transfer | undefined

// Bound simultaneous encoded-image buffers even when a history page contains many thumbnails.
const waiting: (() => void)[] = []
let active = 0

function imagePath(file?: Transfer): string {
  if (!file || file.state !== 'complete' || !IMAGE_TYPES.has(file.mime)) return ''
  return file.direction === 'send' ? file.sourcePath : file.localPath
}

function registered(file: Transfer, path: string, lookup: Lookup) {
  const current = lookup(file.id)
  return (
    current?.id === file.id &&
    imagePath(current) === path &&
    current.sha256 === file.sha256 &&
    current.size === file.size &&
    current.mime === file.mime &&
    current.direction === file.direction
  )
}

const saving = new Set<Promise<void>>()
const shutdown = new AbortController()

/** At most two staging buffers of CHUNK_SIZE, regardless of the original image size. */
export async function exportImage(file: Transfer, destination: string, lookup: Lookup) {
  const path = imagePath(file)
  if (!path) throw new SourceChanged()
  if (saving.size >= 2) throw new Error('正在另存其他图片，请稍后重试。')
  const task = saveVerifiedImage(
    path,
    destination,
    file,
    () => registered(file, path, lookup),
    shutdown.signal
  )
  saving.add(task)
  try {
    await task
  } finally {
    saving.delete(task)
  }
}

export async function stopImageExports() {
  shutdown.abort()
  await Promise.allSettled(saving)
}

/** Bind local actions to the same registered image, including across a native Save dialog. */
export async function localImage(file: Transfer, lookup: Lookup, signal?: AbortSignal) {
  const path = imagePath(file)
  if (!path || !canPreviewImage(file) || waiting.length >= 128) throw new Error('图片暂不可用，请稍后重试。')
  if (active >= 2) await new Promise<void>((resolve) => waiting.push(resolve))
  else active++
  try {
    const bytes = await readVerifiedImage(path, file, signal)
    signal?.throwIfAborted()
    if (!registered(file, path, lookup)) throw new SourceChanged()
    return bytes
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

export async function mediaResponse(
  request: Pick<Request, 'url' | 'method' | 'signal'>,
  lookup: Lookup
): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  const fail = (status: number) => new Response(null, { status, headers })
  try {
    const url = new URL(request.url)
    if (
      url.protocol !== 'nearlink-media:' ||
      url.host !== 'file' ||
      (request.method !== 'GET' && request.method !== 'HEAD')
    )
      return fail(404)
    const id = url.pathname.slice(1)
    const file = lookup(id)
    if (!file || file.id !== id || !canPreviewImage(file) || !imagePath(file)) return fail(404)
    const data = await localImage(file, lookup, request.signal)
    return new Response(request.method === 'HEAD' ? null : data, {
      headers: { ...headers, 'Content-Type': file.mime, 'Content-Length': String(data.length) }
    })
  } catch (error) {
    return fail(error instanceof SourceChanged ? 409 : 410)
  }
}
