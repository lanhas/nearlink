import { _electron as electron, expect } from '@playwright/test'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { createRequire } from 'node:module'
import { LanNode } from '../src/main/core/node'
import type { FileJob } from '../src/shared/types'
import sharp from 'sharp'
import assert from 'node:assert/strict'
import { windowsHelperArguments, windowsHelperPayload } from '../src/main/updater/helpers'

const require = createRequire(import.meta.url)
await mkdir('.smoke', { recursive: true })
const directory = await mkdtemp(resolve('.smoke/run-'))
const packaged = process.env.NEARLINK_EXECUTABLE
const env: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined)
)
delete env.ELECTRON_RUN_AS_NODE
env.NEARLINK_DATA_DIR = join(directory, 'desktop')
env.NEARLINK_NO_DISCOVERY = '1'
// Desktop sessions run with a UTF-8 locale. Under the bare POSIX locale of some containers, Chromium aborts
// when it reads copied files whose names are not ASCII.
if (process.platform === 'linux' && !/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '')) {
  env.LC_ALL = 'C.UTF-8'
}
// NEARLINK_SMOKE_SCALE=2 captures documentation screenshots at Retina/HiDPI density.
const scale = /^[1-3]$/.test(process.env.NEARLINK_SMOKE_SCALE || '')
  ? [`--force-device-scale-factor=${process.env.NEARLINK_SMOKE_SCALE}`]
  : []
const application = await electron.launch({
  executablePath: packaged || require('electron'),
  args: packaged ? scale : ['.', ...scale],
  cwd: process.cwd(),
  env,
  timeout: 30_000
})
const errors: string[] = []
application.process().stderr?.on('data', (data) => {
  void writeFile(join(directory, 'electron.log'), String(data), { flag: 'a' })
})
const clients: LanNode[] = []
try {
  const page = await application.firstWindow({ timeout: 20_000 })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1440, 980)
  })
  assert.equal(
    await page.evaluate(() => typeof (window as unknown as { require: unknown }).require),
    'undefined'
  )
  console.log('PASS: sandboxed Electron window and production custom protocol')
  if (process.platform === 'win32') {
    const probe = join(directory, "helper probe's")
    await mkdir(probe)
    const result = await application.evaluate(
      async (_electron, input) => {
        const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs')
        const cp = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
        const path = process.getBuiltinModule('node:path') as typeof import('node:path')
        const jobFile = path.join(input.directory, 'job.json')
        fs.writeFileSync(
          jobFile,
          JSON.stringify({ id: 'probe', directory: input.directory, pid: process.pid })
        )
        const env = {
          ...process.env,
          NEARLINK_UPDATE_JOB_FILE: jobFile,
          NEARLINK_UPDATE_HELPER_COMMAND: input.helperCommand
        } as NodeJS.ProcessEnv
        delete env.ELECTRON_RUN_AS_NODE
        const variants = [
          { label: 'windows-helper', cwd: input.directory, detached: false, hide: true, pipe: false }
        ]
        const results: Record<string, unknown>[] = []
        for (const variant of variants) {
          const readyFile = path.join(input.directory, 'helper-ready')
          fs.rmSync(readyFile, { force: true })
          const log = path.join(input.directory, variant.label + '-helper.log')
          const fd = fs.openSync(log, 'a')
          const child = cp.spawn('powershell.exe', input.args, {
            env,
            cwd: variant.cwd,
            detached: variant.detached,
            windowsHide: variant.hide,
            stdio: variant.pipe ? ['ignore', 'pipe', 'pipe'] : ['ignore', fd, fd]
          })
          fs.closeSync(fd)
          let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
          let error: string | undefined
          let output = ''
          child.stdout?.on('data', (value) => {
            output += String(value)
          })
          child.stderr?.on('data', (value) => {
            output += String(value)
          })
          child.on('exit', (code, signal) => {
            exit = { code, signal }
          })
          child.on('error', (value) => {
            error = value.message
          })
          let ready = false
          try {
            for (let i = 0; i < 250; i++) {
              ready = fs.existsSync(readyFile)
              if (ready || exit || error) break
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
            results.push({
              label: variant.label,
              ready,
              exit,
              error,
              output: output.slice(-2000),
              log: fs.readFileSync(log, 'utf8').slice(-2000)
            })
          } finally {
            if (ready) {
              const helper = JSON.parse(fs.readFileSync(readyFile, 'utf8')) as { pid: number }
              try {
                process.kill(helper.pid, 'SIGTERM')
              } catch {}
            }
            child.kill()
            child.unref()
            await new Promise((resolve) => setTimeout(resolve, 150))
          }
        }
        return { ready: results[0]?.ready, variants: results }
      },
      { directory: probe, args: windowsHelperArguments(), helperCommand: windowsHelperPayload() }
    )
    console.log('Windows helper preflight:', JSON.stringify(result))
    assert.equal(result.ready, true, JSON.stringify(result))
  }
  assert.equal(
    await application.evaluate(
      ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('check-updates')?.label
    ),
    '检查更新…'
  )
  if (process.platform === 'linux') {
    // Linux keeps the desktop's native title bar and window controls.
    await expect(page.locator('.titlebar')).toHaveCount(0)
    assert.equal(
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarAutoHide()),
      true
    )
  } else await expect(page.locator('.titlebar')).toBeVisible()
  await page.screenshot({ path: join(directory, 'empty.png') })

  await page.getByRole('button', { name: '个人资料', exact: true }).click()
  await page.getByLabel('显示名称', { exact: true }).fill('小林')
  await page.getByRole('textbox', { name: /设备名称/ }).fill('随身笔记本')
  await page.getByRole('button', { name: '保存资料', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  if (await page.getByRole('button', { name: '关闭提示', exact: true }).isVisible())
    await page.getByRole('button', { name: '关闭提示', exact: true }).click()
  assert.equal((await page.evaluate(() => window.nearlink.snapshot())).profile.name, '小林')
  await page
    .getByRole('textbox', { name: '消息', exact: true })
    .fill('一条只保存在本机的记录。<script>window.__xss=1</script>')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(page.locator('.message-text')).toContainText('只保存在本机')
  assert.equal(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss), undefined)
  await expect(page.locator('.conversation.selected .conversation-preview')).toContainText('只保存在本机')
  await page
    .getByRole('textbox', { name: '消息', exact: true })
    .fill('文档见 https://example.com/docs?id=1。')
  await page.keyboard.press('Enter')
  await expect(page.locator('.message-text a')).toHaveAttribute('href', 'https://example.com/docs?id=1')
  await expect(page.locator('.message-text a')).toHaveText('https://example.com/docs?id=1')
  console.log('PASS: profile editing, local note, links and literal untrusted text rendering')

  const desktop = await page.evaluate(() => window.nearlink.snapshot())
  for (const [key, name, deviceName, color] of [
    ['windows', '书房工作站', '书房工作站', '#6c8d78'],
    ['living', '客厅主机', '客厅主机', '#6f86ad']
  ]) {
    const client = await LanNode.create({
      dataDir: join(directory, key),
      name,
      port: 0,
      discovery: false,
      autoImages: false
    })
    clients.push(client)
    await client.start()
    await client.updateProfile({ ...client.profile, name, deviceName, color, status: '' })
    await client.connect(`127.0.0.1:${desktop.port}`)
  }
  await clients[0].connect(`127.0.0.1:${clients[1].port}`)
  await expect.poll(async () => (await page.evaluate(() => window.nearlink.snapshot())).peers.length).toBe(2)
  await page.getByRole('button', { name: '创建群聊', exact: true }).click()
  await page.getByLabel('群聊名称', { exact: true }).fill('我的设备')
  await page.locator('.group-choice').filter({ hasText: '书房工作站' }).getByRole('checkbox').check()
  await page.locator('.group-choice').filter({ hasText: '客厅主机' }).getByRole('checkbox').check()
  await page.getByRole('dialog').getByRole('button', { name: '创建群聊', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const group = (await page.evaluate(() => window.nearlink.snapshot())).conversations.find(
    (c) => c.kind === 'group'
  )!
  await expect.poll(() => clients.every((c) => Boolean(c.store.conversation(group.id)))).toBe(true)
  await clients[0].send(group.id, '文件整理好了，在笔记本上直接接收就好。👋')
  await expect(page.locator('.message-text').filter({ hasText: '文件整理好了' })).toBeVisible()
  console.log('PASS: real group creation and TLS fan-out across three independent profiles')

  const image = join(directory, '预览测试.png')
  await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="420" viewBox="0 0 960 420"><rect width="960" height="420" fill="#e8e8dd"/><circle cx="731" cy="105" r="45" fill="#c8a17c"/><path d="M0 292Q140 156 310 238T680 235T960 257V420H0Z" fill="#b6bf9e"/><path d="M0 349Q170 217 390 309T750 286T960 342V420H0Z" fill="#7f9475"/><path d="M0 400Q200 305 407 371T760 346T960 370V420H0Z" fill="#4f6956"/><path d="M365 420Q410 360 488 334Q550 312 529 287Q507 267 557 247" fill="none" stroke="#e0d6ba" stroke-width="11"/></svg>'
    )
  )
    .png()
    .toFile(image)
  await clients[1].send(group.id, '测试图片。', [image])
  await expect(page.locator('.image-preview img')).toBeVisible({ timeout: 15_000 })
  await page.locator('.image-preview').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  console.log('PASS: image auto-receive, hash verification and full-size preview')

  const source = join(directory, '项目资料.bin')
  await writeFile(source, Buffer.alloc(8 * 1024 * 1024, 0x34))
  await clients[0].send(group.id, '附件：项目资料.bin', [source])
  await page.getByRole('button', { name: '接收文件', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.nearlink.snapshot())).transfers.find(
          (f) => f.name === '项目资料.bin'
        )?.state,
      { timeout: 15_000 }
    )
    .toBe('complete')
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('收到，图片和文件都到了。')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(page.locator('.message-text').filter({ hasText: '收到，图片和文件都到了' })).toBeVisible()
  console.log('PASS: file receive controls, verified completion and outgoing text')

  await mkdir('docs/assets', { recursive: true })
  const settle = async () => {
    const dismiss = page.getByRole('button', { name: '关闭提示', exact: true })
    if (await dismiss.count()) await dismiss.click({ timeout: 2_000 }).catch(() => {})
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.mouse.move(2, 600)
  }
  await page.evaluate(() => document.fonts.ready)
  await settle()
  await page.screenshot({ path: join(directory, 'chat.png') })
  if (!packaged) await page.screenshot({ path: 'docs/assets/chat.png' })
  await page.getByRole('button', { name: /搜索消息与文件/ }).click()
  await page.getByPlaceholder('输入关键词…').fill('项目资料')
  await expect(page.locator('.search-result')).toHaveCount(1)
  await page.locator('.search-result').click()
  await expect(page.locator('.message-row.highlight')).toBeVisible()
  await page.getByRole('button', { name: '回到最新消息', exact: true }).click()
  console.log('PASS: SQLite global search and jumping to matching history')

  // Documentation screenshots only: containers and CI runners often have no LAN interface,
  // so show the address a home network would. Packaged runs and real networks are unaffected.
  if (!packaged && !(await page.evaluate(() => window.nearlink.snapshot())).addresses.length) {
    await application.evaluate(() => {
      const os = process.getBuiltinModule('node:os') as typeof import('node:os')
      const builtin = process.getBuiltinModule('node:module') as typeof import('node:module')
      const original = os.networkInterfaces
      const lan = { address: '192.168.1.23', netmask: '255.255.255.0', family: 'IPv4' as const }
      os.networkInterfaces = () => ({
        ...original(),
        eth0: [{ ...lan, mac: '02:00:00:00:00:01', internal: false, cidr: '192.168.1.23/24' }]
      })
      builtin.syncBuiltinESMExports()
    })
    await page.evaluate(() => window.nearlink.setPreferences({ notifications: true }))
  }
  await page.getByRole('button', { name: '设备', exact: true }).click()
  await expect(page.locator('.device-card')).toHaveCount(2)
  await settle()
  if (!packaged) await page.screenshot({ path: 'docs/assets/devices.png' })
  await page.getByRole('button', { name: '传输', exact: true }).click()
  await expect(page.locator('.transfer-list-item')).toHaveCount(2)
  await page.getByRole('button', { name: '会话', exact: true }).click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('radio', { name: '深色', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('switch', { name: '新消息通知', exact: true }).click()
  await expect
    .poll(async () => (await page.evaluate(() => window.nearlink.snapshot())).preferences)
    .toMatchObject({ appearance: 'dark', notifications: false })
  await page.getByRole('switch', { name: '新消息通知', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await settle()
  if (!packaged) await page.screenshot({ path: 'docs/assets/dark.png' })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('radio', { name: '跟随系统', exact: true }).click()
  await expect
    .poll(async () => (await page.evaluate(() => window.nearlink.snapshot())).preferences)
    .toMatchObject({ appearance: 'system', notifications: true })
  await page.keyboard.press('Escape')
  console.log('PASS: device inventory, transfer history, persisted appearance and notification settings')

  const note = join(directory, '附件测试.md')
  await writeFile(note, '# Nearlink\nA real file selected through the native dialog adapter.\n')
  await application.evaluate(({ dialog }, path) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [path] }
    }
  }, note)
  await page.getByRole('button', { name: '添加文件', exact: true }).click()
  await expect(page.locator('.draft-file')).toContainText('附件测试.md')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect
    .poll(async () =>
      (await page.evaluate(() => window.nearlink.snapshot())).transfers.some(
        (f) => f.name === '附件测试.md' && f.direction === 'send'
      )
    )
    .toBe(true)
  console.log('PASS: native file selection, capability tokens and file send UI')

  // Keep the user's previous clipboard in process memory and restore it right after each check.
  const saveClipboard = () =>
    application.evaluate(async ({ clipboard, ClipboardItem }) => {
      const previous = await Promise.all(
        (await clipboard.read())
          .filter((item) => item.types.length > 0)
          .map(
            async (item) =>
              new ClipboardItem(
                Object.fromEntries(
                  await Promise.all(item.types.map(async (type) => [type, await item.getType(type)]))
                )
              )
          )
      )
      ;(globalThis as unknown as { restoreClipboard: () => Promise<void> }).restoreClipboard = () =>
        previous.length ? clipboard.write(previous) : Promise.resolve(clipboard.clear())
    })
  const restoreClipboard = () =>
    application.evaluate(async () => {
      const scope = globalThis as unknown as { restoreClipboard?: () => Promise<void> }
      await scope.restoreClipboard?.()
      delete scope.restoreClipboard
    })
  const paste = () => page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V')
  const composer = page.getByRole('textbox', { name: '消息', exact: true })

  await saveClipboard()
  await application.evaluate(
    async ({ clipboard, ClipboardItem }, png) => {
      await clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })
      ])
    },
    Array.from(await readFile(image))
  )
  await composer.focus()
  await paste()
  await expect(page.locator('.draft-file')).toHaveCount(1)
  await expect(page.locator('.draft-file')).toContainText('.png')
  await page.getByRole('button', { name: '移除附件', exact: true }).click()
  await restoreClipboard()
  console.log('PASS: native clipboard image paste; original clipboard restored')

  // A file copied in Finder, Explorer or Files: the clipboard holds its URI and its name as text.
  await saveClipboard()
  await application.evaluate(async ({ clipboard, ClipboardItem }, path) => {
    const { pathToFileURL } = process.getBuiltinModule('node:url') as typeof import('node:url')
    const { basename } = process.getBuiltinModule('node:path') as typeof import('node:path')
    await clipboard.write([
      new ClipboardItem({ 'text/uri-list': pathToFileURL(path).href, 'text/plain': basename(path) })
    ])
  }, note)
  await composer.focus()
  await paste()
  await expect(page.locator('.draft-file')).toHaveCount(1)
  await expect(page.locator('.draft-file')).toContainText('附件测试.md')
  assert.equal(await composer.inputValue(), '', 'the file name is not pasted as text')
  await page.getByRole('button', { name: '移除附件', exact: true }).click()
  await restoreClipboard()
  console.log('PASS: files copied in a file manager paste as attachments, not as their names')

  // Native context menus cannot be clicked by Playwright: pick the item from the main process.
  const chooseMenu = (label: string) =>
    application.evaluate(({ Menu }, label) => {
      const original = Menu.prototype.popup
      Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
        Menu.prototype.popup = original
        ;(globalThis as unknown as { menuLabels: string[] }).menuLabels = this.items.map((i) => i.label)
        this.items.find((item) => item.label === label)?.click()
        options?.callback?.()
      }
    }, label)
  const menuLabels = () =>
    application.evaluate(() => (globalThis as unknown as { menuLabels: string[] }).menuLabels)
  const reply = page.locator('.message-row').filter({ hasText: '收到，图片和文件都到了' })
  await chooseMenu('复制')
  await reply.locator('.message-text').click({ button: 'right' })
  await expect
    .poll(() => application.evaluate(({ clipboard }) => clipboard.readText()))
    .toBe('收到，图片和文件都到了。')
  assert.deepEqual(await menuLabels(), ['复制', '', '转发…', '', '删除'])
  await chooseMenu('')
  await page.locator('.message-row').filter({ hasText: '项目资料.bin' }).locator('.file-info').click({
    button: 'right'
  })
  await expect
    .poll(menuLabels)
    .toEqual(
      expect.arrayContaining([
        '打开',
        process.platform === 'darwin' ? '在访达中显示' : '在文件夹中显示',
        '另存为…',
        '复制文件名',
        '转发整条消息…',
        '删除整条消息（含 1 个附件）'
      ])
    )
  await chooseMenu('转发…')
  await reply.locator('.message-text').click({ button: 'right' })
  await page.getByRole('dialog').locator('.forward-target').filter({ hasText: '随手记' }).click()
  await expect(page.getByRole('dialog')).toContainText('转发给「随手记」')
  await page.getByRole('button', { name: '确认转发', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.nearlink.snapshot())).conversations.find((c) => c.kind === 'self')
          ?.lastText
    )
    .toBe('收到，图片和文件都到了。')
  await application.evaluate(({ dialog }) => {
    const original = dialog.showMessageBox
    dialog.showMessageBox = (async () => {
      dialog.showMessageBox = original
      return { response: 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  })
  await chooseMenu('删除')
  await reply.locator('.message-text').click({ button: 'right' })
  await expect(reply).toHaveCount(0)
  console.log('PASS: message context menu copies, forwards and deletes')

  // Files: the study PC (B) shares its code folder; this laptop (A) keeps its own copy in sync.
  const laptop = join(directory, 'laptop', 'code'),
    study = join(directory, 'study', 'code')
  const put = async (root: string, path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  for (const [path, text] of Object.entries({
    'README.md': '# code\nShared between the laptop and the study PC.\n',
    'src/main.ts': 'export const answer = 42\n',
    'src/util.ts': 'export const twice = (n: number) => n * 2\n',
    'docs/notes.md': 'Meeting notes\n',
    'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
    'node_modules/left-pad/index.js': 'module.exports = () => {}\n'
  }))
    await put(laptop, path, text)
  // The study PC's copies are a day old; same-sized ones are then compared by content.
  const yesterday = new Date(Date.now() - 86_400_000)
  for (const [path, text] of Object.entries({
    'README.md': '# code\nAn older copy.\n',
    'src/main.ts': 'export const answer = 41\n',
    'design.fig': 'a design file kept on the study PC\n',
    'stale.txt': 'removed on the laptop long ago\n'
  })) {
    await put(study, path, text)
    await utimes(join(study, path), yesterday, yesterday)
  }
  const share = clients[0].shares.add(study)
  clients[0].shares.update(share.id, { grants: { [desktop.profile.id]: 'write' } })
  const files = () => page.evaluate(() => window.nearlink.files.state())
  const completed = new Set<string>()
  const settled = async (kind: FileJob['kind'], direction: FileJob['direction']) => {
    // Permission checks can delay enqueueing. A queue of only previous jobs is not success.
    let jobs: FileJob[] = []
    await expect
      .poll(
        async () => {
          jobs = (await files()).jobs
          return (
            jobs.some((job) => !completed.has(job.id)) &&
            jobs.every((job) => ['done', 'failed', 'cancelled'].includes(job.state))
          )
        },
        { timeout: 20_000, message: `waiting for a new ${kind} (${direction}) job to finish` }
      )
      .toBe(true)
    const added = jobs.filter((job) => !completed.has(job.id))
    assert.equal(added.length, 1)
    assert.equal(added[0].kind, kind)
    assert.equal(added[0].direction, direction)
    completed.add(added[0].id)
    assert.deepEqual(
      jobs.filter((job) => job.state !== 'done' || job.failed),
      [],
      'every file job finished without errors'
    )
  }
  const read = (root: string, path: string) => readFile(join(root, path), 'utf8')

  await page.getByRole('button', { name: '文件', exact: true }).click()
  await expect(page.locator('.sidebar')).toHaveCount(0)
  await application.evaluate(({ dialog }, path) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [path] }
    }
  }, laptop)
  await page.getByLabel('本机位置', { exact: true }).selectOption({ label: '添加文件夹…' })
  const left = page.locator('.pane.local'),
    right = page.locator('.pane.remote')
  await expect(left.getByRole('row', { name: /README\.md/ })).toBeVisible()
  // 客厅主机 sorts first and shares nothing.
  await expect(right).toContainText('客厅主机 还没有共享文件夹给你')
  await right.getByLabel('设备', { exact: true }).selectOption(clients[0].profile.id)
  await expect(right.getByRole('row', { name: /stale\.txt/ })).toBeVisible()
  await expect(right.getByLabel('共享文件夹', { exact: true })).toHaveValue(share.id)
  // Folders first, then files, by name.
  assert.deepEqual(await left.locator('.file-rows .file-name span:last-child').allTextContents(), [
    'assets',
    'docs',
    'node_modules',
    'src',
    'README.md'
  ])

  await left.getByRole('row', { name: /assets/ }).click()
  await page.getByRole('button', { name: '上传', exact: true }).click()
  await settled('upload', 'push')
  await expect(right.getByRole('row', { name: /assets/ })).toBeVisible()
  assert.equal(await read(study, 'assets/logo.svg'), await read(laptop, 'assets/logo.svg'))
  await right.getByRole('row', { name: /design\.fig/ }).dblclick()
  await settled('download', 'pull')
  await expect(left.getByRole('row', { name: /design\.fig/ })).toBeVisible()
  assert.equal(await read(laptop, 'design.fig'), 'a design file kept on the study PC\n')
  await right.getByRole('row', { name: /src/ }).dblclick()
  await expect(right.locator('.crumbs')).toContainText('src')
  await expect(right.getByRole('row', { name: /main\.ts/ })).toBeVisible()
  await right.getByRole('button', { name: '上一级', exact: true }).click()
  await expect(right.getByRole('row', { name: /stale\.txt/ })).toBeVisible()
  await expect(page.locator('.jobs-dock.open .job')).toHaveCount(2)
  await settle()
  await page.evaluate(() => document.fonts.ready)
  if (!packaged) await page.screenshot({ path: 'docs/assets/files.png' })
  console.log('PASS: two-pane browsing of a shared folder, upload, download and the job queue')

  await page.getByRole('button', { name: '设为同步', exact: true }).click()
  const pairDialog = page.getByRole('dialog')
  await expect(pairDialog.getByLabel('名称', { exact: true })).toHaveValue('code')
  await expect(pairDialog.locator('.path-picker code')).toHaveText(laptop)
  await pairDialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(pairDialog).toHaveCount(0)
  const card = page.locator('.pair-card').filter({ hasText: 'code' })
  await expect(card).toContainText('尚未同步')
  await card.getByRole('button', { name: '同步到 书房工作站', exact: true }).click()
  // The first sync replaces README.md and src/main.ts and deletes stale.txt there: asked first.
  const review = page.getByRole('dialog', { name: '确认同步' })
  await expect(review).toBeVisible()
  const listed = await review
    .locator('.change-list li')
    .evaluateAll((rows) =>
      rows.map(
        (row) =>
          `${row.querySelector('.change-kind')?.textContent} ${row.querySelector('.change-path')?.textContent}`
      )
    )
  assert.deepEqual(
    listed.sort(),
    [
      '删除 stale.txt',
      '新增 docs/notes.md',
      '新增 src/util.ts',
      '新建 docs',
      '更新 README.md',
      '更新 src/main.ts'
    ].sort()
  )
  await expect(review).toContainText('第一次同步')
  await expect(review.locator('.notice.warning')).toHaveCount(0)
  await settle()
  if (!packaged) await page.screenshot({ path: 'docs/assets/sync-review.png' })
  await review.getByRole('button', { name: '继续同步', exact: true }).click()
  await settled('sync', 'push')
  const tree = async (root: string) =>
    (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((path) => !path.startsWith('node_modules/'))
      .sort()
  assert.deepEqual(await tree(study), await tree(laptop))
  for (const path of await tree(laptop)) assert.equal(await read(study, path), await read(laptop, path), path)
  await expect(card).toContainText('上次同步')
  console.log('PASS: first sync asks before replacing and deleting, then mirrors the folder')

  // Edit on the laptop, then one click sends only the changes, deletions included.
  await put(laptop, 'src/main.ts', 'export const answer = 43\n')
  await put(laptop, 'src/new.ts', 'export const fresh = true\n')
  await rm(join(laptop, 'docs/notes.md'))
  await card.getByRole('button', { name: '同步到 书房工作站', exact: true }).click()
  await settled('sync', 'push')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  assert.equal(await read(study, 'src/main.ts'), 'export const answer = 43\n')
  assert.equal(await read(study, 'src/new.ts'), 'export const fresh = true\n')
  await assert.rejects(read(study, 'docs/notes.md'))
  await expect(card).toContainText('复制 2 个文件，删除 1 项')

  // Edit on the study PC, switch the direction and the laptop catches up.
  await put(study, 'README.md', '# code\nEdited on the study PC.\n')
  await put(study, 'src/extra.ts', 'export const extra = 1\n')
  await card.getByRole('radio', { name: '书房工作站 → 本机', exact: true }).click()
  await card.getByRole('button', { name: '同步到本机', exact: true }).click()
  await settled('sync', 'pull')
  assert.equal(await read(laptop, 'README.md'), '# code\nEdited on the study PC.\n')
  assert.equal(await read(laptop, 'src/extra.ts'), 'export const extra = 1\n')
  assert.deepEqual(await tree(laptop), await tree(study))
  assert.equal((await files()).pairs[0].direction, 'pull')
  await card.getByRole('radio', { name: '本机 → 书房工作站', exact: true }).click()
  await page.getByRole('button', { name: '清除已结束', exact: true }).click()
  await settle()
  if (!packaged) await page.screenshot({ path: 'docs/assets/sync.png' })
  console.log('PASS: one-click sync sends edits and deletions, and the other direction pulls them back')

  await page.getByRole('button', { name: '共享设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('还没有共享文件夹')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '会话', exact: true }).click()

  assert.deepEqual(errors, [], 'No renderer exceptions')
  await writeFile(
    join(directory, 'result.json'),
    JSON.stringify(
      {
        packaged: Boolean(packaged),
        success: true,
        rendererErrors: errors,
        screenshots: ['chat.png'],
        profile: desktop.profile.id
      },
      null,
      2
    )
  )
  console.log(`All Electron smoke checks passed. Evidence: ${directory}`)
} finally {
  await application
    .evaluate(async () => {
      const scope = globalThis as unknown as { restoreClipboard?: () => Promise<void> }
      await scope.restoreClipboard?.()
      delete scope.restoreClipboard
    })
    .catch(() => {})
  await application.close()
  await Promise.allSettled(clients.map((c) => c.stop()))
}
