import { expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mediaResponse } from '../src/main/core/media'
import type { Transfer } from '../src/shared/types'

/** Chromium lacks Electron schemes. Route just the synthetic image to our real handler, in memory. */
export async function checkPreview(page: Page) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-preview-'))
  const bytes = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex')
  const path = join(dir, 'synthetic.gif')
  const image: Transfer = {
    id: 'preview-test',
    name: '合成图片.gif',
    mime: 'image/gif',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    direction: 'send',
    sourcePath: path,
    localPath: '',
    state: 'complete',
    messageId: 'photo',
    senderId: 'fixture',
    speed: 0,
    progress: bytes.length,
    queued: false,
    error: '',
    receipts: []
  }
  const statuses: number[] = []
  let otherRequests = 0
  const pattern = 'https://preview.invalid/preview-test*'
  try {
    await writeFile(path, bytes)
    await page.route(pattern, async (route) => {
      if (route.request().url().includes('preview-test-other')) {
        otherRequests++
        return route.fulfill({ status: 409, body: '' })
      }
      const query = new URL(route.request().url()).search
      const response = await mediaResponse(new Request('nearlink-media://file/preview-test' + query), (id) =>
        id === image.id ? image : undefined
      )
      statuses.push(response.status)
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key] = value
      })
      return route.fulfill({
        status: response.status,
        headers,
        body: Buffer.from(await response.arrayBuffer())
      })
    })
    const restore = await page.evaluateHandle(() => {
      const target = HTMLImageElement.prototype
      const src = Object.getOwnPropertyDescriptor(target, 'src')!
      const attr = target.setAttribute
      const map = (value: string) =>
        value.replace(
          /^nearlink-media:\/\/file\/preview-test(?=-other|\?|$)/,
          'https://preview.invalid/preview-test'
        )
      Object.defineProperty(target, 'src', {
        ...src,
        set(value: string) {
          src.set!.call(this, map(value))
        }
      })
      target.setAttribute = function (name, value) {
        attr.call(this, name, name === 'src' ? map(value) : value)
      }
      return () => {
        Object.defineProperty(target, 'src', src)
        Reflect.deleteProperty(target, 'setAttribute')
      }
    })
    await page.locator('.conversation').filter({ hasText: '图片预览测试' }).click()
    const thumbnail = page.getByRole('button', { name: '预览 合成图片.gif' })
    await expect
      .poll(() => thumbnail.locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(1)
    const dialog = page.getByRole('dialog')
    const save = dialog.getByRole('button', { name: '另存为' })
    const replacement = Buffer.from(bytes)
    replacement[13] = 255
    await writeFile(path, replacement)
    await thumbnail.click()
    await expect(dialog.getByRole('alert')).toContainText('图片可能已更改')
    await expect(dialog).not.toContainText('已通过 SHA-256 校验')
    await expect(save).toBeDisabled()
    await page.keyboard.press('Escape')
    await writeFile(path, bytes)
    await thumbnail.click()
    await expect(dialog).toContainText('已通过 SHA-256 校验')
    await expect(save).toBeEnabled()
    await page.keyboard.press('Escape')
    await page.locator('.conversation').filter({ hasText: '随手记' }).click()
    await expect(thumbnail).toHaveCount(0)
    expect(statuses).toEqual([200, 409, 200])
    statuses.length = 0
    await writeFile(path, replacement)
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.locator('.conversation').filter({ hasText: '图片预览测试' }).click()
    const other = page.getByRole('button', { name: '预览 另一张.gif' })
    await expect(thumbnail).toContainText('点击重试')
    await expect(other).toContainText('点击重试')
    expect(statuses).toEqual([409])
    const beforeOther = otherRequests
    for (let i = 0; i < 2; i++) {
      await thumbnail.click()
      await expect(dialog.getByRole('alert')).toContainText('图片可能已更改')
      await expect(save).toBeDisabled()
      await page.keyboard.press('Escape')
      await expect(thumbnail).toContainText('点击重试')
    }
    const refresh = async () => {
      const n = await page.evaluate(() => {
        window.mockRefresh()
        window.mockRefresh()
        return window.mockHistory
      })
      await page.waitForFunction((n) => window.mockHistory > n, n)
    }
    await refresh()
    expect(statuses).toEqual([409, 409, 409])
    await page.getByRole('button', { name: '会话详情' }).click()
    const side = page.locator('.record-file')
    await expect(side).toContainText('合成图片.gif')
    await expect.poll(() => statuses.length).toBe(4)
    await expect(side.locator('img')).toHaveCount(0)
    await writeFile(path, bytes)
    await thumbnail.click()
    await expect(dialog).toContainText('已通过 SHA-256 校验')
    await page.keyboard.press('Escape')
    await refresh()
    const loaded = (selector: string) =>
      expect.poll(() => page.locator(selector).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)
    await loaded('[data-file="preview-test"] img')
    await loaded('.record-file img')
    await expect(thumbnail).not.toContainText('点击重试')
    await expect(other).toContainText('点击重试')
    expect(otherRequests).toBe(beforeOther)
    expect(statuses.slice(0, 5)).toEqual([409, 409, 409, 409, 200])
    // Chromium can coalesce the two identical thumbnail requests.
    expect(statuses.slice(5)).toContain(200)
    expect(statuses.length).toBeLessThanOrEqual(7)
    await page.getByLabel('查看全部文件').click()
    await expect(page.locator('.record-search')).toBeVisible()
    await loaded('.record-search .record-file img')
    await page.getByLabel('关闭搜索').click()
    await page.evaluate(() => {
      window.mockChoice = ''
      window.mockMenu = []
    })
    await page.locator('[data-file="oversized"] .file-card').click({ button: 'right' })
    await expect
      .poll(() => page.evaluate(() => window.mockMenu))
      .toContainEqual({
        id: 'copy-image',
        label: expect.stringContaining('图片过大'),
        enabled: false
      })
    await page.locator('.conversation').filter({ hasText: '随手记' }).click()
    await expect(thumbnail).toHaveCount(0)
    await page.setViewportSize({ width: 900, height: 640 })
    await restore.evaluate((fn) => fn())
    await restore.dispose()
  } finally {
    await page.unroute(pattern)
    await rm(dir, { recursive: true, force: true })
  }
}
