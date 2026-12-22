// Run after npm run build: node --import tsx scripts/conversation-search-smoke.ts
import { _electron as electron, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadIdentity } from '../src/main/core/identity'
import { directId, Store } from '../src/main/core/store'

const peer = 'b'.repeat(64)
const member = 'c'.repeat(64)
const date = '2026-01-20'
const title = '侧栏测试设备'

/** Only synthetic message and transfer metadata. Leave peers and delivery queues empty. */
async function seed(directory: string) {
  const { id: me } = await loadIdentity(directory)
  const chat = directId(me, peer)
  const store = new Store(directory, {
    id: me,
    name: '测试用户',
    deviceName: '本机',
    status: '',
    color: '#abcdef',
    avatar: '',
    platform: 'linux'
  })
  try {
    const at = new Date(date + 'T12:00:00').getTime()
    store.addConversation({
      id: chat,
      kind: 'direct',
      title,
      members: [me, peer],
      createdAt: at,
      createdBy: me
    })
    const group = randomUUID()
    store.addConversation({
      id: group,
      kind: 'group',
      title: '测试小组',
      members: [me, peer, member],
      createdAt: at,
      createdBy: me
    })
    const message = store.db.prepare(
      'INSERT INTO messages(id,conversation_id,sender_id,text,attachments,created_at) VALUES (?,?,?,?,?,?)'
    )
    const transfer = store.db.prepare(
      'INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,?,?,?,?)'
    )
    function add(sender: string, text: string, names: string[], time = at, id = chat) {
      const key = randomUUID()
      const files = names.map((name) => ({
        id: randomUUID(),
        name,
        size: 24,
        mime: 'application/octet-stream',
        sha256: '0'.repeat(64)
      }))
      message.run(key, id, sender, text, JSON.stringify(files), time)
      for (const file of files) {
        const mine = sender === me
        transfer.run(
          file.id,
          JSON.stringify(file),
          key,
          sender,
          mine ? 'send' : 'receive',
          mine ? 'complete' : 'offered'
        )
      }
    }
    store.transaction(() => {
      add(peer, '跨会话关键词 私聊原文 https://example.test/report', [
        '周报定稿.XLSX',
        '周报说明.pdf',
        '草稿.xlsx',
        '样片.mov',
        '海报.png'
      ])
      add(me, '我的附件', ['周报本机.xlsx'])
      add(peer, '下一天', ['周报次日.xlsx'], at + 86_400_000)
      for (let i = 1; i <= 105; i++) add(peer, `近期消息 ${i}`, [])
      add(me, '跨会话关键词 私人笔记', [], at, `self:${me}`)
      add(peer, '小组甲', [], at, group)
      add(member, '小组乙', [], at, group)
      store.read(chat)
    })
    return chat
  } finally {
    store.close()
  }
}

const directory = await mkdtemp(join(tmpdir(), 'nearlink-search-smoke-'))
try {
  const profile = join(directory, 'profile')
  const chatId = await seed(profile)
  // Turning off discovery alone still starts the LAN listener. Restrict this process to loopback.
  await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.mjs' }))
  await writeFile(
    join(directory, 'index.mjs'),
    `import https from 'node:https'
    const listen = https.Server.prototype.listen
    https.Server.prototype.listen = function (_port, _host, ready) {
      return listen.call(this, 0, '127.0.0.1', ready)
    }
    https.request = () => { throw new Error('Unexpected outbound request') }
    await import(${JSON.stringify(new URL('../out/main/index.js', import.meta.url).href)})`
  )
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined)
  )
  delete env.ELECTRON_RENDERER_URL
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NEARLINK_UPDATE_TESTING
  env.NEARLINK_DATA_DIR = profile
  env.NEARLINK_NO_DISCOVERY = '1'
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [directory],
    env
  })
  try {
    const page = await app.firstWindow({ timeout: 20_000 })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1320, 820))
    const chat = page.locator('.conversation').filter({ hasText: title })
    const panel = page.locator('aside[aria-label="查找聊天记录"]')
    const query = panel.locator('input[aria-label="搜索当前会话"]')
    const results = panel.locator('.record-results')
    const tab = (name: string) => panel.getByRole('tab', { name, exact: true })
    const sender = panel.locator('select[aria-label="发送人"]')
    const day = panel.locator('input[aria-label="日期"]')
    // Only exercise the preference in the disposable profile. Do not post any notifications.
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const preview = page.getByRole('switch', { name: '通知预览' })
    await expect(preview).toHaveAttribute('aria-checked', 'true')
    await preview.click()
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.nearlink.snapshot()).preferences.notificationPreviews)
      )
      .toBe(false)
    await page.keyboard.press('Escape')
    await chat.click()
    await expect(page.locator('.chat-scroll')).toContainText('近期消息 105')
    await expect(page.locator('.chat-scroll')).not.toContainText('私聊原文')
    await page.getByRole('button', { name: '搜索当前会话', exact: true }).click()
    await expect(tab('全部')).toHaveAttribute('aria-selected', 'true')
    await expect(results.locator('.record-item')).toHaveCount(40)
    await results.getByRole('button', { name: '加载更多' }).click()
    await expect(results.locator('.record-item')).toHaveCount(80)
    // A local fixture with the same timestamp should refresh results without dropping page two.
    const db = new DatabaseSync(join(profile, 'nearlink.sqlite'))
    try {
      db.prepare(
        `INSERT INTO messages(id,conversation_id,sender_id,text,attachments,created_at)
        SELECT ?,conversation_id,sender_id,?,'[]',created_at FROM messages
        WHERE conversation_id=? ORDER BY seq DESC LIMIT 1`
      ).run(randomUUID(), '同一时刻的记录', chatId)
    } finally {
      db.close()
    }
    await page.evaluate((id) => window.nearlink.read(id), chatId)
    await expect(results).toContainText('同一时刻的记录')
    await expect(results.locator('.record-item')).toHaveCount(80)
    await page.getByRole('button', { name: '会话详情', exact: true }).click()
    const details = page.locator('aside[aria-label="会话详情"]')
    await expect(details.getByRole('button', { name: '查看全部文件' })).toContainText('7')
    await expect(details.locator('.shared-file')).toHaveCount(6)
    await details.screenshot({ path: '.smoke/search-details.png', scale: 'css' })
    await details.getByRole('button', { name: '查找聊天记录' }).click()
    await expect(query).toBeFocused()
    await panel.getByRole('button', { name: '返回会话详情' }).click()
    await details.getByRole('button', { name: '查看全部文件' }).click()
    await expect(tab('文件')).toHaveAttribute('aria-selected', 'true')
    await expect(results).toContainText('周报次日.xlsx')
    await expect(results.locator('.record-file')).toHaveCount(7)
    await panel.screenshot({ path: '.smoke/search-files.png', scale: 'css' })
    await panel.locator('select[aria-label="文件类型"]').selectOption('sheet')
    await sender.selectOption(peer)
    await day.fill(date)
    await query.fill('周报')
    await expect(results).toContainText('周报定稿.XLSX')
    await expect(results).not.toContainText(/本机\.xlsx|次日\.xlsx|说明\.pdf|草稿\.xlsx/)
    await expect(results.locator('mark')).toHaveText('周报')
    await panel.screenshot({ path: '.smoke/search-filtered.png', scale: 'css' })
    await results.locator('.shared-file').click()
    await expect(page.locator('.message-row.highlight')).toContainText('周报定稿.XLSX')
    await page.getByRole('button', { name: '回到最新消息' }).click()
    await expect(page.locator('.chat-scroll')).toContainText('近期消息 105')
    await panel.getByRole('button', { name: '重置筛选' }).click()
    await expect(day).toHaveValue('')
    await expect(sender).toHaveValue('')
    await query.fill('')
    await tab('图片与视频').click()
    await expect(results).toContainText('样片.mov')
    await expect(results).toContainText('海报.png')
    await expect(results).not.toContainText('周报定稿.XLSX')
    await tab('链接').click()
    await expect(results).toContainText('example.test/report')
    await tab('全部').click()
    await query.fill('跨会话关键词')
    await expect(results).toContainText('私聊原文')
    await expect(results).not.toContainText('私人笔记')
    await results.getByText(/私聊原文/).click()
    await expect(page.locator('.message-row.highlight')).toContainText('私聊原文')
    await expect(panel).toBeVisible()
    await page.getByRole('button', { name: '回到最新消息' }).click()
    await expect(page.locator('.chat-scroll')).toContainText('近期消息 105')
    await sender.selectOption(peer)
    await day.fill(date)
    await page.locator('.conversation').filter({ hasText: '随手记' }).click()
    await expect(page.locator('.chat-header')).toContainText('随手记')
    await expect(query).toHaveValue('')
    await expect(day).toHaveValue('')
    await tab('全部').click()
    await query.fill('跨会话关键词')
    await expect(results).toContainText('私人笔记')
    await expect(results).not.toContainText('私聊原文')
    await page.locator('.conversation').filter({ hasText: '测试小组' }).click()
    await expect(query).toHaveValue('')
    await expect(results).toContainText('小组甲')
    await sender.selectOption(member)
    await expect(results).toContainText('小组乙')
    await expect(results).not.toContainText('小组甲')
    await page.locator('.search-trigger').click()
    await page.getByRole('dialog').getByLabel('搜索关键词').fill('跨会话关键词')
    const global = page.getByRole('dialog').locator('.search-result')
    await expect(global).toHaveCount(2)
    await global.filter({ hasText: '私聊原文' }).click()
    await expect(page.locator('.message-row.highlight')).toContainText('私聊原文')
    await panel.getByRole('button', { name: '关闭搜索' }).click()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 640))
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.keyboard.press('Control+f')
    await expect(query).toBeFocused()
    await query.fill('不存在的文件')
    await expect(results).toContainText('没有找到符合条件的记录')
    await query.press('Escape')
    await expect(query).toHaveValue('')
    await tab('文件').click()
    await expect(results.locator('.record-file')).toHaveCount(7)
    await expect(panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).resolves.toBe(true)
    await panel.screenshot({ path: '.smoke/search-dark.png', scale: 'css' })
    await results.getByText('周报次日.xlsx').click()
    await expect(panel).toBeHidden()
    await expect(page.locator('.message-row.highlight')).toContainText('周报次日.xlsx')
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('dialog').getByLabel('搜索关键词')).toBeFocused()
    expect(errors).toEqual([])
    console.log(
      'PASS: isolated conversation files, filters, scoped search, history navigation and global search'
    )
  } finally {
    await app.close()
  }
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}
