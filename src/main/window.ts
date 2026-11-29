import { BrowserWindow, nativeTheme, type BrowserWindowConstructorOptions } from 'electron'

/** Height of the custom title bar on macOS and Windows; matches --titlebar-height in style.css. */
export const TITLEBAR_HEIGHT = 40

// Keep in sync with --bg, --frame and --sub in renderer/src/style.css.
const PALETTE = {
  light: { background: '#f8f7f3', frame: '#ecebe4', symbol: '#5b5e54' },
  dark: { background: '#23251f', frame: '#1a1c17', symbol: '#d7d6cc' }
}
const palette = () => PALETTE[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']

function chrome(): BrowserWindowConstructorOptions {
  if (process.platform === 'darwin')
    return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 13 } }
  if (process.platform === 'win32')
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: palette().frame, symbolColor: palette().symbol, height: TITLEBAR_HEIGHT }
    }
  // Linux keeps the desktop's own title bar and window controls (GNOME, KDE, Wayland CSD).
  // A hidden title bar there has no controls at all. Alt shows the menu bar.
  return { autoHideMenuBar: true }
}

export function createMainWindow(options: { icon: string; preload: string; dev?: string }): BrowserWindow {
  const window = new BrowserWindow({
    title: 'Nearlink · 邻线',
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: palette().background,
    icon: options.icon,
    show: false,
    ...chrome(),
    webPreferences: {
      preload: options.preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })
  const session = window.webContents.session
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  session.webRequest.onHeadersReceived((details, callback) =>
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          options.dev
            ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: nearlink-media:; connect-src 'self' ws://localhost:* http://localhost:* http://127.0.0.1:* ws://127.0.0.1:*"
            : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: nearlink-media:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
        ]
      }
    })
  )
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const repaint = (): void => applyWindowTheme(window)
  nativeTheme.on('updated', repaint)
  window.once('closed', () => nativeTheme.off('updated', repaint))
  return window
}

/** Follows the effective light/dark theme; call after nativeTheme.themeSource changes. */
export function applyWindowTheme(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const colors = palette()
  window.setBackgroundColor(colors.background)
  if (process.platform === 'win32')
    window.setTitleBarOverlay({ color: colors.frame, symbolColor: colors.symbol, height: TITLEBAR_HEIGHT })
}
