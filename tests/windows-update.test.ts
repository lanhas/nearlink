import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowsHelper, windowsHelperArguments } from '../src/main/updater/helpers'

const windows = process.platform === 'win32'
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )
const batch = (lines: string[]) => ['@echo off', ...lines, ''].join('\r\n')
/** A stand-in application: records its launch and, when healthy, keeps running like the app. */
const application = (version: string, healthy: boolean) =>
  batch([
    `>> "%NEARLINK_TEST_LAUNCHES%" echo ${version} %*`,
    ...(healthy ? ['type nul > "%NEARLINK_TEST_HEALTHY%"', 'ping -n 60 127.0.0.1 > nul'] : [])
  ])

/** Holds a file open without delete sharing, as an antivirus scan of a new EXE does. */
async function lock(path: string): Promise<ChildProcess> {
  const holder = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$file = [IO.File]::Open($env:NEARLINK_TEST_LOCK, 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('locked'); Start-Sleep -Seconds 120"
    ],
    { env: { ...process.env, NEARLINK_TEST_LOCK: path }, windowsHide: true }
  )
  await new Promise<void>((resolve, reject) => {
    holder.stdout!.on('data', (data) => {
      if (String(data).includes('locked')) resolve()
    })
    holder.on('error', reject)
    holder.on('exit', (code) => reject(new Error(`Lock holder exited with code ${code}.`)))
  })
  return holder
}

async function lockedCleanup(mode: 'portable' | 'nsis') {
  const root = await mkdtemp(join(tmpdir(), 'nearlink-windows-'))
  const id = randomUUID()
  const apps = join(root, 'app dir')
  const directory = join(root, 'updates', id)
  await mkdir(apps)
  await mkdir(directory, { recursive: true })
  const target = join(apps, 'Nearlink.cmd')
  const candidate = join(apps, `.Nearlink-update-${id}.cmd`)
  const backup = join(apps, `.Nearlink-previous-${id}.cmd`)
  const pkg = join(directory, mode === 'nsis' ? 'setup.cmd' : 'Nearlink-win-x64-portable.cmd')
  if (mode === 'portable') {
    await writeFile(target, application('v1', false))
    await writeFile(candidate, application('v2', true))
    await writeFile(pkg, 'downloaded package')
  } else {
    // The silent installer succeeds; the new version is what it leaves at the target.
    await writeFile(target, application('v2', true))
    await writeFile(pkg, batch(['exit /b 0']))
  }
  const running = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300)'])
  const jobFile = join(directory, 'job.json')
  await writeFile(
    jobFile,
    JSON.stringify({
      id,
      directory,
      package: pkg,
      version: '0.2.1',
      pid: running.pid,
      mode,
      target,
      candidate: mode === 'portable' ? candidate : '',
      backup: mode === 'portable' ? backup : '',
      stage: ''
    })
  )
  const holder = await lock(pkg)
  try {
    const helper = spawn('powershell.exe', windowsHelperArguments(windowsHelper), {
      env: {
        ...process.env,
        NEARLINK_UPDATE_JOB_FILE: jobFile,
        NEARLINK_TEST_LAUNCHES: join(root, 'launches.log'),
        NEARLINK_TEST_HEALTHY: join(directory, 'healthy.json')
      },
      windowsHide: true,
      stdio: 'ignore'
    })
    const code = await new Promise<number | null>((resolve) => helper.on('exit', resolve))
    return { root, directory, target, backup, pkg, code, launches: join(root, 'launches.log') }
  } finally {
    holder.kill()
  }
}

test(
  'a file still locked after a healthy Windows update never rolls the update back',
  { skip: !windows, timeout: 180_000 },
  async () => {
    const runs = await Promise.all([lockedCleanup('portable'), lockedCleanup('nsis')])
    try {
      for (const run of runs) {
        assert.equal(run.code, 0, `${run.directory} helper exit code`)
        assert.deepEqual(JSON.parse(await readFile(join(run.directory, 'result.json'), 'utf8')), {
          status: 'complete'
        })
        assert.match(await readFile(run.target, 'utf8'), /echo v2/, 'the new version stays installed')
        assert.equal(await exists(join(run.directory, 'helper-error.log')), false)
        assert.doesNotMatch(await readFile(run.launches, 'utf8'), /--nearlink-update-failed/)
        assert.match(await readFile(join(run.directory, 'helper-trace.log'), 'utf8'), /Could not remove/)
        assert.equal(await exists(run.pkg), true, 'the locked file is left in place')
      }
      assert.equal(await exists(runs[0].backup), false, 'the unlocked portable backup is removed')
    } finally {
      // The stand-in applications keep running for a minute and may still hold their files.
      await Promise.all(runs.map((run) => rm(run.root, { recursive: true, force: true }).catch(() => {})))
    }
  }
)
