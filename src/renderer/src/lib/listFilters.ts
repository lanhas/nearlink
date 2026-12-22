import type { Peer, Transfer } from '../../../shared/types'

export type DeviceStatus = 'all' | 'online' | 'offline'
export type TransferDirection = 'all' | Transfer['direction']

export function filterDevices(peers: Peer[], query: string, status: DeviceStatus) {
  const term = query.trim().toLowerCase()
  return peers
    .filter((p) => {
      if (status !== 'all' && p.online !== (status === 'online')) return false
      return (
        !term ||
        p.deviceName.toLowerCase().includes(term) ||
        p.name.toLowerCase().includes(term) ||
        `${p.host}:${p.port}`.includes(term)
      )
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen)
}

/** Tab counts and rows always describe the same filtered snapshot. */
export function transferLists(
  transfers: Transfer[],
  names: ReadonlyMap<string, string>,
  query: string,
  direction: TransferDirection
) {
  const term = query.trim().toLowerCase()
  const all = transfers.filter((f) => {
    if (direction !== 'all' && f.direction !== direction) return false
    return !term || f.name.toLowerCase().includes(term) || names.get(f.senderId)?.toLowerCase().includes(term)
  })
  const receiving = (file: Transfer) =>
    file.direction === 'send' && file.receipts.some((r) => r.state === 'transferring')
  return {
    all,
    active: all.filter(
      (f) => receiving(f) || (f.direction === 'receive' && f.state !== 'complete' && f.state !== 'cancelled')
    ),
    // Local completion of a send cannot override a paused or failed receiver.
    done: all.filter(
      (f) =>
        f.state === 'complete' && (f.direction !== 'send' || f.receipts.every((r) => r.state === 'complete'))
    )
  }
}
