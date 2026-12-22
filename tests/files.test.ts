import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import https from 'node:https'
import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { LanNode } from '../src/main/core/node'
import { remoteShares } from '../src/main/core/remote'
import { plan, needsReview } from '../src/main/core/sync'
import {
  DEFAULT_EXCLUDES,
  excluder,
  FILE_CHUNK,
  LocalTree,
  nameProblem,
  segments,
  type TreeEntry
} from '../src/main/core/tree'
import type { FileJob, SyncPairInput } from '../src/shared/types'

let directory: string, a: LanNode, b: LanNode
/** Each device's trash, to check what a sync deleted. */
const trashes = new Map<LanNode, string>()

async function create(name: string): Promise<LanNode> {
  const trash = join(directory, `${name}-trash`)
  await mkdir(trash, { recursive: true })
  let count = 0
  const node = await LanNode.create({
    dataDir: join(directory, name),
    name,
    port: 0,
    discovery: false,
    autoImages: false,
    trash: (path) => rename(path, join(trash, `${++count}-${basename(path)}`))
  })
  await node.start()
  trashes.set(node, trash)
  return node
}
async function trashed(node: LanNode): Promise<string[]> {
  return (await readdir(trashes.get(node)!)).map((name) => name.replace(/^\d+-/, '')).sort()
}
async function eventually(check: () => boolean, message: string, timeout = 15_000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out: ${message}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
const job = (node: LanNode, id: string): FileJob => node.jobs.list().find((j) => j.id === id)!
async function settle(node: LanNode, id: string, states: FileJob['state'][] = ['done']): Promise<FileJob> {
  // Right after confirming, a job still shows its review for a moment.
  const stops = ['done', 'failed', 'cancelled', ...(states.includes('review') ? ['review'] : [])]
  await eventually(
    () => stops.includes(job(node, id)?.state),
    `job ${id} to settle (${job(node, id)?.state}: ${job(node, id)?.phase})`
  )
  const result = job(node, id)
  assert.ok(
    states.includes(result.state),
    `${result.state}: ${result.summary} ${JSON.stringify(result.errors)}`
  )
  return result
}
/** Every file and folder below `root` with a digest of each file, minus `skip` names. */
async function tree(root: string, skip: string[] = []): Promise<string[]> {
  const result: string[] = []
  const walk = async (folder: string): Promise<void> => {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (skip.includes(item.name)) continue
      const full = join(folder, item.name)
      const path = relative(root, full).split('\\').join('/')
      if (item.isDirectory()) {
        result.push(`${path}/`)
        await walk(full)
      } else
        result.push(
          `${path} ${createHash('sha256')
            .update(await readFile(full))
            .digest('hex')
            .slice(0, 12)}`
        )
    }
  }
  await walk(root)
  return result.sort()
}
async function files(root: string, entries: Record<string, string | Buffer | null>): Promise<void> {
  for (const [path, content] of Object.entries(entries)) {
    const full = join(root, ...path.split('/'))
    if (content === null) await mkdir(full, { recursive: true })
    else {
      await mkdir(join(full, '..'), { recursive: true })
      await writeFile(full, content)
    }
  }
}
/** A request with a device's certificate, for what the interface never sends. */
function raw(
  source: LanNode,
  target: LanNode,
  route: string,
  body: unknown
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const request = https.request(
      {
        host: '127.0.0.1',
        port: target.port,
        path: `/v1/shares/${route}`,
        method: 'POST',
        cert: source.identity.cert,
        key: source.identity.key,
        rejectUnauthorized: false,
        agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) }
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        response.on('end', () =>
          resolve({ status: response.statusCode!, body: Buffer.concat(chunks).toString() })
        )
      }
    )
    request.on('error', reject)
    request.end(data)
  })
}

let shared: string, local: string, shareId: string
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'nearlink-files-'))
  ;[a, b] = await Promise.all(['Alice', 'Bob'].map(create))
  await a.connect(`127.0.0.1:${b.port}`)
  shared = join(directory, 'bob-code')
  local = join(directory, 'alice-code')
  await mkdir(shared)
  await mkdir(local)
  shareId = b.shares.add(shared).id
})
after(async () => {
  await Promise.allSettled([a, b].map((n) => n?.stop()))
  if (directory) await rm(directory, { recursive: true, force: true })
})

test('paths never leave the folder and names valid on Windows are enforced there', () => {
  for (const bad of ['..', '.', 'a//b', 'a/../b', '/etc', 'a/', 'x\0y'])
    assert.throws(() => segments(bad), `${bad} should be refused`)
  assert.deepEqual(segments(''), [])
  assert.deepEqual(segments('src/中文 名.ts'), ['src', '中文 名.ts'])
  for (const bad of ['a:b', 'con', 'AUX.txt', 'name.', 'name ', 'a\\b', 'x?'])
    assert.ok(nameProblem(bad, 'win32'), `${bad} should be refused on Windows`)
  assert.equal(nameProblem('a:b', 'linux'), '')
  assert.ok(nameProblem('x'.repeat(256), 'linux'))
})

test('exclusion rules match names anywhere, anchored paths, wildcards and folders only', () => {
  const skip = excluder(['node_modules', '*.log', 'build/', '/dist', 'docs/**/tmp', '# comment', ''])
  assert.ok(skip('node_modules', 'node_modules', true))
  assert.ok(skip('a/b/node_modules', 'node_modules', true))
  assert.ok(skip('x/debug.LOG', 'debug.LOG', false))
  assert.ok(skip('build', 'build', true))
  assert.ok(!skip('build', 'build', false))
  assert.ok(skip('dist', 'dist', true))
  assert.ok(!skip('src/dist', 'dist', true))
  assert.ok(skip('docs/tmp', 'tmp', true))
  assert.ok(skip('docs/a/b/tmp', 'tmp', true))
  assert.ok(!skip('src/main.ts', 'main.ts', false))
  const defaults = excluder(DEFAULT_EXCLUDES)
  assert.ok(defaults('a/.DS_Store', '.DS_Store', false))
  assert.ok(defaults('._photo.jpg', '._photo.jpg', false))
  assert.ok(!defaults('.gitignore', '.gitignore', false))
})

test(
  'links are neither listed, followed nor written through',
  { skip: process.platform === 'win32' },
  async () => {
    const root = join(directory, 'links'),
      outside = join(directory, 'outside')
    await files(root, { 'inside.txt': 'in', 'sub/kept.txt': 'k' })
    await files(outside, { 'secret.txt': 'secret' })
    await symlink(outside, join(root, 'escape'))
    await symlink(join(outside, 'secret.txt'), join(root, 'sub', 'secret-link'))
    const local = new LocalTree(root, (path) => rm(path, { recursive: true }))
    assert.deepEqual((await local.list('')).map((e) => e.name).sort(), ['inside.txt', 'sub'])
    await assert.rejects(local.list('escape'), /链接/)
    await assert.rejects(local.read('escape/secret.txt', 0, 1, { size: 6, mtime: 0 }), /链接/)
    await assert.rejects(local.write('escape/new.txt', { size: 1, mtime: Date.now() }), /链接/)
    await assert.rejects(local.remove('escape/secret.txt'), /链接/)
    await assert.rejects(local.mkdir('escape/x'), /链接/)
    const entries = await local.scan('', excluder([]))
    assert.deepEqual(entries.map((e) => e.path).sort(), ['inside.txt', 'sub', 'sub/kept.txt'])
    assert.equal(entries.find((e) => e.path === 'sub')?.kept, true)
    assert.equal(await readFile(join(outside, 'secret.txt'), 'utf8'), 'secret')
  }
)

const entry = (path: string, size = 1, mtime = 1000, extra: Partial<TreeEntry> = {}): TreeEntry => ({
  path,
  dir: false,
  size,
  mtime,
  ...extra
})
const folder = (path: string, extra: Partial<TreeEntry> = {}): TreeEntry => ({
  path,
  dir: true,
  size: 0,
  mtime: 0,
  ...extra
})

test('the plan mirrors files, keeps excluded content and asks before losing changes', () => {
  const source = [
    entry('same.txt'),
    entry('changed.txt', 2, 5000),
    folder('new'),
    entry('new/a.txt'),
    entry('kind')
  ]
  const target = [
    entry('same.txt', 1, 2500),
    entry('changed.txt', 1, 1000),
    entry('gone.txt'),
    folder('old'),
    entry('old/x.txt'),
    folder('mixed', { kept: true }),
    entry('mixed/y.txt'),
    folder('kind'),
    entry('kind/z.txt')
  ]
  const first = plan({ source, target, from: 'local', fold: false })
  assert.equal(first.first, true)
  assert.deepEqual([...first.same.keys()], ['same.txt'])
  assert.deepEqual(first.deletes.map((d) => d.path).sort(), ['gone.txt', 'kind', 'mixed/y.txt', 'old'])
  assert.deepEqual(
    first.mkdirs.map((m) => m.path),
    ['new']
  )
  assert.deepEqual(first.copies.map((c) => c.to).sort(), ['changed.txt', 'kind', 'new/a.txt'])
  assert.equal(first.copies.find((c) => c.to === 'changed.txt')?.backup, true)
  assert.ok(needsReview(first), 'a first sync that deletes is confirmed')

  // After a sync, only what changed on the receiving side since then is a conflict.
  const baseline = new Map([
    ['same.txt', { size: 1, local: 1000, remote: 2500 }],
    ['changed.txt', { size: 1, local: 1000, remote: 1000 }],
    ['old/x.txt', { size: 1, local: 1000, remote: 1000 }]
  ])
  const later = plan({ source, target, baseline, from: 'local', fold: false })
  assert.equal(later.first, false)
  assert.equal(later.copies.find((c) => c.to === 'changed.txt')?.conflict, false)
  assert.equal(later.copies.find((c) => c.to === 'changed.txt')?.backup, false)
  assert.equal(later.deletes.find((d) => d.path === 'old')?.conflict, false)
  assert.equal(later.deletes.find((d) => d.path === 'gone.txt')?.conflict, true, 'created there since')
  assert.ok(needsReview(later))

  // Same size, different times: contents decide.
  const check = plan({
    source: [entry('a', 5, 9000)],
    target: [entry('a', 5, 1000)],
    from: 'local',
    fold: false
  })
  assert.equal(check.check.length, 1)
  assert.equal(check.copies.length, 0)
  const identical = plan({
    source: [entry('a', 5, 9000)],
    target: [entry('a', 5, 1000)],
    from: 'local',
    fold: false,
    identical: new Set(['a'])
  })
  assert.equal(identical.same.size, 1)
  // A same-size edit right after a sync is still an edit.
  const quick = plan({
    source: [entry('a', 5, 1500)],
    target: [entry('a', 5, 1000)],
    baseline: new Map([['a', { size: 5, local: 1000, remote: 1000 }]]),
    from: 'local',
    fold: false
  })
  assert.equal(quick.copies.length, 1)
})

test('names differing only in case are matched on case-insensitive disks and never clobbered', () => {
  const folded = plan({
    source: [folder('Docs'), entry('Docs/Read.md', 3, 5000)],
    target: [folder('docs'), entry('docs/read.md', 1)],
    from: 'remote',
    fold: true
  })
  assert.equal(folded.deletes.length, 0)
  assert.equal(folded.mkdirs.length, 0)
  assert.deepEqual(
    folded.copies.map((c) => [c.from, c.to]),
    [['Docs/Read.md', 'docs/read.md']]
  )
  const clash = plan({
    source: [entry('A.txt'), entry('a.txt'), entry('b.txt')],
    target: [],
    from: 'local',
    fold: true
  })
  assert.deepEqual(
    clash.copies.map((c) => c.to),
    ['b.txt']
  )
  assert.equal(clash.skipped.length, 1)
  // Unicode forms of one name are one file.
  const nfd = plan({
    source: [entry('cafe\u0301.txt')],
    target: [entry('caf\u00e9.txt')],
    from: 'local',
    fold: false
  })
  assert.equal(nfd.same.size, 1)
})

test('shared folders are private to the devices granted them', async () => {
  assert.deepEqual(await a.jobs.shares(b.profile.id), [])
  const location = { side: 'remote' as const, peer: b.profile.id, share: shareId, path: '' }
  await assert.rejects(a.jobs.listing(location), /没有访问/)
  b.shares.update(shareId, { grants: { [a.profile.id]: 'read' } })
  assert.deepEqual(await a.jobs.shares(b.profile.id), [{ id: shareId, name: 'bob-code', access: 'read' }])
  assert.deepEqual(await a.jobs.listing(location), [])
  await assert.rejects(a.jobs.mkdir(location, 'x'), /只读/)
  b.shares.update(shareId, { grants: { [a.profile.id]: 'write' } })
  await a.jobs.mkdir(location, 'made')
  assert.ok((await stat(join(shared, 'made'))).isDirectory())
  // Crafted paths are refused by the sharing device itself.
  for (const path of ['../', 'made/../../x', '/etc'])
    assert.equal((await raw(a, b, 'list', { share: shareId, path })).status, 400, path)
  assert.equal((await raw(a, b, 'mkdir', { share: shareId, path: '../escaped' })).status, 400)
  await assert.rejects(stat(join(directory, 'escaped')))
  await rm(join(shared, 'made'), { recursive: true })
})

/** Lets Alice write to Bob's shared folder. */
const grant = (): void => b.shares.update(shareId, { grants: { [a.profile.id]: 'write' } })
async function pair(direction: 'push' | 'pull' = 'push', excludes = DEFAULT_EXCLUDES): Promise<string> {
  grant()
  const root = a.jobs.addRoot(local)
  const input: SyncPairInput = {
    name: 'code',
    local: { root: root.id, path: '' },
    peerId: b.profile.id,
    share: shareId,
    shareName: 'bob-code',
    remotePath: '',
    direction,
    excludes
  }
  return a.jobs.savePair(input)
}

test('one click mirrors changes, deletions and big files both ways', async () => {
  const big = randomBytes(FILE_CHUNK * 2 + 12_345)
  await files(local, {
    'README.md': '# code\n',
    'src/main.ts': 'console.log(1)\n',
    'src/lib/util.ts': 'export const x = 1\n',
    'src/空 文件夹': null,
    'assets/big.bin': big,
    'empty.txt': '',
    'run.sh': '#!/bin/sh\necho hi\n',
    'node_modules/dep/index.js': 'local only'
  })
  if (process.platform !== 'win32') await chmod(join(local, 'run.sh'), 0o755)
  // Bob's copy differs, has an extra file and its own dependencies.
  await files(shared, {
    'README.md': 'old readme that is longer\n',
    'extra.txt': 'only on bob',
    'stale/old.txt': 'remove me',
    'node_modules/bob-dep/index.js': 'bob only'
  })
  const id = await pair()

  // First sync: deletions and overwrites are confirmed first.
  let run = await settle(a, await a.jobs.sync(id, 'push'), ['review'])
  assert.equal(run.review?.first, true)
  assert.equal(run.review?.deletes, 2)
  a.jobs.confirm(run.id)
  run = await settle(a, run.id)
  const skip = ['node_modules']
  assert.deepEqual(await tree(shared, skip), await tree(local, skip))
  assert.equal(await readFile(join(shared, 'node_modules/bob-dep/index.js'), 'utf8'), 'bob only')
  await assert.rejects(stat(join(shared, 'node_modules/dep')))
  assert.deepEqual(await trashed(b), ['README.md', 'extra.txt', 'stale'])
  if (process.platform !== 'win32') assert.ok((await stat(join(shared, 'run.sh'))).mode & 0o100)
  const times = await Promise.all(
    [shared, local].map(async (root) => (await stat(join(root, 'src/main.ts'))).mtimeMs)
  )
  assert.ok(Math.abs(times[0] - times[1]) < 1, 'modification times are kept')

  // Edit, add and delete on Alice: one click, no questions.
  await writeFile(join(local, 'src/main.ts'), 'console.log(2)\n')
  await files(local, { 'src/new.ts': 'new' })
  await rm(join(local, 'src/lib'), { recursive: true })
  run = await settle(a, await a.jobs.sync(id, 'push'))
  assert.match(run.summary, /已同步/)
  assert.deepEqual(await tree(shared, skip), await tree(local, skip))
  assert.ok((await trashed(b)).includes('lib'))

  // Nothing changed: nothing to do.
  run = await settle(a, await a.jobs.sync(id, 'push'))
  assert.equal(run.summary, '两边已经一致，无需同步。')

  // Bob edits; pulling brings Alice in line, deletions included.
  await writeFile(join(shared, 'README.md'), '# code from bob\n')
  await rm(join(shared, 'empty.txt'))
  await files(shared, { 'docs/guide.md': 'guide' })
  run = await settle(a, await a.jobs.sync(id, 'pull'))
  assert.deepEqual(await tree(local, skip), await tree(shared, skip))
  assert.ok((await trashed(a)).includes('empty.txt'))
  assert.equal(a.jobs.pairs()[0].direction, 'pull')
  assert.equal(a.jobs.pairs()[0].lastRun?.state, 'done')

  // Both sides changed the same file: pushing asks, then keeps Bob's version in his trash.
  await writeFile(join(shared, 'docs/guide.md'), 'bob edit, longer')
  await writeFile(join(local, 'docs/guide.md'), 'alice edit')
  run = await settle(a, await a.jobs.sync(id, 'push'), ['review'])
  assert.equal(run.review?.conflicts, 1)
  assert.deepEqual(
    run.review?.changes.map((c) => [c.path, c.kind, c.conflict]),
    [['docs/guide.md', 'update', true]]
  )
  a.jobs.confirm(run.id)
  await settle(a, run.id)
  assert.equal(await readFile(join(shared, 'docs/guide.md'), 'utf8'), 'alice edit')
  assert.ok((await trashed(b)).includes('guide.md'))

  // Only the sending side changed: copied without comparing contents or asking.
  const later = new Date(Date.now() + 60_000)
  await utimes(join(local, 'README.md'), later, later)
  run = await settle(a, await a.jobs.sync(id, 'push'))
  assert.deepEqual(run.changes, [{ path: 'README.md', kind: 'update' }])
  // A file touched on the receiving side with the same contents is no conflict.
  await utimes(join(shared, 'src/new.ts'), later, later)
  run = await settle(a, await a.jobs.sync(id, 'push'))
  assert.deepEqual(run.changes, [])
  for (const root of [local, shared])
    assert.deepEqual(
      (await readdir(root, { recursive: true })).filter((name) => name.includes('.nearlink-')),
      []
    )
  a.jobs.removePair(id)
})

test('a first sync of identical copies with different times transfers nothing', async () => {
  const left = join(directory, 'left'),
    right = join(shared, 'right')
  const content: Record<string, string> = {}
  grant()
  for (let index = 0; index < 120; index++) content[`f${index}.txt`] = `file ${index}`
  await files(left, content)
  await files(right, content)
  const old = new Date(Date.now() - 3600_000)
  for (const name of Object.keys(content)) await utimes(join(right, name), old, old)
  const root = a.jobs.addRoot(left)
  const id = await a.jobs.savePair({
    name: 'same',
    local: { root: root.id, path: '' },
    peerId: b.profile.id,
    share: shareId,
    shareName: 'bob-code',
    remotePath: 'right',
    direction: 'push',
    excludes: []
  })
  const run = await settle(a, await a.jobs.sync(id, 'push'))
  assert.equal(run.summary, '两边已经一致，无需同步。')
  // The baseline now knows both sides; edits are copied without asking.
  await writeFile(join(left, 'f1.txt'), 'changed')
  const next = await settle(a, await a.jobs.sync(id, 'push'))
  assert.deepEqual(next.changes, [{ path: 'f1.txt', kind: 'update' }])
  assert.equal(await readFile(join(right, 'f1.txt'), 'utf8'), 'changed')
  a.jobs.removePair(id)
})

test('copying between panes uploads and downloads folders without deleting anything', async () => {
  grant()
  const outbox = join(directory, 'outbox')
  await files(outbox, {
    'photos/1.jpg': randomBytes(1000),
    'photos/2.jpg': randomBytes(2000),
    'notes.txt': 'n'
  })
  const root = a.jobs.addRoot(outbox)
  const here = { side: 'local' as const, root: root.id, path: '' }
  const there = { side: 'remote' as const, peer: b.profile.id, share: shareId, path: '' }
  await files(shared, { 'photos/keep.jpg': 'bob photo' })
  let run = await settle(a, a.jobs.transfer(here, ['photos', 'notes.txt'], there))
  assert.match(run.summary, /已上传 3 个文件/)
  assert.equal(await readFile(join(shared, 'photos/keep.jpg'), 'utf8'), 'bob photo')
  assert.deepEqual(await tree(join(shared, 'photos'), ['keep.jpg']), await tree(join(outbox, 'photos')))

  // The same again: nothing to copy. A changed file replaces the old one, which goes to the trash.
  run = await settle(a, a.jobs.transfer(here, ['photos'], there))
  assert.equal(run.summary, '目标位置已有相同的文件。')
  await writeFile(join(shared, 'notes.txt'), 'bob changed the notes')
  run = await settle(a, a.jobs.transfer(there, ['notes.txt'], here))
  assert.match(run.summary, /已下载 1 个文件/)
  assert.equal(await readFile(join(outbox, 'notes.txt'), 'utf8'), 'bob changed the notes')
  assert.ok((await trashed(a)).includes('notes.txt'))

  // Renaming and deleting in the remote pane act on Bob's disk; deletions go to his trash.
  await a.jobs.rename(there, 'notes.txt', 'notes-renamed.txt')
  await a.jobs.remove(there, ['notes-renamed.txt'])
  await assert.rejects(stat(join(shared, 'notes-renamed.txt')))
  assert.ok((await trashed(b)).includes('notes-renamed.txt'))
})

test('a sync can be cancelled while copying and leaves no partial files', async () => {
  grant()
  const source = join(directory, 'cancel')
  await files(source, { 'huge.bin': randomBytes(FILE_CHUNK * 6) })
  const root = a.jobs.addRoot(source)
  const id = await a.jobs.savePair({
    name: 'cancel',
    local: { root: root.id, path: '' },
    peerId: b.profile.id,
    share: shareId,
    shareName: 'bob-code',
    remotePath: 'cancel-target',
    direction: 'push',
    excludes: []
  })
  await a.jobs.mkdir({ side: 'remote', peer: b.profile.id, share: shareId, path: '' }, 'cancel-target')
  const started = await a.jobs.sync(id, 'push')
  await eventually(() => job(a, started).bytesDone > 0, 'copying to start')
  a.jobs.cancel(started)
  const run = await settle(a, started, ['cancelled'])
  assert.match(run.summary, /已取消/)
  await eventually(() => true, 'noop')
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(await readdir(join(shared, 'cancel-target')), [])
  a.jobs.removePair(id)
})

test('a device that loses access is refused at once', async () => {
  b.shares.update(shareId, { grants: {} })
  const there = { side: 'remote' as const, peer: b.profile.id, share: shareId, path: '' }
  await assert.rejects(a.jobs.listing(there), /没有访问/)
  b.shares.remove(shareId)
  assert.deepEqual(await a.jobs.shares(b.profile.id), [])
})

test('a device whose version predates file sharing is reported as such', async () => {
  // Nearlink 0.2 answers routes it does not know with 404 and this body.
  const response = Object.assign(Readable.from([JSON.stringify({ error: '未知请求。' })]), {
    statusCode: 404
  }) as unknown as IncomingMessage
  await assert.rejects(remoteShares({ shareRequest: async () => response }, 'a'.repeat(64)), /版本较旧/)
})
