import { ExternalLink, ShieldCheck } from 'lucide-react'
import type { UpdateState } from '../../../shared/types'
import { api } from '../lib/api'
import { Loading, Modal } from '../components/ui'

export function UpdateModal({
  state: current,
  currentVersion,
  close,
  fail
}: {
  state?: UpdateState
  currentVersion: string
  close: () => void
  fail: (error: unknown) => void
}) {
  const state: UpdateState = current ?? {
    status: 'idle',
    currentVersion,
    progress: 0,
    downloaded: false,
    installMode: 'replace'
  }
  const packaged = state.installMode === 'package'
  const manual = state.installMode === 'manual'
  const newer = state.latestVersion && state.latestVersion !== state.currentVersion
  const title: Record<UpdateState['status'], string> = {
    idle: '检查是否有新版本',
    checking: '正在检查更新…',
    latest: '已是最新版本',
    available: `发现新版本 v${state.latestVersion}`,
    downloading: `正在下载更新 · ${state.progress}%`,
    ready: packaged ? '更新已下载，可以安装' : '更新已下载',
    installing: packaged ? '正在安装，请在系统窗口中完成授权…' : '正在准备重启…',
    error: '更新未完成'
  }
  const busy = state.status === 'checking' || state.status === 'installing'
  const run = (work: () => Promise<void>) => void work().catch(fail)
  let primary
  if (state.status === 'downloading')
    primary = (
      <button className="secondary-button" onClick={() => run(api.cancelUpdate)}>
        取消下载
      </button>
    )
  else if (state.downloaded)
    primary = (
      <button className="primary-button" disabled={busy} onClick={() => run(api.installUpdate)}>
        {state.status === 'installing' ? <Loading /> : packaged ? '安装并重启' : '重启并更新'}
      </button>
    )
  else if (newer && manual)
    primary = (
      <button className="primary-button" onClick={() => run(api.openReleases)}>
        前往下载
        <ExternalLink size={14} />
      </button>
    )
  else if (newer && state.status !== 'error')
    primary = (
      <button className="primary-button" onClick={() => run(api.downloadUpdate)}>
        下载更新
      </button>
    )
  else
    primary = (
      <button className="primary-button" disabled={busy} onClick={() => run(api.checkUpdate)}>
        {busy ? <Loading /> : '检查更新'}
      </button>
    )
  return (
    <Modal
      title="软件更新"
      dismissible={state.status !== 'installing'}
      onClose={close}
      footer={
        <>
          <button className="secondary-button" onClick={close} disabled={state.status === 'installing'}>
            稍后
          </button>
          {primary}
        </>
      }
    >
      <div className="update-content" role="status">
        <p className="update-status">{title[state.status]}</p>
        <p>
          当前版本 v{state.currentVersion}
          {newer && <> · 新版本 v{state.latestVersion}</>}
        </p>
        {state.status === 'downloading' && (
          <progress aria-label="更新下载进度" value={state.progress} max={100} />
        )}
        {state.error && <p className="update-error">{state.error}</p>}
        {packaged && newer && (
          <p className="update-hint">
            <ShieldCheck size={15} />
            安装软件包需要管理员授权，系统会请你输入密码。聊天记录和设备身份不受影响。
          </p>
        )}
        {manual && newer && (
          <p className="update-hint">此安装方式无法自动更新，请从发布页下载并安装新版本。</p>
        )}
        <p className="update-note">更新包经过签名和 SHA-256 校验，只从 GitHub Releases 下载。</p>
      </div>
    </Modal>
  )
}
