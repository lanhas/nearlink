import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'

export interface DesktopActions {
  show(): void
  checkUpdates(): void
  openSettings(): void
  openData(): void
  quit(): void
}

export function applicationMenu(actions: DesktopActions): Menu {
  const mac = process.platform === 'darwin'
  const checkUpdates: MenuItemConstructorOptions = {
    id: 'check-updates',
    label: '检查更新…',
    click: actions.checkUpdates
  }
  const settings: MenuItemConstructorOptions = {
    label: '设置…',
    accelerator: 'CommandOrControl+,',
    click: actions.openSettings
  }
  const template: MenuItemConstructorOptions[] = [
    mac
      ? {
          label: 'Nearlink',
          submenu: [
            { role: 'about', label: '关于 Nearlink' },
            checkUpdates,
            { type: 'separator' },
            settings,
            { type: 'separator' },
            { role: 'hide', label: '隐藏 Nearlink' },
            { role: 'hideOthers', label: '隐藏其他' },
            { role: 'unhide', label: '全部显示' },
            { type: 'separator' },
            { role: 'quit', label: '退出 Nearlink' }
          ]
        }
      : {
          label: '文件',
          submenu: [
            settings,
            { label: '打开数据目录', click: actions.openData },
            { type: 'separator' },
            // Closing the window keeps receiving in the tray; this really quits.
            { label: '退出', accelerator: 'Ctrl+Q', click: actions.quit }
          ]
        },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        // Most keyboards type "+" with Shift; accept Ctrl/Cmd + "=" as well.
        {
          role: 'zoomIn',
          accelerator: 'CommandOrControl+=',
          visible: false,
          acceleratorWorksWhenHidden: true
        },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const])
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        ...(mac ? [{ role: 'zoom', label: '缩放' } as const] : []),
        { role: 'close', label: '关闭窗口' }
      ]
    },
    ...(mac
      ? []
      : [
          {
            label: '帮助',
            submenu: [
              checkUpdates,
              ...(process.platform === 'linux' ? [{ role: 'about', label: '关于 Nearlink' } as const] : [])
            ]
          }
        ])
  ]
  return Menu.buildFromTemplate(template)
}

export function createTray(icon: string, actions: DesktopActions): { setUnread(count: number): void } {
  const size = process.platform === 'darwin' ? 18 : 32
  const tray = new Tray(nativeImage.createFromPath(icon).resize({ width: size, height: size }))
  tray.setToolTip('Nearlink')
  let shown = -1
  const setUnread = (count: number): void => {
    if (count === shown) return
    shown = count
    // Linux app indicators show neither tooltips nor click events; the menu carries the state.
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: count ? `打开 Nearlink（${count > 99 ? '99+' : count} 条未读）` : '打开 Nearlink',
          click: actions.show
        },
        { label: '检查更新…', click: actions.checkUpdates },
        { type: 'separator' },
        { label: '退出 Nearlink', click: actions.quit }
      ])
    )
  }
  setUnread(0)
  tray.on('click', actions.show)
  return { setUnread }
}
