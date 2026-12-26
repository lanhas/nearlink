import { expect, type Page } from '@playwright/test'

/** Reuse the synthetic chat in ui-smoke. Hold the IPC promises, without reading real files. */
export async function checkPendingSend(page: Page) {
  const mock = await page.evaluateHandle(() => {
    const api = window.nearlink
    const original = { send: api.send, pasteFiles: api.pasteFiles, discardFiles: api.discardFiles }
    const calls: { id: string; text: string; tokens: string[] }[] = []
    const pending = new Map<string, (ok: boolean) => void>()
    let pasted!: () => void
    api.pasteFiles = async (files) => {
      await new Promise<void>((resolve) => (pasted = resolve))
      return original.pasteFiles(files)
    }
    api.discardFiles = async () => {}
    api.send = async (id, text, tokens) => {
      calls.push({ id, text, tokens })
      const ok = await new Promise<boolean>((resolve) => pending.set(id, resolve))
      pending.delete(id)
      if (!ok) throw new Error('模拟发送失败')
    }
    return {
      calls,
      releasePaste: () => pasted(),
      finish: (id: string, ok = true) => pending.get(id)!(ok),
      restore: () => Object.assign(api, original)
    }
  })
  const nav = (name: string) =>
    page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
  const open = (name: string) => page.locator('.conversation').filter({ hasText: name }).first().click()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = page.getByRole('button', { name: '发送消息', exact: true })
  const files = page.locator('.draft-file')
  const attach = (type: 'drop' | 'paste') =>
    page.evaluate((kind) => {
      const data = new DataTransfer()
      data.items.add(new File(['x'], 'synthetic.txt'))
      const event =
        kind === 'drop'
          ? new DragEvent('drop', { bubbles: true, dataTransfer: data, cancelable: true })
          : new ClipboardEvent('paste', { bubbles: true, clipboardData: data, cancelable: true })
      document.querySelector('.chat-body')!.dispatchEvent(event)
    }, type)
  await input.fill('发送前')
  await attach('drop')
  await expect(files).toContainText('drop.txt')
  await attach('paste')
  await send.click()
  await expect(input).toBeDisabled()
  await nav('传输')
  await nav('会话')
  await expect(send).toBeDisabled()
  await expect(input).toBeDisabled()
  await attach('drop')
  await expect(page.locator('.toast')).toContainText('正在发送')
  await page.getByLabel('关闭提示').click()
  await attach('paste')
  await expect(page.locator('.toast')).toContainText('正在发送')
  await page.getByLabel('关闭提示').click()
  await mock.evaluate((m) => m.releasePaste())
  await expect(files).toHaveCount(2)
  expect(await page.evaluate(() => window.mockAttachments)).toEqual(['drop', 'paste'])

  // A different conversation can send while the original is still pending.
  await open('随手记')
  await input.fill('另一会话')
  await send.click()
  await expect(send).toBeDisabled()
  await open('林夏')
  await expect(send).toBeDisabled()
  expect(await mock.evaluate((m) => m.calls)).toEqual([
    { id: 'chat', text: '发送前', tokens: ['mock2'] },
    { id: 'notes', text: '另一会话', tokens: [] }
  ])
  await mock.evaluate((m) => m.finish('chat'))
  await expect(input).toHaveValue('')
  await expect(files).toHaveCount(1)
  await expect(files).toContainText('paste.txt')
  await input.fill('下一条')
  await mock.evaluate((m) => m.finish('notes', false))
  await expect(page.getByRole('alert')).toContainText('模拟发送失败')
  await page.getByLabel('关闭提示').click()
  await expect(input).toHaveValue('下一条')
  await open('随手记')
  await expect(input).toHaveValue('另一会话')
  await send.click()
  await mock.evaluate((m) => m.finish('notes'))
  await expect(input).toHaveValue('')
  await open('林夏')
  await expect(input).toHaveValue('下一条')
  await input.fill('')
  await page.getByLabel('移除附件').click()
  await mock.evaluate((m) => {
    m.restore()
  })
  await mock.dispose()
}

export async function checkCurrentNotification(page: Page) {
  await page.keyboard.press('Control+k')
  await page.getByLabel('搜索关键词').fill('批注')
  await page.locator('.search-result').click()
  await expect(page.locator('.message-row')).toHaveCount(2)
  await expect(page.locator('.latest-button')).toBeVisible()
  await page.keyboard.press('Control+f')
  await expect(page.locator('.record-search')).toBeVisible()
  await page.evaluate(() => {
    window.mockReads = []
    window.mockNextMessage()
    window.mockRefresh()
    window.notifyChat('chat')
  })
  await expect(page.locator('.record-search')).toHaveCount(0)
  await expect(page.locator('#message-added11')).toBeInViewport()
  await expect(page.locator('.latest-button')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.mockReads.at(-1))).toEqual({ id: 'chat', through: 11 })
  // Without a pinned result, a notification must still leave a scrolled-up position.
  await page.locator('.chat-scroll').evaluate((el) => (el.scrollTop = 0))
  await expect(page.locator('.latest-button')).toBeVisible()
  await page.evaluate(() => window.notifyChat('chat'))
  await expect(page.locator('.latest-button')).toHaveCount(0)
  await expect(page.locator('#message-added11')).toBeInViewport()
}
