import { app, net } from 'electron'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { UpdateController } from './updater/controller'
import type { UpdateTarget } from './updater/manifest'
import { DEB_PACKAGE, prepareUpdate } from './updater/platform'

/** Isolated update integration tests; never active for a normal profile. */
export const updateTesting = (): boolean =>
  process.env.NEARLINK_UPDATE_TESTING === '1' && Boolean(process.env.NEARLINK_DATA_DIR)

/** Install location of the deb package (electron-builder: /opt/<productName>/<executableName>). */
const DEB_EXECUTABLE = '/opt/Nearlink/nearlink'

export function updateTarget(): UpdateTarget | null {
  if (!app.isPackaged && !updateTesting()) return null
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'mac-arm64'
  if (process.platform === 'win32' && process.arch === 'x64')
    return process.env.PORTABLE_EXECUTABLE_FILE ? 'win-x64-portable' : 'win-x64'
  if (process.platform === 'linux' && process.arch === 'x64') {
    if (process.env.APPIMAGE) return 'linux-x64-appimage'
    if (process.execPath === DEB_EXECUTABLE && existsSync(`/var/lib/dpkg/info/${DEB_PACKAGE}.list`))
      return 'linux-x64-deb'
  }
  // Other architectures, tar.gz and source builds update from the release page.
  return null
}

export async function createUpdater(options: {
  resources: string
  shutdown: () => Promise<void>
}): Promise<UpdateController> {
  let releaseBase: string | undefined
  if (updateTesting() && process.env.NEARLINK_UPDATE_TEST_FEED) {
    const url = new URL(process.env.NEARLINK_UPDATE_TEST_FEED)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/releases')
      throw new Error('无效的本地更新测试地址。')
    releaseBase = url.href.replace(/\/$/, '')
  }
  return new UpdateController({
    currentVersion: app.getVersion(),
    startupJob: process.argv.find((arg) => arg.startsWith('--nearlink-update-job='))?.split('=')[1],
    target: updateTarget(),
    directory: join(app.getPath('userData'), 'updates'),
    publicKey: await readFile(join(options.resources, 'update-public-key.pem'), 'utf8'),
    fetch: (url, init) => net.fetch(url, init),
    releaseBase,
    prepare: (update) =>
      prepareUpdate(update, {
        executable: process.execPath,
        portableExecutable: process.env.PORTABLE_EXECUTABLE_FILE,
        appImage: process.env.APPIMAGE,
        pid: process.pid
      }),
    shutdown: options.shutdown,
    quit: () => app.quit()
  })
}
