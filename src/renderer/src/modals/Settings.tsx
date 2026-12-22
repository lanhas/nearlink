import { useState } from 'react'
import { FolderOpen, Moon, RefreshCw, Sun, SunMoon } from 'lucide-react'
import type { Appearance, Preferences, Snapshot } from '../../../shared/types'
import { api } from '../lib/api'
import { Modal, Segmented, Switch } from '../components/ui'

export function SettingsModal({
  snapshot,
  close,
  fail,
  checkUpdates
}: {
  snapshot: Snapshot
  close: () => void
  fail: (error: unknown) => void
  checkUpdates: () => void
}) {
  const [preferences, setPreferences] = useState<Preferences>(snapshot.preferences)
  const update = (patch: Partial<Preferences>) => {
    const previous = preferences
    setPreferences({ ...preferences, ...patch })
    api
      .setPreferences(patch)
      .then(setPreferences)
      .catch((error) => {
        setPreferences(previous)
        fail(error)
      })
  }
  return (
    <Modal title="设置" onClose={close} className="settings-modal">
      <section className="setting">
        <div>
          <h3>外观</h3>
          <p>
            {`跟随系统时，会随${snapshot.profile.platform === 'linux' ? '桌面' : '系统'}的浅色/深色模式自动切换。`}
          </p>
        </div>
        <Segmented<Appearance>
          label="外观"
          value={preferences.appearance}
          onChange={(appearance) => update({ appearance })}
          options={[
            { value: 'system', label: '跟随系统', icon: <SunMoon size={15} /> },
            { value: 'light', label: '浅色', icon: <Sun size={15} /> },
            { value: 'dark', label: '深色', icon: <Moon size={15} /> }
          ]}
        />
      </section>
      <section className="setting row">
        <div>
          <h3>新消息通知</h3>
          <p>窗口不在前台时，用系统通知提醒新消息。</p>
        </div>
        <Switch
          label="新消息通知"
          checked={preferences.notifications}
          onChange={(notifications) => update({ notifications })}
        />
      </section>
      <section className="setting row">
        <div>
          <h3>通知预览</h3>
          <p>关闭后，系统通知将隐藏发送人、群名、正文和文件名。</p>
        </div>
        <Switch
          label="通知预览"
          checked={preferences.notificationPreviews}
          disabled={!preferences.notifications}
          onChange={(notificationPreviews) => update({ notificationPreviews })}
        />
      </section>
      <section className="setting row">
        <div>
          <h3>登录时启动</h3>
          <p>
            {snapshot.canOpenAtLogin
              ? '登录系统后在后台启动，随时接收消息和文件。'
              : '仅安装后的应用支持此选项。'}
          </p>
        </div>
        <Switch
          label="登录时启动"
          checked={preferences.openAtLogin}
          disabled={!snapshot.canOpenAtLogin}
          onChange={(openAtLogin) => update({ openAtLogin })}
        />
      </section>
      <section className="setting">
        <div>
          <h3>数据目录</h3>
          <p>聊天记录、设备身份和收到的文件都保存在这里。</p>
        </div>
        <div className="setting-path">
          <code title={snapshot.dataPath}>{snapshot.dataPath}</code>
          <button className="secondary-button small" onClick={() => void api.openData().catch(fail)}>
            <FolderOpen size={14} />
            打开
          </button>
        </div>
      </section>
      <section className="setting row">
        <div>
          <h3>Nearlink v{snapshot.version}</h3>
          <p>局域网聊天与文件传输 · MIT License</p>
        </div>
        <button className="secondary-button small" onClick={checkUpdates}>
          <RefreshCw size={14} />
          检查新版本
        </button>
      </section>
    </Modal>
  )
}
