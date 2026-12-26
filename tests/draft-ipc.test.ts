import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import type { IpcContext } from '../src/main/ipc'
import type { DraftFile } from '../src/shared/types'
import { loadIPC } from './helpers/ipc'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const handlers = new Map<string, Handler>()
const { wireIPC } = await loadIPC({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }
})
const source = resolve('package.json')

function fixture(send?: (id: string, text: string, paths: string[]) => Promise<void>) {
  const webContents = { mainFrame: { url: 'nearlink://app/index.html' } }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  wireIPC({ window: () => ({ webContents }), node: () => ({ send }) } as unknown as IpcContext)
  const drop = handlers.get('nearlink:drop-files')!
  const submit = handlers.get('nearlink:send')!
  return {
    add: (count: number, extra: string[] = []) =>
      drop(event, [...Array(count).fill(source), ...extra]) as Promise<DraftFile[]>,
    send: (...tokens: string[]) => submit(event, 'chat', 'text', tokens)
  }
}

test('failed file batches leave no hidden drafts and concurrent batches respect the global limit', async () => {
  const { add } = fixture()
  for (let i = 0; i < 4; i++) {
    await assert.rejects(add(31, [resolve('src')]), /文件夹/)
  }
  await assert.rejects(add(1, [resolve('package.json', 'missing')]))
  for (let i = 0; i < 3; i++) assert.equal((await add(32)).length, 32)
  const results = await Promise.allSettled([add(32), add(32)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(add(1), /草稿/)
})

test('a pending send reserves its attachments, a failed send releases them for retry', async () => {
  let calls = 0
  let fail!: (error: Error) => void
  const { add, send } = fixture(async (_, __, paths) => {
    assert.deepEqual(paths, [source])
    if (++calls === 1) await new Promise<void>((_, reject) => (fail = reject))
  })
  const [a, b] = await add(2)
  await assert.rejects(send(a.token, a.token), /重复/)
  const pending = send(a.token)
  await assert.rejects(send(a.token), /正在发送/)
  await assert.rejects(send(b.token, a.token), /正在发送/)
  assert.equal(calls, 1)
  await send(b.token)
  fail(new Error('simulated read failure'))
  await assert.rejects(pending, /simulated read failure/)
  await send(a.token)
  await assert.rejects(send(a.token), /失效/)
  assert.equal(calls, 3)
})
