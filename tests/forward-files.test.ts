import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { describeFile, describeForwardFile } from '../src/main/core/files'

test('forwarding keeps the attachment name across hops and never uses it as a local path', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-forward-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, `${randomUUID()}-原始文件.pdf`)
  await writeFile(path, 'local test fixture')
  const original = { ...(await describeFile(path, randomUUID())), name: '原始文件.pdf' }
  const first = await describeForwardFile(path, randomUUID(), original)
  const next = await describeForwardFile(path, randomUUID(), first)
  assert.notEqual(first.id, original.id)
  assert.notEqual(next.id, first.id)
  assert.deepEqual(next, { ...original, id: next.id })
  const sanitized = await describeForwardFile(path, randomUUID(), { ...original, name: '../草稿:定稿.pdf' })
  assert.equal(sanitized.name, '草稿_定稿.pdf')
})

test('forward preparation rejects replaced, resized and missing files before any delivery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nearlink-forward-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '周报.txt')
  await writeFile(path, 'version A')
  const file = await describeFile(path, randomUUID())
  await writeFile(path, 'version B')
  await assert.rejects(describeForwardFile(path, randomUUID(), file), /周报.txt.*内容不一致/)
  await writeFile(path, 'new contents')
  await assert.rejects(describeForwardFile(path, randomUUID(), file), /内容不一致/)
  await assert.rejects(describeForwardFile(join(dir, 'missing'), randomUUID(), file), /无法读取.*周报.txt/)
})
