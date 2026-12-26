import { app, BrowserWindow, dialog, Menu, Notification, shell } from 'electron'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WireMessage } from '../shared/validation'
import { LanNode } from './core/node'
import { stopAttachmentExports } from './core/media'
import { attachmentSummary } from './core/store'
import { applicationMenu, createTray, type DesktopActions } from './desktop'
import { wireIPC } from './ipc'
import { PreferenceService } from './preferences'
import { handleProtocols, registerSchemes } from './protocols'
import type { UpdateController } from './updater/controller'
import { createUpdater, updateTesting } from './updates'
import { createMainWindow } from './window'

const here = dirname(fileURLToPath(import.meta.url))
const rendererRoot = resolve(here, '../renderer')
const resources = app.isPackaged ? process.resourcesPath : resolve(here, '../../resources')
const iconPath = join(resources, 'icon.png')
/** Freedesktop application id; matches `desktopName` in package.json and the .desktop file. */
const DESKTOP_ID = 'io.nearlink.Nearlink'

if (process.env.NEARLINK_DATA_DIR) app.setPath('userData', resolve(process.env.NEARLINK_DATA_DIR))
app.setName('Nearlink')
if (updateTesting() && /^\d{2,5}$/.test(process.env.NEARLINK_UPDATE_TEST_DEBUG_PORT || ''))
  app.commandLine.appendSwitch('remote-debugging-port', process.env.NEARLINK_UPDATE_TEST_DEBUG_PORT!)
registerSchemes()

let window: BrowserWindow | null = null
let node: LanNode | undefined
let updater: UpdateController | undefined
let preferences: PreferenceService | undefined
let tray: ReturnType<typeof createTray> | undefined
let quitting = false
let stopping = false
let stopped = false
let refresh: ReturnType<typeof setTimeout> | undefined
let filesRefresh: ReturnType<typeof setTimeout> | undefined
let badge = 0

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => showWindow())
  app.on('activate', () => showWindow())
  app.on('window-all-closed', () => {
    /* Keep receiving on the LAN from the tray. */
  })
  app.on('before-quit', (event) => {
    quitting = true
    if (!stopped && node) {
      event.preventDefault()
      void stopNode().finally(() => app.quit())
    }
  })
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      dialog.showErrorBox('Nearlink 无法启动', error instanceof Error ? error.message : String(error))
      stopped = true
      app.quit()
    })
}

function send(channel: string, ...args: unknown[]): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...args)
}
function showWindow(): void {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}
function showPanel(panel: 'updates' | 'settings', check = false): void {
  showWindow()
  send('nearlink:open-panel', panel)
  if (check) void updater?.check()
}

/** Stops the LAN node. Its database closes at the end, so a refresh still scheduled must not run. */
function stopNode(): Promise<void> {
  clearTimeout(refresh)
  clearTimeout(filesRefresh)
  refresh = filesRefresh = undefined
  stopping = true
  return stopAttachmentExports()
    .then(() => node!.stop())
    .finally(() => {
      stopped = true
    })
}

function scheduleRefresh(): void {
  if (refresh || stopping) return
  refresh = setTimeout(() => {
    refresh = undefined
    send('nearlink:changed')
    const unread = node!.store.unreadTotal()
    tray?.setUnread(unread)
    if (unread === badge) return
    badge = unread
    if (process.platform === 'darwin') app.dock?.setBadge(unread ? String(unread) : '')
    // Ubuntu Dock and KDE show this through the LauncherEntry D-Bus API.
    else if (process.platform === 'linux') app.setBadgeCount(unread)
  }, 100)
}

/** Shared folders, sync pairs and file jobs; progress arrives several times a second. */
function scheduleFilesRefresh(): void {
  if (filesRefresh || stopping) return
  filesRefresh = setTimeout(() => {
    filesRefresh = undefined
    send('nearlink:files-changed')
  }, 100)
}

function notify(message: WireMessage): void {
  if (!preferences?.notifications || !Notification.isSupported()) return
  if (window?.isVisible() && window.isFocused()) return
  const peer = node!.store.peer(message.senderId)
  const conversation = node!.store.conversation(message.conversationId)
  const sender = peer?.name || '附近设备'
  const preview = preferences.notificationPreviews
  const notification = new Notification({
    title: preview
      ? conversation?.kind === 'group'
        ? `${conversation.title} · ${sender}`
        : sender
      : 'Nearlink',
    body: preview ? message.text.slice(0, 150) || attachmentSummary(message.attachments) : '收到一条新消息',
    icon: iconPath,
    silent: true
  })
  notification.on('click', () => {
    showWindow()
    send('nearlink:open-conversation', message.conversationId)
  })
  notification.show()
}

/** Closing the window keeps the app receiving; say so once where that is unusual. */
function backgroundHint(): void {
  if (process.platform === 'darwin' || !node || node.store.setting('background-hint')) return
  node.store.setSetting('background-hint', '1')
  if (!Notification.isSupported()) return
  new Notification({
    title: 'Nearlink 仍在后台运行',
    body: '关闭窗口后仍会接收消息和文件。再次打开 Nearlink 即可回到窗口；完全退出请使用托盘菜单或 Ctrl+Q。',
    icon: iconPath,
    silent: true
  }).show()
}

async function start(): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId('io.nearlink.desktop')
  node = await LanNode.create({
    dataDir: app.getPath('userData'),
    discovery: process.env.NEARLINK_NO_DISCOVERY !== '1',
    // Files deleted here, or by a device syncing into a shared folder, can be restored.
    trash: (path) => shell.trashItem(path)
  })
  await node.start()
  const failSnapshot = updateTesting() && process.env.NEARLINK_UPDATE_TEST_FAIL_VERSION === app.getVersion()
  preferences = new PreferenceService(node.store, DESKTOP_ID)
  preferences.applyAppearance()
  updater = await createUpdater({
    resources,
    shutdown: async () => {
      await stopNode()
      quitting = true
    }
  })
  updater.on('change', (state) => send('nearlink:update-state', state))
  await updater.restore()
  handleProtocols(rendererRoot, () => node!.store)

  const actions: DesktopActions = {
    show: showWindow,
    checkUpdates: () => showPanel('updates', true),
    openSettings: () => showPanel('settings'),
    openData: () => void shell.openPath(app.getPath('userData')),
    quit: () => app.quit()
  }
  Menu.setApplicationMenu(applicationMenu(actions))
  app.setAboutPanelOptions({
    applicationName: 'Nearlink',
    applicationVersion: app.getVersion(),
    copyright: 'MIT License',
    website: 'https://github.com/lanhas/nearlink',
    iconPath
  })

  const dev = process.env.ELECTRON_RENDERER_URL
  window = createMainWindow({ icon: iconPath, preload: join(here, '../preload/index.cjs'), dev })
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    window?.hide()
    backgroundHint()
  })
  const hidden = preferences.startedHidden
  window.once('ready-to-show', () => {
    if (!hidden) window?.show()
  })
  wireIPC({
    window: () => window,
    node: () => node!,
    updater: () => updater!,
    preferences: () => preferences!,
    snapshot: () => {
      if (failSnapshot) throw new Error('Simulated failure loading the initial snapshot.')
      return {
        ...node!.snapshot(),
        version: app.getVersion(),
        preferences: preferences!.snapshot(),
        canOpenAtLogin: preferences!.canOpenAtLogin
      }
    },
    preferencesChanged: () => send('nearlink:changed')
  })
  node.on('change', scheduleRefresh)
  node.on('files', scheduleFilesRefresh)
  node.on('message', notify)
  tray = createTray(iconPath, actions)
  scheduleRefresh()

  if (dev) await window.loadURL(dev)
  else await window.loadURL('nearlink://app/index.html')
  // In rollback tests the document loads successfully but the app stays on its loading screen.
  if (failSnapshot) setTimeout(() => app.exit(1), 2000)
  if (process.argv.includes('--nearlink-update-failed')) {
    updater.reportError(new Error('更新未完成，已重新打开应用。请重试或查看更新日志。'))
    setTimeout(() => showPanel('updates'), 500)
  }
}
