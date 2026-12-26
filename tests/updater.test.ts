import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { UpdateController } from '../src/main/updater/controller'
import {
  newerVersion,
  UPDATE_FILES,
  verifiedManifest,
  type UpdateManifest
} from '../src/main/updater/manifest'

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'nearlink-updater-'))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const payload = Buffer.alloc(2 * 1024 * 1024, 0x72)
  let corrupt = false
  let tamper = false
  let slow = false
  let metadataRequests = 0
  let downloads = 0
  let manifest: UpdateManifest
  const server = createServer((request, response) => {
    if (request.url?.endsWith('update.json') || request.url?.endsWith('update.json.sig')) {
      metadataRequests++
      const bytes = Buffer.from(JSON.stringify(manifest))
      const data = request.url.endsWith('.sig')
        ? sign(null, bytes, privateKey)
        : tamper
          ? Buffer.concat([bytes, Buffer.from(' ')])
          : bytes
      response.end(data)
      return
    }
    downloads++
    response.writeHead(200, { 'Content-Length': payload.length })
    if (!slow) return void response.end(corrupt ? Buffer.alloc(payload.length, 0x73) : payload)
    let offset = 0
    const timer = setInterval(() => {
      if (offset >= payload.length) {
        clearInterval(timer)
        response.end()
        return
      }
      response.write(payload.subarray(offset, offset + 8192))
      offset += 8192
    }, 5)
    response.on('close', () => clearInterval(timer))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const base = `http://127.0.0.1:${port}/releases`
  const artifact = { size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') }
  manifest = {
    schema: 1,
    version: '0.1.10',
    artifacts: Object.fromEntries(
      Object.entries(UPDATE_FILES).map(([target, filename]) => [
        target,
        { ...artifact, url: `${base}/download/v0.1.10/${filename}` }
      ])
    ) as UpdateManifest['artifacts']
  }
  const operations: string[] = []
  const make = (currentVersion = '0.1.2', fetcher: typeof fetch = fetch, startupJob?: string) =>
    new UpdateController({
      currentVersion,
      startupJob,
      target: 'mac-arm64',
      publicKey: publicPem,
      directory,
      releaseBase: base,
      fetch: fetcher,
      prepare: async () => {
        operations.push('prepare')
        return async () => {
          operations.push('helper')
        }
      },
      shutdown: async () => {
        operations.push('close-database')
      },
      quit: () => {
        operations.push('quit')
      }
    })
  return {
    directory,
    payload,
    manifest,
    publicPem,
    privateKey,
    base,
    operations,
    make,
    metadataRequests: () => metadataRequests,
    downloads: () => downloads,
    tamper: (value: boolean) => {
      tamper = value
    },
    corrupt: (value: boolean) => {
      corrupt = value
    },
    slow: (value: boolean) => {
      slow = value
    },
    cleanup: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  }
}

test('signed manifests reject tampering, unrelated keys, foreign download URLs and version downgrades', () => {
  assert.equal(newerVersion('0.1.10', '0.1.2'), true)
  assert.equal(newerVersion('1.0.0', '0.99.99'), true)
  assert.equal(newerVersion('0.1.2', '0.1.2'), false)
  assert.equal(newerVersion('0.1.1', '0.1.2'), false)
  assert.throws(() => newerVersion('0.1.2-beta', '0.1.1'))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const bytes = Buffer.from('{}')
  assert.throws(() => verifiedManifest(bytes, sign(null, bytes, privateKey), pem), /格式/)
  assert.throws(() => verifiedManifest(Buffer.from('{ }'), sign(null, bytes, privateKey), pem), /签名/)
  const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
  assert.throws(() => verifiedManifest(bytes, sign(null, bytes, privateKey), other), /签名/)
})

test('check/download deduplicate; verified update cache survives restart; closes database before quit', async () => {
  const f = await fixture()
  try {
    const controller = f.make()
    assert.equal(f.metadataRequests(), 0, 'No background request before user checks')
    await Promise.all([controller.check(), controller.check(), controller.check()])
    assert.equal(f.metadataRequests(), 2)
    assert.equal(controller.snapshot().status, 'available')
    await Promise.all([controller.download(), controller.download()])
    assert.equal(f.downloads(), 1)
    assert.equal(controller.snapshot().status, 'ready')
    const restored = f.make()
    await restored.restore()
    assert.equal(restored.snapshot().status, 'ready')
    assert.equal(restored.snapshot().latestVersion, '0.1.10')
    await restored.install()
    assert.deepEqual(f.operations, ['prepare', 'helper', 'close-database', 'quit'])
    const upgraded = f.make('0.1.10')
    await upgraded.restore()
    assert.equal(upgraded.snapshot().downloaded, false)
    assert.deepEqual(await readdir(f.directory), [], 'Manual upgrade releases the superseded download')
    await upgraded.check()
    assert.equal(upgraded.snapshot().status, 'latest')
  } finally {
    await f.cleanup()
  }
})

test('invalid update metadata and corrupt payload never reach installer; retry can recover', async () => {
  const f = await fixture()
  try {
    const controller = f.make()
    f.tamper(true)
    await controller.check()
    assert.equal(controller.snapshot().status, 'error')
    assert.match(controller.snapshot().error!, /签名/)
    assert.equal(f.downloads(), 0)
    f.tamper(false)
    const foreign = structuredClone(f.manifest)
    foreign.artifacts['mac-arm64'].url = 'https://example.com/update.zip'
    const bytes = Buffer.from(JSON.stringify(foreign))
    assert.throws(() => verifiedManifest(bytes, sign(null, bytes, f.privateKey), f.publicPem, f.base), /地址/)
    await controller.check()
    f.corrupt(true)
    await controller.download()
    assert.equal(controller.snapshot().downloaded, false)
    assert.match(controller.snapshot().error!, /校验/)
    assert.deepEqual(await readdir(f.directory), [])
    assert.deepEqual(f.operations, [])
    f.corrupt(false)
    await controller.download()
    assert.equal(controller.snapshot().status, 'ready')
    const pending = JSON.parse(await readFile(join(f.directory, 'pending.json'), 'utf8')) as { id: string }
    await writeFile(join(f.directory, pending.id, UPDATE_FILES['mac-arm64']), 'tampered')
    await controller.install()
    assert.equal(controller.snapshot().downloaded, false)
    assert.deepEqual(f.operations, [], 'Recheck payload immediately before any installer/helper')
    assert.deepEqual(await readdir(f.directory), [], 'Corrupt cached download is discarded')
    await controller.download()
    assert.equal(controller.snapshot().status, 'ready')
  } finally {
    await f.cleanup()
  }
})

test('checking again can replace a cached update with a newer fixed release', async () => {
  const f = await fixture()
  try {
    const controller = f.make()
    await controller.check()
    await controller.download()
    await controller.check()
    assert.equal(controller.snapshot().status, 'ready')
    f.manifest.version = '0.1.11'
    for (const artifact of Object.values(f.manifest.artifacts))
      artifact.url = artifact.url.replace('/v0.1.10/', '/v0.1.11/')
    await controller.check()
    assert.equal(controller.snapshot().status, 'available')
    assert.equal(controller.snapshot().downloaded, false)
    assert.equal(controller.snapshot().latestVersion, '0.1.11')
    assert.deepEqual(await readdir(f.directory), [], 'The superseded package no longer consumes disk space')
    await controller.download()
    assert.equal(controller.snapshot().status, 'ready')
  } finally {
    await f.cleanup()
  }
})

test('only the matching update candidate reports health, once, after the renderer is ready', async () => {
  const f = await fixture()
  try {
    const current = f.make()
    await current.check()
    await current.download()
    const pending = join(f.directory, 'pending.json')
    const { id } = JSON.parse(await readFile(pending, 'utf8'))
    const directory = join(f.directory, id)
    const marker = join(directory, 'healthy.json')
    await writeFile(join(directory, 'job.json'), JSON.stringify({ id, version: f.manifest.version }))
    await current.rendererReady('ordinary-launch')
    await f.make('0.1.2', fetch, id).rendererReady('wrong-version')
    const candidate = f.make(f.manifest.version, fetch, id)
    await candidate.restore()
    assert.equal(candidate.snapshot().downloaded, false)
    await assert.rejects(readFile(marker), { code: 'ENOENT' })
    // Until the candidate reports ready, the old version must still be able to retry after rollback.
    const fallback = f.make()
    await fallback.restore()
    assert.equal(fallback.snapshot().status, 'ready')
    assert.equal(f.downloads(), 1)
    await Promise.all([candidate.rendererReady('first'), candidate.rendererReady('duplicate')])
    await candidate.rendererReady('reload')
    assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), {
      version: f.manifest.version,
      profileId: 'first',
      pid: process.pid
    })
    assert.deepEqual(await readFile(join(directory, UPDATE_FILES['mac-arm64'])), f.payload)
  } finally {
    await f.cleanup()
  }
})

test('startup reclaims abandoned packages and partials while preserving the active update and logs', async () => {
  const f = await fixture()
  try {
    const current = f.make()
    await current.check()
    await current.download()
    const orphan = async (name: string) => {
      const dir = join(f.directory, randomUUID())
      await mkdir(dir)
      await writeFile(join(dir, name), 'cached')
      return dir
    }
    const setup = UPDATE_FILES['win-x64']
    const partial = await orphan(setup + '.part')
    await writeFile(join(partial, 'update.json'), '{}')
    await writeFile(join(partial, 'update.json.sig'), '')
    const old = await orphan(UPDATE_FILES['linux-x64-appimage'])
    const active = await orphan(setup)
    await writeFile(join(active, 'job.json'), '{}')
    const finished = await orphan(setup)
    await writeFile(join(finished, 'job.json'), '{}')
    await writeFile(join(finished, 'result.json'), '{"status":"complete"}')
    await writeFile(join(finished, 'helper.log'), 'keep')
    const interrupted = await orphan(setup)
    await writeFile(join(interrupted, 'job.json'), '{}')
    await utimes(join(interrupted, 'job.json'), 0, 0)
    const unrelated = join(f.directory, 'user-files')
    await mkdir(unrelated)
    await writeFile(join(unrelated, setup), 'keep')
    await symlink(unrelated, join(f.directory, randomUUID()), 'junction')
    const restored = f.make()
    await restored.restore()
    assert.equal(restored.snapshot().status, 'ready')
    for (const path of [old, partial]) await assert.rejects(readdir(path), { code: 'ENOENT' })
    assert.equal(await readFile(join(unrelated, setup), 'utf8'), 'keep')
    assert.equal(await readFile(join(active, setup), 'utf8'), 'cached')
    assert.deepEqual((await readdir(finished)).sort(), ['helper.log', 'job.json', 'result.json'])
    assert.deepEqual(await readdir(interrupted), ['job.json'])
  } finally {
    await f.cleanup()
  }
})

test('an interrupted first download has no pending pointer and is reclaimed on restart', async () => {
  const f = await fixture()
  try {
    const directory = join(f.directory, randomUUID())
    await mkdir(directory)
    await writeFile(join(directory, UPDATE_FILES['mac-arm64'] + '.part'), 'partial')
    const restored = f.make()
    await restored.restore()
    assert.equal(restored.snapshot().status, 'idle')
    assert.deepEqual(await readdir(f.directory), [])
  } finally {
    await f.cleanup()
  }
})

test('download can be cancelled; network failures show an error and allow another check', async () => {
  const f = await fixture()
  try {
    let offline = true
    const controller = f.make('0.1.2', (async (...args: Parameters<typeof fetch>) => {
      if (offline) throw new TypeError('fetch failed')
      return fetch(...args)
    }) as typeof fetch)
    await controller.check()
    assert.equal(controller.snapshot().status, 'error')
    assert.match(controller.snapshot().error!, /网络/)
    offline = false
    await controller.check()
    f.slow(true)
    const downloading = controller.download()
    while (controller.snapshot().status !== 'downloading') await delay(5)
    await delay(20)
    controller.cancel()
    await downloading
    assert.equal(controller.snapshot().status, 'available')
    assert.deepEqual(await readdir(f.directory), [])
    f.slow(false)
    await controller.download()
    assert.equal(controller.snapshot().status, 'ready')
  } finally {
    await f.cleanup()
  }
})
