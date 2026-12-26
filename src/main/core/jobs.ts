import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute } from 'node:path'
import type {
  FileEntry,
  FileJob,
  FileLocation,
  LocalLocation,
  LocalRoot,
  RemoteLocation,
  SyncDirection,
  SyncPair,
  SyncPairInput,
  SyncRun
} from '../../shared/types'
import { RemoteError, RemoteTree, remoteShares, type Transport } from './remote'
import type { Base, Store, StoredPair } from './store'
import {
  changes,
  execute,
  keyOf,
  needsReview,
  plan,
  review,
  type CopyStep,
  type Outcome,
  type Plan,
  type PlanInput
} from './sync'
import {
  excluder,
  FILE_CHUNK,
  FileError,
  fileMessage,
  LocalTree,
  nameProblem,
  type Trash,
  type TreeEntry
} from './tree'

// Do not persist the token. Older databases have the same settings, and
// lastRun/synced updates must not invalidate an open edit.
function revisionOf(pair: StoredPair): string {
  const { id, createdAt, name, localPath, peerId, share, shareName, remotePath, direction, excludes } = pair
  return createHash('sha256')
    .update(
      JSON.stringify([
        id,
        createdAt,
        name,
        localPath,
        peerId,
        share,
        shareName,
        remotePath,
        direction,
        excludes
      ])
    )
    .digest('hex')
}

const MAX_RUNNING = 2
const KEEP_FINISHED = 30
const MAX_ERRORS = 100
const MAX_CHANGES = 500
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
const NETWORK = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ECONNABORTED',
  'ERR_STREAM_PREMATURE_CLOSE'
])
const FULL = new Set(['ENOSPC', 'EDQUOT', 'EROFS'])

export interface JobsContext {
  store: Store
  transport: Transport
  trash: Trash
  changed(): void
  /** Name of a device for job titles. */
  peerName(id: string): string
}

interface Job extends FileJob {
  controller: AbortController
  work: (job: Job) => Promise<void>
  promise?: Promise<void>
  confirm?: () => void
}
const active = (job: FileJob): boolean =>
  job.state === 'scanning' || job.state === 'review' || job.state === 'running'

function describe(error: unknown): string {
  if (error instanceof RemoteError || error instanceof FileError) return error.message
  return fileMessage(error)
}
/** A failure of the connection rather than a refusal by either side. */
function network(error: unknown): boolean {
  if (error instanceof RemoteError) return error.status === 503
  if (error instanceof FileError) return false
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  return NETWORK.has(code) || /超时|socket hang up|连接|aborted/i.test(String((error as Error)?.message))
}
function fatal(error: unknown, streak: number): string | undefined {
  if (network(error) && streak >= 3) return `与对方的连接中断：${describe(error)}`
  if (FULL.has((error as NodeJS.ErrnoException)?.code ?? '')) return describe(error)
  return undefined
}
const plural = (count: number, unit: string): string => `${count} 个${unit}`
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024,
    unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
const prefix = (name: string, entries: TreeEntry[]): TreeEntry[] =>
  entries.map((entry) => ({ ...entry, path: `${name}/${entry.path}` }))

/** Sends one file to the other device, chunk by chunk; it appears there once complete. */
async function upload(
  local: LocalTree,
  remote: RemoteTree,
  step: CopyStep,
  signal: AbortSignal,
  progress: (bytes: number) => void
): Promise<{ size: number; mtime: number }> {
  const handle = await open(await local.locate(step.from), READ)
  const id = randomUUID()
  let sent = false,
    done = false
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size !== step.size || info.mtimeMs !== step.mtime)
      throw new FileError('文件在同步前又被修改，已跳过，请重新同步。', 409)
    for (let offset = 0; ;) {
      signal.throwIfAborted()
      const length = Math.min(FILE_CHUNK, step.size - offset)
      const data = Buffer.allocUnsafe(length)
      for (let read = 0; read < length;) {
        const { bytesRead } = await handle.read(data, read, length - read, offset + read)
        if (!bytesRead) throw new FileError('文件在传输时被修改，已跳过。', 409)
        read += bytesRead
      }
      if (offset + length === step.size) {
        const now = await handle.stat()
        if (now.size !== step.size || now.mtimeMs !== step.mtime)
          throw new FileError('文件在传输时被修改，已跳过。', 409)
      }
      sent = true
      const reply = await remote.write(
        {
          path: step.to,
          upload: id,
          offset,
          size: step.size,
          mtime: step.mtime,
          exec: step.exec,
          expect: step.expect,
          backup: step.backup
        },
        data,
        signal
      )
      offset += length
      progress(length)
      if (reply.done) {
        done = true
        if (typeof reply.size !== 'number' || typeof reply.mtime !== 'number')
          throw new Error('对方返回了无效数据。')
        return { size: reply.size, mtime: reply.mtime }
      }
      if (offset >= step.size) throw new Error('对方没有确认文件已写入。')
    }
  } finally {
    await handle.close()
    if (sent && !done) void remote.abort(id)
  }
}

/** Receives one file from the other device into a partial file that replaces the destination at the end. */
async function download(
  remote: RemoteTree,
  local: LocalTree,
  step: CopyStep,
  signal: AbortSignal,
  progress: (bytes: number) => void
): Promise<{ size: number; mtime: number }> {
  const writer = await local.write(step.to, {
    size: step.size,
    mtime: step.mtime,
    exec: step.exec,
    expect: step.expect,
    backup: step.backup
  })
  try {
    for (let offset = 0; offset < step.size;) {
      const end = Math.min(offset + FILE_CHUNK, step.size) - 1
      const response = await remote.read(step.from, offset, end, step, signal)
      await writer.append(response, end - offset + 1, signal, progress)
      offset = end + 1
    }
    return await writer.finish()
  } catch (error) {
    await writer.abort()
    throw error
  }
}

/**
 * Copies between the file browser's panes and folder syncs, two at a time. Progress is kept in
 * memory; sync pairs and their baselines are stored.
 */
export class FileJobs {
  private readonly checking = new Set<string>()
  private jobs: Job[] = []
  private stopping = false
  private timer?: ReturnType<typeof setInterval>
  private samples = new Map<string, { at: number; bytes: number }>()

  constructor(private readonly context: JobsContext) {}

  list(): FileJob[] {
    return this.jobs.map(
      ({ controller: _c, work: _w, promise: _p, confirm: _f, errors, changes: list, ...job }) => ({
        ...job,
        errors: [...errors],
        changes: [...list]
      })
    )
  }

  roots(): LocalRoot[] {
    return [
      { id: 'home', name: '主目录', path: homedir(), fixed: true },
      ...this.saved().map((root) => ({ ...root, name: basename(root.path) || root.path, fixed: false }))
    ]
  }
  private saved(): { id: string; path: string }[] {
    try {
      const list = JSON.parse(this.context.store.setting('files-roots') ?? '[]') as unknown
      return Array.isArray(list)
        ? list.filter(
            (r): r is { id: string; path: string } =>
              typeof r?.id === 'string' && typeof r?.path === 'string' && isAbsolute(r.path)
          )
        : []
    } catch {
      return []
    }
  }
  addRoot(path: string): LocalRoot {
    const saved = this.saved()
    const root = saved.find((r) => r.path === path) ?? { id: randomUUID(), path }
    if (!saved.includes(root)) {
      this.context.store.setSetting('files-roots', JSON.stringify([...saved, root].slice(-24)))
      this.context.changed()
    }
    return { ...root, name: basename(path) || path, fixed: false }
  }
  removeRoot(id: string): void {
    this.context.store.setSetting('files-roots', JSON.stringify(this.saved().filter((r) => r.id !== id)))
    this.context.changed()
  }

  /** The folder of a local location, as a tree of its own. */
  async local(location: { root: string; path: string }): Promise<LocalTree> {
    const root = this.roots().find((r) => r.id === location.root)
    if (!root) throw new FileError('这个本机位置已被移除，请重新选择。', 404)
    return new LocalTree(root.path, this.context.trash).sub(location.path)
  }
  remote(location: Omit<RemoteLocation, 'side'>): RemoteTree {
    return new RemoteTree(this.context.transport, location.peer, location.share, location.path)
  }
  shares(peerId: string) {
    return remoteShares(this.context.transport, peerId)
  }

  async listing(location: FileLocation): Promise<FileEntry[]> {
    return location.side === 'local'
      ? (await this.local(location)).list('')
      : (await this.remote(location).list('')).entries
  }
  async mkdir(location: FileLocation, name: string): Promise<void> {
    const problem = nameProblem(name, location.side === 'local' ? process.platform : 'linux')
    if (problem) throw new FileError(problem)
    if (location.side === 'local') await (await this.local(location)).mkdir(name)
    else await this.remote(location).mkdir(name)
    this.context.changed()
  }
  async rename(location: FileLocation, from: string, to: string): Promise<void> {
    const problem = nameProblem(to, location.side === 'local' ? process.platform : 'linux')
    if (problem) throw new FileError(problem)
    if (location.side === 'local') await (await this.local(location)).rename(from, to)
    else await this.remote(location).rename(from, to)
  }
  /** Moves items to the trash of the device holding them. */
  async remove(location: FileLocation, names: string[]): Promise<void> {
    const tree = location.side === 'local' ? await this.local(location) : this.remote(location)
    for (const name of names) await tree.remove(name)
  }

  /** Copies items from one pane to the other; nothing on the receiving side is deleted. */
  transfer(from: FileLocation, names: string[], to: FileLocation): string {
    if (from.side === to.side) throw new Error('请在本机与其他设备之间传输。')
    if (!names.length) throw new Error('请先选择文件。')
    const remote = (from.side === 'remote' ? from : to) as RemoteLocation
    const pushing = from.side === 'local'
    const label = names.length === 1 ? `「${names[0]}」` : `「${names[0]}」等 ${names.length} 项`
    const peer = this.context.peerName(remote.peer)
    return this.enqueue(
      {
        kind: pushing ? 'upload' : 'download',
        title: pushing ? `上传${label}到 ${peer}` : `从 ${peer} 下载${label}`,
        peerId: remote.peer,
        direction: pushing ? 'push' : 'pull'
      },
      (job) => this.copy(job, from, names, to)
    )
  }

  private async copy(job: Job, from: FileLocation, names: string[], to: FileLocation): Promise<void> {
    const signal = job.controller.signal
    const pushing = from.side === 'local'
    const local = await this.local((pushing ? from : to) as LocalLocation)
    const remote = this.remote((pushing ? to : from) as RemoteLocation)
    const [localList, remoteList] = await Promise.all([local.list(''), remote.list('')])
    const fold = remoteList.caseInsensitive || (await local.caseInsensitive())
    const sourceList = new Map((pushing ? localList : remoteList.entries).map((item) => [item.name, item]))
    // Carry every matching spelling into the planner, even for a single selected file.
    const matches = new Map<string, FileEntry[]>()
    for (const item of pushing ? remoteList.entries : localList) {
      const key = keyOf(item.name, fold)
      const list = matches.get(key)
      if (list) list.push(item)
      else matches.set(key, [item])
    }
    const scan = async (side: 'local' | 'remote', name: string): Promise<TreeEntry[]> =>
      prefix(
        name,
        side === 'local'
          ? await local.scan(name, excluder([]), signal)
          : (await remote.scan(name, [], signal)).entries
      )
    const source: TreeEntry[] = [],
      target: TreeEntry[] = []
    for (const name of names) {
      const item = sourceList.get(name)
      if (!item) throw new FileError(`「${name}」已不存在。`, 404)
      const key = keyOf(name, fold)
      const candidates = matches.get(key) ?? []
      matches.delete(key)
      source.push({ path: item.name, dir: item.dir, size: item.size, mtime: item.mtime })
      for (const existing of candidates)
        target.push({ path: existing.name, dir: existing.dir, size: existing.size, mtime: existing.mtime })
      if (!item.dir || candidates.length > 1) continue
      job.phase = `正在读取「${item.name}」…`
      this.touch()
      for (const child of await scan(pushing ? 'local' : 'remote', item.name)) source.push(child)
      if (candidates[0]?.dir)
        for (const child of await scan(pushing ? 'remote' : 'local', candidates[0].name)) target.push(child)
    }
    const { draft, outcome } = await this.apply(
      job,
      { source, target, from: pushing ? 'local' : 'remote', fold, keep: true },
      local,
      remote,
      false
    )
    const copied = outcome.copied.size
    const verb = pushing ? '上传' : '下载'
    job.summary = !draft.copies.length
      ? draft.skipped.length
        ? '没有可复制的项目。'
        : '目标位置已有相同的文件。'
      : `已${verb} ${plural(copied, '文件')}（${size([...outcome.copied.values()].reduce((n, c) => n + c.step.size, 0))}）`
    this.finish(job, draft, outcome)
  }

  /** Plans, asks for confirmation when something would be lost, and executes. */
  private async apply(
    job: Job,
    input: PlanInput,
    local: LocalTree,
    remote: RemoteTree,
    reviewable: boolean
  ): Promise<{ draft: Plan; outcome: Outcome }> {
    const signal = job.controller.signal
    const pushing = input.from === 'local'
    let draft = plan(input)
    if (draft.check.length) {
      job.phase = `正在核对 ${draft.check.length} 个文件的内容…`
      this.touch()
      draft = plan({
        ...input,
        ...(await this.compare(draft.check, input.from, local, remote, signal))
      })
    }
    for (const skipped of draft.skipped) this.error(job, skipped.path, skipped.reason)
    if (reviewable && needsReview(draft)) {
      signal.throwIfAborted()
      job.state = 'review'
      job.review = review(draft)
      job.phase = '等待确认'
      this.touch()
      await new Promise<void>((resolve, reject) => {
        job.confirm = resolve
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      job.review = undefined
    }
    job.state = 'running'
    job.files = draft.copies.length
    job.bytes = draft.bytes
    job.deletes = draft.deletes.length
    job.phase = draft.deletes.length ? '正在删除多余的项目…' : '正在复制…'
    this.touch()
    const outcome = await execute(
      draft,
      pushing ? remote : local,
      (step, abort, progress) =>
        pushing
          ? upload(local, remote, step, abort, progress)
          : download(remote, local, step, abort, progress),
      {
        progress: (bytes) => {
          job.bytesDone += bytes
          this.touch()
        },
        done: (kind, path, _step, error) => {
          if (kind === 'add' || kind === 'update') {
            job.filesDone++
            job.phase = `正在复制 · ${path}`
          }
          if (error) this.error(job, path, describe(error))
          else if (job.changes.length < MAX_CHANGES) job.changes.push({ path, kind })
          this.touch()
        },
        describe,
        fatal
      },
      signal
    )
    return { draft, outcome }
  }

  /** Equal sizes without a trusted baseline: only two successful reads can establish equality. */
  private async compare(
    check: Plan['check'],
    from: 'local' | 'remote',
    local: LocalTree,
    remote: RemoteTree,
    signal: AbortSignal
  ): Promise<{ identical: Set<string>; unverified: Set<string> }> {
    const localSide = check.map((c) => (from === 'local' ? c.source : c.target))
    const remoteSide = check.map((c) => (from === 'local' ? c.target : c.source))
    const localHashes: (string | null)[] = []
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < localSide.length) {
        const index = next++
        signal.throwIfAborted()
        localHashes[index] = await local.hash(localSide[index].path, localSide[index], signal)
      }
    }
    const [, remoteHashes] = await Promise.all([
      Promise.all(Array.from({ length: 4 }, worker)),
      remote.hash(
        remoteSide.map((e) => ({ path: e.path, size: e.size, mtime: e.mtime })),
        signal
      )
    ])
    const identical = new Set<string>(),
      unverified = new Set<string>()
    for (const [i, item] of check.entries()) {
      if (!localHashes[i] || !remoteHashes[i]) unverified.add(item.key)
      else if (localHashes[i] === remoteHashes[i]) identical.add(item.key)
    }
    return { identical, unverified }
  }

  pairs(): SyncPair[] {
    return this.context.store
      .pairs()
      .map(({ synced: _, verifiedBaseline: _verified, ...pair }) => ({ ...pair, revision: revisionOf(pair) }))
  }

  private currentPair(id: string, revision: string): StoredPair {
    const pair = this.context.store.pair(id)
    if (!pair || revision !== revisionOf(pair)) throw new Error('同步设置已变更，请重新打开后再试。')
    return pair
  }

  private assertIdle(id: string) {
    if (this.stopping) throw new Error('应用正在退出。')
    if (this.jobs.some((j) => j.pairId === id && (active(j) || j.state === 'queued')))
      throw new Error('正在同步，请等待完成或先取消。')
  }

  private async checkAccess(peerId: string, shareId: string, direction: SyncDirection) {
    const { store } = this.context
    if (!store.peer(peerId)?.online) throw new Error('对方设备不在线，请上线后重试。')
    const share = (await this.shares(peerId)).find((item) => item.id === shareId)
    if (this.stopping) throw new Error('应用正在退出。')
    if (!share) throw new Error('对方共享文件夹已不可用。')
    if (direction === 'push' && share.access !== 'write') throw new Error('共享文件夹只读，无法推送。')
  }

  async savePair(input: SyncPairInput): Promise<string> {
    const store = this.context.store
    let existing = input.id ? this.currentPair(input.id, input.revision ?? '') : undefined
    if (!existing && !input.local) throw new Error('请选择本机文件夹。')
    const localPath = input.local ? await (await this.local(input.local)).base() : existing!.localPath
    const remotePath = input.remotePath.replace(/^\/+|\/+$/g, '')
    for (const part of remotePath ? remotePath.split('/') : []) {
      const problem = nameProblem(part, 'linux')
      if (problem) throw new FileError(`对方文件夹路径无效：${problem}`)
    }
    const changedTarget =
      !existing ||
      existing.localPath !== localPath ||
      existing.peerId !== input.peerId ||
      existing.share !== input.share ||
      existing.remotePath !== remotePath
    // Metadata-only edits may keep an offline route. Never persist a new route
    // or direction on the strength of a grant supplied by the renderer.
    if (changedTarget || existing?.direction !== input.direction) {
      await this.checkAccess(input.peerId, input.share, input.direction)
      if (this.stopping) throw new Error('应用正在退出。')
      if (!store.peer(input.peerId)?.online) throw new Error('对方设备不在线，共享文件夹已不可用。')
    }
    if (existing) {
      existing = this.currentPair(existing.id, revisionOf(existing))
      this.assertIdle(existing.id)
    }
    const pair: StoredPair = {
      id: existing?.id ?? randomUUID(),
      name: input.name.trim().slice(0, 80) || basename(localPath) || '同步文件夹',
      localPath,
      peerId: input.peerId,
      share: input.share,
      shareName: input.shareName.slice(0, 80),
      remotePath,
      direction: input.direction,
      excludes: input.excludes
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 300)
        .map((line) => line.slice(0, 300)),
      createdAt: existing?.createdAt ?? Date.now(),
      lastRun: existing?.lastRun,
      synced: existing?.synced,
      verifiedBaseline: existing?.verifiedBaseline
    }
    // Another folder on either side starts over: the old baseline describes other files.
    if (existing && changedTarget) {
      pair.synced = false
      pair.verifiedBaseline = false
      pair.lastRun = undefined
      store.clearBaseline(pair.id)
    }
    store.savePair(pair)
    this.context.changed()
    return pair.id
  }
  removePair(id: string): void {
    this.assertIdle(id)
    this.context.store.deletePair(id)
    this.context.changed()
  }

  async setDirection(id: string, direction: SyncDirection, revision: string): Promise<void> {
    await this.applyDirection(id, direction, false, revision)
  }

  /** Start only after checking the current grant, including same-direction starts. */
  sync(id: string, direction: SyncDirection, revision?: string): Promise<string> {
    return this.applyDirection(id, direction, true, revision)
  }

  private async applyDirection(
    id: string,
    direction: SyncDirection,
    start: boolean,
    revision?: string
  ): Promise<string> {
    const { store } = this.context
    if (this.checking.has(id)) throw new Error('正在核对同步权限，请稍候。')
    this.assertIdle(id)
    const original = store.pair(id)
    if (!original) throw new Error('这个同步设置已被删除。')
    const expected = revisionOf(original)
    if (revision !== undefined && revision !== expected) throw new Error('同步设置已变更，请重试。')
    this.checking.add(id)
    try {
      await this.checkAccess(original.peerId, original.share, direction)
      // Re-read after the last await. Only update direction on the live record.
      this.assertIdle(id)
      const pair = this.currentPair(id, expected)
      if (!store.peer(pair.peerId)?.online) throw new Error('对方设备不在线，请上线后重试。')
      if (pair.direction !== direction) store.savePair({ ...pair, direction })
      if (!start) {
        this.context.changed()
        return id
      }
      const peer = this.context.peerName(pair.peerId)
      return this.enqueue(
        {
          kind: 'sync',
          title: `${pair.name}：${direction === 'push' ? `本机 → ${peer}` : `${peer} → 本机`}`,
          peerId: pair.peerId,
          pairId: id,
          direction
        },
        (job) => this.mirror(job)
      )
    } finally {
      this.checking.delete(id)
    }
  }

  private async mirror(job: Job): Promise<void> {
    const store = this.context.store
    const pair = store.pair(job.pairId!)
    if (!pair) throw new Error('这个同步设置已被删除。')
    const signal = job.controller.signal
    const pushing = job.direction === 'push'
    const local = new LocalTree(pair.localPath, this.context.trash)
    const remote = new RemoteTree(this.context.transport, pair.peerId, pair.share, pair.remotePath)
    job.phase = '正在比较两边的文件…'
    this.touch()
    let draft: Plan, outcome: Outcome
    try {
      const [localEntries, remoteScan] = await Promise.all([
        local.scan('', excluder(pair.excludes), signal),
        remote.scan('', pair.excludes, signal)
      ])
      const fold = remoteScan.caseInsensitive || (await local.caseInsensitive())
      // Earlier releases could record different contents as equal based on mtime.
      // Rebuild such baselines once, treating any target differences as conflicts.
      const baseline = pair.synced
        ? pair.verifiedBaseline
          ? store.baseline(pair.id)
          : new Map<string, Base>()
        : undefined
      const source = pushing ? localEntries : remoteScan.entries
      const target = pushing ? remoteScan.entries : localEntries
      ;({ draft, outcome } = await this.apply(
        job,
        { source, target, baseline, from: pushing ? 'local' : 'remote', fold },
        local,
        remote,
        true
      ))
      // Files present on both sides keep their entry unless this run saw them equal or copied them.
      const next = new Map<string, Base>()
      if (baseline) {
        const files = (list: TreeEntry[]) =>
          new Set(list.filter((e) => !e.dir).map((e) => keyOf(e.path, fold)))
        const sending = files(source),
          receiving = files(target)
        for (const [key, base] of baseline) if (sending.has(key) && receiving.has(key)) next.set(key, base)
      }
      const record = (
        key: string,
        sent: { size: number; mtime: number },
        received: { mtime: number }
      ): void => {
        next.set(
          key,
          pushing
            ? { size: sent.size, local: sent.mtime, remote: received.mtime }
            : { size: sent.size, local: received.mtime, remote: sent.mtime }
        )
      }
      for (const [key, [sent, received]] of draft.same) record(key, sent, received)
      for (const [key, { step, result }] of outcome.copied) record(key, step, result)
      store.saveBaseline(pair.id, next)
    } catch (error) {
      if (!signal.aborted) this.record(pair, job, 'failed', describe(error))
      throw error
    }
    const touched = outcome.copied.size + outcome.deleted.length + outcome.created.length
    const parts = [
      outcome.copied.size && `复制 ${plural(outcome.copied.size, '文件')}`,
      outcome.deleted.length && `删除 ${outcome.deleted.length} 项`,
      outcome.created.length && `新建 ${plural(outcome.created.length, '文件夹')}`
    ].filter(Boolean)
    job.summary =
      !touched && !outcome.failed.length && !draft.skipped.length
        ? '两边已经一致，无需同步。'
        : parts.length
          ? `已同步：${parts.join('，')}`
          : '没有同步任何项目。'
    this.finish(job, draft, outcome)
    this.record(
      { ...pair, synced: true, verifiedBaseline: true },
      job,
      job.state === 'cancelled'
        ? 'cancelled'
        : job.state === 'failed' || job.failed
          ? touched
            ? 'partial'
            : 'failed'
          : 'done',
      job.summary,
      outcome
    )
  }

  private record(
    pair: StoredPair,
    job: Job,
    state: SyncRun['state'],
    message: string,
    outcome?: Outcome
  ): void {
    const run: SyncRun = {
      at: Date.now(),
      direction: job.direction,
      state,
      copied: outcome?.copied.size ?? 0,
      deleted: outcome?.deleted.length ?? 0,
      failed: job.failed,
      message
    }
    const current = this.context.store.pair(pair.id)
    if (current)
      this.context.store.savePair({
        ...current,
        synced: pair.synced || current.synced,
        verifiedBaseline: pair.verifiedBaseline || current.verifiedBaseline,
        lastRun: run
      })
    this.context.changed()
  }

  /** Final state and summary from what a run did. */
  private finish(job: Job, draft: Plan, outcome: Outcome): void {
    const failed = outcome.failed.length + draft.skipped.length
    job.failed = failed
    if (outcome.stopped === '已取消。') job.state = 'cancelled'
    else if (outcome.stopped) {
      job.state = 'failed'
      job.summary = `${job.summary}；${outcome.stopped}`
    } else job.state = 'done'
    if (failed && job.state !== 'cancelled') job.summary += `，${failed} 项失败或跳过`
    if (job.state === 'cancelled') job.summary = `已取消（${job.summary}）`
  }

  private error(job: Job, path: string, message: string): void {
    if (job.errors.length < MAX_ERRORS) job.errors.push({ path, message })
  }

  confirm(id: string): void {
    const job = this.jobs.find((j) => j.id === id)
    if (job?.state === 'review') job.confirm?.()
  }
  cancel(id: string): void {
    const job = this.jobs.find((j) => j.id === id)
    if (!job) return
    if (job.state === 'queued') {
      job.state = 'cancelled'
      job.summary = '已取消'
      job.finishedAt = Date.now()
      this.touch()
    } else if (active(job)) job.controller.abort()
  }
  /** Forgets finished jobs. */
  clear(): void {
    this.jobs = this.jobs.filter((j) => active(j) || j.state === 'queued')
    this.context.changed()
  }

  private enqueue(
    info: Pick<FileJob, 'kind' | 'title' | 'peerId' | 'pairId' | 'direction'>,
    work: (job: Job) => Promise<void>
  ): string {
    if (this.stopping) throw new Error('应用正在退出。')
    const job: Job = {
      id: randomUUID(),
      ...info,
      state: 'queued',
      phase: '排队中',
      files: 0,
      filesDone: 0,
      bytes: 0,
      bytesDone: 0,
      deletes: 0,
      speed: 0,
      failed: 0,
      errors: [],
      changes: [],
      startedAt: Date.now(),
      finishedAt: 0,
      summary: '',
      controller: new AbortController(),
      work
    }
    this.jobs.unshift(job)
    const finished = this.jobs.filter((j) => !active(j) && j.state !== 'queued')
    if (finished.length > KEEP_FINISHED) {
      const drop = new Set(finished.slice(KEEP_FINISHED))
      this.jobs = this.jobs.filter((j) => !drop.has(j))
    }
    this.pump()
    this.context.changed()
    return job.id
  }

  private pump(): void {
    while (!this.stopping && this.jobs.filter(active).length < MAX_RUNNING) {
      // Newest first in the list, so the oldest queued job is the last one.
      const next = [...this.jobs].reverse().find((j) => j.state === 'queued')
      if (!next) break
      next.state = 'scanning'
      next.startedAt = Date.now()
      next.promise = this.start(next)
    }
    if (this.jobs.some(active)) this.sample()
  }

  private async start(job: Job): Promise<void> {
    try {
      await job.work(job)
    } catch (error) {
      if (job.controller.signal.aborted) {
        job.state = 'cancelled'
        job.summary = '已取消'
      } else {
        job.state = 'failed'
        job.summary = describe(error)
      }
    } finally {
      job.confirm = undefined
      job.review = undefined
      job.speed = 0
      job.finishedAt = Date.now()
      this.samples.delete(job.id)
      this.context.changed()
      this.pump()
    }
  }

  /** Copy speeds, sampled once a second while jobs run. */
  private sample(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      const now = Date.now()
      for (const job of this.jobs.filter(active)) {
        const last = this.samples.get(job.id)
        if (last) {
          const speed = ((job.bytesDone - last.bytes) * 1000) / Math.max(1, now - last.at)
          job.speed = job.speed ? job.speed * 0.5 + speed * 0.5 : speed
        }
        this.samples.set(job.id, { at: now, bytes: job.bytesDone })
      }
      this.touch()
      if (!this.jobs.some(active)) {
        clearInterval(this.timer)
        this.timer = undefined
      }
    }, 1000)
    this.timer.unref()
  }

  private dirty = false
  /** Progress changes are reported at most four times a second. */
  private touch(): void {
    if (this.dirty) return
    this.dirty = true
    setTimeout(() => {
      this.dirty = false
      if (!this.stopping) this.context.changed()
    }, 250).unref()
  }

  async stop(): Promise<void> {
    this.stopping = true
    clearInterval(this.timer)
    for (const job of this.jobs) if (active(job)) job.controller.abort()
    await Promise.allSettled(this.jobs.map((j) => j.promise))
  }
}
