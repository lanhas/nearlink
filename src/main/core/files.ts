import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, type BigIntStats } from 'node:fs'
import { lstat, open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { canPreviewImage, type Attachment } from '../../shared/types'

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.json': 'application/json'
}
export const mimeType = (name: string): string =>
  MIME[extname(name).toLowerCase()] || 'application/octet-stream'

export function safeName(name: string): string {
  const clean = basename(name.replaceAll('\\', '/'))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
  const safe =
    !clean || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(clean)
      ? `file-${clean || 'attachment'}`
      : clean
  let result = ''
  const extension = extname(safe).slice(0, 24)
  const base = extension ? safe.slice(0, -extname(safe).length) : safe
  for (const character of base) {
    if (Buffer.byteLength(result + character + extension, 'utf8') > 180) break
    result += character
  }
  return result + extension
}

export async function hashFile(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(path, { highWaterMark: 256 * 1024, signal })
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

export const CHUNK_SIZE = 4 * 1024 * 1024
const DIGEST_SIZE = 32
const CACHE_BYTES = 8 * 1024 * 1024
// One index covers 256 GiB. Windows overlap by a block for unaligned range requests.
const WINDOW_BLOCKS = 65536
type Content = Pick<Attachment, 'size' | 'sha256'>
type Index = Content & { hashes: Buffer; first: number }

export class SourceChanged extends Error {
  constructor() {
    super('原文件已变化，请重新发送。')
  }
}

const openSource = (path: string) => open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))

async function readExactly(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, position + offset)
    if (!bytesRead) throw new SourceChanged()
    offset += bytesRead
  }
}

/** Local previews must be verified in full before exposing even a partially decoded image. */
export async function readVerifiedImage(path: string, file: Attachment, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!canPreviewImage(file) || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new SourceChanged()
  const handle = await openSource(path)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size !== file.size) throw new SourceChanged()
    const buffer = Buffer.alloc(file.size)
    const hash = createHash('sha256')
    for (let pos = 0; pos < buffer.length; pos += CHUNK_SIZE) {
      signal?.throwIfAborted()
      const part = buffer.subarray(pos, pos + CHUNK_SIZE)
      await readExactly(handle, part, pos)
      hash.update(part)
    }
    if (hash.digest('hex') !== file.sha256 || (await handle.stat()).size !== file.size)
      throw new SourceChanged()
    return buffer
  } finally {
    await handle.close()
  }
}

const sameFile = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs

// Read the closed output back from disk. Checking only the incoming bytes cannot
// detect a short write or a change to the staging file itself.
async function checkStagedAttachment(
  path: string,
  created: BigIntStats,
  file: Content,
  buffer: Buffer,
  signal?: AbortSignal
): Promise<BigIntStats> {
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const info = await handle.stat({ bigint: true })
    if (!sameFile(created, info) || !info.isFile() || info.nlink !== 1n || info.size !== BigInt(file.size))
      throw new Error('暂存文件发生变化，已取消另存。')
    const hash = createHash('sha256')
    for (let pos = 0; pos < file.size; pos += buffer.length) {
      signal?.throwIfAborted()
      const part = buffer.subarray(0, Math.min(buffer.length, file.size - pos))
      await readExactly(handle, part, pos)
      hash.update(part)
    }
    if (hash.digest('hex') !== file.sha256) throw new Error('暂存文件发生变化，已取消另存。')
    return info
  } finally {
    await handle.close()
  }
}

/** Save each attachment through a private sibling. Never truncate the old destination or unlink it first. */
export async function saveVerifiedAttachment(
  path: string,
  destination: string,
  file: Attachment,
  stillRegistered: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  if (!Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256))
    throw new SourceChanged()
  const temporary = join(dirname(destination), '.nearlink-' + randomUUID() + '.part')
  const buffer = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, file.size))
  let staged = false
  let created: BigIntStats | undefined
  try {
    const input = await openSource(path)
    try {
      const info = await input.stat()
      if (!info.isFile() || info.size !== file.size) throw new SourceChanged()
      const output = await open(temporary, 'wx', 0o600)
      staged = true
      try {
        created = await output.stat({ bigint: true })
        const hash = createHash('sha256')
        for (let pos = 0; pos < file.size; pos += buffer.length) {
          signal?.throwIfAborted()
          const part = buffer.subarray(0, Math.min(buffer.length, file.size - pos))
          await readExactly(input, part, pos)
          hash.update(part)
          await output.writeFile(part)
        }
        if (hash.digest('hex') !== file.sha256 || (await input.stat()).size !== file.size)
          throw new SourceChanged()
        await output.sync()
      } finally {
        await output.close()
      }
    } finally {
      await input.close()
    }
    if (!stillRegistered()) throw new SourceChanged()
    signal?.throwIfAborted()
    const checked = await checkStagedAttachment(temporary, created, file, buffer, signal)
    if (!stillRegistered()) throw new SourceChanged()
    // Keep the last path check adjacent to publication. Portable rename cannot
    // prevent a same-user writer racing the last check in this directory.
    const current = await lstat(temporary, { bigint: true })
    if (
      !sameFile(checked, current) ||
      !current.isFile() ||
      current.nlink !== 1n ||
      current.size !== checked.size ||
      current.mtimeNs !== checked.mtimeNs ||
      current.ctimeNs !== checked.ctimeNs
    )
      throw new Error('暂存文件发生变化，已取消另存。')
    signal?.throwIfAborted()
    await rename(temporary, destination)
    staged = false
  } finally {
    if (staged) {
      const current = await lstat(temporary, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      // A replacement at the staging name does not belong to this operation.
      if (current && (!created || sameFile(created, current))) await rm(temporary, { force: true })
    }
  }
}

/** Build both digests from the very same bytes. Never put a local block index on the wire. */
async function indexSource(
  path: string,
  first: number,
  signal: AbortSignal,
  expected?: Content
): Promise<Index> {
  signal.throwIfAborted()
  const handle = await openSource(path)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('目前只能发送文件，请先将文件夹压缩。')
    const { size } = info
    if (!Number.isSafeInteger(size) || (expected && expected.size !== size)) throw new SourceChanged()
    const blocks = Math.ceil(size / CHUNK_SIZE)
    const hashes = Buffer.alloc(Math.min(blocks - first, WINDOW_BLOCKS) * DIGEST_SIZE)
    const whole = createHash('sha256')
    const scratch = Buffer.allocUnsafe(Math.min(size, CHUNK_SIZE))
    for (let n = 0; n < blocks; n++) {
      signal.throwIfAborted()
      const start = n * CHUNK_SIZE
      const data = scratch.subarray(0, Math.min(CHUNK_SIZE, size - start))
      await readExactly(handle, data, start)
      whole.update(data)
      if (blocks > 1 && n >= first && n < first + WINDOW_BLOCKS)
        createHash('sha256')
          .update(data)
          .digest()
          .copy(hashes, (n - first) * DIGEST_SIZE)
    }
    signal.throwIfAborted()
    const sha256 = whole.digest('hex')
    const after = await stat(path)
    if (
      info.dev !== after.dev ||
      info.ino !== after.ino ||
      size !== after.size ||
      info.mtimeMs !== after.mtimeMs ||
      (expected && sha256 !== expected.sha256)
    )
      throw new SourceChanged()
    return { size, sha256, first, hashes }
  } finally {
    await handle.close()
  }
}

/** Only digests are cached. Each response still verifies the bytes it is about to disclose. */
export class SourceVerifier {
  private readonly cache = new Map<string, Buffer>()
  private readonly pending = new Map<string, Promise<Buffer>>()
  private readonly controller = new AbortController()
  private bytes = 0

  close(): void {
    this.controller.abort()
    this.cache.clear()
    this.bytes = 0
  }

  private key(file: Content, first: number): string {
    return `${file.sha256}:${file.size}:${first}`
  }

  private remember(index: Index): Buffer {
    this.controller.signal.throwIfAborted()
    const key = this.key(index, index.first)
    const previous = this.cache.get(key)
    this.cache.delete(key)
    this.bytes += index.hashes.length - (previous?.length ?? 0)
    this.cache.set(key, index.hashes)
    while (this.bytes > CACHE_BYTES || this.cache.size > 256) {
      const oldest = this.cache.keys().next().value!
      this.bytes -= this.cache.get(oldest)!.length
      this.cache.delete(oldest)
    }
    return index.hashes
  }

  async prepare(path: string): Promise<Content> {
    const index = await indexSource(path, 0, this.controller.signal)
    if (index.size > CHUNK_SIZE) this.remember(index)
    return { size: index.size, sha256: index.sha256 }
  }

  private async digests(path: string, file: Content, first: number): Promise<Buffer> {
    if (file.size <= CHUNK_SIZE) return Buffer.from(file.sha256, 'hex')
    const key = this.key(file, first)
    const hashes = this.cache.get(key)
    if (hashes) {
      this.cache.delete(key)
      this.cache.set(key, hashes)
      return hashes
    }
    // Restart, eviction or an older database. Never trust a rebuilt index until the whole hash matches.
    const request = key + ':' + path
    let scan = this.pending.get(request)
    if (!scan) {
      scan = indexSource(path, first, this.controller.signal, file)
        .then((index) => this.remember(index))
        .finally(() => this.pending.delete(request))
      this.pending.set(request, scan)
    }
    return scan
  }

  async read(path: string, file: Content, start: number, end: number): Promise<Buffer> {
    this.controller.signal.throwIfAborted()
    if (!Number.isSafeInteger(file.size) || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new SourceChanged()
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      end >= file.size ||
      end - start >= CHUNK_SIZE
    )
      throw new RangeError('无效文件区间。')
    const block = Math.floor(start / CHUNK_SIZE)
    const first =
      file.size <= CHUNK_SIZE * WINDOW_BLOCKS
        ? 0
        : Math.floor(block / (WINDOW_BLOCKS - 1)) * (WINDOW_BLOCKS - 1)
    const hashes = await this.digests(path, file, first)
    const handle = await openSource(path)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size !== file.size) throw new SourceChanged()
      const base = block * CHUNK_SIZE
      const limit = Math.min(file.size, (Math.floor(end / CHUNK_SIZE) + 1) * CHUNK_SIZE)
      // At most two blocks, including a partial last block. Do not reopen the path after validation.
      const data = Buffer.allocUnsafe(limit - base)
      await readExactly(handle, data, base)
      this.controller.signal.throwIfAborted()
      for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
        const digest = createHash('sha256')
          .update(data.subarray(offset, offset + CHUNK_SIZE))
          .digest()
        const index = (block - first + offset / CHUNK_SIZE) * DIGEST_SIZE
        if (!digest.equals(hashes.subarray(index, index + DIGEST_SIZE))) throw new SourceChanged()
      }
      return data.subarray(start - base, end - base + 1)
    } finally {
      await handle.close()
    }
  }
}

export async function describeFile(
  path: string,
  id: string,
  verifier = new SourceVerifier()
): Promise<Attachment> {
  const { size, sha256 } = await verifier.prepare(path)
  const name = safeName(basename(path))
  return { id, name, size, mime: mimeType(name), sha256 }
}

/** A downloaded file's storage name includes a local id. Forward only the original name and bytes. */
export async function describeForwardFile(
  path: string,
  id: string,
  original: Attachment,
  verifier?: SourceVerifier
): Promise<Attachment> {
  const name = safeName(original.name)
  const current = await describeFile(path, id, verifier).catch(() => {
    throw new Error(`无法读取或校验「${name}」，请确认原文件仍可用后再转发。`)
  })
  if (current.size !== original.size || current.sha256 !== original.sha256)
    throw new Error(`「${name}」与原消息中的文件内容不一致，已停止转发。请重新选择要发送的文件。`)
  return { ...current, name, mime: mimeType(name) }
}
