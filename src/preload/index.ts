import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { NearlinkAPI, Platform } from '../shared/types'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`nearlink:${channel}`, ...args)
function subscribe<T extends unknown[]>(channel: string, listener: (...args: T) => void): () => void {
  const handler = (_event: unknown, ...args: unknown[]): void => listener(...(args as T))
  ipcRenderer.on(`nearlink:${channel}`, handler)
  return () => ipcRenderer.removeListener(`nearlink:${channel}`, handler)
}

const pathOf = (file: File): string => webUtils.getPathForFile(file)

const api: NearlinkAPI = {
  files: {
    state: () => invoke('files-state'),
    onChange: (listener) => subscribe('files-changed', listener),
    list: (location) => invoke('files-list', location),
    shares: (peerId) => invoke('files-shares', peerId),
    addRoot: () => invoke('files-add-root'),
    removeRoot: (id) => invoke('files-remove-root', id),
    mkdir: (location, name) => invoke('files-mkdir', location, name),
    rename: (location, from, to) => invoke('files-rename', location, from, to),
    remove: (location, names) => invoke('files-remove', location, names),
    transfer: (from, names, to) => invoke('files-transfer', from, names, to),
    open: (location, name) => invoke('files-open', location, name),
    reveal: (location, name) => invoke('files-reveal', location, name),
    addShare: () => invoke('files-add-share'),
    updateShare: (id, patch) => invoke('files-update-share', id, patch),
    removeShare: (id) => invoke('files-remove-share', id),
    revealShare: (id) => invoke('files-reveal-share', id),
    savePair: (pair) => invoke('files-save-pair', pair),
    setDirection: (id, direction, revision) => invoke('files-set-direction', id, direction, revision),
    removePair: (id) => invoke('files-remove-pair', id),
    sync: (id, direction, revision) => invoke('files-sync', id, direction, revision),
    confirm: (id) => invoke('files-confirm', id),
    cancel: (id) => invoke('files-cancel', id),
    clearJobs: () => invoke('files-clear')
  },
  menu: (items) => invoke('menu', items),
  updateState: () => invoke('update-state'),
  checkUpdate: () => invoke('update-check'),
  downloadUpdate: () => invoke('update-download'),
  cancelUpdate: () => invoke('update-cancel'),
  installUpdate: () => invoke('update-install'),
  rendererReady: () => invoke('update-renderer-ready'),
  openReleases: () => invoke('open-releases'),
  onUpdate: (listener) => subscribe('update-state', listener),
  onOpenPanel: (listener) => subscribe('open-panel', listener),
  snapshot: () => invoke('snapshot'),
  history: (id, before) => invoke('history', id, before),
  transferStates: (id, ids) => invoke('transfer-states', id, ids),
  direct: (id) => invoke('direct', id),
  createGroup: (title, ids) => invoke('group', title, ids),
  send: (id, text, tokens) => invoke('send', id, text, tokens),
  read: (id, through) => invoke('read', id, through),
  updateProfile: (update) => invoke('profile', update),
  setPreferences: (preferences) => invoke('preferences', preferences),
  chooseAvatar: () => invoke('avatar'),
  chooseFiles: () => invoke('choose-files'),
  dropFiles: (files) => invoke('drop-files', files.map(pathOf).filter(Boolean)),
  pastedFiles: (files) => files.some((file) => pathOf(file) !== ''),
  // Without paths in the paste event, the main process reads the copied files itself.
  pasteFiles: (files) => {
    const paths = files.map(pathOf).filter(Boolean)
    return paths.length ? invoke('drop-files', paths) : invoke('paste-files')
  },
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
  openFile: (id) => invoke('open-file', id),
  copyImage: (id) => invoke('copy-image', id),
  forward: (messageId, conversationId) => invoke('forward', messageId, conversationId),
  deleteMessage: (messageId) => invoke('delete-message', messageId),
  openData: () => invoke('open-data'),
  search: (query) => invoke('search', query),
  searchConversation: (request) => invoke('search-conversation', request),
  onChange: (listener) => subscribe('changed', listener),
  onOpenConversation: (listener) => subscribe('open-conversation', listener),
  platform: (['darwin', 'win32'].includes(process.platform) ? process.platform : 'linux') as Platform
}
contextBridge.exposeInMainWorld('nearlink', api)
