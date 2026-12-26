// Run against the built renderer with Playwright Chromium. No Electron, real clipboard, LAN or user data.
import { chromium, expect } from '@playwright/test'
import { join } from 'node:path'
import { checkLoadedTransfers } from './ui-history'
import { checkPreview } from './ui-preview'
import { checkCurrentNotification, checkPendingSend } from './ui-drafts'
import {
  checkOpeningAndDrag,
  checkShareReturn,
  checkSyncCard,
  checkPermissionAndDialogs
} from './ui-guard-cases'
import type { MenuItem, NearlinkAPI } from '../src/shared/types'

declare global {
  interface Window {
    mockCopy: string
    mockChoice: string
    mockFail: boolean
    mockMenu: MenuItem[]
    mockMissing: boolean
    openUpdate: () => void
    mockOnline: boolean
    mockReorder: boolean
    mockReads: { id: string; through: number }[]
    mockRefresh: () => void
    mockLists: string[]
    mockHistory: number
    mockRemoveB: boolean
    mockWritable: boolean
    mockReview: boolean
    mockHold: boolean
    mockSaves: number
    mockRelease?: () => void
    mockFilesChanged: () => void
    mockShareRequests: string[]
    mockNextMessage: () => void
    mockAttachments: string[]
    notifyChat: (id: string) => void
    mockPositions: number[]
    mockMenuPanel: (id: string) => void
  }
}

const browser = await chromium.launch({ executablePath: process.env.NEARLINK_TEST_CHROMIUM })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale: 'zh-CN' })
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', (error) => {
    console.error(error.message)
    errors.push(error.message)
  })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (
      url.origin !== 'https://preview.invalid' ||
      !/^\/(?:index\.html|assets\/[\w.-]+\.(?:js|css))$/.test(url.pathname)
    )
      return route.abort()
    return route.fulfill({ path: join('out/renderer', url.pathname) })
  })
  // tsx names local functions with a helper outside the serialized browser context.
  await page.addInitScript({ content: 'window.__name = (fn) => fn' })
  await page.addInitScript(() => {
    const me = {
      id: 'a'.repeat(64),
      name: '方舟',
      deviceName: '工作电脑',
      avatar: '',
      color: '#427661',
      platform: 'darwin',
      status: ''
    }
    const peer = {
      ...me,
      id: 'b'.repeat(64),
      name: '林夏',
      deviceName: '书房电脑',
      platform: 'win32',
      color: '#5477aa',
      online: true,
      lastSeen: Date.now(),
      host: '192.0.2.2',
      port: 45876
    }
    const start = new Date().setHours(9, 30, 0, 0)
    const file = {
      id: 'file1',
      name: '项目进度.xlsx',
      size: 213000,
      mime: 'application/octet-stream',
      direction: 'send',
      state: 'complete',
      senderId: me.id,
      receipts: [],
      error: ''
    }
    const messages = [
      '昨天的文档看过了吗？',
      '看过了，稍后把批注发给你。',
      '还有一处需要确认。\n第二行是补充说明。',
      '我先把表格发过来。',
      '收到。请把最新版放在共享文件夹里。',
      '好的，链接也在这里 https://example.test/docs'
    ].map((text, i) => ({
      text,
      seq: i + 1,
      id: 'm' + i,
      conversationId: 'chat',
      senderId: i === 0 || i === 4 ? peer.id : me.id,
      createdAt: start + i * 29000,
      delivery: 'sent',
      recipients: 1,
      delivered: 1,
      attachments: i === 3 ? [file] : []
    }))
    const groups = ['1', '2'].map((n) => ({
      id: 'group:12345678-1234-4123-8123-12345678900' + n,
      kind: 'group',
      title: '项目组',
      members: [me.id, peer.id],
      createdBy: me.id,
      createdAt: start,
      updatedAt: start,
      unread: 0,
      lastText: ''
    }))
    const docs = [0, 1, 2, 3].map((i) => ({
      ...messages[1],
      id: 'att' + i,
      conversationId: 'attachments',
      text: i === 3 ? '下面是附件' : '',
      seq: i + 1,
      createdAt: start + i * 1000,
      attachments: [0, 1].map((n) => ({ ...file, id: 'f' + i + n, name: '预算表-' + i + n + '.xlsx' }))
    }))
    const large = Array.from({ length: 110 }, (_, i) => ({
      ...messages[1],
      seq: i + 1,
      conversationId: 'long',
      id: 'long' + i,
      createdAt: start + i * 1000,
      text: i < 92 ? '消息 ' + i : '超长文本'.repeat(14500)
    }))
    const picture = { ...file, id: 'preview-test', name: '合成图片.gif', mime: 'image/gif', size: 35 }
    const unavailable = { ...picture, id: 'preview-test-other', name: '另一张.gif' }
    const oversized = { ...picture, id: 'oversized', name: '超大图.gif', size: 50 * 1024 * 1024 + 1 }
    const pictureMessage = {
      ...messages[1],
      id: 'photo',
      conversationId: 'picture',
      attachments: [picture, unavailable, oversized]
    }
    const chats = [
      { ...groups[0], id: 'picture', title: '图片预览测试' },
      { ...groups[0], id: 'long', title: '长对话测试' },
      ...groups,
      { ...groups[0], id: 'attachments', title: '附件布局测试' },
      {
        id: 'notes',
        kind: 'self',
        title: '随手记',
        members: [me.id],
        lastText: '',
        updatedAt: start,
        unread: 0
      },
      {
        id: 'chat',
        kind: 'direct',
        title: peer.name,
        members: [me.id, peer.id],
        lastText: messages.at(-1)!.text,
        lastSenderId: me.id,
        lastSeq: 6,
        updatedAt: start + 145000,
        unread: 0
      }
    ]
    const listen = () => () => {}
    const changes = new Set<() => void>()
    const fileChanges = new Set<() => void>()
    const state = Object.assign(window, {
      mockAttachments: [] as string[],
      mockPositions: [] as number[],
      mockOnline: true,
      mockReorder: false,
      mockLists: [] as string[],
      mockReads: [] as { id: string; through: number }[],
      mockHistory: 0,
      mockSaves: 0,
      mockHold: false,
      mockRemoveB: false,
      mockWritable: false,
      mockReview: false,
      mockFilesChanged: () => fileChanges.forEach((fn) => fn()),
      mockShareRequests: [] as string[],
      mockNextMessage: () => {
        const seq = messages.length + 1
        messages.push({
          ...messages[0],
          id: 'added' + seq,
          seq,
          text: '遮挡期间的合成记录',
          createdAt: start + seq * 29000
        })
      },
      mockRefresh: () => changes.forEach((fn) => fn()),
      mockCopy: '',
      mockMenu: [] as MenuItem[],
      mockChoice: '',
      mockMissing: false,
      mockFail: false
    })
    window.nearlink = {
      platform: 'darwin',
      snapshot: async () => ({
        profile: me,
        peers: [
          ...(window.mockRemoveB ? [] : [{ ...peer, online: window.mockOnline }]),
          { ...peer, id: 'c'.repeat(64), name: '小陈', deviceName: 'A 电脑', host: '192.0.2.3' }
        ],
        addresses: [],
        port: 45876,
        conversations: chats,
        transfers: [{ ...file, receipts: [{ peerId: peer.id, state: 'transferring', progress: 101000 }] }],
        transferStats: { sent: 1, active: 1, received: 0, receivedBytes: 0, pending: 0, queued: 0 },
        version: '0.3.0',
        preferences: { appearance: 'system', notifications: true },
        dataPath: '/demo/nearlink'
      }),
      transferStates: async (_id: string, ids: string[]) =>
        [file, ...pictureMessage.attachments, ...docs.flatMap((d) => d.attachments)].filter((f) =>
          ids.includes(f.id)
        ),
      history: async (id: string, before = Infinity) => {
        window.mockHistory++
        const result = {
          messages: [...messages, ...docs, ...large, pictureMessage].filter(
            (m) => m.conversationId === id && m.seq < before
          ),
          transfers: [file, ...pictureMessage.attachments, ...docs.flatMap((d) => d.attachments)]
        }
        if (id === 'chat' && window.mockHold) {
          window.mockHold = false
          await new Promise<void>((resolve) => {
            window.mockRelease = resolve
          })
        }
        return result
      },
      read: async (id: string, through: number) => {
        window.mockReads.push({ id, through })
        const el = document.querySelector('.chat-scroll')!
        window.mockPositions.push(el.scrollHeight - el.scrollTop - el.clientHeight)
      },
      onChange: (fn: () => void) => {
        changes.add(fn)
        return () => changes.delete(fn)
      },
      onOpenPanel: (open: (panel: string) => void) => {
        window.openUpdate = () => open('updates')
        window.mockMenuPanel = open
        return () => {}
      },
      onOpenConversation: (fn: (id: string) => void) => {
        window.notifyChat = fn
        return () => {}
      },
      pastedFiles: () => true,
      pasteFiles: async () => {
        window.mockAttachments.push('paste')
        return [{ token: 'mock1', name: 'paste.txt', mime: 'text/plain', size: 1 }]
      },
      dropFiles: async () => {
        window.mockAttachments.push('drop')
        return [{ token: 'mock2', name: 'drop.txt', mime: 'text/plain', size: 1 }]
      },
      onUpdate: listen,
      updateState: async () => ({
        status: 'installing',
        currentVersion: '0.3.0',
        downloaded: true,
        installMode: 'package'
      }),
      files: {
        onChange: (fn: () => void) => {
          fileChanges.add(fn)
          return () => fileChanges.delete(fn)
        },
        state: async () => ({
          shares: [],
          pairs: [
            {
              id: 'p',
              name: '资料同步',
              revision: '1'.repeat(64),
              peerId: peer.id,
              share: 'r',
              shareName: '资料',
              remotePath: '',
              localPath: '/demo',
              direction: 'pull',
              excludes: []
            }
          ],
          jobs: window.mockReview
            ? [
                {
                  id: 'review-1',
                  kind: 'sync',
                  title: '模拟待确认任务',
                  peerId: peer.id,
                  pairId: 'p',
                  direction: 'pull',
                  state: 'review',
                  files: 0,
                  bytes: 0,
                  errors: [],
                  changes: [],
                  review: {
                    first: true,
                    copies: 0,
                    bytes: 0,
                    deletes: 0,
                    mkdirs: 0,
                    conflicts: 0,
                    changes: [],
                    skipped: []
                  }
                }
              ]
            : [],
          roots: [{ id: 'home', name: '本机', path: '/demo', fixed: true }],
          defaultExcludes: []
        }),
        savePair: async () => {
          window.mockSaves++
          throw new Error('Unexpected attempt to save the simulated configuration')
        },
        addRoot: async () => ({ id: 'home', name: '本机', path: '/demo', fixed: true }),
        list: async ({ share }: { share?: string }) => {
          if (share) window.mockLists.push(share)
          return ['春季预算.xlsx', '会议纪要.pdf'].map((name) => ({
            name,
            size: 12144,
            mtime: start,
            dir: false
          }))
        },
        shares: async (id: string) => {
          window.mockShareRequests.push(id)
          if (id === 'c'.repeat(64)) return [{ id: 'a-only', name: 'A 资料', access: 'write' }]
          return window.mockMissing
            ? [{ id: 'w', name: '项目', access: 'write' }]
            : window.mockReorder
              ? [
                  { id: 'w', name: '项目', access: 'write' },
                  { id: 'r', name: '资料', access: window.mockWritable ? 'write' : 'read' }
                ]
              : [
                  { id: 'r', name: '资料', access: window.mockWritable ? 'write' : 'read' },
                  { id: 'w', name: '项目', access: 'write' }
                ]
        }
      },
      copy: async (text: string) => {
        if (state.mockFail) throw new Error('模拟复制失败')
        state.mockCopy = text
      },
      menu: async (items: MenuItem[]) => {
        state.mockMenu = items
        return state.mockChoice
      },
      search: async (query: string) =>
        query === '无此正文'
          ? []
          : [
              {
                ...messages[1],
                conversationTitle: '测试',
                text: '长'.repeat(1000) + query + '尾',
                attachments: [{ ...file, name: 'F'.repeat(205) + query }]
              }
            ],
      searchConversation: async (request: { conversationId: string; query: string; tab: string }) => ({
        results:
          request.conversationId === 'picture'
            ? [{ ...pictureMessage, attachments: [picture] }]
            : request.query
              ? [
                  {
                    ...messages[1],
                    text: '测'.repeat(300) + request.query,
                    attachments: [{ ...file, name: request.query + '.xlsx' }]
                  }
                ]
              : [],
        hasMore: false
      })
    } as unknown as NearlinkAPI
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      if (msg.location().url.startsWith('https://preview.invalid/preview-test') && msg.text().includes('409'))
        return
      console.error(msg.location().url, msg.text())
    }
  })
  await page.goto('https://preview.invalid/index.html')
  const openChat = async (title: string) =>
    page.locator('.conversation').filter({ hasText: title }).first().click()
  const nextFrame = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    )
  const refreshChat = async () => {
    const before = await page.evaluate(() => {
      const before = window.mockHistory
      window.mockRefresh()
      window.dispatchEvent(new Event('focus'))
      return before
    })
    await page.waitForFunction((previous) => window.mockHistory > previous, before)
    await nextFrame()
  }
  await openChat('林夏')
  await expect(page.locator('.message-row')).toHaveCount(6)
  const metrics = await page.locator('.message-text').evaluateAll((nodes) => {
    const boxes = nodes.map((n) => n.getBoundingClientRect())
    return {
      ids: nodes.map((n) => n.closest('article')?.id),
      gap: boxes[2].top - boxes[1].bottom,
      lineHeight: getComputedStyle(nodes[2]).lineHeight,
      multilineHeight: boxes[2].height,
      color: getComputedStyle(nodes[1]).backgroundColor
    }
  })
  console.log(metrics)
  await expect(page.locator('.message-gutter').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(page.locator('#message-m3 .message-text')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const chat = page.locator('.chat-main')
  await chat.screenshot({ path: '.smoke/chat-layout.png' })
  expect(new Set(metrics.ids).size).toBe(6)
  expect(metrics.gap).toBeGreaterThanOrEqual(8)
  expect(metrics.color).not.toBe('rgba(0, 0, 0, 0)')
  const first = page.locator('#message-m1')
  await first.locator('.message-text').hover()
  const copy = first.getByRole('button', { name: '复制本条文字' })
  await expect(copy).toHaveCSS('pointer-events', 'auto')
  await copy.click()
  await expect(first.getByRole('status')).toHaveText('已复制')
  expect(await page.evaluate(() => window.mockCopy)).toBe('看过了，稍后把批注发给你。')
  await chat.screenshot({ path: '.smoke/chat-copy.png' })
  // A reverse selection may start on the following row. Neither metadata nor controls should leak.
  const selected = await page.evaluate(() => {
    const a = document.querySelector('#message-m1 .message-text')!.firstChild!
    const b = document.querySelector('#message-m2 .message-text')!.firstChild!
    window.getSelection()!.setBaseAndExtent(b, 4, a, 4)
    const data = new DataTransfer()
    a.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
    window.mockChoice = 'copy-selection'
    a.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    return data.getData('text/plain')
  })
  expect(selected).toBe('稍后把批注发给你。\n还有一处')
  await expect.poll(() => page.evaluate(() => window.mockCopy)).toBe(selected)
  await page.evaluate(() => {
    window.getSelection()!.removeAllRanges()
    window.mockChoice = 'copy-name'
  })
  const card = page.locator('#message-m3 .file-info')
  await card.click({ button: 'right' })
  expect(await page.evaluate(() => window.mockMenu)).toContainEqual({ id: 'copy-name', label: '复制文件名' })
  await expect.poll(() => page.evaluate(() => window.mockCopy)).toBe('项目进度.xlsx')
  await page.evaluate(() => {
    window.mockChoice = 'forward'
  })
  await card.click({ button: 'right' })
  const dialog = page.getByRole('dialog')
  const twins = dialog.locator('.forward-target').filter({ hasText: '项目组' })
  await expect(twins).toHaveCount(2)
  const identifiers = await twins.locator('.forward-identity code').allTextContents()
  expect(new Set(identifiers).size).toBe(2)
  const countReads = () => page.evaluate(() => window.mockReads.length)
  const initialReads = await countReads()
  await page.evaluate(() => window.mockNextMessage())
  await refreshChat()
  await expect(page.locator('#message-added7')).toBeAttached()
  expect(await countReads()).toBe(initialReads)
  for (const i of [0, 1]) {
    await twins.nth(i).click()
    await expect(dialog.locator('.forward-recipient code')).toHaveText(identifiers[i])
    await expect(dialog.locator('.forward-recipient')).toContainText('林夏')
    await refreshChat()
    expect(await countReads()).toBe(initialReads)
    await dialog.getByText('重新选择').click()
  }
  await dialog.locator('.forward-target').filter({ hasText: '随手记' }).click()
  await dialog.locator('.forward-recipient').evaluate((el) => {
    const data = new DataTransfer()
    data.items.add(new File(['x'], 'test.txt', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    el.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: data }))
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
  })
  await nextFrame()
  expect(await page.evaluate(() => window.mockAttachments)).toEqual([])
  await expect(page.locator('.draft-file,.drop-overlay')).toHaveCount(0)
  await expect(dialog).toContainText('转发给「随手记」')
  await expect(dialog).toContainText('项目进度.xlsx')
  await expect(dialog).toContainText('我先把表格发过来。')
  await dialog.getByRole('button', { name: '重新选择' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect.poll(countReads).toBeGreaterThan(initialReads)
  expect(await page.evaluate(() => window.mockReads.at(-1))).toEqual({ id: 'chat', through: 7 })
  await page.evaluate(() => {
    window.mockFail = true
  })
  await first.locator('.message-text').hover()
  await copy.click()
  await expect(page.getByRole('alert')).toContainText('模拟复制失败')
  await page.getByLabel('关闭提示').click()
  const nav = (name: string) =>
    page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true }).click()
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.fill('留在内存的模拟草稿')
  await page.locator('.conversation').filter({ hasText: '随手记' }).click()
  await expect(page.locator('.draft-label')).toHaveText('草稿')
  await page.locator('.conversation').filter({ hasText: '林夏' }).click()
  await expect(composer).toHaveValue('留在内存的模拟草稿')
  await composer.fill('')
  await composer.focus()
  await page.keyboard.press('Control+k')
  const globalQuery = dialog.getByLabel('搜索关键词')
  await globalQuery.fill('表格')
  await expect(dialog.locator('.search-result')).toHaveCount(1)
  await globalQuery.fill('无此正文')
  await globalQuery.press('Enter')
  await expect(dialog).toContainText('没有找到相关消息')
  const longQuery = '命中'.repeat(80)
  const checkMark = async () => {
    const marks = page.locator('mark')
    await expect(marks.first()).toHaveText(longQuery)
    const visible = await marks.evaluateAll((nodes) =>
      nodes.every((node) => {
        const rect = node.getBoundingClientRect(),
          parent = node.parentElement!.getBoundingClientRect()
        return rect.bottom <= parent.bottom + 2 && rect.right <= parent.right + 2
      })
    )
    expect(visible).toBe(true)
  }
  await globalQuery.fill(longQuery)
  await checkMark()
  await page.keyboard.press('Escape')
  await expect(composer).toBeFocused()
  await nav('个人资料')
  await dialog.getByLabel('简介').fill('未保存的模拟简介')
  await page.keyboard.press('Control+k')
  await expect(dialog.getByLabel('简介')).toHaveValue('未保存的模拟简介')
  const beforeNotification = await countReads()
  await page.evaluate(() => window.notifyChat('attachments'))
  await nextFrame()
  await expect(dialog.getByLabel('简介')).toBeFocused()
  await page.keyboard.type('X')
  await expect(dialog.getByLabel('简介')).toHaveValue('未保存的模拟简介X')
  await expect(page.locator('.composer textarea')).toHaveValue('')
  for (const key of ['Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  }
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(page.locator('.chat-header')).toContainText('附件布局测试')
  await expect
    .poll(() => page.evaluate((n) => window.mockReads[n], beforeNotification))
    .toEqual({ id: 'attachments', through: 4 })
  await nav('个人资料')
  await dialog.getByLabel('简介').fill('仅在弹窗中')
  await page.evaluate(() => window.mockMenuPanel('settings'))
  await nextFrame()
  await expect(dialog.getByLabel('简介')).toHaveValue('仅在弹窗中')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog.locator('h2')).toHaveText('设置')
  await page.keyboard.press('Escape')
  // The first three rows each contain two files. The last combines a caption and files.
  await expect(page.locator('.attachment')).toHaveCount(8)
  for (const [width, height, scheme] of [
    [1280, 880, 'light'],
    [900, 640, 'dark']
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme: scheme })
    await page
      .locator(width === 1280 ? '#message-att0' : '#message-att3')
      .evaluate((el, first) => el.scrollIntoView({ block: first ? 'start' : 'end' }), width === 1280)
    await nextFrame()
    const gaps = await page
      .locator('.attachment')
      .evaluateAll((nodes) =>
        nodes
          .map((n) => n.getBoundingClientRect())
          .map((box, i, all) => (i ? box.top - all[i - 1].bottom : 0))
      )
    console.log({ width, attachmentGaps: gaps.slice(1, 6) })
    expect(Math.min(gaps[2], gaps[4])).toBeGreaterThanOrEqual(Math.max(gaps[1], gaps[3], gaps[5]) + 6)
    expect(gaps[1]).toBeGreaterThanOrEqual(3)
    await expect(page.locator('.message-body.bundle')).toHaveCount(4)
    await expect(page.locator('#message-att3 .message-body')).toContainText('下面是附件')
    await chat.screenshot({ path: '.smoke/attachments-' + width + '.png', animations: 'disabled' })
  }
  await page.evaluate(() => {
    window.mockChoice = ''
  })
  await page.locator('#message-att0 .file-info').first().click({ button: 'right' })
  await expect
    .poll(() => page.evaluate(() => window.mockMenu.at(-1)))
    .toEqual({ id: 'delete', label: '删除整条消息（含 2 个附件）' })
  expect(
    await page.evaluate(() => {
      const a = document.querySelector('#message-att2 .file-info strong')!.firstChild!
      const b = document.querySelector('#message-att3 .message-text')!.firstChild!
      window.getSelection()!.setBaseAndExtent(a, 0, b, 3)
      const data = new DataTransfer()
      a.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
      return data.getData('text/plain')
    })
  ).toBe('预算表-20.xlsx\n预算表-21.xlsx\n下面是')
  await openChat('长对话测试')
  await expect(page.locator('#message-long109')).toBeAttached()
  const length = await page.evaluate(() => {
    const a = document.querySelector('#message-long108 .message-text')!.firstChild!
    const b = document.querySelector('#message-long109 .message-text')!.firstChild!
    window.getSelection()!.setBaseAndExtent(a, 0, b, b.textContent!.length)
    const data = new DataTransfer()
    a.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
    window.mockFail = false
    window.mockChoice = 'copy-selection'
    a.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    return data.getData('text/plain').length
  })
  expect(length).toBe(116001)
  await expect.poll(() => page.evaluate(() => window.mockCopy.length)).toBe(length)
  await expect(page.locator('.toast')).toContainText('已复制')
  await expect(page.locator('.toast')).toBeInViewport()
  // A selection beyond the shared cap must fail via either entry point, without copying a prefix.
  const oversized = await page.evaluate(() => {
    const a = document.querySelector('#message-long92 .message-text')!.firstChild!
    const b = document.querySelector('#message-long109 .message-text')!.firstChild!
    window.getSelection()!.setBaseAndExtent(a, 0, b, b.textContent!.length)
    const data = new DataTransfer()
    const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data })
    a.dispatchEvent(event)
    return { prevented: event.defaultPrevented, copied: data.getData('text/plain').length }
  })
  expect(oversized).toEqual({ prevented: true, copied: 0 })
  await expect(page.getByRole('alert')).toContainText('分段复制')
  await page.getByLabel('关闭提示').click()
  await page.locator('#message-long92 .message-text').dispatchEvent('contextmenu')
  await expect(page.getByRole('alert')).toContainText('分段复制')
  expect(await page.evaluate(() => window.mockCopy.length)).toBe(length)
  await page.evaluate(() => window.getSelection()!.removeAllRanges())
  const scroll = page.locator('.chat-scroll')
  await scroll.evaluate((el) => (el.scrollTop = 0))
  const latest = page.getByRole('button', { name: /回到最新/ })
  await expect(latest).toBeVisible()
  await page.evaluate(() => (window.mockPositions = []))
  await latest.click()
  await expect.poll(() => page.evaluate(() => window.mockPositions.length)).toBeGreaterThan(0)
  expect(await page.evaluate(() => Math.max(...window.mockPositions))).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => window.mockReads.at(-1))).toEqual({ id: 'long', through: 110 })
  await openChat('林夏')
  await expect(first).toBeVisible()
  await page.setViewportSize({ width: 900, height: 640 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(chat.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true)
  await chat.screenshot({ path: '.smoke/chat-dark.png' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.keyboard.press('Control+f')
  const drawer = page.locator('.record-search')
  await expect(drawer).toBeVisible()
  const beforeDrawer = await countReads()
  await page.evaluate(() => window.mockNextMessage())
  await refreshChat()
  await expect(page.locator('#message-added8')).toBeAttached()
  expect(await countReads()).toBe(beforeDrawer)
  await drawer.getByLabel('搜索当前会话').fill(longQuery)
  await checkMark()
  await drawer.getByRole('tab', { name: '文件', exact: true }).click()
  await checkMark()
  await page.getByLabel('关闭搜索').click()
  await expect.poll(countReads).toBeGreaterThan(beforeDrawer)
  expect(await page.evaluate(() => window.mockReads.at(-1))).toEqual({ id: 'chat', through: 8 })
  await checkOpeningAndDrag(page)
  await checkPendingSend(page)
  await checkCurrentNotification(page)
  await checkPreview(page)
  await checkLoadedTransfers(page)
  await nav('设备')
  await expect(page.locator('.page-head')).toContainText('未检测到局域网地址')
  await page.getByRole('searchbox', { name: '搜索设备' }).fill('192.0.2.2')
  await expect(page.locator('.device-card')).toHaveCount(1)
  await page.getByRole('radio', { name: '离线', exact: true }).click()
  await expect(page.locator('.device-card')).toHaveCount(0)
  await expect(page.locator('.page-main').evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(
    true
  )
  await nav('传输')
  await expect(page.getByLabel('传输统计').locator('strong').first()).toHaveText('1')
  await page.getByRole('searchbox', { name: '搜索传输记录' }).fill('进度')
  await expect(page.locator('.transfer-list-item')).toHaveCount(1)
  await page.getByRole('tab', { name: /已完成/ }).click()
  await expect(page.locator('.transfer-list-item')).toHaveCount(0)
  await page.getByRole('tab', { name: /待接收与进行中/ }).click()
  await expect(page.locator('.transfer-list-item')).toHaveCount(1)
  await page.getByRole('radio', { name: '接收', exact: true }).click()
  await expect(page.locator('.transfer-list-item')).toHaveCount(0)
  await expect(page.locator('.page-main').evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(
    true
  )
  // Legacy single-target storage, before per-device target memory was added.
  await page.evaluate(() =>
    localStorage.setItem(
      'nearlink-files',
      JSON.stringify({ tab: 'browse', remote: { peer: 'b'.repeat(64), share: 'r', path: 'original' } })
    )
  )
  await nav('文件')
  const remote = page.locator('.pane.remote')
  const local = page.locator('.pane.local')
  const device = remote.getByLabel('设备', { exact: true })
  const share = remote.getByLabel('共享文件夹', { exact: true })
  const upload = page.locator('.bridge-button').filter({ hasText: '上传' })
  const setup = page.locator('.bridge-button').filter({ hasText: '设为同步' })
  const chosen = 'b'.repeat(64)
  await expect(device).toHaveValue(chosen)
  await expect(share).toHaveValue('r')
  await expect(setup).toBeEnabled()
  // Dispatch change with the same value explicitly, before ever leaving device B.
  await device.selectOption(chosen)
  await nextFrame()
  await expect(share).toHaveValue('r')
  await expect(share).toBeEnabled()
  await expect(setup).toBeEnabled()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nearlink-files')!).remote)).toEqual({
    peer: chosen,
    share: 'r',
    path: 'original'
  })
  await device.selectOption('c'.repeat(64))
  await expect(device).toHaveValue('c'.repeat(64))
  await expect(share).toHaveValue('a-only')
  await device.selectOption(chosen)
  await expect(device).toHaveValue(chosen)
  await expect(share).toHaveValue('r')
  await expect(remote.locator('.file-rows [role=row]')).toHaveCount(2)
  await remote.getByRole('grid').focus()
  await page.keyboard.press('Control+a')
  await expect(page.locator('.bridge-button').filter({ hasText: '下载' })).toBeEnabled()
  await page.keyboard.press('Control+f')
  const filter = remote.getByRole('searchbox')
  await expect(filter).toBeFocused()
  await filter.fill('XLSX')
  await expect(remote.locator('.file-rows [role=row]')).toHaveCount(1)
  await expect(page.locator('.pane.local .file-rows [role=row]')).toHaveCount(2)
  await expect(remote.locator('.pane-foot')).toContainText('已选 1 项')
  await page.screenshot({ path: '.smoke/files-filtered.png' })
  await filter.fill('no-result')
  await expect(page.locator('.bridge-button').filter({ hasText: '下载' })).toBeDisabled()
  await filter.press('Escape')
  await expect(filter).toHaveValue('')
  await page.locator('.bridge-button').filter({ hasText: '设为同步' }).click()
  await expect(dialog.getByRole('button', { name: '保存' })).toBeDisabled()
  await dialog.getByRole('radio', { name: /书房电脑 → 本机/ }).click()
  await expect(dialog.getByRole('button', { name: '保存' })).toBeEnabled()
  const subfolder = dialog.getByPlaceholder(/留空表示整个/)
  await expect(subfolder).toHaveValue('original')
  await subfolder.fill('sub')
  await dialog.getByLabel('对方设备').selectOption(chosen)
  await dialog.getByLabel('对方共享的文件夹').selectOption('r')
  await expect(subfolder).toHaveValue('sub')
  await dialog.getByRole('button', { name: '取消' }).click()
  const syncTab = page.getByRole('radio', { name: '文件夹同步' })
  const browse = page.getByRole('radio', { name: '浏览与传输' })
  await syncTab.click()
  await expect(page.locator('.pair-card').getByRole('radio', { name: '本机 → 书房电脑' })).toBeDisabled()
  await browse.click()
  await expect(setup).toBeEnabled()
  await page.evaluate(() => {
    window.mockMissing = true
  })
  await page.locator('.bridge-button').filter({ hasText: '设为同步' }).click()
  await expect(dialog).toContainText('原共享文件夹已不可用')
  await expect(dialog.getByRole('button', { name: '保存' })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消' }).click()
  // Recover the original share, then reconnect *only* the chosen device while the second one remains online.
  await page.evaluate(() => {
    window.mockMissing = false
    window.mockReorder = true
  })
  await remote.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(share).toHaveValue('r')
  await expect(setup).toBeEnabled()
  await local.locator('.file-rows [role=row]').first().click()
  await expect(local.locator('.pane-foot')).toContainText('已选 1')
  await page.evaluate(() => {
    window.mockLists = []
    window.mockOnline = false
    window.mockRefresh()
  })
  await expect(remote).toContainText('书房电脑 不在线')
  await expect(device).toHaveValue(chosen)
  await expect(device.locator('option[value="' + 'c'.repeat(64) + '"]')).toHaveText('A 电脑')
  await expect(upload).toBeDisabled()
  await page.evaluate(() => {
    window.mockMissing = true
    window.mockOnline = true
    window.mockRefresh()
  })
  await expect(remote).toContainText('原共享文件夹不可用')
  await expect(device).toHaveValue(chosen)
  await expect(share).toHaveValue('')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nearlink-files')!).remote.share)).toBe(
    'r'
  )
  await expect(local.locator('.pane-foot')).not.toContainText('已选')
  await expect(upload).toBeDisabled()
  await expect(setup).toBeDisabled()
  expect(await page.evaluate(() => window.mockLists)).not.toContain('w')
  await checkShareReturn(page)
  await share.selectOption('w')
  await expect(share).toHaveValue('w')
  await expect(setup).toBeEnabled()
  await expect(upload).toBeDisabled()
  await local.locator('.file-rows [role=row]').first().click()
  await expect(upload).toBeEnabled()
  await checkSyncCard(page)
  await checkPermissionAndDialogs(page)
  await nav('会话')
  await openChat('林夏')
  await composer.focus()
  await page.evaluate(() => window.openUpdate())
  await expect(dialog).toContainText('正在安装')
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await page.keyboard.type('Z')
  for (const key of ['Tab', 'Shift+Tab', 'Tab']) {
    await page.keyboard.press(key)
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  }
  await expect(page.locator('.composer textarea')).toHaveValue('')
  expect(errors).toEqual([])
  console.log(
    'PASS: isolated renderer — history, overlays, copy, image verification, search, recipients, device targets and permissions'
  )
} finally {
  await browser.close()
}
