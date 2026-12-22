import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { FolderOpen, FolderPlus, Info, Trash2, TriangleAlert } from 'lucide-react'
import type {
  FileJob,
  FilesState,
  Peer,
  RemoteShare,
  Share,
  ShareAccess,
  Snapshot,
  SyncChange,
  SyncDirection,
  SyncPair
} from '../../../shared/types'
import { api, errorMessage } from '../lib/api'
import { bytes, listTime, trashName } from '../lib/format'
import { Avatar, Empty, Loading, Modal, Segmented } from '../components/ui'

/** Asks for a file or folder name; errors such as an existing name keep the dialog open. */
export function PromptModal({
  title,
  label,
  initial = '',
  action,
  submit,
  close
}: {
  title: string
  label: string
  initial?: string
  action: string
  submit: (value: string) => Promise<void>
  close: () => void
}) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // Select the name without its extension, as file managers do.
    const dot = initial.lastIndexOf('.')
    input.current?.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  return (
    <Modal
      title={title}
      onClose={close}
      footer={
        <>
          <button type="button" className="secondary-button" onClick={close}>
            取消
          </button>
          <button
            className="primary-button"
            type="submit"
            form="prompt-form"
            disabled={busy || !value.trim()}
          >
            {busy ? <Loading /> : action}
          </button>
        </>
      }
    >
      <form
        id="prompt-form"
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          setError('')
          submit(value.trim())
            .then(close)
            .catch((reason) => {
              setError(errorMessage(reason))
              setBusy(false)
            })
        }}
      >
        <label className="field">
          <span>{label}</span>
          <input
            ref={input}
            autoFocus
            required
            maxLength={255}
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          {error && <small className="text-danger">{error}</small>}
        </label>
      </form>
    </Modal>
  )
}

export function ConfirmModal({
  title,
  children,
  action,
  confirm,
  close,
  fail
}: {
  title: string
  children: ReactNode
  action: string
  confirm: () => Promise<void>
  close: () => void
  fail: (error: unknown) => void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title={title}
      onClose={close}
      footer={
        <>
          <button type="button" className="secondary-button" onClick={close}>
            取消
          </button>
          <button
            className="danger-button"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              confirm()
                .then(close)
                .catch((error) => {
                  fail(error)
                  setBusy(false)
                })
            }}
          >
            {busy ? <Loading /> : action}
          </button>
        </>
      }
    >
      <p className="modal-text">{children}</p>
    </Modal>
  )
}

const sortPeers = (peers: Peer[]): Peer[] =>
  [...peers].sort(
    (a, b) => Number(b.online) - Number(a.online) || a.deviceName.localeCompare(b.deviceName, 'zh-CN')
  )

export function SharesModal({
  snapshot,
  files,
  close,
  fail
}: {
  snapshot: Snapshot
  files: FilesState
  close: () => void
  fail: (error: unknown) => void
}) {
  const [removing, setRemoving] = useState('')
  const peers = sortPeers(snapshot.peers)
  const names = new Map(snapshot.peers.map((p) => [p.id, p.deviceName]))
  const grant = (share: Share, peerId: string, access: ShareAccess | '') => {
    const grants = { ...share.grants }
    if (access) grants[peerId] = access
    else delete grants[peerId]
    void api.files.updateShare(share.id, { grants }).catch(fail)
  }
  const add = () => void api.files.addShare().catch(fail)
  return (
    <Modal
      title="共享设置"
      subtitle={`共享的文件夹只有你允许的设备能看到。可读写的设备可以上传、修改和删除其中的文件，删除的文件会移到这台电脑的${trashName(api.platform)}。`}
      className="shares-modal"
      onClose={close}
      footer={
        <>
          <button className="secondary-button" onClick={add}>
            <FolderPlus size={15} />
            添加共享文件夹
          </button>
          <button className="primary-button" onClick={close}>
            完成
          </button>
        </>
      }
    >
      {files.shares.map((share) => (
        <section className="share" key={share.id}>
          <div className="share-head">
            <span className="share-icon">
              <FolderOpen size={17} />
            </span>
            <div className="share-title">
              <strong>{share.name}</strong>
              <small title={share.path}>{share.path}</small>
            </div>
            {removing === share.id ? (
              <span className="share-confirm">
                <button className="secondary-button small" onClick={() => setRemoving('')}>
                  保留
                </button>
                <button
                  className="danger-button small"
                  onClick={() => void api.files.removeShare(share.id).catch(fail)}
                >
                  停止共享
                </button>
              </span>
            ) : (
              <>
                <button
                  className="icon-button small"
                  title="打开文件夹"
                  aria-label="打开文件夹"
                  onClick={() => void api.files.revealShare(share.id).catch(fail)}
                >
                  <FolderOpen size={15} />
                </button>
                <button
                  className="icon-button small"
                  title="停止共享"
                  aria-label="停止共享"
                  onClick={() => setRemoving(share.id)}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </div>
          {removing === share.id && (
            <p className="share-note">停止共享后，其他设备无法再访问这个文件夹，文件夹本身不受影响。</p>
          )}
          {share.activity && (
            <p className="share-note">
              {names.get(share.activity.peerId) || '对方设备'} {listTime(share.activity.at)}
              {share.activity.write ? ' 修改过其中的文件' : ' 访问过'}
            </p>
          )}
          <div className="share-grants">
            {peers.map((peer) => (
              <label className="share-grant" key={peer.id}>
                <Avatar profile={peer} size={26} online={peer.online} />
                <span>
                  <strong>{peer.deviceName}</strong>
                  <small>{peer.name}</small>
                </span>
                <select
                  className="select"
                  value={share.grants[peer.id] ?? ''}
                  onChange={(e) => grant(share, peer.id, e.target.value as ShareAccess | '')}
                >
                  <option value="">不共享</option>
                  <option value="read">只读</option>
                  <option value="write">可读写</option>
                </select>
              </label>
            ))}
            {!peers.length && <p className="share-note">发现其他设备后，可以在这里允许它们访问。</p>}
          </div>
        </section>
      ))}
      {!files.shares.length && (
        <Empty icon={<FolderOpen size={26} />} title="还没有共享文件夹">
          添加一个文件夹，再选择允许哪些设备访问。对方就能在「文件」中浏览、传输或同步它。
        </Empty>
      )}
    </Modal>
  )
}

/** A sync pair to create, prefilled from the folders open in the file browser. */
export interface PairDraft {
  name?: string
  local?: { root: string; path: string }
  peerId?: string
  share?: string
  remotePath?: string
}

export type RemoteTargets = Record<string, { share: string; path: string }>

export function PairModal({
  snapshot,
  files,
  pair,
  initial,
  remoteByPeer,
  onShares,
  close,
  saved,
  fail
}: {
  snapshot: Snapshot
  files: FilesState
  pair?: SyncPair
  initial?: PairDraft
  remoteByPeer: RemoteTargets
  onShares: (peerId: string, list: RemoteShare[]) => void
  close: () => void
  saved: (id: string) => void
  fail: (error: unknown) => void
}) {
  const peers = sortPeers(snapshot.peers)
  const separator = api.platform === 'win32' ? '\\' : '/'
  const located = (local: { root: string; path: string }): string => {
    const root = files.roots.find((r) => r.id === local.root)
    if (!root) return ''
    return local.path
      ? root.path.replace(/[\\/]$/, '') + separator + local.path.split('/').join(separator)
      : root.path
  }
  const [name, setName] = useState(pair?.name ?? initial?.name ?? '')
  const [local, setLocal] = useState(initial?.local)
  const [localPath, setLocalPath] = useState(
    pair?.localPath ?? (initial?.local ? located(initial.local) : '')
  )
  const [peerId, setPeerId] = useState(
    pair?.peerId ?? initial?.peerId ?? (peers.find((p) => p.online) ?? peers[0])?.id ?? ''
  )
  const [shares, setShares] = useState<RemoteShare[] | null>(null)
  const [sharesError, setSharesError] = useState('')
  // Each dialog has its own drafts. Editing an existing pair takes precedence over browser history.
  const [drafts, setDrafts] = useState<RemoteTargets>(() => {
    const targets = { ...remoteByPeer }
    const original = pair ?? initial
    if (original?.peerId && original.share)
      targets[original.peerId] = { share: original.share, path: original.remotePath ?? '' }
    return targets
  })
  const share = drafts[peerId]?.share ?? ''
  const remotePath = drafts[peerId]?.path ?? ''
  const [direction, setDirection] = useState<SyncDirection>(pair?.direction ?? 'push')
  const [excludes, setExcludes] = useState((pair?.excludes ?? files.defaultExcludes).join('\n'))
  const [busy, setBusy] = useState(false)
  const target = snapshot.peers.find((p) => p.id === peerId)
  const device = target?.deviceName ?? '对方设备'
  const online = target?.online ?? false

  // Permissions can change while the user types. Keep the draft and controls in place
  // during background checks. A submit always supersedes any older request.
  const latest = useRef(0)
  const checking = useRef(false)
  const submitting = useRef(false)
  const checkShares = useCallback(
    async (force = false) => {
      if (!peerId || !online || (!force && (checking.current || submitting.current || document.hidden)))
        return
      const request = ++latest.current
      checking.current = true
      try {
        const list = await api.files.shares(peerId)
        if (latest.current !== request) return
        setShares(list)
        setSharesError('')
        onShares(peerId, list)
        if (list.length)
          setDrafts((targets) =>
            targets[peerId]?.share
              ? targets
              : { ...targets, [peerId]: { share: list[0].id, path: targets[peerId]?.path ?? '' } }
          )
        return list
      } catch (error) {
        if (latest.current !== request) return
        setShares(null)
        setSharesError(errorMessage(error))
      } finally {
        if (latest.current === request) checking.current = false
      }
    },
    [peerId, online, onShares]
  )

  useLayoutEffect(() => {
    setShares(null)
    setSharesError('')
    if (!peerId || !online) return
    const refresh = () => void checkShares()
    refresh()
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, 5000)
    return () => {
      latest.current++
      checking.current = false
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [peerId, online, checkShares])

  // File job progress also updates FilesState. Coalesce these bursts.
  const previousFiles = useRef(files)
  useEffect(() => {
    if (previousFiles.current === files) return
    previousFiles.current = files
    const timer = window.setTimeout(() => void checkShares(), 350)
    return () => window.clearTimeout(timer)
  }, [files, checkShares])

  // Only an existing, unchanged target can be edited without its device online.
  const offlineShare = !online && pair && peerId === pair.peerId && share === pair.share
  const unchanged =
    offlineShare &&
    remotePath.trim() === pair.remotePath &&
    localPath === pair.localPath &&
    direction === pair.direction
  const options: { id: string; name: string; access?: ShareAccess }[] = online
    ? (shares ?? [])
    : offlineShare
      ? [{ id: pair.share, name: pair.shareName }]
      : []
  const chosen = options.find((s) => s.id === share)
  const readOnlyPush = chosen?.access === 'read' && direction === 'push'
  const ready = Boolean((pair || local) && peerId && chosen && (online ? !readOnlyPush : unchanged))
  const save = async () => {
    if (submitting.current || !ready || !chosen) return
    submitting.current = true
    setBusy(true)
    try {
      const verified = online ? (await checkShares(true))?.find((item) => item.id === share) : chosen
      if (!verified || (online && direction === 'push' && verified.access !== 'write')) return
      const id = await api.files.savePair({
        id: pair?.id,
        revision: pair?.revision,
        name,
        local,
        peerId,
        share: verified.id,
        shareName: verified.name,
        remotePath: remotePath.trim(),
        direction,
        excludes: excludes.split('\n')
      })
      saved(id)
    } catch (error) {
      fail(error)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  const choose = () =>
    void api.files
      .addRoot()
      .then((root) => {
        if (!root) return
        setLocal({ root: root.id, path: '' })
        setLocalPath(root.path)
        setName((current) => current || root.name)
      })
      .catch(fail)

  return (
    <Modal
      title={pair ? '编辑同步' : '新建同步'}
      subtitle="让两边的文件夹保持一致：只传送有改动的文件，删除也会同步。被删除的文件，以及另一边改过又将被覆盖的文件，会先移到那台设备的回收站。"
      className="pair-modal"
      onClose={close}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="secondary-button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary-button" type="submit" form="pair-form" disabled={busy || !ready}>
            {busy ? <Loading /> : '保存'}
          </button>
        </>
      }
    >
      <form
        id="pair-form"
        inert={busy}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="field">
          <span>名称</span>
          <input
            maxLength={80}
            placeholder="例如：code"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="field">
          <span className="field-label">本机文件夹</span>
          <div className="path-picker">
            <code title={localPath}>{localPath || '尚未选择'}</code>
            <button type="button" className="secondary-button small" onClick={choose}>
              {localPath ? '更换…' : '选择…'}
            </button>
          </div>
        </div>
        <div className="field-row">
          <label className="field">
            <span>对方设备</span>
            <select
              className="select"
              value={peerId}
              onChange={(e) => {
                const next = e.target.value
                if (!next || next === peerId) return
                setPeerId(next)
                setShares(null)
                setSharesError('')
              }}
            >
              {!target && (
                <option value={peerId} disabled>
                  {peerId ? '原设备不可用' : '请选择设备'}
                </option>
              )}
              {peers.map((peer) => (
                <option key={peer.id} value={peer.id}>
                  {peer.deviceName}
                  {peer.online ? '' : '（离线）'}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>对方共享的文件夹</span>
            <select
              className="select"
              value={chosen ? share : ''}
              disabled={!options.length}
              onChange={(e) => {
                const next = e.target.value
                if (!next || next === share) return
                setDrafts((targets) => ({ ...targets, [peerId]: { share: next, path: '' } }))
              }}
            >
              {options.length > 0 && !chosen && (
                <option value="" disabled>
                  请重新选择文件夹
                </option>
              )}
              {!options.length && (
                <option value="">
                  {!online
                    ? '设备不在线'
                    : sharesError
                      ? '读取失败'
                      : shares
                        ? '没有共享给你的文件夹'
                        : '正在读取…'}
                </option>
              )}
              {options.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.access === 'read' ? '（只读）' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {peerId && !online && (
          <p className="field-note" role="status">
            {device} 不在线，
            {offlineShare
              ? '仅可保留原文件夹和方向。更改目标或方向后，请等设备上线再保存。'
              : '上线后才能选择它共享的文件夹。'}
          </p>
        )}
        {sharesError && (
          <p className="field-note text-danger" role="alert">
            {sharesError}{' '}
            <button type="button" className="text-link" onClick={() => void checkShares()}>
              重试
            </button>
          </p>
        )}
        {shares && !shares.length && !share && (
          <p className="field-note">
            请先在 {device} 上打开「文件 › 共享设置」，添加文件夹并允许这台设备访问。
          </p>
        )}
        {shares && share && !chosen && (
          <p className="field-note text-danger" role="alert">
            原共享文件夹已不可用。请确认设备并重新选择同步目标。
          </p>
        )}
        <label className="field">
          <span>
            共享文件夹中的子文件夹 <small>可选</small>
          </span>
          <input
            spellCheck={false}
            placeholder="留空表示整个共享文件夹，例如 projects/code"
            value={remotePath}
            onChange={(e) => {
              const path = e.target.value
              setDrafts((targets) => ({ ...targets, [peerId]: { share, path } }))
            }}
          />
        </label>
        <div className="field">
          <span className="field-label">默认方向</span>
          <Segmented
            label="默认方向"
            value={direction}
            onChange={setDirection}
            options={[
              {
                value: 'push',
                label: `本机 → ${device}`,
                disabled: online ? chosen?.access === 'read' : !offlineShare || pair.direction !== 'push'
              },
              {
                value: 'pull',
                label: `${device} → 本机`,
                disabled: !online && (!offlineShare || pair.direction !== 'pull')
              }
            ]}
          />
          {chosen?.access === 'read' && (
            <small className={readOnlyPush ? 'text-danger' : undefined} role="status">
              {readOnlyPush
                ? `共享文件夹只读。请改为「${device} → 本机」，或在对方设备上授予读写权限。`
                : `这个共享文件夹是只读的，只能从 ${device} 同步到本机。`}
            </small>
          )}
        </div>
        <label className="field">
          <span>
            排除规则 <small>每行一条</small>
          </span>
          <textarea
            rows={6}
            spellCheck={false}
            value={excludes}
            onChange={(e) => setExcludes(e.target.value)}
          />
          <small>
            写法与 .gitignore 相同：名称匹配任意层级，含 / 的规则从同步文件夹开始匹配，结尾的 /
            只匹配文件夹，支持 * 和 **。被排除的项目两边都不会改动。
          </small>
        </label>
      </form>
    </Modal>
  )
}

const KIND: Record<SyncChange['kind'], string> = {
  add: '新增',
  update: '更新',
  delete: '删除',
  mkdir: '新建'
}

export function ReviewModal({
  job,
  peer,
  close,
  fail
}: {
  job: FileJob
  peer?: Peer
  close: () => void
  fail: (error: unknown) => void
}) {
  const review = job.review!
  const device = peer?.deviceName ?? '对方设备'
  const pushing = job.direction === 'push'
  const receiving = pushing ? device : '本机'
  const trash = trashName(pushing ? (peer?.platform ?? 'linux') : api.platform)
  const total = review.copies + review.deletes + review.mkdirs
  const act = (work: Promise<void>) => void work.then(close).catch(fail)
  return (
    <Modal
      title="确认同步"
      subtitle={job.title}
      className="review-modal"
      onClose={close}
      footer={
        <>
          <button className="secondary-button" onClick={() => act(api.files.cancel(job.id))}>
            取消同步
          </button>
          <button className="primary-button" onClick={() => act(api.files.confirm(job.id))}>
            继续同步
          </button>
        </>
      }
    >
      <div className="review-stats">
        <div>
          <span>复制文件</span>
          <strong>
            {review.copies}
            <small>{bytes(review.bytes)}</small>
          </strong>
        </div>
        <div>
          <span>删除</span>
          <strong>{review.deletes}</strong>
        </div>
        <div>
          <span>新建文件夹</span>
          <strong>{review.mkdirs}</strong>
        </div>
      </div>
      {review.conflicts > 0 && (
        <div className="notice warning">
          <TriangleAlert size={16} />
          <span>
            {receiving}上有 {review.conflicts} 个文件在上次同步后被修改过，继续会覆盖或删除这些修改。
            这些文件会先移到{receiving}的{trash}。
          </span>
        </div>
      )}
      {review.first && (
        <div className="notice">
          <Info size={16} />
          <span>
            这是第一次同步：{receiving}的文件夹会变得与{pushing ? '本机' : device}
            完全一致，多出的项目会被删除，内容不同的文件会被替换，原来的文件都会移到{trash}。
          </span>
        </div>
      )}
      <ul className="change-list">
        {review.changes.map((change) => (
          <li key={change.kind + change.path} className={change.conflict ? 'conflict' : undefined}>
            <span className={'change-kind ' + change.kind}>{KIND[change.kind]}</span>
            <span className="change-path" title={change.path}>
              {change.path}
              {change.dir && change.kind !== 'mkdir' ? '/' : ''}
            </span>
            {change.conflict && <TriangleAlert size={13} aria-label="对方已修改" />}
            {change.size !== undefined && !change.dir && <small>{bytes(change.size)}</small>}
          </li>
        ))}
      </ul>
      {review.changes.length < total && <p className="list-note">仅列出前 {review.changes.length} 项。</p>}
      {review.skipped.length > 0 && (
        <details className="skipped">
          <summary>有 {review.skipped.length} 项不会同步</summary>
          <ul>
            {review.skipped.slice(0, 200).map((item) => (
              <li key={item.path}>
                <span className="change-path">{item.path}</span>
                <small>{item.reason}</small>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Modal>
  )
}
