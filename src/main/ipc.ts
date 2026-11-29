import {
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent
} from 'electron'
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { DraftFile, ProfileUpdate, Snapshot } from '../shared/types'
import { idSchema } from '../shared/validation'
import { mimeType } from './core/files'
import type { LanNode } from './core/node'
import type { UpdateController } from './updater/controller'
import { RELEASE_BASE } from './updater/manifest'
import { preferencesPatchSchema, type PreferenceService } from './preferences'
import { transferPath } from './protocols'

export interface IpcContext {
  window(): BrowserWindow | null
  node(): LanNode
  updater(): UpdateController
  preferences(): PreferenceService
  snapshot(): Snapshot
  preferencesChanged(): void
}

const AVATAR_SIZE = 128
const AVATAR_LIMIT = 90_000 // characters; profiles accept data URLs up to 100 000

/** Native image as a square avatar data URL: center-cropped, never stretched. */
export function avatarDataUrl(image: Electron.NativeImage): string {
  const { width, height } = image.getSize()
  const side = Math.min(width, height)
  const square = image
    .crop({
      x: Math.floor((width - side) / 2),
      y: Math.floor((height - side) / 2),
      width: side,
      height: side
    })
    .resize({ width: AVATAR_SIZE, height: AVATAR_SIZE, quality: 'best' })
  const png = square.toDataURL()
  // Photos compress poorly as PNG; JPEG keeps them within the profile size limit.
  return png.length <= AVATAR_LIMIT ? png : `data:image/jpeg;base64,${square.toJPEG(86).toString('base64')}`
}

export function wireIPC(context: IpcContext): void {
  // Capability tokens for files the user picked, dropped or pasted. The renderer never
  // supplies a path to the send handler.
  const drafts = new Map<string, string>()
  const trusted = (event: IpcMainInvokeEvent): void => {
    const window = context.window()
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
      throw new Error('无效窗口。')
    const url = event.senderFrame.url
    const dev = process.env.ELECTRON_RENDERER_URL
    if (dev ? !url.startsWith(new URL(dev).origin + '/') : !url.startsWith('nearlink://app/'))
      throw new Error('无效页面。')
  }
  const handle = (channel: string, fn: (...args: never[]) => unknown): void => {
    ipcMain.handle(`nearlink:${channel}`, (event, ...args) => {
      trusted(event)
      return fn(...(args as never[]))
    })
  }
  const registerFiles = async (paths: string[]): Promise<DraftFile[]> => {
    if (paths.length > 32 || drafts.size + paths.length > 128) throw new Error('一次最多添加 32 个文件。')
    const result: DraftFile[] = []
    for (const path of paths) {
      const info = await stat(path)
      if (!info.isFile()) throw new Error('请将文件夹压缩后发送。')
      const token = randomUUID()
      drafts.set(token, path)
      result.push({ token, name: basename(path), size: info.size, mime: mimeType(path) })
    }
    return result
  }
  const node = context.node
  const fileId = z.uuid()

  handle('update-state', () => context.updater().snapshot())
  handle('update-check', () => context.updater().check())
  handle('update-download', () => context.updater().download())
  handle('update-cancel', () => context.updater().cancel())
  handle('update-install', () => context.updater().install())
  handle('open-releases', () => shell.openExternal(`${RELEASE_BASE}/latest`))

  handle('snapshot', () => context.snapshot())
  handle('history', (id: string, before?: number) =>
    node().history(
      idSchema.parse(id),
      before === undefined ? undefined : z.number().int().positive().parse(before)
    )
  )
  handle('preferences', async (patch: unknown) => {
    const preferences = await context.preferences().update(preferencesPatchSchema.parse(patch))
    context.preferencesChanged()
    return preferences
  })
  handle('direct', (id: string) => node().direct(idSchema.parse(id)))
  handle('group', (title: string, ids: string[]) =>
    node().createGroup(title, z.array(idSchema).max(63).parse(ids))
  )
  handle('send', async (id: string, text: string, tokens: string[]) => {
    const approved = z
      .array(z.uuid())
      .max(32)
      .parse(tokens)
      .map((token) => {
        const path = drafts.get(token)
        if (!path) throw new Error('附件已失效，请重新选择。')
        return path
      })
    await node().send(idSchema.parse(id), z.string().max(64_000).parse(text), approved)
    for (const token of tokens) drafts.delete(token)
  })
  handle('read', (id: string) => {
    if (node().store.read(idSchema.parse(id))) node().changed()
  })
  handle('profile', (update: ProfileUpdate) => node().updateProfile(update))
  handle('avatar', async () => {
    const window = context.window()
    const options = {
      title: '选择头像',
      properties: ['openFile' as const],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    if ((await stat(result.filePaths[0])).size > 20 * 1024 * 1024)
      throw new Error('头像图片请控制在 20 MB 内。')
    const image = nativeImage.createFromPath(result.filePaths[0])
    if (image.isEmpty()) throw new Error('无法读取这张图片。')
    return avatarDataUrl(image)
  })
  handle('choose-files', async () => {
    const window = context.window()
    const options = { title: '发送文件', properties: ['openFile' as const, 'multiSelections' as const] }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : registerFiles(result.filePaths)
  })
  handle('drop-files', (paths: string[]) =>
    registerFiles(z.array(z.string().min(1).max(32_000)).max(32).parse(paths))
  )
  handle('paste-image', async () => {
    const items = await clipboard.read()
    const item = items.find((value) => value.types.includes('image/png'))
    if (!item) return null
    const blob = await item.getType('image/png')
    if (blob.size > 30 * 1024 * 1024) throw new Error('粘贴的图片过大，请通过文件发送。')
    const png = Buffer.from(await blob.arrayBuffer())
    const directory = join(app.getPath('userData'), 'clipboard')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, `图片-${Date.now()}-${randomUUID().slice(0, 6)}.png`)
    await writeFile(path, png, { mode: 0o600 })
    return (await registerFiles([path]))[0]
  })
  handle('discard-files', (tokens: string[]) => {
    for (const token of z.array(z.uuid()).max(128).parse(tokens)) drafts.delete(token)
  })
  handle('connect', (address: string) => node().connect(z.string().max(100).parse(address)))
  handle('copy', (text: string) => clipboard.writeText(z.string().max(100_000).parse(text)))
  handle('open-external', async (url: string) => {
    const target = new URL(z.string().max(4096).parse(url))
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('只能打开网页链接。')
    await shell.openExternal(target.href)
  })
  // Returns at once: progress and completion arrive through snapshots.
  handle('receive', (id: string) => {
    const file = fileId.parse(id)
    node()
      .requestFile(file)
      .catch((error: unknown) => {
        // Transfer errors are recorded by the download itself; keep unexpected ones visible.
        node().store.updateTransfer(file, {
          state: 'paused',
          error: error instanceof Error ? error.message : String(error)
        })
        node().changed()
      })
  })
  handle('pause', (id: string) => node().pauseFile(fileId.parse(id)))
  handle('cancel', (id: string) => node().cancelFile(fileId.parse(id)))
  handle('reveal', (id: string) => {
    const path = transferPath(node().store, fileId.parse(id))
    if (!path) throw new Error('文件尚未接收完成。')
    shell.showItemInFolder(path)
  })
  handle('save-as', async (id: string) => {
    const file = node().store.transfer(fileId.parse(id))
    const path = file ? transferPath(node().store, file.id) : ''
    if (!file || !path) throw new Error('文件尚未接收完成。')
    const window = context.window()
    const options = { title: '另存文件', defaultPath: file.name }
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options)
    if (!result.canceled && result.filePath && resolve(result.filePath) !== resolve(path))
      await copyFile(path, result.filePath)
  })
  handle('open-data', () => {
    void shell.openPath(app.getPath('userData'))
  })
  handle('search', (query: string) => node().store.search(z.string().max(200).parse(query)))
}
