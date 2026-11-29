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

export interface NearlinkAPI {
  updateState(): Promise<UpdateState>
  checkUpdate(): Promise<void>
  downloadUpdate(): Promise<void>
  cancelUpdate(): Promise<void>
  installUpdate(): Promise<void>
  openReleases(): Promise<void>
  onUpdate(listener: (state: UpdateState) => void): () => void
  onOpenPanel(listener: (panel: 'updates' | 'settings') => void): () => void
  snapshot(): Promise<Snapshot>
  history(conversationId: string, before?: number): Promise<HistoryPage>
  direct(peerId: string): Promise<string>
  createGroup(title: string, peerIds: string[]): Promise<string>
  send(conversationId: string, text: string, tokens: string[]): Promise<void>
  read(conversationId: string): Promise<void>
  updateProfile(profile: ProfileUpdate): Promise<void>
  setPreferences(preferences: Partial<Preferences>): Promise<Preferences>
  chooseAvatar(): Promise<string | null>
  chooseFiles(): Promise<DraftFile[]>
  dropFiles(files: File[]): Promise<DraftFile[]>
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
  openData(): Promise<void>
  search(query: string): Promise<SearchResult[]>
  onChange(listener: () => void): () => void
  onOpenConversation(listener: (id: string) => void): () => void
  platform: Platform
}

/** UDP port for LAN discovery announcements. */
export const DISCOVERY_PORT = 45875
/** Default HTTPS port for device connections; a free port is chosen if it is taken. */
export const DEFAULT_PORT = 45876
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
export const COLORS = ['#b47756', '#6c8d78', '#6f86ad', '#a17c9d', '#b49a57', '#6c9b9e']
/** Concurrent incoming file transfers; further requests wait in a queue. */
export const MAX_ACTIVE_RECEIVES = 3
/** Images up to this size are received automatically. */
export const AUTO_IMAGE_BYTES = 10 * 1024 * 1024
