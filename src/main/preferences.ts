import { app, nativeTheme } from 'electron'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Appearance, Preferences } from '../shared/types'
import { HIDDEN_FLAG, linuxAutostartEntry } from './autostart'
import type { Store } from './core/store'

const appearanceSchema = z.enum(['system', 'light', 'dark'])
export const preferencesPatchSchema = z.strictObject({
  appearance: appearanceSchema.optional(),
  notifications: z.boolean().optional(),
  notificationPreviews: z.boolean().optional(),
  openAtLogin: z.boolean().optional()
})
export class PreferenceService {
  /** Login item state is read from the system once, then tracked here. */
  private loginItemEnabled?: boolean
  constructor(
    private readonly store: Store,
    private readonly desktopId: string
  ) {}

  get appearance(): Appearance {
    const value = appearanceSchema.safeParse(this.store.setting('appearance'))
    return value.success ? value.data : 'system'
  }
  get notifications(): boolean {
    return this.store.setting('notifications') !== 'false'
  }
  get notificationPreviews(): boolean {
    return this.store.setting('notificationPreviews') !== 'false'
  }
  /** Login items would start the default profile, so isolated and unpackaged runs never register. */
  get canOpenAtLogin(): boolean {
    return app.isPackaged && !process.env.NEARLINK_DATA_DIR
  }
  get openAtLogin(): boolean {
    if (!this.canOpenAtLogin) return false
    this.loginItemEnabled ??=
      process.platform === 'linux'
        ? existsSync(this.autostartFile())
        : app.getLoginItemSettings(this.loginItem()).openAtLogin
    return this.loginItemEnabled
  }
  snapshot(): Preferences {
    return {
      appearance: this.appearance,
      notifications: this.notifications,
      notificationPreviews: this.notificationPreviews,
      openAtLogin: this.openAtLogin
    }
  }
  applyAppearance(): void {
    nativeTheme.themeSource = this.appearance
  }
  async update(patch: z.infer<typeof preferencesPatchSchema>): Promise<Preferences> {
    if (patch.appearance) {
      this.store.setSetting('appearance', patch.appearance)
      this.applyAppearance()
    }
    if (patch.notifications !== undefined) this.store.setSetting('notifications', String(patch.notifications))
    if (patch.notificationPreviews !== undefined)
      this.store.setSetting('notificationPreviews', String(patch.notificationPreviews))
    if (patch.openAtLogin !== undefined) {
      if (!this.canOpenAtLogin) throw new Error('此安装方式不支持开机启动。')
      await this.setOpenAtLogin(patch.openAtLogin)
    }
    return this.snapshot()
  }
  /** True when the operating system launched the app at login. */
  get startedHidden(): boolean {
    if (process.argv.includes(HIDDEN_FLAG)) return true
    return process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin
  }

  private autostartFile(): string {
    return join(app.getPath('appData'), 'autostart', `${this.desktopId}.desktop`)
  }
  /** Windows registers the original portable EXE, not its temporary extraction. */
  private loginItem(): { path: string; args: string[] } {
    return { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: [HIDDEN_FLAG] }
  }
  private async setOpenAtLogin(enabled: boolean): Promise<void> {
    this.loginItemEnabled = undefined
    if (process.platform !== 'linux') {
      app.setLoginItemSettings({ openAtLogin: enabled, ...this.loginItem() })
      return
    }
    const file = this.autostartFile()
    if (!enabled) return void (await rm(file, { force: true }))
    await mkdir(join(app.getPath('appData'), 'autostart'), { recursive: true })
    // An AppImage runs from a temporary mount; autostart must point at the image itself.
    await writeFile(file, linuxAutostartEntry(process.env.APPIMAGE || process.execPath), { mode: 0o644 })
  }
}
