import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { directId, Store } from '../src/main/core/store'
import { searchExcerpt } from '../src/shared/search'
import type { ConversationSearch } from '../src/shared/types'
import { conversationSearchSchema } from '../src/shared/validation'

const me = 'a'.repeat(64)
const peer = 'b'.repeat(64)
const conversationId = directId(me, peer)
const notes = `self:${me}`
const start = Date.UTC(2026, 0, 1)
let directory: string, store: Store

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'nearlink-search-'))
  store = new Store(directory, {
    id: me,
    name: '我',
    deviceName: 'A',
    status: '',
    color: '#abcdef',
    avatar: '',
    platform: 'linux'
  })
  store.addConversation({
    id: conversationId,
    kind: 'direct',
    title: 'B',
    members: [me, peer],
    createdBy: me,
    createdAt: start
  })
  // Local fixtures only. Do not start a node, queue deliveries or create any real attachments.
  const message = store.db.prepare(
    'INSERT INTO messages(id,conversation_id,sender_id,text,attachments,created_at) VALUES (?,?,?,?,?,?)'
  )
  const transfer = store.db.prepare(
    'INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,?,?,?,?)'
  )
  function add(sender: string, at: number, text: string, names: string[], chat = conversationId) {
    const id = randomUUID()
    const files = names.map((name) => ({
      id: randomUUID(),
      name,
      size: 42,
      mime: 'application/octet-stream',
      sha256: 'f'.repeat(64)
    }))
    message.run(id, chat, sender, text, JSON.stringify(files), at)
    for (const file of files)
      transfer.run(
        file.id,
        JSON.stringify(file),
        id,
        sender,
        sender === me ? 'send' : 'receive',
        sender === me ? 'complete' : 'offered'
      )
  }
  store.transaction(() => {
    add(peer, start, '早期记录 50%_Plan，见 https://example.test/a。', [
      '项目.XLSX',
      '项目.PDF',
      '样片.MOV',
      '海报.PNG'
    ])
    add(me, start + 1, '附件说明 项目，ftp://example.test', ['我的.zip'])
    add(peer, start + 2, '未识别的地址 fakehttps://example.test', [])
    // Push the first attachments beyond both the history and recent transfer windows.
    for (let i = 1; i <= 120; i++) add(peer, start + 200 - i, `记录 ${i}`, ['a.bin', 'b.bin', 'c.bin'])
    add(me, start, '早期记录 50%_Plan https://example.test', ['项目.XLSX', '海报.PNG'], notes)
    add(me, start, 'İ 预览 RÉSUMÉ · ΟΣ · Kelvin', ['ĬNDEX.txt', 'İ.PDF'], notes)
    add(me, start, 'İ'.repeat(199) + 'Z', [], notes)
  })
  store.db.exec('PRAGMA query_only=ON')
})

after(async () => {
  store?.close()
  if (directory) await rm(directory, { recursive: true, force: true })
})

const search = (options: Partial<ConversationSearch>) =>
  store.searchConversation({ conversationId, tab: 'all', query: '', ...options })

test('IPC requires a conversation and rejects invalid filters and cursors', () => {
  const request = { conversationId, tab: 'files', query: '', fileType: 'sheet', senderId: me }
  assert.deepEqual(conversationSearchSchema.parse(request), request)
  for (const invalid of [
    { conversationId: '' },
    { query: 'a'.repeat(201) },
    { senderId: 'unknown' },
    { from: start, until: start },
    { before: 0 },
    { fileType: 'unknown' },
    { tab: 'links' }
  ])
    assert.equal(conversationSearchSchema.safeParse({ ...request, ...invalid }).success, false)
})

test('scoped search reaches older text and filenames and leaves global search intact', () => {
  assert.equal(store.search('记录').length, 60)
  assert.deepEqual(
    store.search('早期记录').map((m) => m.conversationId),
    [notes, conversationId]
  )
  const hits = search({ query: ' 50%_pLAN ' }).results
  assert.deepEqual(
    hits.map((m) => m.conversationId),
    [conversationId]
  )
  const byName = search({ query: '项目.xlsx' }).results
  assert.deepEqual(
    byName.map((m) => m.id),
    [hits[0].id]
  )
  assert.deepEqual(
    byName[0].attachments.map((file) => file.name),
    ['项目.XLSX']
  )
  assert.equal(search({ query: '50%_x' }).results.length, 0)
  for (const query of ['sha256', 'application/octet-stream', 'f'.repeat(64)]) {
    assert.equal(search({ query }).results.length, 0)
    assert.equal(store.search(query).length, 0)
  }
  assert.equal(store.search('项目.xlsx').length, 2)
})

test('pages by exclusive message sequence, even when timestamps run backwards', () => {
  let before: number | undefined
  for (let page = 0; page < 3; page++) {
    const { results, hasMore } = search({ query: '记录 ', from: start + 3, before })
    assert.deepEqual(
      results.map((m) => m.text),
      Array.from({ length: 40 }, (_, i) => `记录 ${120 - page * 40 - i}`)
    )
    assert.equal(hasMore, page < 2)
    before = results.at(-1)!.seq
  }
})

test('file and media tabs count all attachments and filter individual filenames within one message', () => {
  const first = search({ tab: 'files' })
  assert.equal(first.totalFiles, 365)
  assert.equal(first.hasMore, true)
  assert.equal(first.results.flatMap((m) => m.attachments).length, 40 * 3)
  const sheet = search({ tab: 'files', fileType: 'sheet', query: '项目' }).results
  assert.equal(sheet.length, 1)
  assert.deepEqual(
    sheet[0].attachments.map((f) => [f.name, f.direction, f.state]),
    [['项目.XLSX', 'receive', 'offered']]
  )
  const names = (options: Partial<ConversationSearch>) =>
    search(options)
      .results.flatMap((m) => m.attachments.map((f) => f.name))
      .sort()
  assert.deepEqual(names({ tab: 'files', query: '项目' }), ['项目.PDF', '项目.XLSX'])
  assert.deepEqual(names({ tab: 'files', query: '附件说明' }), [])
  assert.deepEqual(names({ tab: 'media' }), ['样片.MOV', '海报.PNG'])
  assert.deepEqual(names({ tab: 'media', query: 'mov' }), ['样片.MOV'])
})

test('sender and half-open date filters combine with browsing, file and link searches', () => {
  const range = { from: start, until: start + 2 }
  assert.deepEqual(
    search(range).results.map((m) => m.senderId),
    [me, peer]
  )
  const mine = search({ ...range, tab: 'files', senderId: me }).results
  assert.deepEqual(
    mine.map((m) => m.attachments[0].name),
    ['我的.zip']
  )
  assert.equal(mine[0].attachments[0].state, 'complete')
  assert.deepEqual(
    search({ tab: 'links' }).results.map((m) => m.createdAt),
    [start]
  )
  assert.equal(search({ tab: 'links', query: '早期' }).results.length, 1)
  assert.equal(search({ tab: 'links', query: '附件' }).results.length, 0)
  assert.equal(search({ tab: 'links', senderId: me }).results.length, 0)
})

test('global and conversation searches agree on case mappings in text and individual filenames', () => {
  for (const query of ['résumé', 'ĭndex.TXT', 'İ.pdf', 'οσ', 'kelvin', 'İ'.repeat(199) + 'z']) {
    const global = store.search(query)
    const scoped = search({ conversationId: notes, query }).results
    assert.equal(global.length, 1, query)
    assert.deepEqual(
      scoped.map((r) => r.id),
      [global[0].id],
      query
    )
  }
  const matched = search({ conversationId: notes, tab: 'files', query: 'Ĭndex' })
  assert.deepEqual(
    matched.results[0].attachments.map((f) => f.name),
    ['ĬNDEX.txt']
  )
  assert.equal(store.search('İ'.repeat(199) + 'x').length, 0)
  assert.equal(store.search('ĬNDEX.txt、İ.PDF').length, 0)
})

test('preview marks the original characters after length-changing lowercase mappings', () => {
  const hits = (text: string, query: string) =>
    searchExcerpt(text, query).flatMap((p) => (typeof p === 'string' ? [] : [p.match]))
  assert.deepEqual(hits('İ📁 Ĭndex İ ĬNDEX', 'ĭndex'), ['Ĭndex', 'ĬNDEX'])
  assert.deepEqual(hits('İ1 i2 İ3', 'i'), ['İ', 'i', 'İ'])
  assert.deepEqual(hits('İ1 i2 İ3', 'İ'), ['İ', 'İ'])
  assert.deepEqual(hits('前文'.repeat(2000) + 'RÉSUMÉ'.repeat(33), 'résumé'.repeat(33)), [
    'RÉSUMÉ'.repeat(33)
  ])
  assert.deepEqual(hits('a'.repeat(500), 'a'), Array(20).fill('a'))
  assert.deepEqual(searchExcerpt('x'.repeat(139) + '📷', ''), ['x'.repeat(139) + '…'])
})
