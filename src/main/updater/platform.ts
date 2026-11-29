import { spawn, execFile } from 'node:child_process'
import { constants, closeSync, existsSync, openSync } from 'node:fs'
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { type DownloadedUpdate, verifyDownload } from './controller'
import {
  debInstallScript,
  posixHelper,
  relaunchHelper,
  windowsHelper,
  windowsHelperArguments,
  windowsHelperPayload
} from './helpers'

const execute = promisify(execFile)

interface PlatformOptions {
  executable: string
  portableExecutable?: string
  /** Path of the running AppImage (`$APPIMAGE`). */
  appImage?: string
  pid: number
}
type Mode = 'mac' | 'nsis' | 'portable' | 'appimage' | 'deb'
const MODES: Record<DownloadedUpdate['target'], Mode> = {
  'mac-arm64': 'mac',
  'win-x64': 'nsis',
  'win-x64-portable': 'portable',
  'linux-x64-appimage': 'appimage',
  'linux-x64-deb': 'deb'
}
export const DEB_PACKAGE = 'nearlink'
/** Helpers run in bash where available so they can close inherited descriptors. */
const posixShell = (): string => (existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh')

/** Environment for helpers that outlive the application. */
function helperEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  // Signing credentials are only used by the release/test process, never the app helper.
  delete env.NEARLINK_UPDATE_PRIVATE_KEY
  delete env.ELECTRON_RUN_AS_NODE
  // A new AppImage runtime sets these for its own mount.
  for (const name of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete env[name]
  return env
}

/** Reads `Package` and `Version` from a .deb without installing it. */
export async function debFields(path: string): Promise<{ package: string; version: string }> {
  const { stdout } = await execute('dpkg-deb', ['--field', path, 'Package', 'Version'], { timeout: 30_000 })
  const field = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, 'm').exec(stdout)?.[1].trim() || ''
  return { package: field('Package'), version: field('Version') }
}

/** Installs a verified .deb as root: pkexec shows the desktop's authentication dialog. */
async function installDeb(update: DownloadedUpdate): Promise<void> {
  const root = process.getuid?.() === 0
  const command = root ? '/bin/sh' : '/usr/bin/pkexec'
  const args = [
    ...(root ? [] : ['/bin/sh']),
    '-c',
    debInstallScript,
    'nearlink-update',
    update.path,
    update.artifact.sha256,
    update.version
  ]
  const log = openSync(join(update.directory, 'install.log'), 'a', 0o600)
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', log, log], cwd: update.directory })
    child.on('error', reject)
    child.on('exit', resolve)
  })
    .catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'ENOENT'
        ? new Error('系统缺少 pkexec，无法安装更新。请从发布页下载安装包。')
        : error
    })
    .finally(() => closeSync(log))
  if (code === 0) return
  // pkexec: 126 = dialog dismissed or not authorized, 127 = authentication failed.
  if (!root && (code === 126 || code === 127)) throw new Error('未获得管理员授权，更新已取消。')
  throw new Error(`安装更新失败（退出码 ${code}），请查看更新目录中的 install.log。`)
}

export async function prepareUpdate(
  update: DownloadedUpdate,
  options: PlatformOptions
): Promise<() => Promise<void>> {
  const executable = await realpath(options.executable)
  const job = {
    id: update.id,
    directory: update.directory,
    package: update.path,
    version: update.version,
    pid: options.pid,
    mode: MODES[update.target],
    target: executable,
    executable,
    candidate: '',
    backup: '',
    stage: ''
  }
  const jobFile = join(update.directory, 'job.json')
  await mkdir(update.directory, { recursive: true, mode: 0o700 })
  await rm(join(update.directory, 'healthy.json'), { force: true })
  await rm(join(update.directory, 'helper-ready'), { force: true })
  try {
    if (job.mode === 'mac') {
      job.target = dirname(dirname(dirname(executable)))
      if (!job.target.endsWith('.app')) throw new Error('请使用已安装的 Nearlink 应用检查更新。')
      const parent = dirname(job.target)
      try {
        await access(parent, constants.W_OK)
        job.stage = await mkdtemp(join(parent, '.Nearlink-update-'))
      } catch {
        throw new Error('应用目录不可写。请将 Nearlink 移到可写的应用程序目录后重试。')
      }
      job.candidate = join(job.stage, 'Nearlink.app')
      job.backup = join(job.stage, 'Previous.app')
      job.executable = join(job.target, 'Contents/MacOS/Nearlink')
      await execute('/usr/bin/ditto', ['-x', '-k', update.path, job.stage], { timeout: 120_000 })
      const info = await lstat(job.candidate)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('更新包中没有有效的 Nearlink 应用。')
      const plist = join(job.candidate, 'Contents/Info.plist')
      const identifier = await execute('/usr/bin/plutil', [
        '-extract',
        'CFBundleIdentifier',
        'raw',
        '-o',
        '-',
        plist
      ])
      const version = await execute('/usr/bin/plutil', [
        '-extract',
        'CFBundleShortVersionString',
        'raw',
        '-o',
        '-',
        plist
      ])
      if (identifier.stdout.trim() !== 'io.nearlink.desktop' || version.stdout.trim() !== update.version)
        throw new Error('更新应用的标识或版本不匹配。')
      await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', job.candidate], {
        timeout: 60_000
      })
      await writeFile(join(update.directory, 'helper.sh'), posixHelper, { mode: 0o600 })
    } else if (job.mode === 'appimage') {
      if (!options.appImage) throw new Error('无法定位 AppImage 文件。')
      job.target = job.executable = await realpath(options.appImage)
      try {
        await access(dirname(job.target), constants.W_OK)
      } catch {
        throw new Error('AppImage 所在目录不可写。请将它移到可写的目录后重试。')
      }
      // Same directory as the image, so the helper can swap it with an atomic rename.
      job.candidate = join(dirname(job.target), `.Nearlink-update-${update.id}.AppImage`)
      job.backup = join(dirname(job.target), `.Nearlink-previous-${update.id}.AppImage`)
      await copyFile(update.path, job.candidate)
      await chmod(job.candidate, 0o755)
      await verifyDownload(job.candidate, update.artifact)
      await writeFile(join(update.directory, 'helper.sh'), posixHelper, { mode: 0o600 })
    } else if (job.mode === 'deb') {
      // Checked here for a clear message; the privileged script verifies its own copy again.
      const fields = await debFields(update.path).catch(() => {
        throw new Error('无法读取更新安装包，请确认系统提供 dpkg-deb。')
      })
      if (fields.package !== DEB_PACKAGE || fields.version !== update.version)
        throw new Error('更新安装包的标识或版本不匹配。')
    } else {
      await writeFile(join(update.directory, 'helper.ps1'), windowsHelper, { mode: 0o600 })
      if (job.mode === 'portable') {
        if (!options.portableExecutable) throw new Error('无法定位便携版应用。')
        job.target = await realpath(options.portableExecutable)
        job.candidate = join(dirname(job.target), `.Nearlink-update-${update.id}.exe`)
        job.backup = join(dirname(job.target), `.Nearlink-previous-${update.id}.exe`)
        await copyFile(update.path, job.candidate)
        await verifyDownload(job.candidate, update.artifact)
      }
      if (basename(job.target).toLowerCase().endsWith('.exe') === false)
        throw new Error('无法定位 Windows 应用。')
      await access(dirname(job.target), constants.W_OK)
    }
    await writeFile(jobFile, JSON.stringify(job), { mode: 0o600 })
  } catch (error) {
    if (job.stage) await rm(job.stage, { recursive: true, force: true })
    if (job.candidate && (job.mode === 'portable' || job.mode === 'appimage'))
      await rm(job.candidate, { force: true })
    throw error
  }

  if (job.mode === 'deb')
    return async () => {
      await installDeb(update)
      await rm(update.path, { force: true })
      // The package replaced the files on disk; start the new version once this one exits.
      await writeFile(join(update.directory, 'relaunch.sh'), relaunchHelper, { mode: 0o600 })
      const fd = openSync(join(update.directory, 'relaunch.log'), 'a', 0o600)
      const args = [String(job.pid), job.executable, `--nearlink-update-job=${update.id}`]
      spawn(posixShell(), ['-c', relaunchHelper, 'nearlink-relaunch', ...args], {
        cwd: update.directory,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: helperEnv()
      }).unref()
      closeSync(fd)
    }

  return async () => {
    const posix = job.mode === 'mac' || job.mode === 'appimage'
    const fd = openSync(join(update.directory, 'helper.log'), 'a', 0o600)
    const env = helperEnv({ NEARLINK_UPDATE_JOB_FILE: jobFile })
    if (!posix) env.NEARLINK_UPDATE_HELPER_COMMAND = windowsHelperPayload()
    // helper.sh is kept next to the logs for diagnosis; the script runs from memory.
    const command = posix ? posixShell() : 'powershell.exe'
    const args = posix
      ? [
          '-c',
          posixHelper,
          'nearlink-update',
          String(job.pid),
          job.target,
          job.candidate,
          job.backup,
          job.stage,
          job.directory,
          job.id,
          job.executable,
          job.package
        ]
      : windowsHelperArguments()
    const child = spawn(command, args, {
      cwd: update.directory,
      // The Windows launcher starts a helper outside libuv's parent-exit job.
      detached: posix,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
      env
    })
    closeSync(fd)
    let launchError: Error | undefined
    let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined
    child.on('error', (error) => {
      launchError = error
    })
    child.on('exit', (code, signal) => {
      exited = { code, signal }
    })
    for (let attempt = 0; attempt < 250; attempt++) {
      if (launchError || exited) {
        await writeFile(
          join(update.directory, 'helper-exit.json'),
          JSON.stringify({ pid: child.pid, ...exited, error: launchError?.message })
        )
        throw launchError || new Error(`更新辅助程序无法启动（退出码 ${exited?.code}），请查看更新日志。`)
      }
      try {
        await access(join(update.directory, 'helper-ready'))
        child.unref()
        return
      } catch {
        await delay(20)
      }
    }
    child.kill()
    throw new Error('更新辅助程序启动超时。')
  }
}
