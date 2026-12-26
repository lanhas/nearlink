import type { FileType } from './fileType'

export type Platform = 'darwin' | 'win32' | 'linux'

export interface Profile {
  id: string
  name: string
  deviceName: string
  status: string
  color: string
  avatar: string
  platform: Platform
}

export interface Peer extends Profile {
  host: string
  port: number
  lastSeen: number
  online: boolean
}

export interface Conversation {
  id: string
  kind: 'direct' | 'group' | 'self'
  title: string
  members: string[]
  createdBy: string
  createdAt: number
  unread: number
  /** Local sequence, independent of the sending device's clock. Zero for an empty conversation. */
  lastSeq: number
  lastText: string
  lastSenderId: string
  updatedAt: number
}

export type ConversationInfo = Pick<
  Conversation,
  'id' | 'kind' | 'title' | 'members' | 'createdBy' | 'createdAt'
>

export interface Attachment {
  id: string
  name: string
  size: number
  mime: string
  sha256: string
}

export interface Message {
  seq: number
  id: string
  conversationId: string
  senderId: string
  text: string
  attachments: Attachment[]
  createdAt: number
  delivery: 'pending' | 'sent' | 'local'
  delivered: number
  recipients: number
}

export type TransferState = 'offered' | 'transferring' | 'paused' | 'complete' | 'failed' | 'cancelled'

export interface Receipt {
  peerId: string
  state: string
  progress: number
}

export interface Transfer extends Attachment {
  messageId: string
  senderId: string
  direction: 'send' | 'receive'
  state: TransferState
  progress: number
  error: string
  localPath: string
  sourcePath: string
  /** Bytes per second while receiving; 0 otherwise. */
  speed: number
  /** Waiting for one of the limited receive slots. */
  queued: boolean
  receipts: Receipt[]
}

export interface TransferStats {
  active: number
  queued: number
  /** Incoming files that were offered, paused or failed and can still be received. */
  pending: number
  received: number
  receivedBytes: number
  sent: number
}

/** One page of conversation history with the transfer state of its attachments. */
export interface HistoryPage {
  messages: Message[]
  transfers: Transfer[]
}

export type Appearance = 'system' | 'light' | 'dark'

export interface Preferences {
  appearance: Appearance
  notifications: boolean
  notificationPreviews: boolean
  openAtLogin: boolean
}

export interface Snapshot {
  profile: Profile
  peers: Peer[]
  conversations: Conversation[]
  /** Recent and active transfers. Older attachments arrive with their history page. */
  transfers: Transfer[]
  transferStats: TransferStats
  addresses: string[]
  port: number
  dataPath: string
  discoveryError: string
  version: string
  preferences: Preferences
  /** Whether this installation can register itself as a login item. */
  canOpenAtLogin: boolean
}

export interface DraftFile {
  token: string
  name: string
  size: number
  mime: string
}
export interface SearchResult extends Message {
  conversationTitle: string
}

export interface ConversationSearch {
  conversationId: string
  tab: 'all' | 'files' | 'media' | 'links'
  query: string
  fileType?: FileType
  senderId?: string
  /** Inclusive start and exclusive end in milliseconds. */
  from?: number
  until?: number
  /** Exclusive message sequence cursor for older results. */
  before?: number
}
export type ConversationFile = Pick<Transfer, 'id' | 'name' | 'mime' | 'size' | 'state' | 'direction'>
export interface ConversationHit extends Pick<
  Message,
  'id' | 'seq' | 'conversationId' | 'senderId' | 'createdAt' | 'text'
> {
  attachments: ConversationFile[]
}
export interface ConversationPage {
  results: ConversationHit[]
  hasMore: boolean
  /** Number of attachments across the conversation, on the unfiltered first files page. */
  totalFiles?: number
}

export interface ProfileUpdate {
  name: string
  deviceName: string
  status: string
  color: string
  avatar: string
}

/**
 * How a downloaded update is applied:
 * - `replace`: swap the application in place and restart (macOS, Windows, AppImage).
 * - `package`: install the system package with administrator approval, then restart (deb).
 * - `manual`: this installation cannot update itself; download from the release page.
 */
export type UpdateInstallMode = 'replace' | 'package' | 'manual'

export interface UpdateState {
  status: 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'
  currentVersion: string
  latestVersion?: string
  progress: number
  downloaded: boolean
  installMode: UpdateInstallMode
  error?: string
}

/** A file or folder in a directory listing. */
export interface FileEntry {
  name: string
  dir: boolean
  size: number
  mtime: number
}

export type ShareAccess = 'read' | 'write'

/** A folder this device shares, with the devices allowed to use it. */
export interface Share {
  id: string
  name: string
  path: string
  /** Device id → access. Devices not listed cannot see the folder. */
  grants: Record<string, ShareAccess>
  createdAt: number
  /** Latest use by another device since the app started. */
  activity?: { peerId: string; at: number; write: boolean }
}

/** A folder another device shares with this one. */
export interface RemoteShare {
  id: string
  name: string
  access: ShareAccess
}

/** A local folder the file browser may show. */
export interface LocalRoot {
  id: string
  name: string
  path: string
  /** Built-in roots (the home folder) cannot be removed. */
  fixed: boolean
}

export type LocalLocation = { side: 'local'; root: string; path: string }
export type RemoteLocation = { side: 'remote'; peer: string; share: string; path: string }
/** A folder in the file browser; `path` is relative and uses '/' separators. */
export type FileLocation = LocalLocation | RemoteLocation

/** `push` makes the other device's folder match this one; `pull` the reverse. */
export type SyncDirection = 'push' | 'pull'

export interface SyncRun {
  at: number
  direction: SyncDirection
  state: 'done' | 'partial' | 'failed' | 'cancelled'
  copied: number
  deleted: number
  failed: number
  message: string
}

/** A local folder kept identical to a folder another device shares, one direction at a time. */
export interface SyncPair {
  /** Version of the editable settings. Independent of job progress and run statistics. */
  revision: string
  id: string
  name: string
  localPath: string
  peerId: string
  share: string
  shareName: string
  /** Folder inside the share; '' for the shared folder itself. */
  remotePath: string
  direction: SyncDirection
  excludes: string[]
  createdAt: number
  lastRun?: SyncRun
}

export interface SyncPairInput {
  /** Required when editing an existing pair. */
  revision?: string
  id?: string
  name: string
  /** Required for a new pair; an edit without it keeps the local folder. */
  local?: { root: string; path: string }
  peerId: string
  share: string
  shareName: string
  remotePath: string
  direction: SyncDirection
  excludes: string[]
}

export interface SyncChange {
  path: string
  kind: 'add' | 'update' | 'delete' | 'mkdir'
  dir?: boolean
  size?: number
  /** Overwrites or deletes something changed on the receiving side since the last sync. */
  conflict?: boolean
}

/** What a sync would do, shown for confirmation before anything is replaced or deleted. */
export interface SyncReview {
  first: boolean
  copies: number
  bytes: number
  deletes: number
  mkdirs: number
  conflicts: number
  /** The first changes, conflicts first. */
  changes: SyncChange[]
  skipped: { path: string; reason: string }[]
}

export type FileJobState = 'queued' | 'scanning' | 'review' | 'running' | 'done' | 'failed' | 'cancelled'

/** A folder sync or a copy between the two panes of the file browser. */
export interface FileJob {
  id: string
  kind: 'upload' | 'download' | 'sync'
  title: string
  peerId: string
  pairId?: string
  direction: SyncDirection
  state: FileJobState
  /** What the job is doing right now. */
  phase: string
  files: number
  filesDone: number
  bytes: number
  bytesDone: number
  deletes: number
  /** Bytes per second while copying. */
  speed: number
  failed: number
  errors: { path: string; message: string }[]
  review?: SyncReview
  /** What the job changed, for its details. */
  changes: SyncChange[]
  startedAt: number
  finishedAt: number
  summary: string
}

export interface FilesState {
  shares: Share[]
  pairs: SyncPair[]
  jobs: FileJob[]
  roots: LocalRoot[]
  /** Exclusion rules suggested for a new sync pair. */
  defaultExcludes: string[]
}

export interface FilesAPI {
  state(): Promise<FilesState>
  onChange(listener: () => void): () => void
  list(location: FileLocation): Promise<FileEntry[]>
  /** Folders a device shares with this one; the device must be online. */
  shares(peerId: string): Promise<RemoteShare[]>
  addRoot(): Promise<LocalRoot | null>
  removeRoot(id: string): Promise<void>
  mkdir(location: FileLocation, name: string): Promise<void>
  rename(location: FileLocation, from: string, to: string): Promise<void>
  /** Moves items to the trash of the device that holds them. */
  remove(location: FileLocation, names: string[]): Promise<void>
  /** Copies items between this device and another; returns the job id. */
  transfer(from: FileLocation, names: string[], to: FileLocation): Promise<string>
  open(location: LocalLocation, name: string): Promise<void>
  reveal(location: LocalLocation, name: string): Promise<void>
  addShare(): Promise<Share | null>
  updateShare(id: string, patch: { name?: string; grants?: Record<string, ShareAccess> }): Promise<void>
  removeShare(id: string): Promise<void>
  revealShare(id: string): Promise<void>
  savePair(pair: SyncPairInput): Promise<string>
  setDirection(id: string, direction: SyncDirection, revision: string): Promise<void>
  removePair(id: string): Promise<void>
  /** Starts syncing a pair in the given direction; returns the job id. */
  sync(pairId: string, direction: SyncDirection, revision: string): Promise<string>
  confirm(jobId: string): Promise<void>
  cancel(jobId: string): Promise<void>
  clearJobs(): Promise<void>
}

export type MenuItem = { id: string; label: string; enabled?: boolean } | { type: 'separator' }

export interface NearlinkAPI {
  files: FilesAPI
  /** Shows a native context menu and resolves with the chosen item id. */
  menu(items: MenuItem[]): Promise<string | null>
  updateState(): Promise<UpdateState>
  checkUpdate(): Promise<void>
  downloadUpdate(): Promise<void>
  cancelUpdate(): Promise<void>
  installUpdate(): Promise<void>
  rendererReady(): Promise<void>
  openReleases(): Promise<void>
  onUpdate(listener: (state: UpdateState) => void): () => void
  onOpenPanel(listener: (panel: 'updates' | 'settings') => void): () => void
  snapshot(): Promise<Snapshot>
  history(conversationId: string, before?: number): Promise<HistoryPage>
  transferStates(conversationId: string, ids: string[]): Promise<Transfer[]>
  direct(peerId: string): Promise<string>
  createGroup(title: string, peerIds: string[]): Promise<string>
  send(conversationId: string, text: string, tokens: string[]): Promise<void>
  read(conversationId: string, through?: number): Promise<void>
  updateProfile(profile: ProfileUpdate): Promise<void>
  setPreferences(preferences: Partial<Preferences>): Promise<Preferences>
  chooseAvatar(): Promise<string | null>
  chooseFiles(): Promise<DraftFile[]>
  dropFiles(files: File[]): Promise<DraftFile[]>
  /** Whether pasting attaches files: copied in a file manager rather than as text or image data. */
  pastedFiles(files: File[]): boolean
  /** Attaches the files on the system clipboard. */
  pasteFiles(files: File[]): Promise<DraftFile[]>
  pasteImage(): Promise<DraftFile | null>
  discardFiles(tokens: string[]): Promise<void>
  copy(text: string): Promise<void>
  openExternal(url: string): Promise<void>
  connect(address: string): Promise<string>
  receive(id: string): Promise<void>
  pause(id: string): Promise<void>
  cancel(id: string): Promise<void>
  reveal(id: string): Promise<void>
  saveAs(id: string): Promise<void>
  openFile(id: string): Promise<void>
  copyImage(id: string): Promise<void>
  forward(messageId: string, conversationId: string): Promise<void>
  /** Deletes a message on this device after asking; resolves whether it was deleted. */
  deleteMessage(messageId: string): Promise<boolean>
  openData(): Promise<void>
  search(query: string): Promise<SearchResult[]>
  searchConversation(request: ConversationSearch): Promise<ConversationPage>
  onChange(listener: () => void): () => void
  onOpenConversation(listener: (id: string) => void): () => void
  platform: Platform
}

/** UDP port for LAN discovery announcements. */
export const DISCOVERY_PORT = 45875
/** Default HTTPS port for device connections; a free port is chosen if it is taken. */
export const DEFAULT_PORT = 45876
export const TRANSFER_BATCH = 256
export const MAX_COPY_CHARS = 1_000_000
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
export const MAX_PREVIEW_BYTES = 50 * 1024 * 1024
export const canPreviewImage = (file: Pick<Attachment, 'mime' | 'size'>): boolean =>
  IMAGE_TYPES.has(file.mime) &&
  Number.isSafeInteger(file.size) &&
  file.size > 0 &&
  file.size <= MAX_PREVIEW_BYTES
export const COLORS = ['#b47756', '#6c8d78', '#6f86ad', '#a17c9d', '#b49a57', '#6c9b9e']
/** Concurrent incoming file transfers; further requests wait in a queue. */
export const MAX_ACTIVE_RECEIVES = 3
/** Images up to this size are received automatically. */
export const AUTO_IMAGE_BYTES = 10 * 1024 * 1024
