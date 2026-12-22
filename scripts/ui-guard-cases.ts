// These cases use the synthetic page constructed by ui-smoke.ts, without any Electron APIs.
import { expect, type Page } from '@playwright/test'

const chosen = 'b'.repeat(64)
const other = 'c'.repeat(64)
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true }).click()
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  )

export async function checkOpeningAndDrag(page: Page) {
  const open = (name: string) => page.locator('.conversation').filter({ hasText: name }).first().click()
  const hold = async () => {
    await open('随手记')
    await expect(page.locator('.chat-empty')).toBeVisible()
    await page.evaluate(() => {
      window.mockRelease = undefined
      window.mockHold = true
    })
    await open('林夏')
    await page.waitForFunction(() => Boolean(window.mockRelease))
    return page.evaluate(() => window.mockHistory)
  }
  // Only the held request sees the old six records. A burst must schedule one more fetch by itself.
  const n = await hold()
  await page.evaluate(() => {
    window.mockNextMessage()
    window.mockRefresh()
    window.mockRefresh()
  })
  await frames(page)
  expect(await page.evaluate(() => window.mockHistory)).toBe(n)
  await page.evaluate(() => window.mockRelease!())
  await expect(page.locator('#message-added9')).toBeAttached()
  await expect(page.locator('.message-row')).toHaveCount(9)
  expect(await page.evaluate(() => window.mockHistory)).toBe(n + 1)
  // A delayed result and a queued refresh must not replace a subsequent conversation.
  await hold()
  await page.evaluate(() => window.mockRefresh())
  await open('附件布局测试')
  await expect(page.locator('#message-att3')).toBeAttached()
  await page.evaluate(() => window.mockRelease!())
  await frames(page)
  await expect(page.locator('#message-added9')).toHaveCount(0)
  await open('林夏')
  await expect(page.locator('#message-added9')).toBeAttached()

  await page.evaluate(() => {
    const data = new DataTransfer()
    data.items.add(new File(['x'], 'synthetic.txt'))
    document
      .querySelector('.chat-body')!
      .dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: data, cancelable: true }))
  })
  await expect(page.locator('.drop-overlay')).toBeVisible()
  await page.evaluate(() => {
    window.mockReads = []
    window.mockNextMessage()
    window.mockRefresh()
  })
  await expect(page.locator('#message-added10')).toBeAttached()
  await frames(page)
  expect(await page.evaluate(() => window.mockReads)).toEqual([])
  await page.evaluate(() =>
    document.querySelector('.chat-body')!.dispatchEvent(new DragEvent('dragleave', { bubbles: true }))
  )
  await expect(page.locator('.drop-overlay')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.mockReads.at(-1))).toEqual({ id: 'chat', through: 10 })
  expect(await page.evaluate(() => window.mockAttachments)).toEqual([])
}

export async function checkShareReturn(page: Page) {
  // No share named "w" has been selected on either device up to the explicit re-selection below.
  const remote = page.locator('.pane.remote')
  const device = remote.getByLabel('设备', { exact: true })
  const share = remote.getByLabel('共享文件夹', { exact: true })
  const dialog = page.getByRole('dialog')
  const formDevice = dialog.getByLabel('对方设备')
  const formShare = dialog.getByLabel('对方共享的文件夹')
  const path = dialog.getByPlaceholder(/留空表示整个/)
  const save = dialog.getByRole('button', { name: '保存' })
  const browse = page.getByRole('radio', { name: '浏览与传输' })
  const setup = page.locator('.bridge-button').filter({ hasText: '设为同步' })
  const upload = page.locator('.bridge-button').filter({ hasText: '上传' })
  const openForm = async () => {
    await page.getByRole('radio', { name: '文件夹同步' }).click()
    await page.getByRole('button', { name: '新建同步' }).first().click()
    await dialog.getByRole('button', { name: '选择…', exact: true }).click()
    await expect(dialog.locator('.path-picker code')).toHaveText('/demo')
  }
  const invalidForm = async () => {
    await expect(formDevice).toHaveValue(chosen)
    await expect(dialog).toContainText('原共享文件夹已不可用')
    await expect(formShare).toHaveValue('')
    await expect(path).toHaveValue('original')
    await expect(save).toBeDisabled()
  }
  const invalidPane = async () => {
    await expect(device).toHaveValue(chosen)
    await expect(remote).toContainText('原共享文件夹不可用')
    await expect(share).toHaveValue('')
    await expect(setup).toBeDisabled()
    await expect(upload).toBeDisabled()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nearlink-files')!).remote)).toEqual({
      peer: chosen,
      share: 'r',
      path: 'original'
    })
    expect(await page.evaluate(() => window.mockLists)).not.toContain('w')
  }
  await invalidPane()
  await device.selectOption(chosen)
  await invalidPane()
  await openForm()
  await invalidForm()
  await expect(page.locator('.pair-card')).toContainText('共享不可用')
  await formDevice.selectOption(other)
  await expect(formShare).toHaveValue('a-only')
  await path.fill('A-subfolder')
  await formDevice.selectOption(chosen)
  await invalidForm()
  await dialog.getByRole('button', { name: '取消' }).click()
  await browse.click()
  await device.selectOption(other)
  await expect(share).toHaveValue('a-only')
  await device.selectOption(chosen)
  await invalidPane()
  await openForm()
  await invalidForm()
  await dialog.getByRole('button', { name: '取消' }).click()
  await browse.click()
  // Removing and restoring the peer entry must not implicitly accept an alternate share.
  await page.evaluate(() => {
    window.mockRemoveB = true
    window.mockRefresh()
  })
  await expect(remote).toContainText('原设备不可用')
  await expect(upload).toBeDisabled()
  await page.evaluate(() => {
    window.mockRemoveB = false
    window.mockRefresh()
  })
  await invalidPane()
  await device.selectOption(other)
  await expect(share).toHaveValue('a-only')
  await nav(page, '会话')
  await nav(page, '文件')
  await expect(device).toHaveValue(other)
  await openForm()
  await expect(formShare).toHaveValue('a-only')
  await expect(path).toHaveValue('')
  await formDevice.selectOption(chosen)
  await invalidForm()
  await dialog.getByRole('button', { name: '取消' }).click()
  await browse.click()
  await device.selectOption(chosen)
  await invalidPane()
  // Only a deliberate selection can change the destination. Cancelling the form doesn't change browsing.
  await openForm()
  await invalidForm()
  await formShare.selectOption('w')
  await expect(path).toHaveValue('')
  await expect(save).toBeEnabled()
  await dialog.getByRole('button', { name: '取消' }).click()
  await browse.click()
  await invalidPane()
}

export async function checkPermissionAndDialogs(page: Page) {
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: '保存' })
  const push = dialog.getByRole('radio', { name: /本机 → 书房电脑/ })
  const focus = async (writable: boolean) =>
    page.evaluate((value) => {
      window.mockWritable = value
      window.dispatchEvent(new Event('focus'))
    }, writable)
  await page.evaluate(() => {
    window.mockMissing = false
    window.mockWritable = true
  })
  const remote = page.locator('.pane.remote')
  await remote.getByRole('button', { name: '刷新', exact: true }).click()
  await remote.getByLabel('共享文件夹', { exact: true }).selectOption('r')
  await page.locator('.bridge-button').filter({ hasText: '设为同步' }).click()
  await expect(save).toBeEnabled()
  await dialog.getByLabel('名称', { exact: true }).fill('未保存的模拟配置')
  await focus(false)
  await expect(save).toBeDisabled()
  await expect(push).toBeDisabled()
  await expect(push).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('未保存的模拟配置')
  await page.evaluate(() => {
    window.mockWritable = true
    window.mockFilesChanged()
  })
  await expect(save).toBeEnabled()
  // No focus or file event. The foreground timer alone must notice a permission downgrade.
  await page.evaluate(() => {
    window.mockWritable = false
  })
  await expect(save).toBeDisabled({ timeout: 7500 })
  await focus(true)
  await expect(save).toBeEnabled()
  // A permission change between refreshes must fail before any call to savePair.
  const previous = await page.evaluate(() => {
    window.mockWritable = false
    const n = window.mockShareRequests.length
    document
      .querySelector('#pair-form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    return n
  })
  await expect.poll(() => page.evaluate(() => window.mockShareRequests.length)).toBeGreaterThan(previous)
  await expect(push).toBeDisabled()
  await expect(save).toBeDisabled()
  expect(await page.evaluate(() => window.mockSaves)).toBe(0)
  await page.evaluate(() => {
    window.mockMissing = true
    window.dispatchEvent(new Event('focus'))
  })
  await expect(dialog).toContainText('原共享文件夹已不可用')
  await expect(save).toBeDisabled()
  await page.evaluate(() => window.notifyChat('attachments'))
  await frames(page)
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('未保存的模拟配置')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(page.locator('.chat-header')).toContainText('附件布局测试')
  await nav(page, '文件')
  await page.keyboard.press('Control+k')
  await expect(dialog.getByLabel('搜索关键词')).toBeFocused()
  await page.evaluate(() => {
    window.mockReview = true
    window.mockFilesChanged()
  })
  await expect(page.locator('.jobs-dock')).toBeAttached()
  await frames(page)
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await expect(page.locator('.review-modal')).toHaveCount(0)
  await expect(dialog.getByLabel('搜索关键词')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog.locator('h2')).toHaveText('确认同步')
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  }
  // Dismiss the panel only. Do not start or cancel a job.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.mockSaves)).toBe(0)
}

/** Saves and starts are in-memory observations only. No calls leave this page. */
export async function checkSyncCard(page: Page) {
  const card = page.locator('.pair-card')
  const push = card.getByRole('radio', { name: /本机 →/ })
  const pull = card.getByRole('radio', { name: /→ 本机/ })
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: '保存' })
  const edit = card.getByRole('button', { name: '编辑同步' })
  const retry = card.getByRole('button', { name: '重新检查权限' })
  const online = async (value: boolean) =>
    page.evaluate((value) => {
      window.mockOnline = value
      window.mockRefresh()
    }, value)
  const mock = await page.evaluateHandle(() => {
    const files = window.nearlink.files
    const old = {
      shares: files.shares,
      setDirection: files.setDirection,
      sync: files.sync,
      state: files.state
    }
    const actions: string[] = []
    let next = ''
    let release: (() => void) | undefined
    window.mockMissing = false
    window.mockWritable = true
    let changed = ''
    let savedDirection: 'pull' | 'push' = 'pull'
    files.state = async () => {
      const data = await old.state()
      const pair = data.pairs[0]
      pair.direction = savedDirection
      pair.revision = (savedDirection === 'pull' ? '1' : '2').repeat(64)
      if (changed === 'deleted') data.pairs = []
      else if (changed === 'excludes') pair.excludes = ['new rule']
      else if (changed === 'direction') pair.direction = 'push'
      else if (changed === 'peerId') pair.peerId = 'c'.repeat(64)
      else if (changed) Object.assign(pair, { [changed]: 'changed' })
      return data
    }
    files.setDirection = async (id, direction, revision) => {
      const current = (await files.state()).pairs.find((p) => p.id === id)
      if (id !== 'p' || revision !== current?.revision) throw Error('unexpected pair revision')
      savedDirection = direction
      actions.push('save ' + direction + ' ' + current?.share)
    }
    files.sync = async () => {
      actions.push('sync')
      return 'simulated'
    }
    files.shares = async (id) => {
      const result = await old.shares(id)
      const mode = next
      next = ''
      if (mode === 'fail') throw new Error('模拟权限查询失败')
      if (mode === 'hold')
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return result
    }
    return {
      actions,
      publish: (field: string) => {
        changed = field
        window.mockFilesChanged()
      },
      nextCheck: (mode: string) => {
        next = mode
      },
      held: () => Boolean(release),
      resume: () => {
        release!()
        release = undefined
      },
      restore: () => Object.assign(files, old)
    }
  })
  const allow = async () => {
    await page.evaluate(() => {
      window.mockMissing = false
      window.mockWritable = true
    })
    await retry.click()
    await expect(push).toBeEnabled()
  }
  const held = async () => expect.poll(() => mock.evaluate((m) => m.held())).toBe(true)
  const actions = () => mock.evaluate((m) => m.actions)
  await page.locator('.pane.remote').getByRole('button', { name: '刷新', exact: true }).click()
  await page.getByRole('radio', { name: '文件夹同步' }).click()
  await expect(push).toBeEnabled()
  for (const field of [
    'name',
    'excludes',
    'localPath',
    'remotePath',
    'peerId',
    'share',
    'direction',
    'deleted',
    'unmounted'
  ]) {
    await mock.evaluate((m) => m.nextCheck('hold'))
    await push.click()
    await held()
    await expect(card).toContainText('正在核对权限')
    if (field === 'unmounted') await page.getByRole('radio', { name: '浏览与传输' }).click()
    else await mock.evaluate((m, key) => m.publish(key), field)
    await frames(page)
    if (field === 'deleted' || field === 'unmounted') await expect(card).toHaveCount(0)
    if (field === 'name') await expect(card.locator('h3')).toHaveText('changed')
    await mock.evaluate((m) => m.resume())
    await frames(page)
    expect(await actions(), field).toEqual([])
    expect(await page.evaluate(() => window.mockSaves)).toBe(0)
    if (field === 'unmounted') await page.getByRole('radio', { name: '文件夹同步' }).click()
    else await mock.evaluate((m) => m.publish(''))
    await frames(page)
    await expect(push).toBeEnabled()
    await expect(pull).toHaveAttribute('aria-checked', 'true')
  }
  console.log('PASS: stale direction checks cancelled across seven field edits, deletion and unmount')
  const before = await page.evaluate(() => {
    window.mockWritable = false
    return window.mockShareRequests.length
  })
  await push.click()
  await expect(card).toContainText('只读')
  await expect(push).toBeDisabled()
  await expect(pull).toHaveAttribute('aria-checked', 'true')
  expect(await page.evaluate(() => window.mockShareRequests.length)).toBeGreaterThan(before)
  await allow()
  await page.evaluate(() => {
    window.mockMissing = true
  })
  await push.click()
  await expect(card).toContainText('共享不可用')
  await expect(pull).toBeDisabled()
  await allow()
  await mock.evaluate((m) => m.nextCheck('fail'))
  await push.click()
  await expect(page.getByText(/模拟权限查询失败/)).toBeVisible()
  await expect(pull).toHaveAttribute('aria-checked', 'true')
  await mock.evaluate((m) => m.nextCheck('hold'))
  await push.click()
  await held()
  await online(false)
  await expect(card).toContainText('离线')
  await mock.evaluate((m) => m.resume())
  await frames(page)
  expect(await actions()).toEqual([])
  await online(true)
  await expect(push).toBeEnabled()
  await mock.evaluate((m) => m.nextCheck('hold'))
  await push.click()
  await held()
  // Fresh object/array identities with identical settings must keep the request alive.
  await page.evaluate(() => window.mockFilesChanged())
  await frames(page)
  await mock.evaluate((m) => m.resume())
  await expect(push).toHaveAttribute('aria-checked', 'true')
  expect(await actions()).toEqual(['save push r'])
  // The save IPC completes before the main process publishes the new pair revision.
  await expect(card.locator('.primary-button')).toBeDisabled()
  await expect(edit).toBeDisabled()
  await page.evaluate(() => window.mockFilesChanged())
  await expect(card.getByRole('button', { name: '同步到 书房电脑' })).toBeEnabled()
  await page.evaluate(() => {
    window.mockWritable = false
  })
  await card.getByRole('button', { name: '同步到 书房电脑' }).click()
  await expect(card).toContainText('只读')
  await expect(push).toHaveAttribute('aria-checked', 'true')
  await pull.click()
  await expect(pull).toHaveAttribute('aria-checked', 'true')
  expect(await actions()).toEqual(['save push r', 'save pull r'])
  await expect(card.locator('.primary-button')).toBeDisabled()
  await page.evaluate(() => window.mockFilesChanged())
  await expect(card.getByRole('button', { name: '同步到本机' })).toBeEnabled()
  console.log('PASS: sync waits for the matching settings revision after a direction change')

  // A delayed refresh may not replace the selected peer or populate a closed editor.
  await mock.evaluate((m) => m.nextCheck('hold'))
  await edit.click()
  await held()
  await dialog.getByLabel('对方设备').selectOption(other)
  await expect(dialog.getByLabel('对方共享的文件夹')).toHaveValue('a-only')
  await mock.evaluate((m) => m.resume())
  await frames(page)
  await expect(dialog.getByLabel('对方共享的文件夹')).toHaveValue('a-only')
  await mock.evaluate((m) => m.nextCheck('hold'))
  await dialog.getByLabel('对方设备').selectOption(chosen)
  await held()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await allow()
  await mock.evaluate((m) => m.resume())
  await frames(page)
  await expect(push).toBeEnabled()

  await page.evaluate(() => {
    window.mockWritable = false
  })
  await edit.click()
  const formPush = dialog.getByRole('radio', { name: /本机 →/ })
  await expect(dialog).toContainText('只读')
  await online(false)
  await expect(dialog).toContainText('不在线')
  await expect(formPush).toBeDisabled()
  await expect(save).toBeEnabled()
  const path = dialog.getByPlaceholder(/留空表示整个/)
  await path.fill('changed')
  await expect(save).toBeDisabled()
  await dialog.locator('form').dispatchEvent('submit')
  await online(true)
  await expect(dialog).toContainText('只读')
  await expect(path).toHaveValue('changed')
  await expect(formPush).toBeDisabled()
  await expect(save).toBeEnabled()
  await mock.evaluate((m) => m.nextCheck('hold'))
  await save.click()
  await held()
  await online(false)
  await expect(dialog).toContainText('不在线')
  await mock.evaluate((m) => m.resume())
  await expect(dialog.getByRole('button', { name: '取消' })).toBeEnabled()
  await expect(save).toBeDisabled()
  expect(await actions()).toEqual(['save push r', 'save pull r'])
  await page.keyboard.press('Escape')
  await mock.evaluate((m) => {
    m.restore()
  })
  await mock.dispose()
  await online(true)
  await page.getByRole('radio', { name: '浏览与传输' }).click()
}
