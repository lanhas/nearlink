import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterDevices, transferLists } from '../src/renderer/src/lib/listFilters'
import type { Peer, Transfer } from '../src/shared/types'

test('search devices by name, user, or address and combine with online status', () => {
  const laptop: Peer = {
    id: 'a',
    name: '小周',
    deviceName: 'Studio',
    avatar: '',
    color: '',
    platform: 'darwin',
    host: '192.168.0.2',
    port: 45876,
    status: '',
    lastSeen: 20,
    online: false
  }
  const desktop = {
    ...laptop,
    id: 'b',
    deviceName: '工作站',
    host: '192.168.0.3',
    online: true,
    lastSeen: 10
  }
  const peers = [laptop, desktop]
  assert.deepEqual(filterDevices(peers, '', 'all'), [desktop, laptop])
  assert.deepEqual(filterDevices(peers, ' StuDIO ', 'offline'), [laptop])
  assert.deepEqual(filterDevices(peers, '小周', 'online'), [desktop])
  assert.deepEqual(filterDevices(peers, '192.168.0.2:45876', 'all'), [laptop])
  assert.deepEqual(filterDevices(peers, '工作站', 'offline'), [])
  assert.equal(peers[0], laptop)
})

test('transfer tabs count matching names, directions and senders while preserving transfer order', () => {
  const file: Transfer = {
    id: '1',
    messageId: 'm',
    name: '周报.XLSX',
    size: 0,
    mime: '',
    sha256: '',
    senderId: 'peer',
    state: 'offered',
    direction: 'receive',
    progress: 0,
    speed: 0,
    queued: false,
    error: '',
    localPath: '',
    sourcePath: '',
    receipts: []
  }
  const files: Transfer[] = [
    file,
    { ...file, id: '2', senderId: 'me', direction: 'send', state: 'complete' },
    { ...file, id: '3', name: '说明.txt', state: 'complete' },
    { ...file, id: '4', state: 'cancelled' },
    { ...file, id: '5', state: 'paused' }
  ]
  const names = new Map([
    ['peer', 'Alice'],
    ['me', 'Bob']
  ])
  const lists = transferLists(files, names, ' .xlsx ', 'receive')
  assert.deepEqual(lists.all, [file, files[3], files[4]])
  assert.deepEqual(lists.active, [file, files[4]])
  assert.deepEqual(lists.done, [])
  assert.deepEqual(transferLists(files, names, 'alice', 'all').done, [files[2]])
  assert.deepEqual(transferLists(files, names, 'Alice', 'send').all, [])
  assert.deepEqual(transferLists(files, names, '周报', 'send').done, [files[1]])
  assert.deepEqual(transferLists(files, names, '', 'all').all, files)
})
