import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CornerLeftUp,
  Folder,
  FolderLock,
  FolderPlus,
  FolderSync,
  HardDrive,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  TriangleAlert,
  WifiOff,
  X
} from 'lucide-react'
import type {
  FileEntry,
  FileJob,
  FileLocation,
  FilesState,
  LocalLocation,
  MenuItem,
  Peer,
  RemoteLocation,
  RemoteShare,
  Snapshot,
  SyncDirection,
  SyncPair,
  SyncRun
} from '../../../shared/types'
import { api, errorMessage } from '../lib/api'
import { bytes, day, stamp, time, trashName } from '../lib/format'
import { Empty, FileIcon, fileKind, Loading, PlatformIcon, Segmented } from '../components/ui'
import {
  ConfirmModal,
  PairModal,
  PromptModal,
  ReviewModal,
  SharesModal,
  type PairDraft
} from '../modals/FileDialogs'

type Tab = 'browse' | 'sync'
type Side = 'local' | 'remote'
type Dialog =
  | { kind: 'shares' }
  | { kind: 'pair'; pair?: SyncPair; initial?: PairDraft }
  | { kind: 'review'; id: string }
  | {
      kind: 'prompt'
      title: string
      label: string
      initial?: string
      action: string
      submit: (value: string) => Promise<void>
    }
  | { kind: 'confirm'; title: string; body: ReactNode; action: string; confirm: () => Promise<void> }

/** Jobs that still occupy their pair or the queue. */
export const activeJob = (job: FileJob): boolean =>
  job.state === 'queued' || job.state === 'scanning' || job.state === 'review' || job.state === 'running'

const join = (path: string, name: string): string => (path ? `${path}/${name}` : name)
/** Enough of a file's type, from its name, to pick an icon. */
const guessMime = (name: string): string =>
  /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|tiff?)$/i.test(name)
    ? 'image/*'
    : /\.(mp4|mov|mkv|avi|webm|m4v)$/i.test(name)
      ? 'video/*'
      : /\.(mp3|wav|flac|aac|m4a|ogg|opus)$/i.test(name)
        ? 'audio/*'
        : /\.pdf$/i.test(name)
          ? 'application/pdf'
          : ''
const parentOf = (path: string): string => path.split('/').slice(0, -1).join('/')
const ROW = 30
const ADD_ROOT = '\u0000add'
/** Drag data names the pane it came from, so a pane only accepts drops from the other one. */
const DRAG: Record<Side, string> = {
  local: 'application/x-nearlink-local',
  remote: 'application/x-nearlink-remote'
}

interface Saved {
  tab: Tab
  local: LocalLocation
  remote: { peer: string; share: string; path: string }
}
const STORAGE = 'nearlink-files'
function loadSaved(): Partial<Saved> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE) || '{}') as Partial<Saved>
  } catch {
    return {}
  }
}

export function FilesView({
  snapshot,
  files,
  notify,
  fail
}: {
  snapshot: Snapshot
  files: FilesState
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void
  fail: (error: unknown) => void
}) {
  const saved = useMemo(loadSaved, [])
  const [tab, setTab] = useState<Tab>(saved.tab === 'sync' ? 'sync' : 'browse')
  const [local, setLocal] = useState<LocalLocation>(
    saved.local?.side === 'local' && typeof saved.local.root === 'string'
      ? saved.local
      : { side: 'local', root: 'home', path: '' }
  )
  const [remote, setRemote] = useState(saved.remote ?? { peer: '', share: '', path: '' })
  const [shares, setShares] = useState<RemoteShare[] | null>(null)
  const [sharesError, setSharesError] = useState('')
  const [sharesRevision, setSharesRevision] = useState(0)
  const [picked, setPicked] = useState<Record<Side, string[]>>({ local: [], remote: [] })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const close = useCallback(() => setDialog(null), [])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE, JSON.stringify({ tab, local, remote }))
    } catch {
      /* Only a convenience. */
    }
  }, [tab, local, remote])
  // A location removed from the list falls back to the home folder. Only a new list is checked: a folder
  // that was just added is selected before the refreshed list arrives.
  useEffect(() => {
    setLocal((l) =>
      files.roots.some((r) => r.id === l.root) ? l : { side: 'local', root: 'home', path: '' }
    )
  }, [files.roots])

  const peers = useMemo(
    () =>
      [...snapshot.peers].sort(
        (a, b) => Number(b.online) - Number(a.online) || a.deviceName.localeCompare(b.deviceName, 'zh-CN')
      ),
    [snapshot.peers]
  )
  const peer = snapshot.peers.find((p) => p.id === remote.peer)
  const online = peer?.online ?? false
  const device = peer?.deviceName ?? '对方设备'
  useEffect(() => {
    if (peer || !peers.length) return
    setRemote({ peer: (peers.find((p) => p.online) ?? peers[0]).id, share: '', path: '' })
  }, [peer, peers])
  useEffect(() => {
    setShares(null)
    setSharesError('')
    if (!remote.peer || !online) return
    let alive = true
    const peerId = remote.peer
    api.files
      .shares(peerId)
      .then((list) => {
        if (!alive) return
        setShares(list)
        setRemote((r) =>
          r.peer !== peerId || list.some((s) => s.id === r.share)
            ? r
            : { ...r, share: list[0]?.id ?? '', path: '' }
        )
      })
      .catch((error) => alive && setSharesError(errorMessage(error)))
    return () => {
      alive = false
    }
  }, [remote.peer, online, sharesRevision])

  const share = shares?.find((s) => s.id === remote.share)
  const remoteLocation: RemoteLocation | null =
    share && online ? { side: 'remote', peer: remote.peer, share: share.id, path: remote.path } : null
  const writable = share?.access === 'write'
  const root = files.roots.find((r) => r.id === local.root)

  // Reload both panes whenever a job finishes; its files have just arrived or changed.
  const settled = files.jobs
    .filter((job) => !activeJob(job))
    .map((job) => job.id)
    .join()
  const mounted = useRef(false)
  useEffect(() => {
    if (mounted.current) setRevision((n) => n + 1)
    mounted.current = true
  }, [settled])
  // A sync waiting for confirmation opens its review once.
  const reviewed = useRef(new Set<string>())
  useEffect(() => {
    if (dialog) return
    const job = files.jobs.find((j) => j.state === 'review' && !reviewed.current.has(j.id))
    if (!job) return
    reviewed.current.add(job.id)
    setDialog({ kind: 'review', id: job.id })
  }, [files.jobs, dialog])
  const reviewing =
    dialog?.kind === 'review' ? files.jobs.find((j) => j.id === dialog.id && j.state === 'review') : undefined
  useEffect(() => {
    if (dialog?.kind === 'review' && !reviewing) setDialog(null)
  }, [dialog, reviewing])

  const transfer = useCallback(
    (from: FileLocation, names: string[], to: FileLocation) => {
      if (!names.length) return
      void api.files
        .transfer(from, names, to)
        .then(() => setQueueOpen(true))
        .catch(fail)
    },
    [fail]
  )
  const sync = useCallback(
    (pair: SyncPair, direction: SyncDirection) =>
      void api.files
        .sync(pair.id, direction)
        .then(() => setQueueOpen(true))
        .catch(fail),
    [fail]
  )
  const pickLocal = useCallback((names: string[]) => setPicked((p) => ({ ...p, local: names })), [])
  const pickRemote = useCallback((names: string[]) => setPicked((p) => ({ ...p, remote: names })), [])
  const navigateLocal = useCallback((path: string) => setLocal((l) => ({ ...l, path })), [])
  const navigateRemote = useCallback((path: string) => setRemote((r) => ({ ...r, path })), [])

  const canUpload = Boolean(picked.local.length && remoteLocation && writable)
  const canDownload = Boolean(picked.remote.length && remoteLocation)
  const target = remoteLocation
    ? [share!.name, ...(remote.path ? remote.path.split('/') : [])].join(' / ')
    : ''
  const here = root ? [root.name, ...(local.path ? local.path.split('/') : [])].join(' / ') : ''
  const remoteEmpty: ReactNode = !peers.length ? (
    <Empty icon={<Monitor size={26} />} title="还没有其他设备">
      在同一局域网的另一台设备上打开 Nearlink，它会出现在这里。
    </Empty>
  ) : !online ? (
    <Empty icon={<WifiOff size={26} />} title={`${device} 不在线`}>
      设备上线后，这里会显示它共享给你的文件夹。
    </Empty>
  ) : sharesError ? (
    <Empty icon={<TriangleAlert size={26} />} title="无法读取共享文件夹">
      <p>{sharesError}</p>
      <button className="secondary-button small" onClick={() => setSharesRevision((n) => n + 1)}>
        <RefreshCw size={14} />
        重试
      </button>
    </Empty>
  ) : !shares ? (
    <Loading size={20} />
  ) : !shares.length ? (
    <Empty icon={<FolderLock size={26} />} title={`${device} 还没有共享文件夹给你`}>
      <p>在 {device} 上打开 Nearlink，进入「文件 › 共享设置」，添加文件夹并允许这台设备访问。</p>
      <button className="secondary-button small" onClick={() => setSharesRevision((n) => n + 1)}>
        <RefreshCw size={14} />
        刷新
      </button>
    </Empty>
  ) : null

  return (
    <main className="files-main">
      <header className="page-head files-head">
        <h2>
          <FolderSync size={18} />
          文件
        </h2>
        <Segmented
          label="文件功能"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'browse', label: '浏览与传输' },
            { value: 'sync', label: '文件夹同步' }
          ]}
        />
        <button className="secondary-button small" onClick={() => setDialog({ kind: 'shares' })}>
          <Share2 size={14} />
          共享设置
          {files.shares.length > 0 && <span className="pill-count">{files.shares.length}</span>}
        </button>
      </header>
      {tab === 'browse' ? (
        <div className="panes">
          <Pane
            side="local"
            location={root ? local : null}
            rootName={root?.name ?? ''}
            writable
            revision={revision}
            target={remoteLocation && writable ? `${device} / ${target}` : ''}
            trash={trashName(api.platform)}
            header={
              <>
                <span className="pane-kind">
                  <HardDrive size={15} />
                  本机
                </span>
                <select
                  className="select"
                  aria-label="本机位置"
                  value={local.root}
                  onChange={(e) => {
                    const value = e.target.value
                    if (value !== ADD_ROOT) setLocal({ side: 'local', root: value, path: '' })
                    else
                      void api.files
                        .addRoot()
                        .then((added) => added && setLocal({ side: 'local', root: added.id, path: '' }))
                        .catch(fail)
                  }}
                >
                  {files.roots.map((r) => (
                    <option key={r.id} value={r.id} title={r.path}>
                      {r.name}
                    </option>
                  ))}
                  <option value={ADD_ROOT}>添加文件夹…</option>
                </select>
                {root && !root.fixed && (
                  <button
                    className="icon-button small"
                    title="从列表中移除这个位置（不会删除文件夹）"
                    aria-label="从列表中移除这个位置"
                    onClick={() => void api.files.removeRoot(root.id).catch(fail)}
                  >
                    <X size={14} />
                  </button>
                )}
              </>
            }
            navigate={navigateLocal}
            select={pickLocal}
            activate={(name) => {
              if (remoteLocation && writable) transfer(local, [name], remoteLocation)
              else void api.files.open(local, name).catch(fail)
            }}
            send={(names) => remoteLocation && transfer(local, names, remoteLocation)}
            receive={(from, names, path) => transfer(from, names, { ...local, path })}
            ask={setDialog}
            fail={fail}
          />
          <div className="pane-bridge">
            <button
              className="bridge-button"
              disabled={!canUpload}
              title={
                !remoteLocation
                  ? '先在右侧打开对方共享的文件夹'
                  : !writable
                    ? '这个共享文件夹是只读的'
                    : '把左侧选中的项目上传到右侧文件夹'
              }
              onClick={() => remoteLocation && transfer(local, picked.local, remoteLocation)}
            >
              <ArrowRight size={18} />
              上传
            </button>
            <button
              className="bridge-button"
              disabled={!canDownload}
              title="把右侧选中的项目下载到左侧文件夹"
              onClick={() => remoteLocation && transfer(remoteLocation, picked.remote, local)}
            >
              <ArrowLeft size={18} />
              下载
            </button>
            <span className="bridge-gap" />
            <button
              className="bridge-button"
              disabled={!remoteLocation || !root}
              title="让左右两个文件夹保持同步"
              onClick={() =>
                setDialog({
                  kind: 'pair',
                  initial: {
                    name: local.path.split('/').pop() || root?.name,
                    local: { root: local.root, path: local.path },
                    peerId: remote.peer,
                    share: remote.share,
                    remotePath: remote.path
                  }
                })
              }
            >
              <FolderSync size={18} />
              设为同步
            </button>
          </div>
          <Pane
            side="remote"
            location={remoteLocation}
            rootName={share?.name ?? ''}
            writable={writable}
            revision={revision}
            target={here ? `本机 / ${here}` : ''}
            trash={`「${device}」的${trashName(peer?.platform ?? 'linux')}`}
            placeholder={remoteEmpty}
            header={
              <>
                <span className="pane-kind">
                  {peer ? <PlatformIcon platform={peer.platform} size={15} /> : <Monitor size={15} />}
                  对方
                </span>
                <select
                  className="select"
                  aria-label="设备"
                  value={remote.peer}
                  disabled={!peers.length}
                  onChange={(e) => setRemote({ peer: e.target.value, share: '', path: '' })}
                >
                  {!peers.length && <option value="">没有设备</option>}
                  {peers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.deviceName}
                      {p.online ? '' : '（离线）'}
                    </option>
                  ))}
                </select>
                {shares && shares.length > 0 && (
                  <select
                    className="select"
                    aria-label="共享文件夹"
                    value={remote.share}
                    onChange={(e) => setRemote((r) => ({ ...r, share: e.target.value, path: '' }))}
                  >
                    {shares.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
                {share?.access === 'read' && <span className="tag">只读</span>}
              </>
            }
            navigate={navigateRemote}
            select={pickRemote}
            activate={(name) => remoteLocation && transfer(remoteLocation, [name], local)}
            send={(names) => remoteLocation && transfer(remoteLocation, names, local)}
            receive={(from, names, path) =>
              remoteLocation && transfer(from, names, { ...remoteLocation, path })
            }
            ask={setDialog}
            fail={fail}
          />
        </div>
      ) : (
        <SyncList
          files={files}
          snapshot={snapshot}
          sync={sync}
          edit={(pair) => setDialog({ kind: 'pair', pair })}
          create={() => setDialog({ kind: 'pair' })}
          review={(id) => setDialog({ kind: 'review', id })}
          remove={(pair) =>
            setDialog({
              kind: 'confirm',
              title: `删除同步「${pair.name}」？`,
              body: '只删除这个同步设置，两边的文件都不会改动。',
              action: '删除',
              confirm: () => api.files.removePair(pair.id)
            })
          }
          fail={fail}
        />
      )}
      <JobsDock
        jobs={files.jobs}
        open={queueOpen}
        setOpen={setQueueOpen}
        review={(id) => setDialog({ kind: 'review', id })}
        fail={fail}
      />
      {dialog?.kind === 'shares' && (
        <SharesModal snapshot={snapshot} files={files} close={close} fail={fail} />
      )}
      {dialog?.kind === 'pair' && (
        <PairModal
          snapshot={snapshot}
          files={files}
          pair={dialog.pair}
          initial={dialog.initial}
          close={close}
          fail={fail}
          saved={() => {
            close()
            setTab('sync')
            notify(dialog.pair ? '同步设置已更新' : '已添加同步文件夹，点「同步」开始', 'success')
          }}
        />
      )}
      {reviewing && (
        <ReviewModal
          job={reviewing}
          peer={snapshot.peers.find((p) => p.id === reviewing.peerId)}
          close={close}
          fail={fail}
        />
      )}
      {dialog?.kind === 'prompt' && (
        <PromptModal
          title={dialog.title}
          label={dialog.label}
          initial={dialog.initial}
          action={dialog.action}
          submit={dialog.submit}
          close={close}
        />
      )}
      {dialog?.kind === 'confirm' && (
        <ConfirmModal
          title={dialog.title}
          action={dialog.action}
          confirm={dialog.confirm}
          close={close}
          fail={fail}
        >
          {dialog.body}
        </ConfirmModal>
      )}
    </main>
  )
}

function Pane({
  side,
  location,
  rootName,
  writable,
  revision,
  target,
  trash,
  header,
  placeholder,
  navigate,
  select,
  activate,
  send,
  receive,
  ask,
  fail
}: {
  side: Side
  location: FileLocation | null
  rootName: string
  writable: boolean
  revision: number
  /** The folder open in the other pane, '' when nothing can be sent there. */
  target: string
  trash: string
  header: ReactNode
  placeholder?: ReactNode
  navigate: (path: string) => void
  select: (names: string[]) => void
  /** Double-click or Enter on a file. */
  activate: (name: string) => void
  send: (names: string[]) => void
  receive: (from: FileLocation, names: string[], path: string) => void
  ask: (dialog: Dialog) => void
  fail: (error: unknown) => void
}) {
  const key = location ? JSON.stringify(location) : ''
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [listed, setListed] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [anchor, setAnchor] = useState('')
  const [sort, setSort] = useState<{ key: 'name' | 'size' | 'mtime'; desc: boolean }>({
    key: 'name',
    desc: false
  })
  const [drop, setDrop] = useState<string | null>(null)
  const [view, setView] = useState({ top: 0, height: 600 })
  const scroller = useRef<HTMLDivElement>(null)
  const crumbs = useRef<HTMLElement>(null)
  const other: Side = side === 'local' ? 'remote' : 'local'
  const path = location?.path ?? ''
  const listing = location !== null

  useEffect(() => {
    setSelected([])
    setAnchor('')
    scroller.current?.scrollTo({ top: 0 })
  }, [key])
  useEffect(() => {
    if (!location) {
      setEntries(null)
      setError('')
      return
    }
    let alive = true
    setLoading(true)
    api.files
      .list(location)
      .then((list) => {
        if (!alive) return
        setEntries(list)
        setListed(key)
        setError('')
        setSelected((names) => names.filter((name) => list.some((e) => e.name === name)))
      })
      .catch((reason) => {
        if (!alive) return
        setEntries(null)
        setListed(key)
        setError(errorMessage(reason))
      })
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
    // `key` stands for `location`, which is a new object on every render.
  }, [key, revision, reload])
  useEffect(() => select(selected), [selected, select])
  useLayoutEffect(() => {
    crumbs.current?.scrollTo({ left: crumbs.current.scrollWidth })
  }, [key])
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const observer = new ResizeObserver(() =>
      setView({ top: element.scrollTop, height: element.clientHeight })
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [listing])

  const rows = useMemo(() => {
    // Until the new folder is listed, never show (and act on) the previous one.
    if (!entries || listed !== key) return []
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
    const sign = sort.desc ? -1 : 1
    return [...entries].sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1
      const order = sort.key === 'size' ? a.size - b.size : sort.key === 'mtime' ? a.mtime - b.mtime : 0
      return sign * (order || collator.compare(a.name, b.name))
    })
  }, [entries, listed, key, sort])
  const chosen = useMemo(() => new Set(selected), [selected])

  const refresh = () => setReload((n) => n + 1)
  const open = (entry: FileEntry) => (entry.dir ? navigate(join(path, entry.name)) : activate(entry.name))
  const reveal = (index: number) => {
    const element = scroller.current
    if (!element || index < 0) return
    if (index * ROW < element.scrollTop) element.scrollTop = index * ROW
    else if ((index + 1) * ROW > element.scrollTop + element.clientHeight)
      element.scrollTop = (index + 1) * ROW - element.clientHeight
  }
  const mkdir = () =>
    location &&
    ask({
      kind: 'prompt',
      title: '新建文件夹',
      label: '文件夹名称',
      initial: '新建文件夹',
      action: '创建',
      submit: async (name) => {
        await api.files.mkdir(location, name)
        refresh()
        setSelected([name])
        setAnchor(name)
      }
    })
  const rename = (name: string) =>
    location &&
    ask({
      kind: 'prompt',
      title: '重命名',
      label: '新名称',
      initial: name,
      action: '重命名',
      submit: async (value) => {
        if (value !== name) await api.files.rename(location, name, value)
        refresh()
        setSelected([value])
        setAnchor(value)
      }
    })
  const remove = (names: string[]) =>
    location &&
    ask({
      kind: 'confirm',
      title: names.length === 1 ? `删除「${names[0]}」？` : `删除这 ${names.length} 个项目？`,
      body: `${names.length === 1 ? '它' : '它们'}会移到${trash}，需要时可以从那里恢复。`,
      action: '删除',
      confirm: async () => {
        await api.files.remove(location, names)
        refresh()
      }
    })

  const click = (event: MouseEvent, name: string) => {
    if (event.shiftKey && anchor) {
      const from = rows.findIndex((r) => r.name === anchor),
        to = rows.findIndex((r) => r.name === name)
      if (from >= 0 && to >= 0) {
        setSelected(rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((r) => r.name))
        return
      }
    }
    if (event.metaKey || event.ctrlKey)
      setSelected((names) => (names.includes(name) ? names.filter((n) => n !== name) : [...names, name]))
    else setSelected([name])
    setAnchor(name)
  }
  const menu = async (event: MouseEvent, entry?: FileEntry) => {
    event.preventDefault()
    event.stopPropagation()
    if (!location) return
    let names = selected
    if (!entry) names = []
    else if (!chosen.has(entry.name)) names = [entry.name]
    setSelected(names)
    if (entry) setAnchor(entry.name)
    const single = names.length === 1 ? rows.find((r) => r.name === names[0]) : undefined
    const items: MenuItem[] = []
    if (single?.dir) items.push({ id: 'open', label: '打开' })
    if (side === 'local' && single && !single.dir) items.push({ id: 'launch', label: '用默认应用打开' })
    if (side === 'local' && single)
      items.push({ id: 'reveal', label: api.platform === 'darwin' ? '在访达中显示' : '在文件夹中显示' })
    if (names.length)
      items.push({
        id: 'send',
        label: target
          ? `${side === 'local' ? '上传' : '下载'}到「${target}」`
          : side === 'local'
            ? '上传'
            : '下载',
        enabled: Boolean(target)
      })
    if (items.length) items.push({ type: 'separator' })
    if (names.length)
      items.push(
        { id: 'rename', label: '重命名', enabled: writable && names.length === 1 },
        { id: 'delete', label: names.length > 1 ? `删除 ${names.length} 项` : '删除', enabled: writable },
        { type: 'separator' }
      )
    items.push({ id: 'mkdir', label: '新建文件夹', enabled: writable }, { id: 'refresh', label: '刷新' })
    const choice = await api.menu(items)
    if (choice === 'open' && single) open(single)
    else if (choice === 'launch' && single)
      void api.files.open(location as LocalLocation, single.name).catch(fail)
    else if (choice === 'reveal' && single)
      void api.files.reveal(location as LocalLocation, single.name).catch(fail)
    else if (choice === 'send') send(names)
    else if (choice === 'rename' && single) rename(single.name)
    else if (choice === 'delete') remove(names)
    else if (choice === 'mkdir') mkdir()
    else if (choice === 'refresh') refresh()
  }
  const keyDown = (event: KeyboardEvent) => {
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && key === 'a') {
      event.preventDefault()
      setSelected(rows.map((r) => r.name))
    } else if (event.key === 'F5' || (mod && key === 'r')) {
      event.preventDefault()
      refresh()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const index = rows.findIndex((r) => r.name === anchor)
      const next =
        index < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
      if (!rows[next]) return
      setSelected([rows[next].name])
      setAnchor(rows[next].name)
      reveal(next)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const single = selected.length === 1 ? rows.find((r) => r.name === selected[0]) : undefined
      if (single) open(single)
      else if (selected.length && target) send(selected)
    } else if (event.key === 'Backspace' && !mod) {
      event.preventDefault()
      if (path) navigate(parentOf(path))
    } else if ((event.key === 'Delete' || (event.key === 'Backspace' && event.metaKey)) && selected.length) {
      event.preventDefault()
      if (writable) remove(selected)
    } else if (event.key === 'F2' && selected.length === 1 && writable) {
      event.preventDefault()
      rename(selected[0])
    }
  }
  const accepts = (event: DragEvent): boolean =>
    Boolean(location && writable && event.dataTransfer.types.includes(DRAG[other]))
  const dragOver = (event: DragEvent, folder = '') => {
    if (!accepts(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setDrop(folder)
  }
  const dropped = (event: DragEvent, folder = '') => {
    if (!accepts(event)) return
    event.preventDefault()
    event.stopPropagation()
    setDrop(null)
    try {
      const data = JSON.parse(event.dataTransfer.getData(DRAG[other])) as {
        location: FileLocation
        names: string[]
      }
      receive(data.location, data.names, folder ? join(path, folder) : path)
    } catch {
      /* Not ours. */
    }
  }

  const size = rows.reduce((sum, r) => (chosen.has(r.name) && !r.dir ? sum + r.size : sum), 0)
  const first = Math.max(0, Math.floor(view.top / ROW) - 8)
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + 8)
  const parts = path ? path.split('/') : []
  const arrow = (column: typeof sort.key) =>
    sort.key === column ? sort.desc ? <ChevronDown size={12} /> : <ChevronUp size={12} /> : null
  const sortBy = (column: typeof sort.key) =>
    setSort((s) => ({ key: column, desc: s.key === column ? !s.desc : column !== 'name' }))

  return (
    <section className={'pane ' + side} aria-label={side === 'local' ? '本机文件' : '对方文件'}>
      <div className="pane-head">{header}</div>
      {location ? (
        <>
          <div className="pane-bar">
            <button
              className="icon-button small"
              title="上一级 (Backspace)"
              aria-label="上一级"
              disabled={!path}
              onClick={() => navigate(parentOf(path))}
            >
              <CornerLeftUp size={15} />
            </button>
            <nav className="crumbs" ref={crumbs} aria-label="当前位置">
              <button onClick={() => navigate('')}>{rootName}</button>
              {parts.map((part, index) => (
                <Fragment key={index}>
                  <ChevronRight size={12} aria-hidden="true" />
                  <button onClick={() => navigate(parts.slice(0, index + 1).join('/'))}>{part}</button>
                </Fragment>
              ))}
            </nav>
            <button
              className="icon-button small"
              title="新建文件夹"
              aria-label="新建文件夹"
              disabled={!writable}
              onClick={mkdir}
            >
              <FolderPlus size={15} />
            </button>
            <button className="icon-button small" title="刷新 (F5)" aria-label="刷新" onClick={refresh}>
              <RefreshCw size={14} className={loading ? 'spin' : undefined} />
            </button>
          </div>
          <div
            className="file-table"
            role="grid"
            aria-multiselectable="true"
            tabIndex={0}
            onKeyDown={keyDown}
          >
            <div className="file-row head" role="row">
              <button role="columnheader" onClick={() => sortBy('name')}>
                名称{arrow('name')}
              </button>
              <button role="columnheader" onClick={() => sortBy('size')}>
                大小{arrow('size')}
              </button>
              <button role="columnheader" className="file-time" onClick={() => sortBy('mtime')}>
                修改时间{arrow('mtime')}
              </button>
            </div>
            <div
              ref={scroller}
              className={'file-rows' + (drop === '' ? ' drop' : '')}
              onScroll={(e) =>
                setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })
              }
              onMouseDown={(e) => {
                if (
                  e.target === e.currentTarget ||
                  (e.target as HTMLElement).classList.contains('file-spacer')
                )
                  setSelected([])
              }}
              onContextMenu={(e) => void menu(e)}
              onDragOver={(e) => dragOver(e)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
              }}
              onDrop={(e) => dropped(e)}
            >
              <div className="file-spacer" style={{ height: rows.length * ROW }}>
                <div style={{ transform: `translateY(${first * ROW}px)` }}>
                  {rows.slice(first, last).map((entry) => {
                    const picked = chosen.has(entry.name)
                    return (
                      <div
                        key={entry.name}
                        role="row"
                        aria-selected={picked}
                        className={
                          'file-row' + (picked ? ' selected' : '') + (drop === entry.name ? ' drop' : '')
                        }
                        draggable
                        onDragStart={(e) => {
                          const names = picked ? [...chosen] : [entry.name]
                          if (!picked) {
                            setSelected([entry.name])
                            setAnchor(entry.name)
                          }
                          e.dataTransfer.setData(DRAG[side], JSON.stringify({ location, names }))
                          e.dataTransfer.effectAllowed = 'copy'
                        }}
                        onDragOver={entry.dir ? (e) => dragOver(e, entry.name) : undefined}
                        onDrop={entry.dir ? (e) => dropped(e, entry.name) : undefined}
                        onClick={(e) => click(e, entry.name)}
                        onDoubleClick={() => open(entry)}
                        onContextMenu={(e) => void menu(e, entry)}
                      >
                        <span className="file-name">
                          {entry.dir ? (
                            <Folder size={16} className="folder-icon" />
                          ) : (
                            <span className={'tone-' + fileKind(guessMime(entry.name), entry.name).tone}>
                              <FileIcon mime={guessMime(entry.name)} name={entry.name} size={16} />
                            </span>
                          )}
                          <span title={entry.name}>{entry.name}</span>
                        </span>
                        <span className="file-size">{entry.dir ? '' : bytes(entry.size)}</span>
                        <span className="file-time">{stamp(entry.mtime)}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
              {error ? (
                <div className="pane-message">
                  <TriangleAlert size={18} />
                  <p>{error}</p>
                  <button className="secondary-button small" onClick={refresh}>
                    重试
                  </button>
                </div>
              ) : (
                listed === key &&
                entries &&
                !rows.length && <p className="pane-message muted">文件夹是空的</p>
              )}
            </div>
          </div>
          <footer className="pane-foot">
            <span>
              {selected.length
                ? `已选 ${selected.length} 项${size ? ` · ${bytes(size)}` : ''}`
                : `${rows.length} 项`}
            </span>
            {!writable && <span>只读</span>}
          </footer>
        </>
      ) : (
        <div className="pane-empty">{placeholder}</div>
      )}
    </section>
  )
}

function runText(run: SyncRun | undefined): string {
  if (!run) return '尚未同步'
  const when = `${day(run.at)} ${time(run.at)}`
  if (run.state === 'failed') return `上次同步失败（${when}）：${run.message}`
  if (run.state === 'cancelled') return `上次同步已取消（${when}）`
  const done = [run.copied && `复制 ${run.copied} 个文件`, run.deleted && `删除 ${run.deleted} 项`].filter(
    Boolean
  )
  const result = done.length ? done.join('，') : '两边已经一致'
  return `上次同步：${when} · ${result}${run.failed ? `，${run.failed} 项失败` : ''}`
}

function SyncList({
  files,
  snapshot,
  sync,
  edit,
  create,
  review,
  remove,
  fail
}: {
  files: FilesState
  snapshot: Snapshot
  sync: (pair: SyncPair, direction: SyncDirection) => void
  edit: (pair: SyncPair) => void
  create: () => void
  review: (id: string) => void
  remove: (pair: SyncPair) => void
  fail: (error: unknown) => void
}) {
  return (
    <div className="sync-page">
      <div className="sync-content">
        <div className="sync-intro">
          <p>
            修改后点一下「同步」，只传送有改动的文件，删除也会同步；切换方向再同步，就能让另一边变得一样。
          </p>
          <button className="primary-button" onClick={create}>
            <Plus size={15} />
            新建同步
          </button>
        </div>
        {files.pairs.map((pair) => (
          <PairCard
            key={pair.id}
            pair={pair}
            peer={snapshot.peers.find((p) => p.id === pair.peerId)}
            job={files.jobs.find((j) => j.pairId === pair.id && activeJob(j))}
            sync={sync}
            edit={edit}
            review={review}
            remove={remove}
            fail={fail}
          />
        ))}
        {!files.pairs.length && (
          <Empty icon={<FolderSync size={30} />} title="让两台设备上的文件夹保持一致">
            <p>
              例如两台电脑上都有 code 文件夹：先在另一台电脑的「共享设置」里共享 code
              并允许这台设备读写，再在这里新建同步。之后改了几个文件，点一下就只把改动传过去，删除也会同步；切换方向再点一下，这台电脑也会变得和对方一样。
            </p>
            <button className="primary-button" onClick={create}>
              <Plus size={15} />
              新建同步
            </button>
          </Empty>
        )}
      </div>
    </div>
  )
}

function PairCard({
  pair,
  peer,
  job,
  sync,
  edit,
  review,
  remove,
  fail
}: {
  pair: SyncPair
  peer?: Peer
  job?: FileJob
  sync: (pair: SyncPair, direction: SyncDirection) => void
  edit: (pair: SyncPair) => void
  review: (id: string) => void
  remove: (pair: SyncPair) => void
  fail: (error: unknown) => void
}) {
  const [direction, setDirection] = useState(pair.direction)
  useEffect(() => setDirection(pair.direction), [pair.direction])
  const device = peer?.deviceName ?? '对方设备'
  const remotePath = [pair.shareName, ...(pair.remotePath ? pair.remotePath.split('/') : [])].join(' / ')
  const offline = !peer?.online
  const push = direction === 'push'
  const run = pair.lastRun
  return (
    <article className="pair-card">
      <div className="pair-head">
        <span className="pair-icon">
          <FolderSync size={18} />
        </span>
        <div>
          <h3>{pair.name}</h3>
          <p className={run?.state === 'failed' ? 'text-danger' : undefined}>{runText(run)}</p>
        </div>
        <button
          className="icon-button small"
          title="编辑"
          aria-label="编辑同步"
          disabled={Boolean(job)}
          onClick={() => edit(pair)}
        >
          <Pencil size={14} />
        </button>
        <button
          className="icon-button small"
          title="删除同步"
          aria-label="删除同步"
          disabled={Boolean(job)}
          onClick={() => remove(pair)}
        >
          <Trash2 size={14} />
        </button>
      </div>
      <div className={'pair-route ' + direction}>
        <div className="pair-end">
          <span>
            <HardDrive size={13} />
            本机
          </span>
          <code title={pair.localPath}>{pair.localPath}</code>
        </div>
        <span className="pair-arrow" aria-label={push ? '本机同步到对方' : '对方同步到本机'}>
          {push ? <ArrowRight size={18} /> : <ArrowLeft size={18} />}
        </span>
        <div className="pair-end">
          <span>
            {peer ? <PlatformIcon platform={peer.platform} size={13} /> : <Monitor size={13} />}
            {device}
            {offline && <em className="tag">离线</em>}
          </span>
          <code title={remotePath}>{remotePath}</code>
        </div>
      </div>
      {job ? (
        <JobProgress job={job} review={review} fail={fail} />
      ) : (
        <div className="pair-foot">
          <Segmented
            label="同步方向"
            value={direction}
            onChange={(value) => {
              if (value === direction) return
              setDirection(value)
              void api.files
                .savePair({
                  id: pair.id,
                  name: pair.name,
                  peerId: pair.peerId,
                  share: pair.share,
                  shareName: pair.shareName,
                  remotePath: pair.remotePath,
                  direction: value,
                  excludes: pair.excludes
                })
                .catch(fail)
            }}
            options={[
              { value: 'push', label: `本机 → ${device}` },
              { value: 'pull', label: `${device} → 本机` }
            ]}
          />
          <button
            className="primary-button"
            disabled={offline}
            title={offline ? `${device} 不在线` : undefined}
            onClick={() => sync(pair, direction)}
          >
            <RefreshCw size={15} />
            {push ? `同步到 ${device}` : '同步到本机'}
          </button>
        </div>
      )}
    </article>
  )
}

const STATE: Record<FileJob['state'], string> = {
  queued: '排队中',
  scanning: '正在比较',
  review: '等待确认',
  running: '进行中',
  done: '完成',
  failed: '失败',
  cancelled: '已取消'
}
const percentOf = (job: FileJob): number =>
  job.bytes ? (job.bytesDone / job.bytes) * 100 : job.files ? (job.filesDone / job.files) * 100 : 0

function JobProgress({
  job,
  review,
  fail
}: {
  job: FileJob
  review: (id: string) => void
  fail: (error: unknown) => void
}) {
  const running = job.state === 'running'
  const percent = percentOf(job)
  return (
    <div className="job-progress">
      <div className="job-line">
        <span className="job-phase">{job.phase || STATE[job.state]}</span>
        {running && (
          <span className="job-numbers">
            {job.files > 0 && `${job.filesDone}/${job.files} 个文件 · `}
            {bytes(job.bytesDone)} / {bytes(job.bytes)}
            {job.speed > 0 && ` · ${bytes(job.speed)}/s`}
          </span>
        )}
        {job.state === 'review' && (
          <button className="primary-button small" onClick={() => review(job.id)}>
            查看并确认
          </button>
        )}
        <button
          className="icon-button small"
          title="取消"
          aria-label="取消"
          onClick={() => void api.files.cancel(job.id).catch(fail)}
        >
          <X size={14} />
        </button>
      </div>
      <div
        className={'progress-track' + (running ? '' : ' waiting')}
        role="progressbar"
        aria-label={job.title}
        aria-valuenow={Math.round(percent)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ width: (running ? percent : 100) + '%' }} />
      </div>
    </div>
  )
}

function JobsDock({
  jobs,
  open,
  setOpen,
  review,
  fail
}: {
  jobs: FileJob[]
  open: boolean
  setOpen: (open: boolean) => void
  review: (id: string) => void
  fail: (error: unknown) => void
}) {
  const running = jobs.filter(activeJob).length
  const finished = jobs.length - running
  const failed = jobs.some((job) => job.state === 'failed' || job.failed > 0)
  return (
    <section className={'jobs-dock' + (open ? ' open' : '')} aria-label="传输队列">
      <header>
        <button className="jobs-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          传输队列
          <span className={'jobs-count' + (failed && !running ? ' failed' : '')}>
            {running ? `${running} 个进行中` : jobs.length ? `${jobs.length} 条记录` : '空闲'}
          </span>
        </button>
        {open && finished > 0 && (
          <button className="text-link small" onClick={() => void api.files.clearJobs().catch(fail)}>
            清除已结束
          </button>
        )}
      </header>
      {open && (
        <div className="jobs-list">
          {jobs.map((job) => (
            <div className={'job ' + job.state} key={job.id}>
              <span className={'job-icon ' + job.kind}>
                {job.kind === 'upload' ? (
                  <ArrowUp size={15} />
                ) : job.kind === 'download' ? (
                  <ArrowDown size={15} />
                ) : (
                  <FolderSync size={15} />
                )}
              </span>
              <div className="job-body">
                <div className="job-title">
                  <strong title={job.title}>{job.title}</strong>
                  <span className="job-state">
                    {job.state === 'running' ? `${Math.floor(percentOf(job))}%` : STATE[job.state]}
                  </span>
                </div>
                {activeJob(job) ? (
                  <JobProgress job={job} review={review} fail={fail} />
                ) : (
                  <p className={job.state === 'failed' ? 'text-danger' : undefined}>
                    {job.summary || STATE[job.state]}
                    {job.finishedAt > 0 && ` · ${time(job.finishedAt)}`}
                  </p>
                )}
                {job.errors.length > 0 && (
                  <details className="job-errors">
                    <summary>{job.failed || job.errors.length} 项出错</summary>
                    <ul>
                      {job.errors.map((item, index) => (
                        <li key={index}>
                          <span className="change-path">{item.path || '（整体）'}</span>
                          <small>{item.message}</small>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          ))}
          {!jobs.length && (
            <p className="list-empty">在两栏之间拖动文件，或选中后点「上传」「下载」，进度会显示在这里。</p>
          )}
        </div>
      )}
    </section>
  )
}
