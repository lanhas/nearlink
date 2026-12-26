import type { SyncChange, SyncReview } from '../../shared/types'
import type { Base } from './store'
import { directoryDigest, type Expect, type TreeEntry } from './tree'

export interface DeleteStep {
  key: string
  path: string
  dir: boolean
  expect: Expect
  /** Removes something changed on this side since the last sync. */
  conflict: boolean
}
export interface MkdirStep {
  key: string
  path: string
}
export interface CopyStep {
  key: string
  /** Path on the sending side. */
  from: string
  /** Path on the receiving side. */
  to: string
  size: number
  mtime: number
  exec: boolean
  /** The file being replaced, or `null` for a new file. */
  expect: Expect | null
  /** Move the replaced file to the trash first. */
  backup: boolean
  conflict: boolean
}

export interface Plan {
  /** No previous sync to compare against. */
  first: boolean
  deletes: DeleteStep[]
  mkdirs: MkdirStep[]
  copies: CopyStep[]
  bytes: number
  /** Files changed on the receiving side since the last sync that this run would replace or delete. */
  conflicts: number
  /** Files already equal on both sides, as [sending, receiving] entries. */
  same: Map<string, [TreeEntry, TreeEntry]>
  /** Equal sizes without proof of equality from a baseline. */
  check: { key: string; source: TreeEntry; target: TreeEntry }[]
  skipped: { path: string; reason: string }[]
}

export interface PlanInput {
  source: TreeEntry[]
  target: TreeEntry[]
  /** Both sides right after the previous sync; absent before the first one. */
  baseline?: Map<string, Base>
  /** Which side `source` is, to read the matching baseline times. */
  from: 'local' | 'remote'
  /** Match names ignoring letter case, because one of the disks ignores it. */
  fold: boolean
  /** Keys of `check` files whose contents were compared and found identical. */
  identical?: Set<string>
  /** Comparison failed, so the target must be left alone. */
  unverified?: Set<string>
  /** Copy instead of mirror: delete nothing and skip items whose kind differs. */
  keep?: boolean
}

/** Identity of a path on both sides: one Unicode form and, where a disk ignores case, one case. */
export function keyOf(path: string, fold: boolean): string {
  const normal = path.normalize('NFC')
  return fold ? normal.toLowerCase() : normal
}
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const depth = (path: string): number => path.split('/').length

/**
 * What makes the receiving side match the sending side. Items both sides lack in the scans
 * (excluded or links) are never touched, and folders still holding such items are emptied
 * instead of deleted.
 */
export function plan(input: PlanInput): Plan {
  const { baseline, fold, from } = input
  const to = from === 'local' ? 'remote' : 'local'
  const result: Plan = {
    first: !baseline,
    deletes: [],
    mkdirs: [],
    copies: [],
    bytes: 0,
    conflicts: 0,
    same: new Map(),
    check: [],
    skipped: []
  }
  const index = (entries: TreeEntry[]): { map: Map<string, TreeEntry>; clashes: Set<string> } => {
    const map = new Map<string, TreeEntry>()
    const clashes = new Set<string>()
    for (const entry of entries) {
      const key = keyOf(entry.path, fold)
      if (map.has(key)) clashes.add(key)
      else map.set(key, entry)
    }
    return { map, clashes }
  }
  const source = index(input.source),
    target = index(input.target)
  // Names that differ only in case or Unicode form cannot both exist on the other disk.
  const unsafe = new Set([...source.clashes, ...target.clashes])
  for (const key of unsafe)
    result.skipped.push({
      path: (source.map.get(key) ?? target.map.get(key))!.path,
      reason: '有名称仅大小写或编码不同的同名项目，已跳过。'
    })
  /** Keys that cannot be written, with everything below them. */
  const stuck = new Set<string>()
  const blocked = (key: string): boolean => {
    for (let k = key; k; k = parentOf(k)) if (unsafe.has(k) || stuck.has(k)) return true
    return false
  }

  const children = new Map<string, string[]>()
  for (const key of target.map.keys()) {
    const parent = parentOf(key)
    const list = children.get(parent)
    if (list) list.push(key)
    else children.set(parent, [key])
  }
  /** Changed on the receiving side since the last sync, or created there since. */
  const changed = (key: string, entry: TreeEntry): boolean => {
    if (!baseline) return false
    const base = baseline.get(key)
    return !base || base.size !== entry.size || base[to] !== entry.mtime
  }
  const holding = new Map<string, boolean>()
  /** Whole-folder removal must preserve unscanned items and ambiguous names anywhere below. */
  const holds = (key: string): boolean => {
    let value = holding.get(key)
    if (value === undefined) {
      value =
        Boolean(target.map.get(key)?.kept) ||
        (children.get(key) ?? []).some(
          (child) => unsafe.has(child) || (target.map.get(child)!.dir && holds(child))
        )
      holding.set(key, value)
    }
    return value
  }
  const removeFile = (key: string, entry: TreeEntry): void => {
    const conflict = changed(key, entry)
    if (conflict) result.conflicts++
    result.deletes.push({
      key,
      path: entry.path,
      dir: false,
      expect: { dir: false, size: entry.size, mtime: entry.mtime },
      conflict
    })
  }
  /** A protected folder can only be emptied of its unprotected children. */
  const removeDir = (key: string, entry: TreeEntry): void => {
    if (holds(key)) {
      for (const child of children.get(key) ?? []) {
        if (blocked(child)) continue
        const item = target.map.get(child)!
        if (item.dir) removeDir(child, item)
        else removeFile(child, item)
      }
      return
    }
    let conflict = false
    const descendants: TreeEntry[] = []
    const visit = (parent: string): void => {
      for (const child of children.get(parent) ?? []) {
        const item = target.map.get(child)!
        descendants.push(item)
        if (item.dir) visit(child)
        else if (changed(child, item)) {
          conflict = true
          result.conflicts++
        }
      }
    }
    visit(key)
    result.deletes.push({
      key,
      path: entry.path,
      dir: true,
      expect: { dir: true, mtime: entry.mtime, digest: directoryDigest(descendants, entry.path.length + 1) },
      conflict
    })
  }

  for (const [key, entry] of target.map) {
    if (blocked(key)) continue
    const parent = parentOf(key)
    // Handled with a folder above that is deleted, replaced or skipped.
    if (parent && !source.map.get(parent)?.dir) continue
    const match = source.map.get(key)
    if (!match) {
      if (input.keep) continue
      if (entry.dir) removeDir(key, entry)
      else removeFile(key, entry)
      continue
    }
    if (match.dir === entry.dir) continue
    if (input.keep) {
      stuck.add(key)
      result.skipped.push({
        path: match.path,
        reason: entry.dir ? '目标位置已有同名文件夹，已跳过。' : '目标位置已有同名文件，已跳过。'
      })
    } else if (!entry.dir) removeFile(key, entry)
    else if (holds(key)) {
      stuck.add(key)
      result.skipped.push({
        path: match.path,
        reason: '目标位置的同名文件夹里有被排除或名称冲突的内容，无法替换为文件。'
      })
    } else removeDir(key, entry)
  }

  const paths = new Map<string, string>()
  /** Receiving path for a key: an existing item's own spelling, else built from its parent's. */
  const targetPath = (key: string, sourcePath: string): string => {
    const existing = target.map.get(key)
    if (existing) return existing.path
    let path = paths.get(key)
    if (path === undefined) {
      const parent = parentOf(key)
      path = parent ? `${targetPath(parent, parentOf(sourcePath))}/${nameOf(sourcePath)}` : nameOf(sourcePath)
      paths.set(key, path)
    }
    return path
  }

  for (const [key, entry] of source.map) {
    if (blocked(key)) continue
    const existing = target.map.get(key)
    if (entry.dir) {
      if (!existing?.dir) result.mkdirs.push({ key, path: targetPath(key, entry.path) })
      continue
    }
    const copy = { key, from: entry.path, size: entry.size, mtime: entry.mtime, exec: Boolean(entry.exec) }
    if (existing && !existing.dir) {
      const base = baseline?.get(key)
      const sourceKept = base !== undefined && base.size === entry.size && base[from] === entry.mtime
      const targetKept = base !== undefined && base.size === existing.size && base[to] === existing.mtime
      if (input.unverified?.has(key)) {
        result.skipped.push({ path: entry.path, reason: '文件已变化或无法核对内容，已跳过。' })
        continue
      }
      // A matching timestamp alone is not proof, including on disks with coarse time resolution.
      if ((sourceKept && targetKept) || input.identical?.has(key)) {
        result.same.set(key, [entry, existing])
        continue
      }
      // Equal sizes may hide equal contents, unless only the sending side changed since the sync.
      if (entry.size === existing.size && !input.identical && !targetKept) {
        result.check.push({ key, source: entry, target: existing })
        continue
      }
      const conflict = changed(key, existing)
      if (conflict) result.conflicts++
      result.copies.push({
        ...copy,
        to: existing.path,
        expect: { dir: false, size: existing.size, mtime: existing.mtime },
        backup: !baseline || conflict,
        conflict
      })
    } else
      result.copies.push({
        ...copy,
        to: targetPath(key, entry.path),
        expect: null,
        backup: false,
        conflict: false
      })
    result.bytes += entry.size
  }
  result.mkdirs.sort((a, b) => depth(a.key) - depth(b.key))
  return result
}

/** Whether to ask first: something changed on the receiving side would be lost, or this is the first sync. */
export function needsReview(plan: Plan): boolean {
  return (
    plan.conflicts > 0 ||
    (plan.first && (plan.deletes.length > 0 || plan.copies.some((c) => c.expect !== null)))
  )
}

/** The changes of a plan, those losing changes on the receiving side first. */
export function changes(plan: Plan, limit = 500): SyncChange[] {
  const list: SyncChange[] = [
    ...plan.deletes.map((d): SyncChange => ({
      path: d.path,
      kind: 'delete',
      dir: d.dir,
      ...(d.conflict ? { conflict: true } : {})
    })),
    ...plan.copies.map((c): SyncChange => ({
      path: c.to,
      kind: c.expect ? 'update' : 'add',
      size: c.size,
      ...(c.conflict ? { conflict: true } : {})
    })),
    ...plan.mkdirs.map((m): SyncChange => ({ path: m.path, kind: 'mkdir', dir: true }))
  ]
  return list.sort((a, b) => Number(Boolean(b.conflict)) - Number(Boolean(a.conflict))).slice(0, limit)
}

export function review(plan: Plan): SyncReview {
  return {
    first: plan.first,
    copies: plan.copies.length,
    bytes: plan.bytes,
    deletes: plan.deletes.length,
    mkdirs: plan.mkdirs.length,
    conflicts: plan.conflicts,
    changes: changes(plan),
    skipped: plan.skipped.slice(0, 100)
  }
}

/** Deleting and creating on the receiving side; copies are done by the caller. */
export interface TargetSide {
  remove(path: string, expect?: Expect, signal?: AbortSignal): Promise<void>
  mkdir(path: string): Promise<void>
}
export type Copier = (
  step: CopyStep,
  signal: AbortSignal,
  progress: (bytes: number) => void
) => Promise<{ size: number; mtime: number }>

export interface Outcome {
  copied: Map<string, { step: CopyStep; result: { size: number; mtime: number } }>
  deleted: DeleteStep[]
  created: MkdirStep[]
  failed: { path: string; message: string }[]
  /** Why the run ended before every step was tried. */
  stopped?: string
}
export interface ExecuteHooks {
  progress(bytes: number): void
  /** A step finished; `error` is set when it failed. */
  done(kind: SyncChange['kind'], path: string, step: DeleteStep | MkdirStep | CopyStep, error?: unknown): void
  describe(error: unknown): string
  /** A reason to stop the whole run, given the failures in a row so far. */
  fatal(error: unknown, streak: number): string | undefined
}

const COPY_WORKERS = 4

/** Deletes first, then creates folders, then copies files, four at a time. */
export async function execute(
  plan: Plan,
  target: TargetSide,
  copy: Copier,
  hooks: ExecuteHooks,
  signal: AbortSignal
): Promise<Outcome> {
  const outcome: Outcome = { copied: new Map(), deleted: [], created: [], failed: [] }
  let streak = 0
  const attempt = async (
    kind: SyncChange['kind'],
    path: string,
    step: DeleteStep | MkdirStep | CopyStep,
    work: () => Promise<void>
  ): Promise<boolean> => {
    if (outcome.stopped) return false
    try {
      signal.throwIfAborted()
      await work()
      streak = 0
      hooks.done(kind, path, step)
      return true
    } catch (error) {
      if (signal.aborted) {
        outcome.stopped ??= '已取消。'
        return false
      }
      streak++
      const reason = hooks.fatal(error, streak)
      if (reason) outcome.stopped ??= reason
      outcome.failed.push({ path, message: hooks.describe(error) })
      hooks.done(kind, path, step, error)
      return false
    }
  }
  for (const step of plan.deletes)
    if (await attempt('delete', step.path, step, () => target.remove(step.path, step.expect, signal)))
      outcome.deleted.push(step)
  for (const step of plan.mkdirs)
    if (await attempt('mkdir', step.path, step, () => target.mkdir(step.path))) outcome.created.push(step)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < plan.copies.length && !outcome.stopped && !signal.aborted) {
      const step = plan.copies[next++]
      await attempt(step.expect ? 'update' : 'add', step.to, step, async () => {
        const result = await copy(step, signal, hooks.progress)
        outcome.copied.set(step.key, { step, result })
      })
    }
  }
  await Promise.all(Array.from({ length: COPY_WORKERS }, worker))
  if (signal.aborted) outcome.stopped ??= '已取消。'
  return outcome
}
