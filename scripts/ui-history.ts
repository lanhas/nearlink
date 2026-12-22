// Drive the renderer with real, local SQLite reads. The temporary database contains
// synthetic metadata only. No network node, file delivery or non-test profile.
import { expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/main/core/store'
import type { HistoryPage, Snapshot, Transfer } from '../src/shared/types'

declare global {
  interface Window {
    fixtureSnapshot(): Promise<Pick<Snapshot, 'transfers' | 'transferStats'>>
    fixtureHistory(before?: number): Promise<HistoryPage>
    fixtureTransfers(ids: string[]): Promise<Transfer[]>
  }
}

export async function checkLoadedTransfers(page: Page) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-history-ui-'))
  const me = {
    id: 'a'.repeat(64),
    name: '甲',
    deviceName: 'A',
    status: '',
    avatar: '',
    color: '#123456',
    platform: 'linux' as const
  }
  const peer = 'b'.repeat(64),
    other = 'c'.repeat(64)
  const store = new Store(dir, me)
  const online = () => store.upsertPeer({ ...me, id: peer }, '192.0.2.1', 45876)
  const file = { id: randomUUID(), name: '旧附件.txt', size: 100, mime: 'text/plain', sha256: '0'.repeat(64) }
  const card = page.locator(`.chat-main [data-file="${file.id}"]`)
  const nav = (name: string) =>
    page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true })
  const open = (name: string) => page.locator('.conversation').filter({ hasText: name }).first().click()
  const refresh = () => page.evaluate(() => window.mockRefresh())
  const check = async (text: string, active: number, bar = active) => {
    await expect(card).toContainText(text)
    await expect(card.getByRole('progressbar')).toHaveCount(bar)
    await expect(nav('传输').locator('.count-badge')).toHaveCount(active)
    expect(store.transferStats().active).toBe(active)
  }
  const pages: number[] = []
  const batches: string[][] = []
  let hold = false,
    release: (() => void) | undefined
  try {
    store.addConversation({
      id: 'chat',
      kind: 'direct',
      title: '林夏',
      members: [me.id, peer],
      createdAt: 1,
      createdBy: me.id
    })
    const message = store.db.prepare(
      'INSERT INTO messages(seq,id,conversation_id,sender_id,text,attachments,created_at) VALUES (?,?,?,?,?,?,?)'
    )
    const add = store.db.prepare(
      "INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,?,?,'send','complete')"
    )
    const seed = (total: number, count: number, incoming = false) => {
      online()
      store.transaction(() => {
        store.db.exec('DELETE FROM receipts; DELETE FROM transfers; DELETE FROM messages')
        for (let i = 1; i <= count; i++)
          message.run(
            i,
            'history' + i,
            'chat',
            incoming && i === 1 ? peer : me.id,
            '记录' + i,
            i === 1 ? JSON.stringify([file]) : '[]',
            Date.now() + i
          )
        message.run(count + 1, 'others', 'self:' + me.id, me.id, '', '[]', Date.now())
        if (incoming)
          store.db
            .prepare(
              "INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state,progress) VALUES (?,?,'history1',?,'receive','transferring',70)"
            )
            .run(file.id, JSON.stringify(file), peer)
        else add.run(file.id, JSON.stringify(file), 'history1', me.id)
        for (let i = 1; i < total; i++) {
          const id = randomUUID()
          add.run(id, JSON.stringify({ ...file, id, name: `其他${i}.txt` }), 'others', me.id)
        }
      })
      if (!incoming) store.receipt(file.id, peer, 'transferring', 70, 1)
      pages.length = batches.length = 0
    }
    await page.exposeFunction('fixtureSnapshot', () => ({
      transfers: store.transfers(),
      transferStats: { ...store.transferStats(), queued: 0 }
    }))
    await page.exposeFunction('fixtureHistory', (before?: number) => {
      const messages = store.messages('chat', before)
      if (before) pages.push(before)
      return { messages, transfers: store.transfersFor(messages.map((m) => m.id)) }
    })
    await page.exposeFunction('fixtureTransfers', async (ids: string[]) => {
      batches.push(ids)
      const values = store.transferStates('chat', ids)
      if (hold) {
        hold = false
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return values
    })
    const restore = await page.evaluateHandle(() => {
      const api = window.nearlink
      const original = {
        snapshot: api.snapshot,
        history: api.history,
        transferStates: api.transferStates,
        search: api.search
      }
      api.snapshot = async () => ({ ...(await original.snapshot()), ...(await window.fixtureSnapshot()) })
      api.history = (id, before) =>
        id === 'chat' ? window.fixtureHistory(before) : original.history(id, before)
      api.transferStates = (id, ids) =>
        id === 'chat' ? window.fixtureTransfers(ids) : original.transferStates(id, ids)
      api.search = async () => [
        { ...(await window.fixtureHistory(2)).messages[0], conversationTitle: '林夏' }
      ]
      return () => {
        Object.assign(api, original)
        window.mockRefresh()
      }
    })

    const load = async (total: number, count: number, incoming = false) => {
      seed(total, count, incoming)
      await refresh()
      await open('林夏')
      await expect(page.locator('#message-history' + count)).toBeAttached()
      for (let i = 100; i < count; i += 100) {
        await page.locator('.chat-main .older-button').click()
        await expect(page.locator('.message-row')).toHaveCount(Math.min(count, i + 100))
      }
      await card.scrollIntoViewIfNeeded()
      await check(incoming ? '70 B / 100 B' : '对方正在接收', 1)
      await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70')
    }
    const leave = async () => {
      await open('随手记')
      await expect(card).toHaveCount(0)
    }
    for (const total of [299, 300, 301])
      for (const count of [99, 100, 101]) {
        await load(total, count)
        const older = pages.length
        store.db.prepare('UPDATE receipt_activity SET expires_at=0 WHERE file_id=?').run(file.id)
        expect(store.expireReceipts()).toBe(true)
        await refresh()
        await check('暂停 · 70%', 0)
        const top = await page.locator('.chat-scroll').evaluate((el) => el.scrollTop)
        store.receipt(file.id, peer, 'complete', 100, 2)
        await refresh()
        await check('对方已接收', 0)
        expect(pages.length).toBe(older)
        expect(await page.locator('.chat-scroll').evaluate((el) => el.scrollTop)).toBe(top)
        if (total === 301) expect(batches).toContainEqual([file.id])
        await leave()
      }
    console.log('PASS: 299/300/301 transfers × 99/100/101 messages, expired and completed cards')

    await load(301, 201)
    const change = async (state: string, progress: number, seq: number, who = peer) => {
      store.receipt(file.id, who, state, progress, seq)
      await refresh()
    }
    store.offline(peer)
    await refresh()
    await check('暂停 · 70%', 0)
    online()
    await refresh()
    await check('暂停 · 70%', 0)
    await change('transferring', 12, 2)
    await check('正在接收', 1)
    await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '12')
    await change('failed', 0, 3)
    await check('对方接收失败', 0)
    await change('cancelled', 0, 4)
    await check('对方已取消接收', 0)
    await change('transferring', 10, 5)
    await check('正在接收', 1)
    await change('transferring', 50, 1, other)
    await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '30')
    await change('complete', 100, 6)
    await check('正在接收', 1)
    await change('paused', 50, 2, other)
    await check('1 台已接收，1 台暂停', 0)
    await change('complete', 100, 3, other)
    await check('2 台设备已接收', 0)
    expect(pages).toEqual([102, 2])
    await nav('传输').click()
    const active = page.getByLabel('传输统计').locator('strong').first()
    await expect(active).toHaveText('0')
    await expect(page.locator(`.transfer-list [data-file="${file.id}"]`)).toHaveCount(0)
    await nav('会话').click()
    await leave()

    await load(301, 101, true)
    for (const [state, progress, text] of [
      ['paused', 70, '已暂停'],
      ['cancelled', 0, '已取消'],
      ['failed', 0, '接收失败'],
      ['transferring', 8, '8 B / 100 B'],
      ['complete', 100, '已接收']
    ] as const) {
      store.updateTransfer(file.id, { state, progress })
      await refresh()
      // A paused incoming transfer keeps its resumable progress bar.
      await check(
        text,
        Number(state === 'transferring'),
        Number(state === 'transferring' || state === 'paused')
      )
    }
    expect(pages).toEqual([2])
    await leave()
    console.log('PASS: incoming attachment pause, cancellation, failure, restart and completion')

    // Search pins the old timeline. A completion may arrive without another active snapshot.
    seed(301, 201)
    await refresh()
    await page.keyboard.press('Control+k')
    await page.getByLabel('搜索关键词').fill('记录1')
    await page.locator('.search-result').click()
    await expect(page.locator('#message-history1.highlight')).toBeVisible()
    await check('正在接收', 1)
    await change('paused', 70, 2)
    await check('暂停 · 70%', 0)
    await change('complete', 100, 3)
    await check('对方已接收', 0)
    await expect(page.locator('#message-history201')).toHaveCount(0)
    await expect(page.locator('#message-history1.highlight')).toBeVisible()
    hold = true
    await refresh()
    await expect.poll(() => Boolean(release)).toBe(true)
    await leave()
    release!()
    await refresh()
    await expect(card).toHaveCount(0)
    await expect(page.locator('.chat-empty')).toBeVisible()
    await restore.evaluate((fn) => fn())
    await restore.dispose()
    console.log(
      'PASS: multi-page transfer states, peer changes, retries, mixed recipients, search and delayed replies'
    )
  } finally {
    release?.()
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
}
