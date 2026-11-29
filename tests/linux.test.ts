import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktopExecArgument, linuxAutostartEntry } from '../src/main/autostart'
import { installMode, UpdateController, type DownloadedUpdate } from '../src/main/updater/controller'
import { UPDATE_FILES, type UpdateManifest, type UpdateTarget } from '../src/main/updater/manifest'
import { debFields, prepareUpdate } from '../src/main/updater/platform'
import { closeInherited } from '../src/main/updater/helpers'

const available = (command: string): boolean => {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const posix = process.platform !== 'win32'
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )
async function artifact(path: string) {
  const bytes = await readFile(path)
  return {
    url: 'https://example.invalid/update',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex')
  }
}
async function poll<T>(read: () => Promise<T>, timeout = 15_000): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    try {
      return await read()
    } catch (error) {
      if (Date.now() > deadline) throw error
      await delay(50)
    }
  }
}
/** A stand-in application that records its launches and reports health like Nearlink. */
const fakeApplication = (version: string, healthy: boolean) => `#!/bin/sh
job=""
for arg in "$@"; do case "$arg" in --nearlink-update-job=*) job="\${arg#*=}";; esac; done
printf '%s %s\\n' '${version}' "$*" >> "$NEARLINK_TEST_LAUNCHES"
if [ -n "$job" ] && [ '${healthy ? 'yes' : 'no'}' = yes ]; then printf '{"version":"${version}"}' > "$NEARLINK_TEST_UPDATES/$job/healthy.json"; fi
`

async function appImageCase(healthy: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'nearlink-appimage-'))
  const apps = join(root, "Apps with space's")
  const updates = join(root, 'updates')
  const id = randomUUID()
  const directory = join(updates, id)
  await mkdir(apps)
  await mkdir(directory, { recursive: true })
  const target = join(apps, 'Nearlink.AppImage')
  await writeFile(target, fakeApplication('0.1.2', true), { mode: 0o755 })
  const path = join(directory, UPDATE_FILES['linux-x64-appimage'])
  await writeFile(path, fakeApplication('0.1.3', healthy))
  process.env.NEARLINK_TEST_LAUNCHES = join(root, 'launches.log')
  process.env.NEARLINK_TEST_UPDATES = updates
  const update: DownloadedUpdate = {
    id,
    directory,
    path,
    version: '0.1.3',
    target: 'linux-x64-appimage',
    artifact: await artifact(path)
  }
  // The helper waits for the running application to exit before swapping files.
  const running = spawn('sleep', ['0.3'])
  const launch = await prepareUpdate(update, {
    executable: process.execPath,
    appImage: target,
    pid: running.pid!
  })
  await launch()
  const result = await poll(async () => JSON.parse(await readFile(join(directory, 'result.json'), 'utf8')))
  return {
    root,
    target,
    directory,
    path,
    id,
    result,
    launches: () => readFile(join(root, 'launches.log'), 'utf8')
  }
}

test('install modes follow the update target', () => {
  assert.equal(installMode('linux-x64-deb'), 'package')
  assert.equal(installMode('linux-x64-appimage'), 'replace')
  assert.equal(installMode('mac-arm64'), 'replace')
  assert.equal(installMode(null), 'manual')
})

test('AppImage update swaps the image, restarts it and removes the backup', { skip: !posix }, async () => {
  const run = await appImageCase(true)
  try {
    assert.equal(run.result.status, 'complete')
    assert.match(await readFile(run.target, 'utf8'), /'0\.1\.3'/)
    assert.equal(await exists(join(run.target, `../.Nearlink-previous-${run.id}.AppImage`)), false)
    assert.equal(await exists(run.path), false, 'Downloaded package is removed after success')
    assert.match(await run.launches(), new RegExp(`0\\.1\\.3 --nearlink-update-job=${run.id}`))
  } finally {
    await rm(run.root, { recursive: true, force: true })
  }
})

test('AppImage update restores the previous image when the new one fails', { skip: !posix }, async () => {
  const run = await appImageCase(false)
  try {
    assert.equal(run.result.status, 'failed')
    assert.match(await readFile(run.target, 'utf8'), /'0\.1\.2'/)
    await poll(async () => assert.match(await run.launches(), /0\.1\.2 --nearlink-update-failed/))
  } finally {
    await rm(run.root, { recursive: true, force: true })
  }
})

test(
  'deb updates check package identity before asking for authorization',
  { skip: !available('dpkg-deb') },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'nearlink-deb-'))
    try {
      const build = async (name: string, version: string) => {
        const tree = join(root, `${name}-${version}`)
        await mkdir(join(tree, 'DEBIAN'), { recursive: true })
        await writeFile(
          join(tree, 'DEBIAN/control'),
          `Package: ${name}\nVersion: ${version}\nArchitecture: all\nMaintainer: Test <test@example.invalid>\nDescription: Test package\n`
        )
        const path = join(root, `${name}-${version}.deb`)
        execFileSync('dpkg-deb', ['--build', '--root-owner-group', tree, path], { stdio: 'ignore' })
        return path
      }
      const good = await build('nearlink', '0.1.3')
      assert.deepEqual(await debFields(good), { package: 'nearlink', version: '0.1.3' })
      const update = (path: string, version = '0.1.3'): DownloadedUpdate => ({
        id: randomUUID(),
        directory: join(root, 'job'),
        path,
        version,
        target: 'linux-x64-deb',
        artifact: { url: 'https://example.invalid/update', size: 1, sha256: '0'.repeat(64) }
      })
      const options = { executable: process.execPath, pid: process.pid }
      assert.equal(typeof (await prepareUpdate(update(good), options)), 'function')
      await assert.rejects(prepareUpdate(update(good, '0.1.4'), options), /版本不匹配/)
      await assert.rejects(prepareUpdate(update(await build('other', '0.1.3')), options), /标识或版本不匹配/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

async function manualCase(target: UpdateTarget | null, linuxPackages: boolean) {
  const directory = await mkdtemp(join(tmpdir(), 'nearlink-manual-'))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const server = createServer((request, response) => {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/releases`
    const manifest: UpdateManifest = {
      schema: 1,
      version: '0.2.0',
      artifacts: Object.fromEntries(
        Object.entries(UPDATE_FILES)
          .filter(([name]) => linuxPackages || !name.startsWith('linux'))
          .map(([name, file]) => [
            name,
            { url: `${base}/download/v0.2.0/${file}`, size: 1, sha256: '0'.repeat(64) }
          ])
      ) as UpdateManifest['artifacts']
    }
    const bytes = Buffer.from(JSON.stringify(manifest))
    response.end(request.url?.endsWith('.sig') ? sign(null, bytes, privateKey) : bytes)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const controller = new UpdateController({
      currentVersion: '0.1.2',
      target,
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      directory,
      releaseBase: `http://127.0.0.1:${(server.address() as { port: number }).port}/releases`,
      fetch,
      prepare: async () => async () => {},
      shutdown: async () => {},
      quit: () => {}
    })
    await controller.check()
    return controller.snapshot()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
}

test('installations without a self-update path still find new versions', async () => {
  const state = await manualCase(null, true)
  assert.equal(state.status, 'available')
  assert.equal(state.latestVersion, '0.2.0')
  assert.equal(state.installMode, 'manual')
})

test('manifests without Linux packages, like v0.1.2, stay valid and fall back to the release page', async () => {
  assert.equal((await manualCase('linux-x64-deb', false)).installMode, 'manual')
  assert.equal((await manualCase('mac-arm64', false)).installMode, 'replace')
  assert.equal((await manualCase('linux-x64-deb', true)).installMode, 'package')
  assert.equal((await manualCase('linux-x64-appimage', true)).status, 'available')
})

test('autostart entries quote executables per the Desktop Entry spec', async () => {
  assert.equal(desktopExecArgument('/opt/Nearlink/nearlink'), '/opt/Nearlink/nearlink')
  assert.equal(
    desktopExecArgument('/home/me/My Apps/Nearlink.AppImage'),
    '"/home/me/My Apps/Nearlink.AppImage"'
  )
  assert.equal(desktopExecArgument('/tmp/a$b'), '"/tmp/a\\\\$b"')
  assert.equal(desktopExecArgument('/tmp/100%'), '"/tmp/100%%"')
  const entry = linuxAutostartEntry('/home/me/应用/Nearlink.AppImage')
  assert.match(entry, /^Exec="\/home\/me\/应用\/Nearlink\.AppImage" --hidden$/m)
  if (available('desktop-file-validate')) {
    const file = join(await mkdtemp(join(tmpdir(), 'nearlink-desktop-')), 'io.nearlink.Nearlink.desktop')
    await writeFile(file, entry)
    execFileSync('desktop-file-validate', [file])
  }
})

test('update helpers drop inherited descriptors in bash and stay safe in plain sh', { skip: !posix }, () => {
  // Probe known descriptors directly: listing /dev/fd also shows the lister's own ones (macOS).
  const run = (shell: string, opened: number[]) =>
    execFileSync(
      shell,
      [
        '-c',
        `${opened.map((fd) => `exec ${fd}>/dev/null`).join('; ')}\n${closeInherited}` +
          `for fd in ${opened.join(' ')}; do if { : >&$fd; } 2>/dev/null; then echo open:$fd; fi; done; echo done`
      ],
      { encoding: 'utf8' }
    ).trim()
  // The helpers run /bin/bash where present (bash 3.2 on macOS), so test that shell.
  const bash = existsSync('/bin/bash') ? '/bin/bash' : available('bash') ? 'bash' : ''
  if (bash) assert.equal(run(bash, [7, 12]), 'done', 'bash closes inherited descriptors, also above 9')
  // Where sh is dash (Debian, Ubuntu) it cannot address descriptors above 9, so the cleanup
  // is skipped rather than aborting the script. On macOS sh is bash and cleans up too.
  const shIsBash = execFileSync('sh', ['-c', 'echo "${BASH_VERSION:-}"'], { encoding: 'utf8' }).trim() !== ''
  assert.equal(run('sh', [7]), shIsBash ? 'done' : 'open:7\ndone')
})
