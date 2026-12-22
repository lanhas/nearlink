import { useState, type CSSProperties } from 'react'
import { Camera, Check, Copy } from 'lucide-react'
import { COLORS, type ProfileUpdate, type Snapshot } from '../../../shared/types'
import { api } from '../lib/api'
import { platformName } from '../lib/format'
import { Avatar, Loading, Modal } from '../components/ui'

export function ProfileModal({
  snapshot,
  close,
  fail,
  saved,
  copy
}: {
  snapshot: Snapshot
  close: () => void
  fail: (error: unknown) => void
  saved: () => void
  copy: (text: string, notice: string) => void
}) {
  const [profile, setProfile] = useState<ProfileUpdate>({ ...snapshot.profile })
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<ProfileUpdate>) => setProfile((p) => ({ ...p, ...patch }))
  const valid = profile.name.trim() && profile.deviceName.trim()
  return (
    <Modal
      title="个人资料"
      dismissible={!busy}
      subtitle="附近的设备会看到这些信息。"
      onClose={close}
      footer={
        <>
          <button type="button" className="secondary-button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary-button" type="submit" form="profile-form" disabled={busy || !valid}>
            {busy ? <Loading /> : '保存资料'}
          </button>
        </>
      }
    >
      <form
        id="profile-form"
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          void api
            .updateProfile(profile)
            .then(saved)
            .catch(fail)
            .finally(() => setBusy(false))
        }}
      >
        <div className="profile-editor">
          <button
            type="button"
            className="avatar-edit"
            title="更换头像"
            aria-label="更换头像"
            onClick={() => {
              void api
                .chooseAvatar()
                .then((avatar) => avatar && set({ avatar }))
                .catch(fail)
            }}
          >
            <Avatar profile={profile} size={72} />
            <span>
              <Camera size={16} />
            </span>
          </button>
          <div>
            <strong>{profile.name || '你的名字'}</strong>
            <p>
              {profile.deviceName || '设备名称'} · {platformName(snapshot.profile.platform)}
            </p>
            <div className="color-choices" role="radiogroup" aria-label="头像颜色">
              {COLORS.map((color) => (
                <button
                  type="button"
                  role="radio"
                  key={color}
                  aria-checked={profile.color === color && !profile.avatar}
                  aria-label={'头像颜色 ' + color}
                  style={{ background: color } as CSSProperties}
                  className={profile.color === color && !profile.avatar ? 'selected' : ''}
                  onClick={() => set({ color, avatar: '' })}
                >
                  {profile.color === color && !profile.avatar && <Check size={12} />}
                </button>
              ))}
              {profile.avatar && (
                <button type="button" className="text-link small" onClick={() => set({ avatar: '' })}>
                  移除头像
                </button>
              )}
            </div>
          </div>
        </div>
        <label className="field">
          <span>显示名称</span>
          <input
            required
            autoComplete="off"
            maxLength={48}
            value={profile.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <label className="field">
          <span>设备名称</span>
          <input
            required
            autoComplete="off"
            maxLength={64}
            value={profile.deviceName}
            onChange={(e) => set({ deviceName: e.target.value })}
          />
        </label>
        <label className="field">
          <span>简介</span>
          <input
            maxLength={120}
            placeholder="选填，例如：在书房"
            value={profile.status}
            onChange={(e) => set({ status: e.target.value })}
          />
        </label>
        <div className="fingerprint-block">
          <span>此设备的完整指纹</span>
          <button type="button" title="复制指纹" onClick={() => copy(snapshot.profile.id, '设备指纹已复制')}>
            <code>{snapshot.profile.id.match(/.{1,8}/g)!.join(' ')}</code>
            <Copy size={14} />
          </button>
        </div>
      </form>
    </Modal>
  )
}
