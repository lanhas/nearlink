import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import type { RemoteShare, Share, ShareAccess } from '../../shared/types'
import { jsonBody, respond, write } from './http'
import type { Store } from './store'
import {
  excluder,
  FILE_CHUNK,
  FileError,
  fileMessage,
  LocalTree,
  MAX_SCAN,
  type Trash,
  type Upload
} from './tree'

const share = z.uuid()
const path = z.string().max(4096)
const time = z.number().finite().nonnegative()
const size = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const fileExpect = z.object({ dir: z.literal(false), size, mtime: time })
const treeExpect = z.object({
  dir: z.literal(true),
  mtime: z.number().finite(),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
const schemas = {
  list: z.object({ share, path }),
  scan: z.object({ share, path, exclude: z.array(z.string().max(300)).max(300) }),
  read: z.object({ share, path, start: size, end: size, size, mtime: time }),
  hash: z.object({ share, files: z.array(z.object({ path, size, mtime: time })).max(2000) }),
  write: z.object({
    share,
    path,
    upload: z.uuid(),
    offset: size,
    length: z.number().int().min(0).max(FILE_CHUNK),
    size,
    mtime: time,
    exec: z.boolean(),
    expect: fileExpect.nullable().optional(),
    backup: z.boolean()
  }),
  abort: z.object({ upload: z.uuid() }),
  mkdir: z.object({ share, path }),
  remove: z.object({
    share,
    path,
    expect: z.union([fileExpect, z.object({ dir: z.literal(true) })]).optional()
  }),
  removeTree: z.object({ share, path, expect: treeExpect }),
  rename: z.object({ share, from: path, to: path })
}
/** An upload waiting for its next chunk is dropped after this long. */
const UPLOAD_IDLE = 120_000

interface Session {
  actor: string
  share: string
  path: string
  upload: Upload
  timer?: ReturnType<typeof setTimeout>
  busy: boolean
}

/**
 * Folders this device shares. Each is visible only to the devices it was granted to, identified
 * by their certificates, and every path stays inside the folder.
 */
export class ShareHost {
  private list: Share[]
  private uploads = new Map<string, Session>()
  private activity = new Map<string, NonNullable<Share['activity']>>()
  private stopping = false

  constructor(
    private readonly store: Store,
    private readonly trash: Trash,
    private readonly changed: () => void
  ) {
    this.list = store.shares()
  }

  shares(): Share[] {
    return this.list.map((s) => ({ ...s, grants: { ...s.grants }, activity: this.activity.get(s.id) }))
  }
  /** Whether a device may use at least one shared folder; such devices skip the request rate limit. */
  granted(peerId: string): boolean {
    return this.list.some((s) => s.grants[peerId])
  }
  add(folder: string): Share {
    if (this.list.length >= 64) throw new Error('最多共享 64 个文件夹。')
    const created: Share = {
      id: randomUUID(),
      name: (basename(folder) || folder).slice(0, 80),
      path: folder,
      grants: {},
      createdAt: Date.now()
    }
    this.store.saveShare(created)
    this.list = this.store.shares()
    this.changed()
    return created
  }
  update(id: string, patch: { name?: string; grants?: Record<string, ShareAccess> }): void {
    const current = this.list.find((s) => s.id === id)
    if (!current) throw new Error('共享文件夹不存在。')
    const name = patch.name?.trim()
    this.store.saveShare({
      ...current,
      ...(name ? { name: name.slice(0, 80) } : {}),
      ...(patch.grants ? { grants: patch.grants } : {})
    })
    this.list = this.store.shares()
    // Uploads by devices that lost write access stop at their next chunk.
    this.changed()
  }
  remove(id: string): void {
    this.store.deleteShare(id)
    this.list = this.store.shares()
    this.activity.delete(id)
    this.changed()
  }
  find(id: string): Share | undefined {
    return this.list.find((s) => s.id === id)
  }

  private open(actor: string, id: string, writing: boolean): LocalTree {
    const found = this.list.find((s) => s.id === id)
    const access = found?.grants[actor]
    if (!found || !access) throw new FileError('没有访问这个共享文件夹的权限。', 403)
    if (writing && access !== 'write') throw new FileError('这个共享文件夹对你是只读的。', 403)
    const previous = this.activity.get(id)
    const now = Date.now()
    this.activity.set(id, { peerId: actor, at: now, write: writing })
    if (!previous || previous.peerId !== actor || previous.write !== writing || now - previous.at > 10_000)
      this.changed()
    return new LocalTree(found.path, this.trash)
  }

  /** Serves `/v1/shares/<route>` for a device that proved its identity with its certificate. */
  async handle(
    actor: string,
    route: string,
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    try {
      if (this.stopping) throw new FileError('设备正在退出。', 503)
      await this.route(actor, route, request, response)
    } catch (error) {
      if (response.headersSent) response.destroy()
      else
        respond(
          response,
          error instanceof FileError ? error.status : error instanceof z.ZodError ? 400 : 500,
          { error: error instanceof z.ZodError ? '请求无效。' : fileMessage(error) }
        )
    }
  }

  private async route(
    actor: string,
    route: string,
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    switch (route) {
      case 'roots': {
        await jsonBody(request)
        const shares: RemoteShare[] = this.list
          .filter((s) => s.grants[actor])
          .map((s) => ({ id: s.id, name: s.name, access: s.grants[actor] }))
        respond(response, 200, { shares })
        return
      }
      case 'list': {
        const body = schemas.list.parse(await jsonBody(request))
        const tree = this.open(actor, body.share, false)
        respond(response, 200, {
          entries: await tree.list(body.path),
          caseInsensitive: await tree.caseInsensitive()
        })
        return
      }
      case 'scan': {
        const body = schemas.scan.parse(await jsonBody(request))
        const tree = this.open(actor, body.share, false)
        const controller = new AbortController()
        response.on('close', () => controller.abort())
        const walk = tree.walk(body.path, excluder(body.exclude), controller.signal)
        // A missing folder fails before the first byte; later errors end the stream with a line.
        let next = await walk.next()
        response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
        await write(response, JSON.stringify({ caseInsensitive: await tree.caseInsensitive() }) + '\n')
        let count = 0
        try {
          while (!next.done) {
            count += next.value.length
            if (count > MAX_SCAN)
              throw new FileError('文件数量超过 30 万个，请选择更小的文件夹或添加排除规则。', 413)
            if (next.value.length)
              await write(response, next.value.map((e) => JSON.stringify(e)).join('\n') + '\n')
            next = await walk.next()
          }
          response.end(JSON.stringify({ end: count }) + '\n')
        } catch (error) {
          if (!response.destroyed) response.end(JSON.stringify({ error: fileMessage(error) }) + '\n')
          await walk.return(undefined).catch(() => {})
        }
        return
      }
      case 'read': {
        const body = schemas.read.parse(await jsonBody(request))
        if (body.end < body.start || body.end - body.start + 1 > FILE_CHUNK)
          throw new FileError('无效文件区间。', 416)
        const stream = await this.open(actor, body.share, false).read(body.path, body.start, body.end, body)
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': body.end - body.start + 1,
          'Cache-Control': 'no-store'
        })
        await pipeline(stream, response)
        return
      }
      case 'hash': {
        const body = schemas.hash.parse(await jsonBody(request))
        const tree = this.open(actor, body.share, false)
        const controller = new AbortController()
        response.on('close', () => controller.abort())
        response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
        // Blank lines keep the connection alive while a large file is read.
        const alive = setInterval(() => response.write('\n'), 10_000)
        try {
          for (const file of body.files) {
            const hash = await tree.hash(file.path, file, controller.signal).catch(() => null)
            await write(response, JSON.stringify(hash) + '\n')
          }
        } finally {
          clearInterval(alive)
        }
        response.end()
        return
      }
      case 'write':
        await this.receive(actor, request, response)
        return
      case 'abort': {
        const body = schemas.abort.parse(await jsonBody(request))
        const session = this.uploads.get(body.upload)
        if (session?.actor === actor && !session.busy) await this.drop(body.upload)
        respond(response, 200, { ok: true })
        return
      }
      case 'mkdir': {
        const body = schemas.mkdir.parse(await jsonBody(request))
        await this.open(actor, body.share, true).mkdir(body.path)
        respond(response, 200, { ok: true })
        return
      }
      case 'remove': {
        const body = schemas.remove.parse(await jsonBody(request))
        if (body.expect?.dir)
          throw new FileError('发起同步的设备版本较旧，无法核对待删除的文件夹，请先更新 Nearlink。', 409)
        await this.open(actor, body.share, true).remove(body.path, body.expect)
        respond(response, 200, { ok: true })
        return
      }
      case 'remove-tree': {
        const body = schemas.removeTree.parse(await jsonBody(request))
        const controller = new AbortController()
        response.on('close', () => controller.abort())
        await this.open(actor, body.share, true).remove(body.path, body.expect, controller.signal)
        respond(response, 200, { ok: true })
        return
      }
      case 'rename': {
        const body = schemas.rename.parse(await jsonBody(request))
        await this.open(actor, body.share, true).rename(body.from, body.to)
        respond(response, 200, { ok: true })
        return
      }
      default:
        respond(response, 404, { error: '未知请求。' })
    }
  }

  /** One chunk of an upload; the last one moves the file into place. */
  private async receive(actor: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const header = String(request.headers['x-nearlink-write'] || '')
    let meta
    try {
      meta = schemas.write.parse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')))
    } catch {
      throw new FileError('请求无效。')
    }
    if (Number(request.headers['content-length']) !== meta.length || meta.offset + meta.length > meta.size)
      throw new FileError('数据长度不符。')
    const tree = this.open(actor, meta.share, true)
    let session = this.uploads.get(meta.upload)
    if (!session) {
      if (meta.offset !== 0) throw new FileError('上传已过期，请重新同步。', 409)
      if ([...this.uploads.values()].filter((s) => s.actor === actor).length >= 16)
        throw new FileError('同时上传的文件过多，请稍后重试。', 429)
      const upload = await tree.write(meta.path, meta)
      session = { actor, share: meta.share, path: meta.path, upload, busy: false }
      this.uploads.set(meta.upload, session)
    } else if (
      session.actor !== actor ||
      session.share !== meta.share ||
      session.path !== meta.path ||
      session.busy
    )
      throw new FileError('上传状态不一致，请重新同步。', 409)
    if (session.upload.written !== meta.offset) {
      await this.drop(meta.upload)
      throw new FileError('上传进度不一致，请重新同步。', 409)
    }
    session.busy = true
    clearTimeout(session.timer)
    try {
      await session.upload.append(request, meta.length)
      if (session.upload.written < meta.size) {
        session.busy = false
        session.timer = setTimeout(() => void this.drop(meta.upload), UPLOAD_IDLE)
        session.timer.unref()
        respond(response, 200, { done: false, offset: session.upload.written })
        return
      }
      const result = await session.upload.finish()
      this.uploads.delete(meta.upload)
      respond(response, 200, { done: true, ...result })
    } catch (error) {
      await this.drop(meta.upload)
      throw error
    }
  }

  private async drop(id: string): Promise<void> {
    const session = this.uploads.get(id)
    if (!session) return
    this.uploads.delete(id)
    clearTimeout(session.timer)
    await session.upload.abort()
  }

  /** Refuses new requests and removes partial uploads. */
  async stop(): Promise<void> {
    this.stopping = true
    await Promise.allSettled([...this.uploads.keys()].map((id) => this.drop(id)))
  }
}
