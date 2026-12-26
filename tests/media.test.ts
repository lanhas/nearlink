import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { CHUNK_SIZE, SourceChanged, hashFile, saveVerifiedAttachment } from '../src/main/core/files'
import { exportAttachment, localImage, mediaResponse, stopAttachmentExports } from '../src/main/core/media'
import { MAX_PREVIEW_BYTES, type Transfer } from '../src/shared/types'

// One pixel GIFs. Only the red component in the palette differs.
const original = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex')
const replacement = Buffer.from(original)
replacement[13] = 255
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function fixture(t: TestContext, direction: Transfer['direction'] = 'send', data = original) {
  const root = await mkdtemp(join(tmpdir(), 'nearlink-media-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'test.gif')
  await writeFile(path, data)
  const file: Transfer = {
    id: randomUUID(),
    messageId: 'fixture',
    senderId: 'mock',
    direction,
    mime: 'image/gif',
    name: 'test.gif',
    size: data.length,
    sha256: hash(data),
    state: 'complete',
    progress: data.length,
    speed: 0,
    queued: false,
    error: '',
    receipts: [],
    sourcePath: direction === 'send' ? path : '',
    localPath: direction === 'receive' ? path : ''
  }
  const url = 'nearlink-media://file/' + file.id
  const lookup = (id: string) => (id === file.id ? { ...file } : undefined)
  const preview = (method = 'GET') => mediaResponse(new Request(url, { method }), lookup)
  return { path, file, url, lookup, preview }
}

async function noBody(response: Response, status: number) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal((await response.arrayBuffer()).byteLength, 0)
}

for (const direction of ['send', 'receive'] as const) {
  test(
    direction + ' preview and local actions reject equal-length replacement and recover when restored',
    async (t) => {
      const { file, path, lookup, preview } = await fixture(t, direction)
      const ok = await preview()
      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('content-type'), 'image/gif')
      assert.equal(ok.headers.get('content-length'), String(original.length))
      assert.equal(ok.headers.get('cache-control'), 'no-store')
      assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
      assert.deepEqual(Buffer.from(await ok.arrayBuffer()), original)
      await noBody(await preview('HEAD'), 200)
      await writeFile(path, replacement)
      await noBody(await preview(), 409)
      await noBody(await preview('HEAD'), 409)
      await assert.rejects(localImage(file, lookup), SourceChanged)
      await writeFile(path + '.new', original)
      await rename(path + '.new', path)
      assert.deepEqual(await localImage(file, lookup), original)
      await writeFile(path + '.new', replacement)
      await rename(path + '.new', path)
      await noBody(await preview(), 409)
      await rename(path, path + '.gone')
      await noBody(await preview(), 410)
    }
  )
}

test('changing the path contents after verification and before response construction cannot change pixels', async (t) => {
  const { path, file, url } = await fixture(t)
  let calls = 0
  const result = await mediaResponse(new Request(url), () => {
    if (++calls === 2) writeFileSync(path, replacement)
    return { ...file }
  })
  assert.equal(calls, 2)
  assert.equal(result.status, 200)
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), original)
})

test('no output for removed registrations, stale metadata, interrupted requests or invalid images', async (t) => {
  const { path, file, url, preview } = await fixture(t)
  const request = new Request(url)
  for (const after of [
    undefined,
    { ...file, sha256: hash(replacement) },
    { ...file, sourcePath: path + '.different' }
  ]) {
    let count = 0
    await noBody(await mediaResponse(request, () => (count++ ? after : file)), 409)
  }
  for (const invalid of [
    { size: MAX_PREVIEW_BYTES + 1 },
    { size: 0 },
    { mime: 'image/svg+xml' },
    { state: 'paused' as const },
    { sourcePath: '' }
  ]) {
    await noBody(await mediaResponse(request, () => ({ ...file, ...invalid })), 404)
  }
  await noBody(await mediaResponse(new Request('nearlink-media://other/' + file.id), () => file), 404)
  await noBody(await mediaResponse(new Request(url, { signal: AbortSignal.abort() }), () => file), 410)
  await writeFile(path, 'short')
  await noBody(await preview(), 409)
  await writeFile(path, Buffer.alloc(original.length + 1))
  await noBody(await preview(), 409)
})

test('previews check the last block before exposing the first, even for pictures larger than one download range', async (t) => {
  const data = Buffer.alloc(CHUNK_SIZE + 1, 42)
  const { path, preview } = await fixture(t, 'receive', data)
  assert.deepEqual(Buffer.from(await (await preview()).arrayBuffer()), data)
  data[CHUNK_SIZE] = 43
  await writeFile(path, data)
  await noBody(await preview(), 409)
})

test('oversized image export stages only confirmed bytes and leaves the old destination intact on failure', async (t) => {
  const { path, file, preview } = await fixture(t)
  file.size = MAX_PREVIEW_BYTES + 1
  const handle = await open(path, 'r+')
  try {
    await handle.truncate(file.size)
  } finally {
    await handle.close()
  }
  file.sha256 = await hashFile(path)
  const dest = path + '.saved'
  await writeFile(dest, 'keep')
  await noBody(await preview(), 404)
  await assert.rejects(localImage(file, () => file))
  const recolor = async (value: number) => {
    const h = await open(path, 'r+')
    try {
      await h.write(Buffer.from([value]), 0, 1, 13)
    } finally {
      await h.close()
    }
  }
  await recolor(255)
  await assert.rejects(
    saveVerifiedAttachment(path, dest, file, () => true),
    SourceChanged
  )
  assert.equal(await readFile(dest, 'utf8'), 'keep')
  await recolor(0)
  await assert.rejects(
    saveVerifiedAttachment(path, dest, file, () => false),
    SourceChanged
  )
  assert.equal(await readFile(dest, 'utf8'), 'keep')
  await saveVerifiedAttachment(path, dest, file, () => {
    writeFileSync(path, replacement)
    return true
  })
  assert.equal(await hashFile(dest), file.sha256)
  assert.deepEqual((await readdir(join(path, '..'))).sort(), ['test.gif', 'test.gif.saved'])
})

test('interrupted staging and failed publication leave no temporary copy', async (t) => {
  const { path, file } = await fixture(t)
  const destination = path + '.saved'
  await writeFile(destination, 'original destination')
  const controller = new AbortController()
  await assert.rejects(
    saveVerifiedAttachment(
      path,
      destination,
      file,
      () => {
        controller.abort()
        return true
      },
      controller.signal
    ),
    { name: 'AbortError' }
  )
  assert.equal(await readFile(destination, 'utf8'), 'original destination')
  await assert.rejects(saveVerifiedAttachment(path, join(path, '..'), file, () => true))
  assert.deepEqual((await readdir(join(path, '..'))).sort(), ['test.gif', 'test.gif.saved'])
})

test('large image saves are bounded and shutdown waits for staging cleanup', async (t) => {
  const { path, file, lookup } = await fixture(t, 'receive')
  file.size = MAX_PREVIEW_BYTES + 1
  const h = await open(path, 'r+')
  try {
    await h.truncate(file.size)
  } finally {
    await h.close()
  }
  file.sha256 = await hashFile(path)
  const tasks = [1, 2].map((i) =>
    assert.rejects(exportAttachment(file, path + i, lookup), { name: 'AbortError' })
  )
  await assert.rejects(exportAttachment(file, path + '3', lookup), /正在另存/)
  await stopAttachmentExports()
  await Promise.all(tasks)
  assert.deepEqual(await readdir(join(path, '..')), ['test.gif'])
})
