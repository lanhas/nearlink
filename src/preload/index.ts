import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { NearlinkAPI, Platform } from '../shared/types'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`nearlink:${channel}`, ...args)
function subscribe<T extends unknown[]>(channel: string, listener: (...args: T) => void): () => void {
  const handler = (_event: unknown, ...args: unknown[]): void => listener(...(args as T))
  ipcRenderer.on(`nearlink:${channel}`, handler)
  return () => ipcRenderer.removeListener(`nearlink:${channel}`, handler)
}

const api: NearlinkAPI = {
  updateState: () => invoke('update-state'),
  checkUpdate: () => invoke('update-check'),
  downloadUpdate: () => invoke('update-download'),
  cancelUpdate: () => invoke('update-cancel'),
  installUpdate: () => invoke('update-install'),
  openReleases: () => invoke('open-releases'),
  onUpdate: (listener) => subscribe('update-state', listener),
  onOpenPanel: (listener) => subscribe('open-panel', listener),
  snapshot: () => invoke('snapshot'),
  history: (id, before) => invoke('history', id, before),
  direct: (id) => invoke('direct', id),
  createGroup: (title, ids) => invoke('group', title, ids),
  send: (id, text, tokens) => invoke('send', id, text, tokens),
  read: (id) => invoke('read', id),
  updateProfile: (update) => invoke('profile', update),
  setPreferences: (preferences) => invoke('preferences', preferences),
  chooseAvatar: () => invoke('avatar'),
  chooseFiles: () => invoke('choose-files'),
  dropFiles: (files) =>
    invoke('drop-files', files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)),
  pasteImage: () => invoke('paste-image'),
  discardFiles: (tokens) => invoke('discard-files', tokens),
  copy: (text) => invoke('copy', text),
  openExternal: (url) => invoke('open-external', url),
  connect: (address) => invoke('connect', address),
  receive: (id) => invoke('receive', id),
  pause: (id) => invoke('pause', id),
  cancel: (id) => invoke('cancel', id),
  reveal: (id) => invoke('reveal', id),
  saveAs: (id) => invoke('save-as', id),
  openData: () => invoke('open-data'),
  search: (query) => invoke('search', query),
  onChange: (listener) => subscribe('changed', listener),
  onOpenConversation: (listener) => subscribe('open-conversation', listener),
  platform: (['darwin', 'win32'].includes(process.platform) ? process.platform : 'linux') as Platform
}
contextBridge.exposeInMainWorld('nearlink', api)
