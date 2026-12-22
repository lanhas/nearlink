import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdtemp, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { AttachmentDownloads } from '../src/main/core/downloads'
import {
  CHUNK_SIZE,
  describeFile,
  describeForwardFile,
  SourceChanged,
  SourceVerifier
} from '../src/main/core/files'

async function fixture(t: TestContext, contents: Buffer | string) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-source-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'source.bin')
  await writeFile(path, contents)
  return path
}

// Intercept reads of synthetic files only, in this test worker, to make timing races deterministic.
async function handlePrototype(path: string) {
  const probe = await open(path)
  const prototype = Object.getPrototypeOf(probe)
  await probe.close()
  return prototype
}

test('a delayed range uses the original bytes, or fails on overwrite or path replacement', async (t) => {
  const path = await fixture(t, 'original')
  const verifier = new SourceVerifier()
  const original = await describeFile(path, randomUUID(), verifier)
  const forwarded = await describeForwardFile(path, randomUUID(), original, verifier)
  const bytes = await verifier.read(path, forwarded, 1, 5)
  await writeFile(path, 'modified')
  assert.equal(bytes.toString(), 'rigin')
  await assert.rejects(verifier.read(path, original, 0, 7), SourceChanged)
  await writeFile(path + '.other', 'replaced')
  await rename(path + '.other', path)
  await assert.rejects(verifier.read(path, forwarded, 0, 1), SourceChanged)
  await writeFile(path, 'original')
  assert.equal((await verifier.read(path, forwarded, 0, 7)).toString(), 'original')
})

test('an in-place edit between two short reads cannot escape through the requested slice', async (t) => {
  const path = await fixture(t, 'original')
  const verifier = new SourceVerifier()
  const file = await describeFile(path, randomUUID(), verifier)
  const prototype = await handlePrototype(path)
  const read = prototype.read
  t.mock.method(
    prototype,
    'read',
    async function (this: FileHandle, buffer: Buffer, offset: number, _length: number, position: number) {
      const partial = await read.call(this, buffer, offset, 3, position)
      await writeFile(path, 'modified')
      return partial
    },
    { times: 1 }
  )
  await assert.rejects(verifier.read(path, file, 4, 7), SourceChanged)
})

test('unaligned resume verifies both blocks before returning anything, including after restart', async (t) => {
  const data = Buffer.alloc(CHUNK_SIZE + 16, 65)
  data.fill(66, CHUNK_SIZE)
  const path = await fixture(t, data)
  const verifier = new SourceVerifier()
  const file = await describeFile(path, randomUUID(), verifier)
  assert.equal(file.sha256, createHash('sha256').update(data).digest('hex'))
  const start = CHUNK_SIZE - 3
  const end = CHUNK_SIZE + 2
  assert.equal((await verifier.read(path, file, start, end)).toString(), 'AAABBB')
  await assert.rejects(verifier.read(path, file, 0, CHUNK_SIZE), RangeError)
  await assert.rejects(verifier.read(path, file, 0, file.size), RangeError)
  data[CHUNK_SIZE]++
  await writeFile(path, data)
  await assert.rejects(verifier.read(path, file, start, end), SourceChanged)
  const cold = new SourceVerifier()
  await assert.rejects(cold.read(path, file, 0, 1), SourceChanged)
  data[CHUNK_SIZE]--
  await writeFile(path, data)
  const ranges = await Promise.all([cold.read(path, file, start, end), cold.read(path, file, end, end)])
  assert.deepEqual(
    ranges.map((bytes) => bytes.toString()),
    ['AAABBB', 'B']
  )
  data[start]++
  await writeFile(path, data)
  await assert.rejects(cold.read(path, file, start, end), SourceChanged)
  cold.close()
  await assert.rejects(cold.read(path, file, end, end), { name: 'AbortError' })
})

test('failed reads do not return partial buffers and leave no source handle behind', async (t) => {
  const path = await fixture(t, 'original')
  const verifier = new SourceVerifier()
  const file = await describeFile(path, randomUUID(), verifier)
  const prototype = await handlePrototype(path)
  t.mock.method(prototype, 'read', async () => ({ bytesRead: 0 }), { times: 1 })
  await assert.rejects(verifier.read(path, file, 0, 3), SourceChanged)
  t.mock.method(
    prototype,
    'read',
    async () => {
      throw new Error('simulated read failure')
    },
    { times: 1 }
  )
  await assert.rejects(verifier.read(path, file, 0, 3), /simulated read failure/)
  await writeFile(path, 'short')
  await assert.rejects(verifier.read(path, file, 0, 3), SourceChanged)
  await rename(path, path + '.gone')
  await assert.rejects(verifier.read(path, file, 0, 3), { code: 'ENOENT' })
})

test('a second edit after a cold full hash and just before the range read fails closed', async (t) => {
  const data = Buffer.alloc(CHUNK_SIZE + 1, 65)
  const path = await fixture(t, data)
  const file = await describeFile(path, randomUUID())
  const verifier = new SourceVerifier()
  const prototype = await handlePrototype(path)
  const read = prototype.read
  let firstBlockReads = 0
  t.mock.method(
    prototype,
    'read',
    async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number) {
      if (position === 0 && ++firstBlockReads === 2) {
        data[0]++
        await writeFile(path, data)
      }
      return read.call(this, buffer, offset, length, position)
    }
  )
  await assert.rejects(verifier.read(path, file, 0, 0), SourceChanged)
  assert.equal(firstBlockReads, 2)
})

test('concurrent cold reads share one full scan and always recheck the requested block', async (t) => {
  const path = await fixture(t, Buffer.alloc(CHUNK_SIZE + 4, 65))
  const file = await describeFile(path, randomUUID())
  const verifier = new SourceVerifier()
  const prototype = await handlePrototype(path)
  const read = prototype.read
  let scans = 0,
    tailReads = 0
  t.mock.method(
    prototype,
    'read',
    async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number) {
      if (position === 0) scans++
      if (position === CHUNK_SIZE) tailReads++
      return read.call(this, buffer, offset, length, position)
    }
  )
  const load = () => verifier.read(path, file, CHUNK_SIZE, file.size - 1)
  const bytes = await Promise.all([load(), load(), load()])
  assert.ok(bytes.every((part) => part.toString() === 'AAAA'))
  await load()
  assert.equal(scans, 1)
  assert.equal(tailReads, 5)
})

// An in-memory sink only. No socket, HTTP server, LanNode or transfer job is constructed.
function capture(onHeaders?: (status: number) => void) {
  const chunks: Buffer[] = []
  const statuses: number[] = []
  const sink = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk))
        callback()
      }
    }),
    {
      writeHead(status: number) {
        statuses.push(status)
        onHeaders?.(status)
      }
    }
  )
  return { sink: sink as unknown as ServerResponse, statuses, body: () => Buffer.concat(chunks).toString() }
}

test('the response body comes from the verified buffer even when the file changes just before the first write', async (t) => {
  const path = await fixture(t, 'original')
  const downloads = new AttachmentDownloads()
  t.after(() => downloads.close())
  const original = await describeFile(path, randomUUID())
  const file = await describeForwardFile(path, randomUUID(), original, downloads.verifier)
  const authorized = () => ({ ...file, sourcePath: path })
  const response = capture((status) => {
    if (status === 206) writeFileSync(path, 'modified')
  })
  await downloads.serve(response.sink, 'GET', 'bytes=1-5', authorized)
  assert.deepEqual(response.statuses, [206])
  assert.equal(response.body(), 'rigin')
  // Subsequent GET and HEAD must both fail before a partial success response is written.
  for (const method of ['GET', 'HEAD'] as const) {
    const next = capture()
    await downloads.serve(next.sink, method, 'bytes=1-5', authorized)
    assert.deepEqual(next.statuses, [409])
    assert.match(JSON.parse(next.body()).error, /文件已变化/)
    assert.doesNotMatch(next.body(), /odifi|rigin/)
  }
})

test('invalid ranges, revoked access and missing sources never produce a successful body', async (t) => {
  const path = await fixture(t, 'original')
  const downloads = new AttachmentDownloads()
  t.after(() => downloads.close())
  const file = { ...(await describeFile(path, randomUUID())), sourcePath: path }
  const invalid = capture()
  await downloads.serve(invalid.sink, 'GET', 'bytes=0-8', () => file)
  assert.deepEqual(invalid.statuses, [416])
  const head = capture()
  await downloads.serve(head.sink, 'HEAD', 'bytes=0-', () => file)
  assert.deepEqual(head.statuses, [206])
  assert.equal(head.body(), '')
  const revoked = capture()
  let checks = 0
  await downloads.serve(revoked.sink, 'GET', 'bytes=0-', () => (++checks === 1 ? file : undefined))
  assert.deepEqual(revoked.statuses, [403])
  assert.equal(checks, 2)
  assert.doesNotMatch(revoked.body(), /original/)
  await rename(path, path + '.gone')
  const missing = capture()
  await downloads.serve(missing.sink, 'GET', 'bytes=0-', () => file)
  assert.deepEqual(missing.statuses, [410])
  assert.match(JSON.parse(missing.body()).error, /不可读/)
  assert.ok(!missing.body().includes(path))
})
