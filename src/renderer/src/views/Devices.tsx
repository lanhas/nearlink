import { useState } from 'react'
import {
  ArrowRight,
  CircleHelp,
  Copy,
  Monitor,
  Pencil,
  Plus,
  Search,
  TriangleAlert,
  Wifi
} from 'lucide-react'
import { DISCOVERY_PORT, type Peer, type Platform, type Snapshot } from '../../../shared/types'
import { lastSeen, platformName } from '../lib/format'
import { filterDevices, type DeviceStatus } from '../lib/listFilters'
import { Avatar, Empty, PlatformIcon, Segmented } from '../components/ui'

function FirewallHelp({ platform, port }: { platform: Platform; port: number }) {
  return (
    <details className="help">
      <summary>
        <CircleHelp size={16} />
        连接不上？
      </summary>
      <ul>
        <li>
          两台设备需要在同一个 Wi-Fi 或有线局域网。访客 Wi-Fi 和开启了「AP 隔离」的路由器会阻止设备互相访问。
        </li>
        {platform === 'linux' && (
          <li>
            Ubuntu 默认不启用防火墙。如果启用了 ufw，请放行 Nearlink 使用的端口：
            <code className="command">
              sudo ufw allow {DISCOVERY_PORT}/udp && sudo ufw allow {port}/tcp
            </code>
          </li>
        )}
        {platform === 'win32' && <li>首次启动时 Windows 会询问网络访问权限，请允许「专用网络」。</li>}
        {platform === 'darwin' && <li>请在「系统设置 → 隐私与安全性 → 本地网络」中允许 Nearlink。</li>}
        <li>自动发现不可用时，在对方的「设备」页面复制连接地址，然后选择「通过地址连接」。</li>
      </ul>
    </details>
  )
}

export function DevicesView({
  snapshot,
  openPeer,
  editProfile,
  connect,
  copy
}: {
  snapshot: Snapshot
  openPeer: (peer: Peer) => void
  editProfile: () => void
  connect: () => void
  copy: (text: string, notice: string) => void
}) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<DeviceStatus>('all')
  const peers = filterDevices(snapshot.peers, query, status)
  const online = snapshot.peers.filter((p) => p.online).length
  const total = snapshot.peers.length
  const noAddress = !snapshot.addresses.length
  return (
    <main className="page-main">
      <header className="page-head">
        <h2>
          <Monitor size={18} />
          设备
        </h2>
        {noAddress || snapshot.discoveryError ? (
          <span className="status-pill warning">
            <TriangleAlert size={13} />
            {noAddress ? '未检测到局域网地址' : '自动发现不可用'}
          </span>
        ) : (
          <span className="status-pill">
            <i className="status-dot online" aria-hidden="true" />
            局域网已就绪
          </span>
        )}
      </header>
      <div className="page-content">
        <section className="this-device">
          <Avatar profile={snapshot.profile} size={52} />
          <div className="this-device-text">
            <span className="eyebrow">本机</span>
            <h3>{snapshot.profile.deviceName}</h3>
            <p>
              {snapshot.profile.name} · {platformName(snapshot.profile.platform)}
            </p>
          </div>
          <button className="secondary-button" onClick={editProfile}>
            <Pencil size={14} />
            编辑资料
          </button>
        </section>
        <section className="addresses" aria-label="本机连接地址">
          <span>本机连接地址</span>
          <div>
            {snapshot.addresses.length ? (
              snapshot.addresses.map((address) => (
                <button
                  key={address}
                  className="address-chip"
                  title="复制连接地址"
                  onClick={() => copy(`${address}:${snapshot.port}`, '连接地址已复制')}
                >
                  <code>
                    {address}:{snapshot.port}
                  </code>
                  <Copy size={13} />
                </button>
              ))
            ) : (
              <span className="muted">请连接 Wi-Fi 或网线，确认本机已获取局域网 IPv4 地址。</span>
            )}
          </div>
        </section>
        {snapshot.discoveryError && (
          <div className="notice warning">
            <TriangleAlert size={16} />
            <span>{snapshot.discoveryError}</span>
          </div>
        )}
        <div className="section-title">
          <h3>
            附近设备
            <small>{total ? `${online} 台在线 · 共 ${total} 台` : ''}</small>
          </h3>
          <button className="text-link" onClick={connect}>
            <Plus size={15} />
            通过地址连接
          </button>
        </div>
        {total > 0 && (
          <div className="list-filters">
            <label className="search-field">
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索设备"
                placeholder="搜索设备名称、用户或地址"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <Segmented<DeviceStatus>
              label="设备状态"
              value={status}
              options={[
                { value: 'all', label: '全部' },
                { value: 'online', label: '在线' },
                { value: 'offline', label: '离线' }
              ]}
              onChange={setStatus}
            />
          </div>
        )}
        {peers.length > 0 && (
          <div className="device-grid">
            {peers.map((peer) => (
              <button
                className={'device-card' + (peer.online ? '' : ' offline')}
                key={peer.id}
                onClick={() => openPeer(peer)}
              >
                <div className="device-card-top">
                  <Avatar profile={peer} size={44} online={peer.online} />
                  <span className={'status-pill' + (peer.online ? ' online' : '')}>
                    {peer.online ? '在线' : lastSeen(peer.lastSeen)}
                  </span>
                </div>
                <h4 title={peer.deviceName}>{peer.deviceName}</h4>
                <p>
                  <span className="peer-name" title={peer.name}>
                    {peer.name}
                  </span>
                  <span aria-hidden="true">·</span>
                  <PlatformIcon platform={peer.platform} size={13} />
                  {platformName(peer.platform)}
                </p>
                <div className="device-card-foot">
                  <code title={`${peer.host}:${peer.port}`}>{peer.host}</code>
                  <span>
                    开始对话 <ArrowRight size={14} />
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
        {!total && (
          <Empty icon={<Wifi size={30} />} title="还没有发现附近设备">
            {noAddress
              ? '请先将两台设备连接到同一局域网。'
              : snapshot.discoveryError
                ? '请在对方的「设备」页面复制连接地址，再选择「通过地址连接」。'
                : '在同一局域网的其他电脑上安装并打开 Nearlink，设备会自动出现在这里。'}
          </Empty>
        )}
        {total > 0 && !peers.length && (
          <p className="list-empty" role="status">
            没有符合条件的设备。{' '}
            <button
              className="text-link small"
              onClick={() => {
                setQuery('')
                setStatus('all')
              }}
            >
              显示全部设备
            </button>
          </p>
        )}
        <FirewallHelp platform={snapshot.profile.platform} port={snapshot.port} />
      </div>
    </main>
  )
}
