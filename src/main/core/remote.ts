import type { IncomingMessage } from 'node:http'
import { createInterface } from 'node:readline'
import type { FileEntry, RemoteShare } from '../../shared/types'
import { jsonBody } from './http'
import { MAX_SCAN, type Expect, type TreeEntry } from './tree'

export interface ShareRequestOptions {
  signal?: AbortSignal
  headers?: Record<string, string>
  /** Milliseconds without data before the request fails. */
  timeout?: number
}
/** Sends `/v1/shares/<route>` requests to a known device, pinned to its certificate. */
export interface Transport {
  shareRequest(
    peerId: string,
    route: string,
    body: unknown,
    options?: ShareRequestOptions
  ): Promise<IncomingMessage>
}

/** The other device answered and refused; anything else is a connection problem. */
export class RemoteError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

const LIST_LIMIT = 32 * 1024 * 1024

async function accepted(response: IncomingMessage): Promise<void> {
  if (response.statusCode === 200) return
  let message = `对方返回 ${response.statusCode}`
  try {
    const data = (await jsonBody(response)) as { error?: unknown }
    if (typeof data.error === 'string' && data.error) message = data.error.slice(0, 500)
  } catch {
    /* Keep the status text. */
  }
  throw new RemoteError(message, response.statusCode ?? 0)
}

/** Reads newline-delimited JSON, refusing oversized lines from a misbehaving peer. */
async function* lines(response: IncomingMessage): AsyncGenerator<unknown> {
  for await (const line of createInterface({ input: response, crlfDelay: Infinity })) {
    if (line.length > 20_000) throw new Error('对方返回了无效数据。')
    if (line) yield JSON.parse(line)
  }
}

function entry(data: unknown): TreeEntry {
  const e = data as Record<string, unknown>
  if (
    typeof e.path !== 'string' ||
    !e.path ||
    e.path.length > 4096 ||
    typeof e.dir !== 'boolean' ||
    !Number.isSafeInteger(e.size) ||
    (e.size as number) < 0 ||
    typeof e.mtime !== 'number' ||
    !Number.isFinite(e.mtime)
  )
    throw new Error('对方返回了无效的文件列表。')
  return {
    path: e.path,
    dir: e.dir,
    size: e.size as number,
    mtime: e.mtime,
    ...(typeof e.ctime === 'number' && Number.isFinite(e.ctime) ? { ctime: e.ctime } : {}),
    ...(e.exec === true ? { exec: true } : {}),
    ...(e.kept === true ? { kept: true } : {})
  }
}

export interface ChunkWrite {
  path: string
  upload: string
  offset: number
  size: number
  mtime: number
  exec: boolean
  expect?: Expect | null
  backup: boolean
}

/** Folders another device shares with this one. */
export async function remoteShares(transport: Transport, peerId: string): Promise<RemoteShare[]> {
  const response = await transport.shareRequest(peerId, 'roots', {})
  // Versions before 0.3.0 answer every share request as an unknown route.
  if (response.statusCode === 404) {
    response.resume()
    throw new RemoteError('对方的 Nearlink 版本较旧，还不支持文件共享。请先在对方设备上更新到最新版本。', 404)
  }
  await accepted(response)
  const data = (await jsonBody(response)) as { shares?: RemoteShare[] }
  return (data.shares ?? [])
    .filter(
      (s) =>
        typeof s.id === 'string' &&
        typeof s.name === 'string' &&
        (s.access === 'read' || s.access === 'write')
    )
    .map((s) => ({ id: s.id, name: s.name.slice(0, 80), access: s.access }))
}

/** A folder another device shares, with the same operations as a local tree. */
export class RemoteTree {
  constructor(
    private readonly transport: Transport,
    readonly peerId: string,
    readonly share: string,
    /** Folder inside the share that paths are relative to. */
    readonly base = ''
  ) {}

  private at(path: string): string {
    return this.base && path ? `${this.base}/${path}` : this.base || path
  }
  sub(path: string): RemoteTree {
    return path ? new RemoteTree(this.transport, this.peerId, this.share, this.at(path)) : this
  }
  private async call<T>(
    route: string,
    body: object,
    options?: ShareRequestOptions,
    limit?: number
  ): Promise<T> {
    const response = await this.transport.shareRequest(
      this.peerId,
      route,
      { share: this.share, ...body },
      options
    )
    await accepted(response)
    return (await jsonBody(response, limit)) as T
  }

  async list(path: string): Promise<{ entries: FileEntry[]; caseInsensitive: boolean }> {
    const data = await this.call<{ entries?: FileEntry[]; caseInsensitive?: boolean }>(
      'list',
      { path: this.at(path) },
      { timeout: 60_000 },
      LIST_LIMIT
    )
    const entries = (data.entries ?? []).map((e) => {
      const checked = entry({ path: e.name, dir: e.dir, size: e.size, mtime: e.mtime })
      if (/[/\0]/.test(checked.path) || checked.path === '.' || checked.path === '..')
        throw new Error('对方返回了无效的文件列表。')
      return { name: checked.path, dir: checked.dir, size: checked.size, mtime: checked.mtime }
    })
    return { entries, caseInsensitive: Boolean(data.caseInsensitive) }
  }

  /** Every item below `path`, as a local scan reports it. */
  async scan(
    path: string,
    exclude: string[],
    signal?: AbortSignal
  ): Promise<{ entries: TreeEntry[]; caseInsensitive: boolean }> {
    const response = await this.transport.shareRequest(
      this.peerId,
      'scan',
      { share: this.share, path: this.at(path), exclude },
      { signal, timeout: 60_000 }
    )
    await accepted(response)
    const entries: TreeEntry[] = []
    let caseInsensitive: boolean | undefined
    for await (const line of lines(response)) {
      const data = line as Record<string, unknown>
      if (caseInsensitive === undefined) {
        caseInsensitive = Boolean(data.caseInsensitive)
        continue
      }
      if (typeof data.error === 'string') throw new RemoteError(data.error.slice(0, 500), 500)
      if (typeof data.end === 'number') {
        if (data.end !== entries.length) break
        return { entries, caseInsensitive }
      }
      entries.push(entry(data))
      if (entries.length > MAX_SCAN)
        throw new Error('文件数量超过 30 万个，请选择更小的文件夹或添加排除规则。')
    }
    throw new Error('读取对方文件列表时连接中断，请重试。')
  }

  /** Bytes `start`–`end` (inclusive) of a file that must still have the expected size and time. */
  async read(
    path: string,
    start: number,
    end: number,
    expect: { size: number; mtime: number },
    signal?: AbortSignal
  ): Promise<IncomingMessage> {
    const response = await this.transport.shareRequest(
      this.peerId,
      'read',
      { share: this.share, path: this.at(path), start, end, size: expect.size, mtime: expect.mtime },
      { signal }
    )
    await accepted(response)
    if (Number(response.headers['content-length']) !== end - start + 1) {
      response.destroy()
      throw new Error('对方返回的数据长度不符。')
    }
    return response
  }

  /** Sends one chunk; the last one moves the file into place and returns its final size and time. */
  async write(
    chunk: ChunkWrite,
    data: Buffer,
    signal?: AbortSignal
  ): Promise<{ done: boolean; size?: number; mtime?: number }> {
    const meta = { share: this.share, ...chunk, path: this.at(chunk.path), length: data.length }
    const response = await this.transport.shareRequest(this.peerId, 'write', data, {
      signal,
      headers: { 'X-Nearlink-Write': Buffer.from(JSON.stringify(meta)).toString('base64url') },
      timeout: 120_000
    })
    await accepted(response)
    return (await jsonBody(response)) as { done: boolean; size?: number; mtime?: number }
  }
  async abort(upload: string): Promise<void> {
    await this.call('abort', { upload }).catch(() => {})
  }

  /** SHA-256 of each file, or null where it changed or cannot be read. */
  async hash(
    files: { path: string; size: number; mtime: number }[],
    signal?: AbortSignal
  ): Promise<(string | null)[]> {
    const result: (string | null)[] = []
    for (let index = 0; index < files.length; index += 500) {
      const batch = files.slice(index, index + 500)
      const response = await this.transport.shareRequest(
        this.peerId,
        'hash',
        { share: this.share, files: batch.map((f) => ({ ...f, path: this.at(f.path) })) },
        { signal, timeout: 60_000 }
      )
      await accepted(response)
      let count = 0
      for await (const line of lines(response)) {
        result.push(typeof line === 'string' && /^[a-f0-9]{64}$/.test(line) ? line : null)
        if (++count > batch.length) throw new Error('对方返回了无效数据。')
      }
      if (count !== batch.length) throw new Error('核对文件时连接中断，请重试。')
    }
    return result
  }

  async mkdir(path: string): Promise<void> {
    await this.call('mkdir', { path: this.at(path) })
  }
  async remove(path: string, expect?: Expect, signal?: AbortSignal): Promise<void> {
    // Old peers silently strip extra fields from {dir:true}. Never retry a checked
    // folder removal on the legacy route, where it would lose its precondition.
    try {
      await this.call(
        expect?.dir ? 'remove-tree' : 'remove',
        { path: this.at(path), expect },
        { signal, timeout: 300_000 }
      )
    } catch (error) {
      if (
        expect?.dir &&
        error instanceof RemoteError &&
        error.status === 404 &&
        error.message === '未知请求。'
      )
        throw new RemoteError('对方版本较旧，无法核对待删除的文件夹，请先在对方设备上更新 Nearlink。', 409)
      throw error
    }
  }
  async rename(from: string, to: string): Promise<void> {
    await this.call('rename', { from: this.at(from), to: this.at(to) })
  }
}
