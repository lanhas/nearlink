import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanNode } from '../src/main/core/node'
import { isLanAddress, isVirtualInterface, localAddresses } from '../src/main/core/discovery'

test(
  'UDP announcement automatically connects two real TLS endpoints',
  { skip: process.env.CI === 'true' || !localAddresses().length },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'nearlink-discovery-'))
    const a = await LanNode.create({ dataDir: join(root, 'a'), name: 'Discovery A', port: 0 })
    const b = await LanNode.create({ dataDir: join(root, 'b'), name: 'Discovery B', port: 0 })
    try {
      await a.start()
      await b.start()
      const start = Date.now()
      while (!a.store.peer(b.profile.id) || !b.store.peer(a.profile.id)) {
        if (Date.now() - start > 12_000)
          throw new Error(`Discovery timeout: ${a.discoveryError} ${b.discoveryError}`)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      assert.equal(a.store.peer(b.profile.id)?.online, true)
      assert.equal(b.store.peer(a.profile.id)?.online, true)
    } finally {
      await Promise.allSettled([a.stop(), b.stop()])
      await rm(root, { recursive: true, force: true })
    }
  }
)

test('container and VM host bridges are not treated as LAN interfaces', () => {
  for (const name of [
    'docker0',
    'br-3f2a1b4c5d6e',
    'virbr0',
    'vmnet8',
    'vboxnet0',
    'lxdbr0',
    'vEthernet (WSL)'
  ])
    assert.equal(isVirtualInterface(name), true, name)
  for (const name of ['eth0', 'enp3s0', 'wlp2s0', 'wlan0', 'en0', 'WLAN', '以太网', 'bridge100', 'tun0'])
    assert.equal(isVirtualInterface(name), false, name)
  assert.equal(isLanAddress('192.168.1.8'), true)
  assert.equal(isLanAddress('100.64.0.1'), false)
})
