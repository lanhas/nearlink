import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'
import { mkdtemp, open, readdir, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import fs from 'node:fs/promises'
import { loadIPC } from './helpers/ipc'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { hashFile } from '../src/main/core/files'
import type { IpcContext } from '../src/main/ipc'
import { MAX_PREVIEW_BYTES as cap } from '../src/shared/types'

// Register the real handlers in this test worker. No Electron process, OS dialogs or clipboard.
const handlers = new Map<string, (event: unknown, id: string) => Promise<void>>()
const decoded: string[] = []
let writes = 0
let cancelled = false
let destination = ''
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const electron = {
  ipcMain: {
    handle: (key: string, fn: (event: unknown, id: string) => Promise<void>) => handlers.set(key, fn)
  },
  dialog: { showSaveDialog: async () => ({ canceled: cancelled, filePath: destination }) },
  nativeImage: {
    createFromBuffer: (data: Buffer) => {
      decoded.push(digest(data))
      return { isEmpty: () => false, toPNG: () => Buffer.from('mock') }
    }
  },
  ClipboardItem: class {},
  clipboard: {
    write: async () => {
      writes++
    }
  }
}
const { wireIPC } = await loadIPC(electron)

// Pad a valid one-pixel GIF with comment blocks, preserving its palette and image data.
function gif(size: number) {
  const pixel = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex')
  if (size === pixel.length) return pixel
  const data = Buffer.alloc(size, 65)
  pixel.copy(data, 0, 0, 19)
  data[19] = 33
  data[20] = 254
  let pos = 21
  while (pos < size - 17) {
    const count = Math.min(255, size - 18 - pos)
    data[pos] = count
    pos += count + 1
  }
  data[pos++] = 0
  pixel.copy(data, pos, 19)
  return data
}

for (const direction of ['send', 'receive']) {
  for (const size of [cap - 1, cap, cap + 1]) {
    test(`${direction} image IPC at ${size} bytes only delivers verified content`, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'nearlink-ipc-'))
      t.after(() => rm(dir, { recursive: true, force: true }))
      const source = join(dir, 'test.gif')
      destination = join(dir, 'result.gif')
      const bytes = gif(size)
      const file = {
        id: randomUUID(),
        direction,
        size,
        sha256: digest(bytes),
        mime: 'image/gif',
        name: 'test.gif',
        state: 'complete',
        sourcePath: direction === 'send' ? source : '',
        localPath: direction === 'receive' ? source : ''
      }
      let lookups = 0
      let replaceAt = 0
      const transfer = (id: string) => {
        assert.equal(id, file.id)
        if (++lookups === replaceAt) {
          writeFileSync(source + '.new', 'changed')
          renameSync(source + '.new', source)
        }
        return { ...file }
      }
      const webContents = { mainFrame: { url: 'nearlink://app/index.html' } }
      wireIPC({
        window: () => ({ webContents }),
        node: () => ({ store: { transfer } })
      } as unknown as IpcContext)
      const run = (action: string) => {
        lookups = 0
        return handlers.get('nearlink:' + action)!(
          { sender: webContents, senderFrame: webContents.mainFrame },
          file.id
        )
      }
      writes = 0
      decoded.length = 0
      await writeFile(destination, 'keep')
      await writeFile(source, bytes)
      cancelled = true
      await run('save-as')
      cancelled = false
      assert.equal(await readFile(destination, 'utf8'), 'keep')
      const rejectBoth = async () => {
        await assert.rejects(run('copy-image'))
        await assert.rejects(run('save-as'))
        assert.equal(await readFile(destination, 'utf8'), 'keep')
        assert.equal(writes, 0)
        assert.deepEqual(decoded, [])
        assert.equal(
          (await readdir(dir)).some((name) => name.endsWith('.part')),
          false
        )
      }
      const h = await open(source, 'r+')
      try {
        await h.write(Buffer.from([255]), 0, 1, 13)
      } finally {
        await h.close()
      }
      await rejectBoth()
      bytes[13] = 255
      await writeFile(source + '.new', bytes)
      await rename(source + '.new', source)
      await rejectBoth()
      await truncate(source, size - 1)
      await rejectBoth()
      await truncate(source, size + 1)
      await rejectBoth()
      await rm(source)
      await rejectBoth()
      bytes[13] = 0
      await writeFile(source, bytes)
      if (size > cap) {
        await assert.rejects(run('copy-image'), /过大/)
        assert.equal(writes, 0)
        assert.deepEqual(decoded, [])
      } else {
        replaceAt = 2 // registration recheck, after hashing and before decoding
        await run('copy-image')
        assert.deepEqual(decoded, [file.sha256])
        assert.equal(writes, 1)
        await assert.rejects(run('copy-image'))
        assert.equal(writes, 1)
        await writeFile(source, bytes)
      }
      replaceAt = 3 // final recheck before buffer delivery or atomic rename
      await run('save-as')
      assert.equal(await hashFile(destination), file.sha256)
      await assert.rejects(run('save-as'))
      assert.equal(await hashFile(destination), file.sha256)
      assert.deepEqual((await readdir(dir)).sort(), ['result.gif', 'test.gif'])
    })
  }
}

async function exportFixture(t: TestContext, direction: string, size: number, plain = false) {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-save-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const name = plain ? 'notes.txt' : 'image.gif'
  const source = join(dir, name)
  destination = join(dir, plain ? 'saved.txt' : 'destination.gif')
  await writeFile(source, plain ? Buffer.alloc(size, 65) : gif(size))
  const file = {
    id: randomUUID(),
    direction,
    size,
    sha256: await hashFile(source),
    mime: plain ? 'text/plain' : 'image/gif',
    name,
    state: 'complete',
    sourcePath: direction === 'send' ? source : '',
    localPath: direction === 'receive' ? source : ''
  }
  const webContents = { mainFrame: { url: 'nearlink://app/index.html' } }
  let lookups = 0
  let lookup = (_i: number) => true
  const transfer = () => (lookup(++lookups) ? { ...file } : undefined)
  wireIPC({ window: () => ({ webContents }), node: () => ({ store: { transfer } }) } as unknown as IpcContext)
  const save = (check = (_i: number) => true) => {
    lookups = 0
    lookup = check
    return handlers.get('nearlink:save-as')!(
      { sender: webContents, senderFrame: webContents.mainFrame },
      file.id
    )
  }
  return { source, dir, save, file }
}

// Inject errors into the FileHandle actually opened by the registered save-as handler.
// The counters distinguish a reached fault from an unrelated rejection.
function stageFaults(t: TestContext) {
  const originalOpen = fs.open
  const originalRename = fs.rename
  let stage = ''
  let fault = ''
  let hits = 0
  const fail = (code: string): never => {
    hits++
    throw Object.assign(new Error('mock ' + code), { code })
  }
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args)
    if (args[1] !== 'wx' || !String(args[0]).endsWith('.part')) return handle
    stage = String(args[0])
    const close = handle.close.bind(handle)
    const write = handle.writeFile.bind(handle)
    handle.writeFile = async (bytes, opts) => {
      if (fault === 'first') fail('EIO')
      if (fault === 'partial' && Buffer.isBuffer(bytes)) {
        await write(bytes.subarray(0, 3))
        fail('ENOSPC')
      }
      await write(bytes, opts)
      if (fault === 'modify') {
        await handle.write(Buffer.from([255]), 0, 1, 13)
        hits++
        fault = ''
      }
    }
    handle.close = async () => {
      await close()
      if (fault === 'close') fail('EIO')
    }
    return handle
  })
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (from === stage && fault === 'rename') fail('EACCES')
    await originalRename(from, to)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return {
    set(value: string) {
      fault = value
      hits = 0
      stage = ''
    },
    get stage() {
      return stage
    },
    get hits() {
      return hits
    }
  }
}

for (const direction of ['send', 'receive']) {
  test(`${direction} non-image save verifies the original and preserves the destination on failure`, async (t) => {
    const { save, dir, file, source } = await exportFixture(t, direction, 128, true)
    await writeFile(destination, 'keep')
    for (const bytes of [Buffer.alloc(file.size, 66), Buffer.from('short')]) {
      await writeFile(source + '.new', bytes)
      await rename(source + '.new', source)
      await assert.rejects(save(), /变化/)
      assert.equal(await readFile(destination, 'utf8'), 'keep')
    }
    await writeFile(source, Buffer.alloc(file.size, 65))
    await assert.rejects(
      save((i) => i < 3),
      /变化/
    )
    const faults = stageFaults(t)
    faults.set('partial')
    await assert.rejects(save(), /ENOSPC/)
    assert.equal(faults.hits, 1)
    assert.equal(await readFile(destination, 'utf8'), 'keep')
    assert.deepEqual((await readdir(dir)).sort(), ['notes.txt', 'saved.txt'])
    faults.set('')
    await save()
    assert.equal(await hashFile(destination), file.sha256)
  })

  test(`${direction} save supports empty regular files`, async (t) => {
    const { save } = await exportFixture(t, direction, 0, true)
    await save()
    assert.equal((await readFile(destination)).length, 0)
  })

  for (const size of [35, cap, cap + 1]) {
    test(`${direction} save-as protects existing and absent targets on I/O faults at ${size} bytes`, async (t) => {
      const { save, dir, file } = await exportFixture(t, direction, size)
      const faults = stageFaults(t)
      for (const existing of [false, true]) {
        faults.set('')
        if (existing) await writeFile(destination, 'keep')
        const expected = existing ? ['destination.gif', 'image.gif'] : ['image.gif']
        const intact = async () => {
          assert.deepEqual((await readdir(dir)).sort(), expected)
          if (existing) assert.equal(await readFile(destination, 'utf8'), 'keep')
        }
        cancelled = true
        try {
          await save()
        } finally {
          cancelled = false
        }
        assert.equal(faults.stage, '')
        await intact()
        for (const [fault, code] of [
          ['first', 'EIO'],
          ['partial', 'ENOSPC'],
          ['close', 'EIO'],
          ['rename', 'EACCES']
        ]) {
          faults.set(fault)
          await assert.rejects(save(), new RegExp('mock ' + code))
          assert.equal(faults.hits, 1, fault)
          await intact()
        }
        faults.set('')
        await save()
        assert.equal(await hashFile(destination), file.sha256)
        await rm(destination)
      }
    })
  }
}

test('save-as verifies the actual staged bytes, identity and last registration before publish', async (t) => {
  const { save, source, dir, file } = await exportFixture(t, 'send', cap + 1)
  const faults = stageFaults(t)
  await writeFile(destination, 'keep')
  for (const mode of ['modify', 'closed', 'replace', 'unregister', 'last-check']) {
    faults.set(mode)
    let observed = 0
    await assert.rejects(
      save((i) => {
        if (i !== (mode === 'last-check' ? 4 : 3)) return true
        observed++
        if (mode === 'unregister') return false
        if (mode === 'closed' || mode === 'last-check') {
          const bytes = gif(file.size)
          bytes[13] = 255
          writeFileSync(faults.stage, bytes)
        }
        if (mode === 'replace') {
          // Even a byte-identical replacement must not be published or deleted.
          const other = join(dir, 'other')
          writeFileSync(other, gif(file.size))
          renameSync(other, faults.stage)
        }
        return true
      }),
      /变化|校验/
    )
    assert.equal(observed, 1, mode)
    if (mode === 'modify') assert.equal(faults.hits, 1)
    if (mode === 'replace') {
      assert.equal(await hashFile(faults.stage), file.sha256)
      await rm(faults.stage)
    }
    assert.equal(await hashFile(source), file.sha256)
    assert.equal(await readFile(destination, 'utf8'), 'keep')
    assert.deepEqual((await readdir(dir)).sort(), ['destination.gif', 'image.gif'])
  }
})
