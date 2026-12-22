import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ONLINE_WINDOW, RECEIPT_WINDOW, Store } from '../src/main/core/store'
import { transferLists } from '../src/renderer/src/lib/listFilters'
import { TRANSFER_BATCH, type Profile, type Transfer } from '../src/shared/types'
import type { IpcContext } from '../src/main/ipc'
import { loadIPC } from './helpers/ipc'

const me: Profile = {
  id: 'a'.repeat(64),
  name: '甲',
  deviceName: 'A',
  status: '',
  color: '#123456',
  avatar: '',
  platform: 'linux'
}
const first = 'b'.repeat(64)
const second = 'c'.repeat(64)
const online = (store: Store, id: string) => store.upsertPeer({ ...me, id }, '192.0.2.1', 45876)
const tabs = (store: Store) => transferLists(store.transfers(), new Map(), '', 'send')

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-receipts-'))
  let store = new Store(dir, me)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  // Only local SQLite metadata. No paths, delivery jobs, listeners or traffic.
  for (const peer of [first, second]) online(store, peer)
  store.addConversation({
    id: 'group:test',
    kind: 'group',
    title: '测试',
    members: [me.id, first, second],
    createdBy: me.id,
    createdAt: 1
  })
  const file = JSON.stringify({
    id: 'file',
    name: 'test.txt',
    size: 100,
    sha256: '0'.repeat(64),
    mime: 'text/plain'
  })
  store.db
    .prepare(
      "INSERT INTO messages(id,conversation_id,sender_id,text,attachments,created_at) VALUES ('m','group:test',?,'',?,1)"
    )
    .run(me.id, '[' + file + ']')
  store.db
    .prepare(
      "INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES ('file',?,'m',?,'send','complete')"
    )
    .run(file, me.id)
  store.receipt('file', first, 'transferring', 50)
  return {
    store,
    reopen() {
      store.close()
      store = new Store(dir, me)
      return store
    }
  }
}

test('reopening a sender with a 50% receipt clears activity and preserves the last known progress', async (t) => {
  const fixtureData = await fixture(t)
  assert.equal(fixtureData.store.transferStats().active, 1)
  const store = fixtureData.reopen()
  store.offlineAll()
  assert.equal(store.transferStats().active, 0)
  assert.equal(store.transfers(0).length, 0)
  assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state: 'paused', progress: 50 }])
  assert.equal(tabs(store).active.length, 0)
  assert.equal(tabs(store).done.length, 0)
  online(store, first)
  assert.equal(store.transferStats().active, 0)
  store.receipt('file', first, 'transferring', 75)
  assert.equal(store.transferStats().active, 1)
  store.receipt('file', first, 'complete', 100)
  assert.equal(tabs(store).done.length, 1)
})

test('one recipient going offline leaves only the other active and never changes a completion', async (t) => {
  const { store, reopen } = await fixture(t)
  store.receipt('file', second, 'transferring', 40)
  store.offline(first)
  assert.equal(store.transferStats().active, 1)
  assert.equal(store.transfers(0).length, 1)
  const receipts = store.transfersFor(['m'])[0].receipts
  assert.equal(receipts.find((r) => r.peerId === first)?.state, 'paused')
  assert.equal(receipts.find((r) => r.peerId === second)?.state, 'transferring')
  store.receipt('file', second, 'complete', 100)
  store.offline(second)
  assert.equal(store.transferStats().active, 0)
  assert.equal(tabs(store).done.length, 0)
  online(store, first)
  store.receipt('file', first, 'transferring', 80)
  const restarted = reopen()
  assert.equal(restarted.transferStats().active, 0)
  assert.deepEqual(
    restarted.transfer('file')!.receipts.sort((a, b) => a.peerId.localeCompare(b.peerId)),
    [
      { peerId: first, state: 'paused', progress: 80 },
      { peerId: second, state: 'complete', progress: 100 }
    ]
  )
})

test('heartbeat expiry clears activity without reviving it on a later hello', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { store } = await fixture(t)
  now += ONLINE_WINDOW
  assert.equal(store.peer(first)?.online, false)
  assert.equal(store.transferStats().active, 0)
  assert.equal(store.transfers(0).length, 0)
  assert.equal(store.transfer('file')!.receipts[0].state, 'paused')
  online(store, first)
  assert.equal(store.transferStats().active, 0)
  store.receipt('file', first, 'transferring', 55)
  assert.equal(store.transferStats().active, 1)
  store.offlineAll()
  assert.equal(store.transferStats().active, 0)
})

test('interrupted recipients stay in all, while active and completed states require fresh evidence', async (t) => {
  const { store } = await fixture(t)
  for (const state of ['paused', 'failed', 'cancelled']) {
    store.receipt('file', first, state, 50)
    assert.equal(store.transferStats().active, 0)
    assert.equal(store.transferStats().pending, 0)
    assert.equal(tabs(store).all.length, 1)
    assert.equal(tabs(store).active.length, 0)
    assert.equal(tabs(store).done.length, 0)
  }
  store.receipt('file', first, 'complete', 100)
  store.receipt('file', first, 'transferring', 80)
  assert.equal(store.transferStats().active, 0)
  assert.equal(tabs(store).done.length, 1)
  assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state: 'complete', progress: 100 }])
})

test('a delayed progress update cannot rewind or reopen a paused transfer', async (t) => {
  const { store } = await fixture(t)
  store.receipt('file', first, 'paused', 60)
  store.receipt('file', first, 'transferring', 50)
  assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state: 'paused', progress: 60 }])
  store.receipt('file', first, 'transferring', 60)
  assert.equal(store.transferStats().active, 0)
  store.receipt('file', first, 'transferring', 70)
  store.receipt('file', first, 'transferring', 65)
  store.receipt('file', first, 'paused', 60)
  assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state: 'transferring', progress: 70 }])
})

test('equal progress can pause but cannot resume until more bytes arrive', async (t) => {
  const { store } = await fixture(t)
  store.receipt('file', first, 'paused', 50)
  store.receipt('file', first, 'transferring', 50)
  assert.equal(store.transferStats().active, 0)
  assert.equal(tabs(store).done.length, 0)
  assert.equal(store.transfers(0).length, 0)
  store.receipt('file', first, 'transferring', 75)
  assert.equal(store.transferStats().active, 1)
  store.receipt('file', first, 'failed', 0)
  assert.equal(store.transfer('file')!.receipts[0].progress, 0)
  store.receipt('file', first, 'transferring', 10)
  store.receipt('file', first, 'cancelled', 0)
  assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state: 'cancelled', progress: 0 }])
})

test('ordered receipts reject delays and duplicates across stops, zero retries and resumes', async (t) => {
  const { store } = await fixture(t)
  const check = (state: string, progress: number) => {
    const active = Number(state === 'transferring')
    assert.deepEqual(store.transfersFor(['m'])[0].receipts, [{ peerId: first, state, progress }])
    assert.equal(store.transferStats().active, active)
    assert.equal(store.transfers(0).length, active)
    assert.equal(tabs(store).active.length, active)
    assert.equal(tabs(store).done.length, Number(state === 'complete'))
  }
  store.receipt('file', first, 'transferring', 50, 2)
  store.receipt('file', first, 'transferring', 40, 1)
  check('transferring', 50)
  store.receipt('file', first, 'paused', 60, 4)
  store.receipt('file', first, 'transferring', 40, 3)
  store.receipt('file', first, 'transferring', 80, 4)
  store.receipt('file', first, 'transferring', 100)
  check('paused', 60)
  store.receipt('file', first, 'transferring', 70, 5)
  check('transferring', 70)
  store.receipt('file', first, 'failed', 0, 7)
  store.receipt('file', first, 'transferring', 100, 6)
  check('failed', 0)
  store.receipt('file', first, 'transferring', 10, 8)
  store.receipt('file', first, 'failed', 0, 7)
  check('transferring', 10)
  store.receipt('file', first, 'cancelled', 0, 10)
  store.receipt('file', first, 'transferring', 30, 9)
  check('cancelled', 0)
  store.receipt('file', first, 'transferring', 5, 11)
  check('transferring', 5)
  store.receipt('file', first, 'complete', 100, 13)
  store.receipt('file', first, 'transferring', 100, 12)
  store.receipt('file', first, 'failed', 0, 14)
  check('complete', 100)
})

test('legacy late progress cannot reopen failed or cancelled receipts', async (t) => {
  const { store } = await fixture(t)
  for (const state of ['failed', 'cancelled']) {
    store.receipt('file', first, state, 0)
    store.receipt('file', first, 'transferring', 100)
    assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state, progress: 0 }])
    assert.equal(store.transferStats().active, 0)
  }
  store.receipt('file', first, 'complete', 100)
  assert.equal(tabs(store).done.length, 1)
})

test('online heartbeats and duplicate progress do not renew stale activity', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { store } = await fixture(t)
  store.receipt('file', first, 'transferring', 50, 3)
  store.receipt('file', second, 'transferring', 20, 1)
  for (let i = 0; i < RECEIPT_WINDOW; i += 5000) {
    now += 5000
    online(store, first)
    online(store, second)
    store.receipt('file', first, 'transferring', 50, 3)
    if (i === RECEIPT_WINDOW / 2) store.receipt('file', second, 'transferring', 40, 2)
  }
  assert.equal(store.peer(first)?.online, true)
  assert.equal(store.transferStats().active, 1)
  const states = () => store.transfersFor(['m'])[0].receipts.sort((a, b) => a.peerId.localeCompare(b.peerId))
  assert.deepEqual(states(), [
    { peerId: first, state: 'paused', progress: 50 },
    { peerId: second, state: 'transferring', progress: 40 }
  ])
  assert.equal(store.expireReceipts(), true)
  assert.equal(store.expireReceipts(), false)
  store.receipt('file', second, 'complete', 100, 3)
  assert.equal(store.transferStats().active, 0)
  assert.equal(tabs(store).active.length, 0)
  assert.equal(store.transfers(0).length, 0)
  store.receipt('file', first, 'transferring', 60, 4)
  assert.equal(store.transferStats().active, 1)
})

test('v3 migration retains progress, sequence order survives restart and deletion cascades', async (t) => {
  const data = await fixture(t)
  data.store.db.exec('DROP TABLE receipt_activity; PRAGMA user_version=3')
  let store = data.reopen()
  assert.equal(store.db.prepare('PRAGMA user_version').get()!.user_version, 4)
  assert.deepEqual(store.transfer('file')!.receipts, [{ peerId: first, state: 'paused', progress: 50 }])
  const seq = store.nextReceiptSequence()
  store.receipt('file', first, 'failed', 0, seq)
  store = data.reopen()
  store.receipt('file', first, 'transferring', 100, seq)
  assert.equal(store.transferStats().active, 0)
  const fresh = store.nextReceiptSequence()
  assert.ok(fresh > seq)
  store.receipt('file', first, 'transferring', 10, fresh)
  assert.equal(store.transferStats().active, 1)
  store.deleteMessage('m')
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM receipt_activity').get()!.n, 0)
})

test('asynchronous receipt requests carry their order even if the first response is delayed', async (t) => {
  const { store } = await fixture(t)
  const { LanNode } = await import('../src/main/core/node')
  const pending: { sequence: number; state: string; progress: number }[] = []
  let release!: () => void
  const mock = {
    store,
    requestJSON: async (_host: string, _port: number, _path: string, body: (typeof pending)[number]) => {
      pending.push(body)
      if (pending.length === 1)
        await new Promise<void>((resolve) => {
          release = resolve
        })
      store.receipt('file', first, body.state, body.progress, body.sequence)
    }
  } as unknown as typeof LanNode.prototype
  const send = LanNode.prototype['sendReceipt'].bind(mock, { ...store.transfer('file')!, senderId: first })
  const old = send('transferring', 100)
  await send('failed', 0)
  release()
  await old
  assert.ok(pending[0].sequence < pending[1].sequence)
  assert.equal(store.transfer('file')!.receipts[0].state, 'failed')
  await send('transferring', 10)
  assert.equal(store.transferStats().active, 1)
})

for (const total of [299, 300, 301]) {
  test(`loaded attachment refresh, timeline, recent list and totals agree at ${total} transfers`, async (t) => {
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const { store } = await fixture(t)
    const add = store.db.prepare(
      "INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,'m',?,'send','complete')"
    )
    const base = { name: 'fixture.txt', size: 100, mime: 'text/plain', sha256: '0'.repeat(64) }
    store.transaction(() => {
      for (let i = 1; i < total; i++) {
        const id = 'other' + i
        add.run(id, JSON.stringify({ ...base, id }), me.id)
      }
    })
    const check = (state: string, active: number) => {
      const fromHistory = store.transfersFor(['m']).find((f) => f.id === 'file')!
      const fromBatch = store.transferStates('group:test', ['file', 'missing', 'file'])
      assert.deepEqual(fromBatch, [fromHistory])
      assert.equal(fromBatch[0].receipts.find((r) => r.peerId === first)?.state, state)
      assert.deepEqual(store.transferStates('self:' + me.id, ['file']), [])
      assert.equal(store.transferStats().active, active)
      assert.equal(tabs(store).active.length, active)
      assert.equal(
        store.transfers().some((f) => f.id === 'file'),
        total <= 300 || active === 1
      )
    }
    store.receipt('file', first, 'transferring', 70, 10)
    for (let i = 0; i < 23; i++) {
      now += 5000
      online(store, first)
      online(store, second)
    }
    now += 4999
    check('transferring', 1)
    now++
    check('paused', 0)
    store.expireReceipts()
    store.receipt('file', first, 'transferring', 10, 11)
    check('transferring', 1)
    store.offline(first)
    check('paused', 0)
    online(store, first)
    check('paused', 0)
    store.receipt('file', first, 'failed', 0, 12)
    check('failed', 0)
    store.receipt('file', first, 'transferring', 0, 13)
    store.receipt('file', second, 'transferring', 50, 1)
    check('transferring', 1)
    store.receipt('file', first, 'cancelled', 0, 14)
    check('cancelled', 1)
    store.receipt('file', second, 'complete', 100, 2)
    check('cancelled', 0)
    store.receipt('file', first, 'complete', 100, 15)
    check('complete', 0)
  })
}

test('registered batch IPC scopes attachments to one conversation and preserves live queue state', async (t) => {
  const { store } = await fixture(t)
  const { wireIPC } = await loadIPC({
    ipcMain: { handle: (name: string, handler: Handler) => handlers.set(name, handler) }
  })
  type Handler = (event: unknown, id: string, ids: string[]) => Transfer[]
  const handlers = new Map<string, Handler>()
  const { LanNode } = await import('../src/main/core/node')
  const id = randomUUID()
  const file = { id, name: 'old.txt', size: 100, sha256: '0'.repeat(64), mime: 'text/plain' }
  store.db
    .prepare(
      "INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,'m',?,'receive','paused')"
    )
    .run(id, JSON.stringify(file), first)
  // Use only the local query methods. No listener, identity or transport.
  const node = Object.assign(Object.create(LanNode.prototype), {
    store,
    speed: new Map(),
    waiting: new Map([[id, true]]),
    autoImages: new Set()
  })
  const webContents = { mainFrame: { url: 'nearlink://app/index.html' } }
  wireIPC({ window: () => ({ webContents }), node: () => node } as unknown as IpcContext)
  const handler = handlers.get('nearlink:transfer-states')!
  const run = (ids: string[], chat = 'group:test') =>
    handler({ sender: webContents, senderFrame: webContents.mainFrame }, chat, ids)
  assert.deepEqual(run([id], 'self:' + me.id), [])
  assert.deepEqual(run([randomUUID()]), [])
  assert.throws(() => run(['not-a-file-id']), /UUID/i)
  assert.throws(() => run(Array(TRANSFER_BATCH + 1).fill(id)), /256/)
  assert.equal(run(Array(TRANSFER_BATCH).fill(id)).length, 1)
  assert.equal(run([id])[0].queued, true)
  node.waiting.clear()
  node.speed.set(id, 32)
  store.updateTransfer(id, { state: 'transferring', progress: 30 })
  const [current] = run([id])
  assert.deepEqual(
    [current.state, current.progress, current.queued, current.speed],
    ['transferring', 30, false, 32]
  )
})
