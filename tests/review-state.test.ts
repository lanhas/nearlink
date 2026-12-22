import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { addressWatcher } from '../src/main/core/discovery'
import { directId, Store } from '../src/main/core/store'
import { transferLists } from '../src/renderer/src/lib/listFilters'

const me = 'a'.repeat(64)
const peer = 'b'.repeat(64)
const chat = directId(me, peer)

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-state-'))
  const store = new Store(dir, {
    id: me,
    name: '甲',
    deviceName: 'A',
    color: '#123456',
    avatar: '',
    status: '',
    platform: 'linux'
  })
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  store.addConversation({
    id: chat,
    kind: 'direct',
    title: '乙',
    members: [me, peer],
    createdBy: me,
    createdAt: 1
  })
  // Seed only metadata, with no node, file paths or outgoing deliveries.
  const insert = store.db.prepare(
    "INSERT INTO messages(id,conversation_id,sender_id,text,attachments,created_at) VALUES (?,?,?,'测试','[]',1)"
  )
  const add = (id: string, sender = peer, conversation = chat) =>
    Number(insert.run(id, conversation, sender).lastInsertRowid)
  return { store, add }
}

test('reading stops at the rendered sequence even if another message arrived before IPC', async (t) => {
  const { store, add } = await fixture(t)
  const rendered = add('first')
  const note = add('note', me, 'self:' + me)
  const later = add('later')
  assert.equal(store.unreadTotal(), 2)
  assert.equal(store.read(chat, rendered), true)
  assert.equal(store.unreadTotal(), 1)
  assert.equal(store.read(chat, note), false)
  assert.equal(store.read(chat, rendered), false)
  assert.equal(store.read(chat, later), true)
  assert.equal(store.read(chat, rendered), false)
  assert.equal(store.unreadTotal(), 0)
})

test('a file with multiple receiving peers is active once, even outside the recent list', async (t) => {
  const { store, add } = await fixture(t)
  add('outgoing', me)
  const file = { id: 'file', name: 'test.txt', size: 20, sha256: '0'.repeat(64), mime: 'text/plain' }
  store.db
    .prepare(
      "INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,'outgoing',?,'send','complete')"
    )
    .run(file.id, JSON.stringify(file), me)
  const tabs = () => transferLists(store.transfers(), new Map(), '', 'send')
  assert.equal(store.transfers(0).length, 0)
  assert.equal(tabs().done.length, 1)
  for (const id of ['peer1', 'peer2']) store.receipt(file.id, id, 'transferring', 10)
  assert.equal(store.transferStats().active, 1)
  assert.equal(store.transfers(0).length, 1)
  store.receipt(file.id, 'peer1', 'complete', file.size)
  assert.equal(tabs().active.length, 1)
  assert.equal(tabs().done.length, 0)
  store.receipt(file.id, 'peer2', 'complete', file.size)
  assert.equal(store.transferStats().active, 0)
  assert.equal(store.transfers(0).length, 0)
  assert.equal(tabs().active.length, 0)
  assert.equal(tabs().done.length, 1)
})

test('local address changes refresh presence even without a peer event', () => {
  let addresses = ['192.0.2.2', '192.0.2.3']
  const snapshots: string[][] = []
  const tick = addressWatcher(
    () => snapshots.push([...addresses]),
    () => addresses
  )
  tick()
  addresses.reverse()
  tick()
  addresses = []
  tick()
  tick()
  addresses = ['192.0.2.4']
  tick()
  tick()
  assert.deepEqual(snapshots, [[], ['192.0.2.4']])
})
