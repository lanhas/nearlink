import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { FileJobs } from '../src/main/core/jobs'
import { Store, type StoredPair } from '../src/main/core/store'
import { loadIPC } from './helpers/ipc'
import type { IpcContext } from '../src/main/ipc'
import type { Profile, RemoteShare, SyncDirection, SyncPairInput } from '../src/shared/types'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-grants-'))
  const me: Profile = {
    id: 'a'.repeat(64),
    name: '甲',
    deviceName: 'A',
    color: '#123456',
    avatar: '',
    status: '',
    platform: 'linux'
  }
  const store = new Store(dir, me)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const peerId = 'b'.repeat(64)
  const online = () => store.upsertPeer({ ...me, id: peerId }, '192.0.2.2', 45876)
  const pair: StoredPair = {
    id: randomUUID(),
    name: '资料',
    peerId,
    share: randomUUID(),
    shareName: '共享',
    localPath: dir,
    remotePath: 'child',
    direction: 'pull',
    excludes: [],
    createdAt: 1,
    synced: true
  }
  store.savePair(pair)
  store.saveBaseline(pair.id, new Map([['a', { size: 1, local: 2, remote: 3 }]]))
  const jobs = new FileJobs({
    store,
    transport: { shareRequest: async () => assert.fail('unexpected remote request') },
    trash: async () => assert.fail('unexpected file change'),
    changed: () => {},
    peerName: () => 'B'
  })
  const writable: RemoteShare = { id: pair.share, name: '共享', access: 'write' }
  const save = (input: SyncPairInput) => jobs.savePair({ ...input, revision: jobs.pairs()[0].revision })
  return { store, pair, jobs, online, writable, save }
}

test('saving a changed sync route requires a live matching grant, offline name edits keep the baseline', async (t) => {
  const { store, pair, jobs, online, writable, save } = await fixture(t)
  const push = { ...pair, direction: 'push' as const }
  await save({ ...pair, name: '重命名' })
  await assert.rejects(save(push), /不在线/)
  await assert.rejects(save({ ...pair, remotePath: 'elsewhere' }), /不在线/)
  online()
  const grants = t.mock.method(jobs, 'shares', async () => [{ ...writable, id: 'w' }])
  await assert.rejects(save(push), /不可用/)
  grants.mock.mockImplementation(async () => {
    throw new Error('模拟异常')
  })
  await assert.rejects(save(push), /模拟异常/)
  grants.mock.mockImplementation(async () => [{ ...writable, access: 'read' as const }])
  await assert.rejects(save(push), /只读/)
  assert.equal(store.pair(pair.id)?.direction, 'pull')
  assert.equal(store.pair(pair.id)?.name, '重命名')
  assert.equal(store.baseline(pair.id).size, 1)
  grants.mock.mockImplementation(async () => [writable])
  await save(push)
  assert.equal(store.pair(pair.id)?.direction, 'push')
  grants.mock.mockImplementation(async () => [{ ...writable, access: 'read' as const }])
  await save(pair)
  assert.equal(store.pair(pair.id)?.direction, 'pull')
  assert.equal(store.baseline(pair.id).size, 1)
})

test('a delayed grant cannot save after disconnect or overwrite a newer configuration', async (t) => {
  const { store, pair, jobs, online, writable, save } = await fixture(t)
  online()
  const push = { ...pair, direction: 'push' as const }
  const grants = t.mock.method(jobs, 'shares', async () => {
    store.offline(pair.peerId)
    return [writable]
  })
  await assert.rejects(save(push), /不可用/)
  online()
  grants.mock.mockImplementation(async () => {
    store.savePair({ ...pair, share: 'other' })
    return [writable]
  })
  await assert.rejects(save(push), /已变更/)
  assert.equal(store.pair(pair.id)?.share, 'other')
  grants.mock.mockImplementation(async () => {
    store.deletePair(pair.id)
    return [writable]
  })
  await assert.rejects(save(push), /已变更/)
  assert.equal(store.pair(pair.id), undefined)
})

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const handlers = new Map<string, Handler>()
const { wireIPC } = await loadIPC({
  ipcMain: { handle: (key: string, handler: Handler) => handlers.set(key, handler) }
})

async function registered(t: TestContext) {
  const data = await fixture(t)
  const { jobs, store, pair } = data
  const queued: SyncDirection[] = []
  // Only capture enqueue arguments. No mirror, socket or real task is started.
  const target = jobs as unknown as {
    enqueue(info: { pairId: string; direction: SyncDirection }): string
    mirror(): void
  }
  t.mock.method(target, 'enqueue', (info: { pairId: string; direction: SyncDirection }) => {
    assert.equal(info.pairId, pair.id)
    queued.push(info.direction)
    return 'mock-job'
  })
  t.mock.method(target, 'mirror', () => assert.fail('must never start a real sync'))
  const webContents = { mainFrame: { url: 'nearlink://app/index.html' } }
  wireIPC({ window: () => ({ webContents }), node: () => ({ store, jobs }) } as unknown as IpcContext)
  const run = (op: string, ...args: unknown[]) =>
    handlers.get('nearlink:files-' + op)!(
      { sender: webContents, senderFrame: webContents.mainFrame },
      ...args
    )
  const baseline = store.baseline(pair.id)
  const unchanged = (expected: StoredPair | undefined = pair) => {
    assert.deepEqual(store.pair(pair.id), expected)
    assert.deepEqual(store.baseline(pair.id), baseline)
    assert.deepEqual(queued, [])
    assert.deepEqual(jobs.list(), [])
  }
  return { ...data, run, queued, unchanged }
}

for (const reason of ['offline', 'read', 'missing', 'error', 'already-push']) {
  test('registered files-sync refuses ' + reason + ' before changing settings or enqueuing', async (t) => {
    const { store, pair, jobs, writable, online, run, unchanged } = await registered(t)
    if (reason !== 'offline') online()
    const current = reason === 'already-push' ? { ...pair, direction: 'push' as const } : pair
    store.savePair(current)
    const grants = t.mock.method(jobs, 'shares', async (peerId: string) => {
      assert.equal(peerId, pair.peerId)
      if (reason === 'error') throw Error('mock grant error')
      return reason === 'missing' ? [] : [{ ...writable, access: 'read' as const }]
    })
    await assert.rejects(
      run('sync', pair.id, 'push'),
      reason === 'offline'
        ? /不在线/
        : reason === 'missing'
          ? /不可用/
          : reason === 'error'
            ? /mock grant error/
            : /只读/
    )
    assert.equal(grants.mock.callCount(), reason === 'offline' ? 0 : 1)
    unchanged(current)
  })
}

test('registered files-sync accepts a writable push and an explicit read-only pull', async (t) => {
  const { store, pair, jobs, writable, online, run, queued } = await registered(t)
  online()
  const grants = t.mock.method(jobs, 'shares', async () => [writable])
  const baseline = store.baseline(pair.id)
  for (const direction of ['push', 'pull']) {
    if (direction === 'pull')
      grants.mock.mockImplementation(async () => [{ ...writable, access: 'read' as const }])
    const version = jobs.pairs()[0].revision
    assert.equal(await run('sync', pair.id, direction, version), 'mock-job')
    assert.deepEqual(store.pair(pair.id), { ...pair, direction })
    assert.deepEqual(store.baseline(pair.id), baseline)
  }
  assert.equal(grants.mock.callCount(), 2)
  assert.deepEqual(queued, ['push', 'pull'])
})

test('a pending start rejects duplicate requests, late disconnects and concurrent jobs', async (t) => {
  const { store, pair, jobs, writable, online, run, queued, unchanged } = await registered(t)
  online()
  let release!: () => void
  const grants = t.mock.method(jobs, 'shares', async () => {
    await new Promise<void>((r) => {
      release = r
    })
    return [writable]
  })
  const first = run('sync', pair.id, 'push')
  await assert.rejects(run('sync', pair.id, 'push'), /正在核对/)
  assert.equal(grants.mock.callCount(), 1)
  store.offline(pair.peerId)
  release()
  await assert.rejects(first, /不可用|不在线/)
  unchanged()
  online()
  const pending = run('sync', pair.id, 'push')
  const other = { state: 'queued', pairId: pair.id }
  // Represent a job appearing during the check without executing it.
  const list = jobs['jobs'] as unknown[]
  list.push(other)
  release()
  await assert.rejects(pending, /正在同步/)
  assert.deepEqual(list, [other])
  list.pop()
  unchanged()
  grants.mock.mockImplementation(async () => [writable])
  await run('sync', pair.id, 'push')
  assert.deepEqual(queued, ['push'])
})

for (const field of [
  'name',
  'excludes',
  'localPath',
  'remotePath',
  'peerId',
  'share',
  'direction',
  'deleted'
] as const) {
  test('stale sync settings never overwrite ' + field + ' before or during IPC', async (t) => {
    const { store, pair, jobs, writable, online, run, unchanged, queued } = await registered(t)
    online()
    const previous = jobs.pairs()[0]
    const updated = {
      ...pair,
      [field]: field === 'direction' ? 'push' : field === 'excludes' ? ['new rule'] : 'new value'
    }
    const baseline = store.baseline(pair.id)
    const change = () => (field === 'deleted' ? store.deletePair(pair.id) : store.savePair(updated))
    const grants = t.mock.method(jobs, 'shares', async () => {
      change()
      return [writable]
    })
    for (const op of ['sync', 'set-direction', 'save-pair']) {
      store.savePair(pair)
      store.saveBaseline(pair.id, baseline)
      const attempt = () =>
        op === 'save-pair'
          ? run(op, { ...previous, direction: 'push' })
          : run(op, pair.id, 'push', previous.revision)
      const n = grants.mock.callCount()
      await assert.rejects(attempt(), /已变更/)
      assert.equal(grants.mock.callCount(), n + 1)
      await assert.rejects(attempt(), /已变更|已被删除/)
      assert.equal(grants.mock.callCount(), n + 1)
      if (field === 'deleted') {
        assert.equal(store.pair(pair.id), undefined)
        assert.equal(store.baseline(pair.id).size, 0)
        assert.deepEqual(queued, [])
        assert.deepEqual(jobs.list(), [])
      } else unchanged(updated)
    }
  })
}

test('direction-only update preserves fresh fields, baseline and run statistics', async (t) => {
  const { store, pair, jobs, writable, online, run, queued } = await registered(t)
  online()
  const current = { ...pair, name: 'new name', excludes: ['new rule'] }
  const old = jobs.pairs()[0]
  store.savePair(current)
  const grants = t.mock.method(jobs, 'shares', async () => [writable])
  await assert.rejects(run('save-pair', { ...pair, direction: 'push' }), /已变更/)
  await assert.rejects(run('save-pair', { ...old, direction: 'push' }), /已变更/)
  assert.equal(grants.mock.callCount(), 0)
  assert.deepEqual(store.pair(pair.id), current)
  const before = jobs.pairs()[0].revision
  const lastRun = {
    at: 10,
    direction: 'pull' as const,
    state: 'done' as const,
    copied: 0,
    deleted: 0,
    failed: 0,
    message: ''
  }
  grants.mock.mockImplementation(async () => {
    store.savePair({ ...current, lastRun })
    return [writable]
  })
  await run('set-direction', pair.id, 'push', before)
  assert.equal(grants.mock.callCount(), 1)
  assert.deepEqual(store.pair(pair.id), { ...current, lastRun, direction: 'push' })
  assert.equal(store.baseline(pair.id).size, 1)
  assert.deepEqual(queued, [])
  assert.notEqual(jobs.pairs()[0].revision, before)
})
