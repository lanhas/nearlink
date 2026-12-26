import { createHash, randomBytes } from 'node:crypto'
import { constants, createWriteStream, type Dirent, type Stats } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rm, stat, utimes } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { FileEntry } from '../../shared/types'

/** Bytes per network request when copying files. */
export const FILE_CHUNK = 4 * 1024 * 1024
/** Items one scan may report; bigger folders need exclusion rules or a narrower folder. */
export const MAX_SCAN = 300_000
const MAX_LIST = 50_000

/** One item of a folder scan; `path` is relative to the scanned folder and uses '/' separators. */
export interface TreeEntry {
  path: string
  dir: boolean
  size: number
  mtime: number
  /** File metadata change time, including edits which restore the modification time. */
  ctime?: number
  /** A file with an execute permission bit (macOS and Linux). */
  exec?: boolean
  /** A folder that also holds items scans leave out: excluded names, links, special files. */
  kept?: boolean
}

/** The state an existing item must still have when it is read, replaced or removed. */
export type Expect =
  { dir: true; mtime: number; digest: string } | { dir: false; size: number; mtime: number }

/** Same snapshot on either peer, independent of scan order, share prefix and locale.
 * The caller supplies a disposable list for sorting, never the complete scan. */
export function directoryDigest(entries: TreeEntry[], prefixLength = 0): string {
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const hash = createHash('sha256')
  for (const item of entries)
    hash.update(JSON.stringify([item.path.slice(prefixLength), item.dir, item.size, item.mtime, item.ctime]))
  return hash.digest('hex')
}
/** Moves a path to the system trash. */
export type Trash = (path: string) => Promise<void>
export type Excluder = (path: string, name: string, dir: boolean) => boolean

/** A failure to report to the user as is, with the HTTP status a peer receives for it. */
export class FileError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message)
  }
}

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code
const MESSAGES: Record<string, string> = {
  ENOENT: '文件或文件夹不存在。',
  EACCES: '没有访问权限。',
  EPERM: '没有权限，或文件正被其他程序使用。',
  EBUSY: '文件正被其他程序使用。',
  ENOSPC: '磁盘空间不足。',
  EDQUOT: '磁盘配额已用完。',
  EEXIST: '已有同名项目。',
  ENOTEMPTY: '文件夹不为空。',
  ENAMETOOLONG: '路径过长。',
  EROFS: '磁盘是只读的。',
  EISDIR: '这是一个文件夹。',
  ENOTDIR: '路径中有一项不是文件夹。',
  EMFILE: '打开的文件过多，请稍后重试。',
  EIO: '磁盘读写出错。',
  ECONNREFUSED: '连不上对方设备，请确认它已打开 Nearlink。',
  ECONNRESET: '与对方设备的连接断开了。',
  ETIMEDOUT: '连接对方设备超时。',
  EHOSTUNREACH: '找不到对方设备，请确认两台设备在同一网络中。',
  ENETUNREACH: '网络不可用，请检查网络连接。'
}
export function fileMessage(error: unknown): string {
  if (error instanceof FileError) return error.message
  const known = MESSAGES[code(error) ?? '']
  return known || (error instanceof Error ? error.message : String(error))
}

const LINK = '路径中包含链接，出于安全考虑已拒绝。'
const DIRECTORY_CHANGED = '文件夹内容已变化，已跳过删除，请重新同步。'
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i

/** Why `name` cannot name a file on `platform`, or '' when it can. */
export function nameProblem(name: string, platform: NodeJS.Platform = process.platform): string {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) return '名称无效。'
  if (Buffer.byteLength(name) > 255) return `「${name.slice(0, 40)}…」名称过长。`
  if (platform === 'win32') {
    if (/[<>:"\\|?*\x00-\x1f]/.test(name)) return `「${name}」包含 Windows 不支持的字符。`
    if (RESERVED.test(name)) return `「${name}」是 Windows 的保留名称。`
    if (/[. ]$/.test(name)) return `「${name}」以点或空格结尾，Windows 不支持。`
  }
  return ''
}

/** Segments of a relative path from a peer or the interface; nothing that leaves the folder. */
export function segments(path: string, platform: NodeJS.Platform = process.platform): string[] {
  if (typeof path !== 'string' || path.length > 4096) throw new FileError('路径无效。')
  if (!path) return []
  return path.split('/').map((part) => {
    const problem = nameProblem(part, platform)
    if (problem) throw new FileError(problem)
    return part
  })
}

/** Suggested exclusions: system clutter and folders every computer rebuilds for itself. */
export const DEFAULT_EXCLUDES = [
  '.DS_Store',
  '._*',
  'Thumbs.db',
  'desktop.ini',
  '$RECYCLE.BIN',
  'System Volume Information',
  '.Trashes',
  '.Spotlight-V100',
  '.fseventsd',
  '.TemporaryItems',
  'node_modules',
  '.venv',
  '__pycache__'
]

function glob(pattern: string): string {
  let source = ''
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]
    if (character === '*' && pattern[index + 1] === '*') {
      index++
      if (pattern[index + 1] === '/') {
        index++
        source += '(?:.*/)?'
      } else source += '.*'
    } else if (character === '*') source += '[^/]*'
    else if (character === '?') source += '[^/]'
    else source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return source
}

/**
 * Exclusion rules in the style of .gitignore, ignoring letter case: a plain name matches at any
 * depth, a pattern containing '/' matches from the synced folder, `*` `?` and `**` are wildcards
 * and a trailing '/' matches folders only. Lines starting with '#' are comments.
 */
export function excluder(patterns: string[]): Excluder {
  const rules = patterns.flatMap((raw) => {
    let pattern = raw.trim().normalize('NFC')
    if (!pattern || pattern.startsWith('#')) return []
    const folders = pattern.endsWith('/')
    pattern = pattern.replace(/\/+$/, '')
    const anchored = pattern.includes('/')
    pattern = pattern.replace(/^\/+/, '')
    return pattern ? [{ test: new RegExp(`^${glob(pattern)}$`, 'i'), anchored, folders }] : []
  })
  if (!rules.length) return () => false
  return (path, name, dir) => {
    const fullPath = path.normalize('NFC'),
      fullName = name.normalize('NFC')
    return rules.some((rule) => (!rule.folders || dir) && rule.test.test(rule.anchored ? fullPath : fullName))
  }
}

/** Partial copies are written next to their destination and renamed when complete. */
const PARTIAL = /^\.nearlink-[0-9a-f]{12}\.part$/
const PARTIAL_AGE = 24 * 3600_000
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

const fileEntry = (path: string, info: Stats): TreeEntry => ({
  path,
  dir: false,
  size: info.size,
  mtime: info.mtimeMs,
  ctime: info.ctimeMs,
  ...(process.platform !== 'win32' && info.mode & 0o111 ? { exec: true } : {})
})
const matches = (info: Stats, expect: Expect): boolean =>
  expect.dir
    ? info.isDirectory() && info.mtimeMs === expect.mtime
    : info.isFile() && info.size === expect.size && info.mtimeMs === expect.mtime

async function present(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (code(error) === 'ENOENT') return undefined
    throw error
  }
}

export interface WriteOptions {
  size: number
  mtime: number
  exec?: boolean
  /** The destination's current state, or `null` when nothing may exist there yet. */
  expect?: Expect | null
  /** Move the file being replaced to the trash first. */
  backup?: boolean
}

/**
 * A local folder as the root of every path given to it. Paths never leave it: `..` and links are
 * refused, so a peer allowed to use a shared folder reaches nothing else on this device.
 */
export class LocalTree {
  constructor(
    readonly root: string,
    readonly trash: Trash
  ) {}

  /** The real path of the root; fails when the folder was moved, removed or unmounted. */
  async base(): Promise<string> {
    let real: string
    try {
      real = await realpath(this.root)
    } catch {
      throw new FileError(
        `找不到文件夹「${basename(this.root) || this.root}」，它可能已被移动、删除，或所在磁盘未连接。`,
        404
      )
    }
    if (!(await stat(real)).isDirectory()) throw new FileError('这个路径不是文件夹。', 409)
    return real
  }

  /** Absolute path of `path`. Every existing parent must be a real folder, never a link. */
  async locate(path: string): Promise<string> {
    const parts = segments(path)
    let current = await this.base()
    for (const [index, part] of parts.entries()) {
      current = join(current, part)
      if (index === parts.length - 1) break
      const info = await present(current)
      if (!info) throw new FileError('上级文件夹不存在。', 404)
      if (info.isSymbolicLink()) throw new FileError(LINK, 403)
      if (!info.isDirectory()) throw new FileError('路径中有一项不是文件夹。', 409)
    }
    return current
  }

  /** A folder inside the root as a tree of its own. */
  async sub(path: string): Promise<LocalTree> {
    return path ? new LocalTree(await this.folder(path), this.trash) : this
  }

  private async folder(path: string): Promise<string> {
    const target = await this.locate(path)
    const info = await present(target)
    if (!info) throw new FileError('文件夹不存在。', 404)
    if (info.isSymbolicLink()) throw new FileError(LINK, 403)
    if (!info.isDirectory()) throw new FileError('这不是文件夹。', 409)
    return target
  }

  /** Files and folders directly inside `path`; links and special files are left out. */
  async list(path: string): Promise<FileEntry[]> {
    const directory = await this.folder(path)
    const items = await readdir(directory, { withFileTypes: true })
    if (items.length > MAX_LIST) throw new FileError('这个文件夹里的项目超过 5 万个，无法列出。', 413)
    const entries = await Promise.all(
      items.map(async (item): Promise<FileEntry | undefined> => {
        if (PARTIAL.test(item.name) || !(item.isDirectory() || item.isFile())) return undefined
        const info = await lstat(join(directory, item.name)).catch(() => undefined)
        if (!info || !(info.isDirectory() || info.isFile())) return undefined
        return {
          name: item.name,
          dir: info.isDirectory(),
          size: info.isFile() ? info.size : 0,
          mtime: info.mtimeMs
        }
      })
    )
    return entries.filter((entry): entry is FileEntry => entry !== undefined)
  }

  /**
   * Every file and folder below `path`, one batch per folder. Excluded names, links and special
   * files are left out; their folder is marked `kept` so it is never deleted as a whole.
   */
  async *walk(
    path: string,
    exclude: Excluder,
    signal?: AbortSignal,
    verifying = false
  ): AsyncGenerator<TreeEntry[]> {
    const top = await this.folder(path)
    const pending = [{ absolute: top, relative: '', mtime: 0 }]
    while (pending.length) {
      signal?.throwIfAborted()
      const { absolute, relative, mtime } = pending.pop()!
      let items: Dirent[]
      try {
        items = await readdir(absolute, { withFileTypes: true })
      } catch (error) {
        if (!verifying && relative && code(error) === 'ENOENT') continue
        throw new FileError(`无法读取「${relative || basename(absolute)}」：${fileMessage(error)}`, 500)
      }
      let kept = false
      const batch: TreeEntry[] = []
      await Promise.all(
        items.map(async (item) => {
          const full = join(absolute, item.name)
          const child = relative ? `${relative}/${item.name}` : item.name
          if (PARTIAL.test(item.name)) {
            if (verifying) throw new FileError(DIRECTORY_CHANGED, 409)
            kept = true
            await this.sweep(full)
            return
          }
          const folder = item.isDirectory()
          if ((!folder && !item.isFile()) || exclude(child, item.name, folder)) {
            kept = true
            return
          }
          let info: Stats
          try {
            info = await lstat(full)
          } catch (error) {
            if (!verifying && code(error) === 'ENOENT') return
            throw new FileError(`无法读取「${child}」：${fileMessage(error)}`, 500)
          }
          if (info.isDirectory()) pending.push({ absolute: full, relative: child, mtime: info.mtimeMs })
          else if (info.isFile()) batch.push(fileEntry(child, info))
          else kept = true
        })
      )
      // The root itself has no entry. A newly added link or special item here must also veto removal.
      if (verifying && kept) throw new FileError(DIRECTORY_CHANGED, 409)
      if (relative) batch.push({ path: relative, dir: true, size: 0, mtime, ...(kept ? { kept: true } : {}) })
      yield batch
    }
  }

  /** All of `walk`, up to the scan limit. */
  async scan(path: string, exclude: Excluder, signal?: AbortSignal, verifying = false): Promise<TreeEntry[]> {
    const entries: TreeEntry[] = []
    for await (const batch of this.walk(path, exclude, signal, verifying)) {
      for (const entry of batch) entries.push(entry)
      if (entries.length > MAX_SCAN)
        throw new FileError('文件数量超过 30 万个，请选择更小的文件夹或添加排除规则。', 413)
    }
    return entries
  }

  /** Removes a partial copy left behind by an interrupted transfer a day ago or earlier. */
  private async sweep(path: string): Promise<void> {
    const info = await present(path).catch(() => undefined)
    if (info?.isFile() && Date.now() - info.mtimeMs > PARTIAL_AGE)
      await rm(path, { force: true }).catch(() => {})
  }

  /** Creates `path` and any missing parents as real folders. */
  async mkdir(path: string): Promise<void> {
    let current = await this.base()
    for (const part of segments(path)) {
      current = join(current, part)
      try {
        await mkdir(current)
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error
      }
      const info = await lstat(current)
      if (info.isSymbolicLink()) throw new FileError(LINK, 403)
      if (!info.isDirectory()) throw new FileError(`「${part}」已存在，但不是文件夹。`, 409)
    }
  }

  /** Moves an item to the trash. An item already gone counts as removed. */
  async remove(path: string, expect?: Expect, signal?: AbortSignal): Promise<void> {
    if (!segments(path).length) throw new FileError('不能删除整个文件夹。')
    const target = await this.locate(path)
    const info = await present(target)
    if (!info) return
    if (info.isSymbolicLink()) throw new FileError(LINK, 403)
    if (expect && !matches(info, expect)) throw new FileError('它已在别处被修改，已跳过删除。', 409)
    if (expect?.dir) {
      // A directory mtime does not change when files below it are edited. Re-read only
      // this subtree, without exclusions or cleanup, immediately before moving it.
      const current = await this.scan(path, () => false, signal, true)
      if (directoryDigest(current) !== expect.digest) throw new FileError(DIRECTORY_CHANGED, 409)
      const final = await lstat(target)
      if (info.dev !== final.dev || info.ino !== final.ino || !matches(final, expect))
        throw new FileError(DIRECTORY_CHANGED, 409)
    }
    signal?.throwIfAborted()
    await this.trash(target)
  }

  async rename(from: string, to: string): Promise<void> {
    if (!segments(from).length || !segments(to).length) throw new FileError('名称无效。')
    if ((to + '/').startsWith(from + '/')) throw new FileError('不能把文件夹移到它自己里面。')
    const source = await this.locate(from),
      target = await this.locate(to)
    const info = await present(source)
    if (!info) throw new FileError('文件或文件夹不存在。', 404)
    if (info.isSymbolicLink()) throw new FileError(LINK, 403)
    const existing = await present(target)
    // A case-only rename finds the item itself on case-insensitive disks.
    if (existing && !(existing.ino === info.ino && existing.dev === info.dev))
      throw new FileError('已有同名项目。', 409)
    await rename(source, target)
  }

  /** Bytes `start`–`end` (inclusive) of a file that still has the expected size and time. */
  async read(
    path: string,
    start: number,
    end: number,
    expect: { size: number; mtime: number }
  ): Promise<Readable> {
    const target = await this.locate(path)
    const handle = await open(target, READ).catch((error) => {
      if (code(error) === 'ENOENT') throw new FileError('文件已被删除。', 409)
      if (code(error) === 'ELOOP') throw new FileError(LINK, 403)
      throw error
    })
    try {
      const info = await handle.stat()
      if (!matches(info, { dir: false, ...expect }))
        throw new FileError('文件在传输时被修改，请重新同步。', 409)
      if (start > end || end >= info.size) throw new FileError('无效文件区间。', 416)
    } catch (error) {
      await handle.close()
      throw error
    }
    return handle.createReadStream({ start, end, highWaterMark: 256 * 1024 })
  }

  /** SHA-256 of a file, or null when it no longer has the expected size and time. */
  async hash(
    path: string,
    expect: { size: number; mtime: number },
    signal?: AbortSignal
  ): Promise<string | null> {
    let handle
    try {
      handle = await open(await this.locate(path), READ)
    } catch {
      return null
    }
    try {
      const before = await handle.stat()
      if (!matches(before, { dir: false, ...expect })) return null
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({
        highWaterMark: 256 * 1024,
        autoClose: false,
        signal
      }))
        hash.update(chunk)
      const after = await handle.stat()
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
        return null
      return hash.digest('hex')
    } finally {
      await handle.close()
    }
  }

  /** Whether names differing only in letter case reach the same item in this folder. */
  async caseInsensitive(): Promise<boolean> {
    const base = await this.base()
    const name = basename(base)
    const swapped = Array.from(name, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join(
      ''
    )
    if (!name || swapped === name) return process.platform === 'win32' || process.platform === 'darwin'
    try {
      const [a, b] = await Promise.all([stat(base), stat(join(dirname(base), swapped))])
      return a.ino === b.ino && a.dev === b.dev
    } catch {
      return false
    }
  }

  /** Checks a destination before it is written; refuses links and folders. */
  async verify(target: string, expect: Expect | null | undefined): Promise<Stats | undefined> {
    const info = await present(target)
    if (info?.isSymbolicLink()) throw new FileError(LINK, 403)
    if (info?.isDirectory()) throw new FileError('目标位置已有同名文件夹。', 409)
    if (expect === null && info) throw new FileError('目标位置已有同名文件，已跳过。', 409)
    if (expect && (!info || !matches(info, expect)))
      throw new FileError('目标文件已在别处被修改，已跳过。', 409)
    return info
  }

  /** Starts writing a file; it replaces the destination only once complete. */
  async write(path: string, options: WriteOptions): Promise<Upload> {
    const parts = segments(path)
    if (!parts.length) throw new FileError('名称无效。')
    if (parts.length > 1) await this.mkdir(parts.slice(0, -1).join('/'))
    const target = await this.locate(path)
    await this.verify(target, options.expect)
    const temporary = join(dirname(target), `.nearlink-${randomBytes(6).toString('hex')}.part`)
    await (await open(temporary, 'wx', options.exec ? 0o755 : 0o644)).close()
    return new Upload(this, temporary, target, options)
  }
}

/** A file being written to a hidden partial file next to its destination. */
export class Upload {
  written = 0
  constructor(
    private readonly tree: LocalTree,
    readonly temporary: string,
    readonly target: string,
    readonly options: WriteOptions
  ) {}

  /** Appends exactly `length` bytes. */
  async append(
    source: Readable | Buffer,
    length: number,
    signal?: AbortSignal,
    progress?: (bytes: number) => void
  ): Promise<void> {
    if (this.written + length > this.options.size) throw new FileError('数据超出文件大小。')
    if (Buffer.isBuffer(source)) {
      if (source.length !== length) throw new FileError('数据长度不符。')
      const handle = await open(this.temporary, 'r+')
      try {
        for (let done = 0; done < length;)
          done += (await handle.write(source, done, length - done, this.written + done)).bytesWritten
      } finally {
        await handle.close()
      }
      progress?.(length)
    } else {
      let received = 0
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length
          if (received > length) callback(new FileError('数据超出预期长度。'))
          else {
            progress?.(chunk.length)
            callback(null, chunk)
          }
        }
      })
      const output = createWriteStream(this.temporary, { flags: 'r+', start: this.written })
      await pipeline(source, meter, output, ...(signal ? [{ signal }] : []))
      if (received !== length) throw new FileError('数据不完整，请重试。')
    }
    this.written += length
  }

  /** Moves the complete file into place with its original modification time. */
  async finish(): Promise<{ size: number; mtime: number }> {
    if (this.written !== this.options.size) throw new FileError('文件未传完整。')
    await utimes(this.temporary, Date.now() / 1000, this.options.mtime / 1000)
    const existing = await this.tree.verify(this.target, this.options.expect)
    if (existing) {
      // Replacing keeps the permissions of the file that was there.
      if (process.platform !== 'win32') await chmod(this.temporary, existing.mode & 0o7777)
      if (this.options.backup) await this.tree.trash(this.target)
    }
    await rename(this.temporary, this.target)
    const info = await stat(this.target)
    return { size: info.size, mtime: info.mtimeMs }
  }

  async abort(): Promise<void> {
    await rm(this.temporary, { force: true }).catch(() => {})
  }
}
