import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanNode } from '../src/main/core/node'
import type { WireEvent } from '../src/shared/validation'

// Keep the real SQLite outbox, but hold the first HTTP acknowledgement until
// the test has edited the queue. No server, discovery or periodic hello.
async function outbox(t: TestContext, texts: string[]) {
  const dataDir = await mkdtemp(join(tmpdir(), 'nearlink-outbox-'))
  const node = await LanNode.create({ dataDir, discovery: false })
  const peer = 'b'.repeat(64)
  node.store.upsertPeer({ ...node.profile, id: peer }, '127.0.0.1', 45876)
  const chat = node.direct(peer)
  const conversation = node.store.conversation(chat)!
  const ids = texts.map((text) => {
    const id = randomUUID()
    node.store.saveOutgoing(
      conversation,
      {
        id,
        text,
        senderId: node.profile.id,
        conversationId: chat,
        createdAt: Date.now(),
        attachments: []
      },
      new Map()
    )
    return id
  })
  const calls: string[] = []
  let release!: () => void
  const first = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = node as unknown as {
    requestJSON(host: string, port: number, path: string, event: WireEvent): Promise<void>
    flush(peer: string): Promise<void>
  }
  t.mock.method(
    transport,
    'requestJSON',
    async (_host: string, _port: number, _path: string, event: WireEvent) => {
      if (event.type === 'message') calls.push(event.message.text)
      if (calls.length === 1) await first
    }
  )
  const flushing = transport.flush(peer)
  t.after(async () => {
    release()
    await node.stop()
    await rm(dataDir, { recursive: true, force: true })
  })
  assert.deepEqual(calls, [texts[0]])
  return {
    node,
    chat,
    ids,
    calls,
    acknowledge: () => {
      release()
      return flushing
    }
  }
}

test('a late acknowledgement cannot mark a replacement message delivered', async (t) => {
  const { node, chat, ids, calls, acknowledge } = await outbox(t, ['deleted'])
  await node.deleteMessage(ids[0])
  await node.send(chat, 'new')
  assert.equal(node.store.messages(chat)[0].delivery, 'pending')
  await acknowledge()
  assert.deepEqual(calls, ['deleted', 'new'])
  assert.equal(node.store.messages(chat)[0].delivery, 'sent')
})

test('deleting unsent mail while draining an offline queue withdraws that event only', async (t) => {
  const { node, chat, ids, calls, acknowledge } = await outbox(t, ['one', 'withdraw', 'three'])
  await node.deleteMessage(ids[1])
  await acknowledge()
  assert.deepEqual(calls, ['one', 'three'])
  assert.deepEqual(
    node.store.messages(chat).map((m) => m.delivery),
    ['sent', 'sent']
  )
})
