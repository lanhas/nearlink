import {
  app,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions
} from 'electron'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  canPreviewImage,
  IMAGE_TYPES,
  MAX_COPY_CHARS,
  TRANSFER_BATCH,
  type DraftFile,
  type ProfileUpdate,
  type Snapshot
} from '../shared/types'
import { conversationSearchSchema, idSchema } from '../shared/validation'
import { mimeType } from './core/files'
import { exportAttachment, localImage } from './core/media'
import { fileMessage } from './core/tree'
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

/**
 * Files copied in Finder, Explorer or a Linux file manager. Electron maps the native file list
 * of each system to text/uri-list; the renderer gets them with the paste event too, but without
 * paths on some systems.
 */
export async function clipboardPaths(): Promise<string[]> {
  const paths: string[] = []
  try {
    for (const item of await clipboard.read()) {
      if (!item.types.includes('text/uri-list')) continue
      for (const line of (await (await item.getType('text/uri-list')).text()).split(/\r?\n/)) {
        if (!line.startsWith('file://')) continue
        try {
          const path = fileURLToPath(line.trim())
          if (isAbsolute(path) && !paths.includes(path)) paths.push(path)
        } catch {
          /* Not a local file. */
        }
      }
    }
  } catch {
    /* Nothing readable on the clipboard. */
  }
  return paths.slice(0, 32)
}

const peerId = z.string().regex(/^[a-f0-9]{64}$/)
const relativePath = z.string().max(4096)
const localLocation = z.object({ side: z.literal('local'), root: z.string().max(100), path: relativePath })
const fileLocation = z.discriminatedUnion('side', [
  localLocation,
  z.object({ side: z.literal('remote'), peer: peerId, share: z.uuid(), path: relativePath })
])
const fileName = z.string().min(1).max(255)
const grants = z.record(peerId, z.enum(['read', 'write'])).refine((value) => Object.keys(value).length <= 64)
const pairRevision = z.string().regex(/^[a-f0-9]{64}$/)
const syncDirection = z.enum(['push', 'pull'])
const pairSchema = z.object({
  revision: pairRevision.optional(),
  id: z.uuid().optional(),
  name: z.string().max(80),
  local: z.object({ root: z.string().max(100), path: relativePath }).optional(),
  peerId,
  share: z.uuid(),
  shareName: z.string().max(80),
  remotePath: relativePath,
  direction: syncDirection,
  excludes: z.array(z.string().max(300)).max(300)
})
const menuSchema = z
  .array(
    z.union([
      z.object({ type: z.literal('separator') }),
      z.object({ id: z.string().max(100), label: z.string().max(100), enabled: z.boolean().optional() })
    ])
  )
  .max(40)

export function wireIPC(context: IpcContext): void {
  // Capability tokens for files the user picked, dropped or pasted. The renderer never
  // supplies a path to the send handler.
  const drafts = new Map<string, string>()
  const sending = new Set<string>()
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
  // File operations report what went wrong in words rather than error codes.
  const handleFiles = (channel: string, fn: (...args: never[]) => unknown): void =>
    handle(channel, async (...args: never[]) => {
      try {
        return await fn(...args)
      } catch (error) {
        throw new Error(fileMessage(error))
      }
    })
  const registerFiles = async (paths: string[]): Promise<DraftFile[]> => {
    if (paths.length > 32) throw new Error('一次最多添加 32 个文件。')
    const result: DraftFile[] = []
    for (const path of paths) {
      const info = await stat(path)
      if (!info.isFile()) throw new Error('请将文件夹压缩后发送。')
      result.push({ token: randomUUID(), name: basename(path), size: info.size, mime: mimeType(path) })
    }
    // Recheck capacity after the last await, then publish the entire batch in one turn.
    if (drafts.size + paths.length > 128) throw new Error('草稿中的附件过多，请先发送或移除一些附件。')
    for (const [index, file] of result.entries()) drafts.set(file.token, paths[index])
    return result
  }
  const node = context.node
  const fileId = z.uuid()

  handle('update-state', () => context.updater().snapshot())
  handle('update-check', () => context.updater().check())
  handle('update-download', () => context.updater().download())
  handle('update-cancel', () => context.updater().cancel())
  handle('update-install', () => context.updater().install())
  handle('update-renderer-ready', () => context.updater().rendererReady(node().profile.id))
  handle('open-releases', () => shell.openExternal(`${RELEASE_BASE}/latest`))

  handle('snapshot', () => context.snapshot())
  handle('history', (id: string, before?: number) =>
    node().history(
      idSchema.parse(id),
      before === undefined ? undefined : z.number().int().positive().parse(before)
    )
  )
  handle('transfer-states', (id: string, ids: string[]) =>
    node().transferStates(idSchema.parse(id), z.array(fileId).max(TRANSFER_BATCH).parse(ids))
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
    const ids = z.array(z.uuid()).max(32).parse(tokens)
    if (new Set(ids).size !== ids.length) throw new Error('附件重复，请重新选择。')
    const approved = ids.map((token) => {
      if (sending.has(token)) throw new Error('附件正在发送，请勿重复发送。')
      const path = drafts.get(token)
      if (!path) throw new Error('附件已失效，请重新选择。')
      return path
    })
    for (const token of ids) sending.add(token)
    try {
      await node().send(idSchema.parse(id), z.string().max(64_000).parse(text), approved)
      for (const token of ids) drafts.delete(token)
    } finally {
      for (const token of ids) sending.delete(token)
    }
  })
  handle('read', (id: string, through?: number) => {
    const seq = z.number().int().positive().optional().parse(through)
    if (node().store.read(idSchema.parse(id), seq)) node().changed()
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
  handle('paste-files', async () => registerFiles(await clipboardPaths()))
  handle('discard-files', (tokens: string[]) => {
    for (const token of z.array(z.uuid()).max(128).parse(tokens)) drafts.delete(token)
  })
  handle('connect', (address: string) => node().connect(z.string().max(100).parse(address)))
  handle('copy', (text: string) => clipboard.writeText(z.string().max(MAX_COPY_CHARS).parse(text)))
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
    if (result.canceled || !result.filePath || resolve(result.filePath) === resolve(path)) return
    await exportAttachment(file, result.filePath, (id) => node().store.transfer(id))
  })
  handle('open-file', async (id: string) => {
    const path = transferPath(node().store, fileId.parse(id))
    if (!path) throw new Error('文件尚未接收完成。')
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  })
  handle('copy-image', async (id: string) => {
    const file = node().store.transfer(fileId.parse(id))
    if (
      !file ||
      !IMAGE_TYPES.has(file.mime) ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      file.state !== 'complete'
    )
      throw new Error('图片不可用。')
    if (!canPreviewImage(file)) throw new Error('图片过大，无法复制，请使用「另存为」。')
    const image = nativeImage.createFromBuffer(await localImage(file, (id) => node().store.transfer(id)))
    if (image.isEmpty()) throw new Error('无法读取这张图片。')
    const png = image.toPNG()
    return clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })
    ])
  })
  handle('forward', (messageId: string, conversationId: string) =>
    node().forward(z.uuid().parse(messageId), idSchema.parse(conversationId))
  )
  handle('delete-message', async (messageId: string) => {
    const id = z.uuid().parse(messageId)
    const window = context.window()
    const message = node().store.message(id)
    if (!message) return false
    const count = message.attachments.length
    const options = {
      type: 'warning' as const,
      buttons: [count ? '删除整条消息' : '删除', '取消'],
      defaultId: 1,
      cancelId: 1,
      message: count ? `删除整条消息及其 ${count} 个附件记录？` : '删除这条消息？',
      detail: count
        ? '本机将删除整条消息和全部附件记录。未被其他消息引用的接收副本也会删除，发送的原文件保留。其他设备的已有记录不受影响。'
        : '仅删除本机的这条消息。其他设备的已有记录不受影响。'
    }
    const { response } = window
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options)
    if (response !== 0) return false
    await node().deleteMessage(id)
    return true
  })
  handle('menu', (items: unknown) => {
    const list = menuSchema.parse(items)
    const window = context.window()
    if (!window || !list.length) return null
    return new Promise<string | null>((resolve) => {
      let chosen: string | null = null
      const template = list.map((item): MenuItemConstructorOptions =>
        'type' in item
          ? { type: 'separator' }
          : {
              label: item.label,
              enabled: item.enabled !== false,
              click: () => {
                chosen = item.id
                resolve(item.id)
              }
            }
      )
      // Some systems report the closed menu before the click.
      Menu.buildFromTemplate(template).popup({
        window,
        callback: () => setTimeout(() => resolve(chosen), 60)
      })
    })
  })

  const jobs = () => node().jobs
  const chooseFolder = async (title: string): Promise<string | null> => {
    const window = context.window()
    const options = { title, properties: ['openDirectory' as const, 'createDirectory' as const] }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
  }
  handleFiles('files-state', () => node().filesState())
  handleFiles('files-list', (location: unknown) => jobs().listing(fileLocation.parse(location)))
  handleFiles('files-shares', (peer: string) => jobs().shares(peerId.parse(peer)))
  handleFiles('files-add-root', async () => {
    const folder = await chooseFolder('选择本机文件夹')
    return folder ? jobs().addRoot(folder) : null
  })
  handleFiles('files-remove-root', (id: string) => jobs().removeRoot(z.string().max(100).parse(id)))
  handleFiles('files-mkdir', (location: unknown, name: string) =>
    jobs().mkdir(fileLocation.parse(location), fileName.parse(name))
  )
  handleFiles('files-rename', (location: unknown, from: string, to: string) =>
    jobs().rename(fileLocation.parse(location), fileName.parse(from), fileName.parse(to))
  )
  handleFiles('files-remove', (location: unknown, names: string[]) =>
    jobs().remove(fileLocation.parse(location), z.array(fileName).min(1).max(1000).parse(names))
  )
  handleFiles('files-transfer', (from: unknown, names: string[], to: unknown) =>
    jobs().transfer(
      fileLocation.parse(from),
      z.array(fileName).min(1).max(1000).parse(names),
      fileLocation.parse(to)
    )
  )
  handleFiles('files-open', async (location: unknown, name: string) => {
    const path = await (await jobs().local(localLocation.parse(location))).locate(fileName.parse(name))
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  })
  handleFiles('files-reveal', async (location: unknown, name: string) => {
    shell.showItemInFolder(
      await (await jobs().local(localLocation.parse(location))).locate(fileName.parse(name))
    )
  })
  handleFiles('files-add-share', async () => {
    const folder = await chooseFolder('选择要共享的文件夹')
    return folder ? node().shares.add(folder) : null
  })
  handleFiles('files-update-share', (id: string, patch: unknown) =>
    node().shares.update(
      z.uuid().parse(id),
      z.object({ name: z.string().max(80).optional(), grants: grants.optional() }).parse(patch)
    )
  )
  handleFiles('files-remove-share', (id: string) => node().shares.remove(z.uuid().parse(id)))
  handleFiles('files-reveal-share', async (id: string) => {
    const share = node().shares.find(z.uuid().parse(id))
    if (!share) throw new Error('共享文件夹不存在。')
    const error = await shell.openPath(share.path)
    if (error) throw new Error(error)
  })
  handleFiles('files-save-pair', (pair: unknown) => jobs().savePair(pairSchema.parse(pair)))
  handleFiles('files-set-direction', (id: string, direction: string, revision: string) =>
    jobs().setDirection(z.uuid().parse(id), syncDirection.parse(direction), pairRevision.parse(revision))
  )
  handleFiles('files-remove-pair', (id: string) => jobs().removePair(z.uuid().parse(id)))
  handleFiles('files-sync', (id: string, direction: string, revision?: string) =>
    jobs().sync(z.uuid().parse(id), syncDirection.parse(direction), pairRevision.optional().parse(revision))
  )
  handleFiles('files-confirm', (id: string) => jobs().confirm(z.uuid().parse(id)))
  handleFiles('files-cancel', (id: string) => jobs().cancel(z.uuid().parse(id)))
  handleFiles('files-clear', () => jobs().clear())
  handle('open-data', () => {
    void shell.openPath(app.getPath('userData'))
  })
  handle('search', (query: string) => node().store.search(z.string().max(200).parse(query)))
  handle('search-conversation', (request: unknown) =>
    node().store.searchConversation(conversationSearchSchema.parse(request))
  )
}
