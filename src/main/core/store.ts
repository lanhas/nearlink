import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileType } from '../../shared/fileType'
import { linkify } from '../../shared/linkify'
import { searchFold } from '../../shared/search'
import {
  IMAGE_TYPES,
  type Attachment,
  type Conversation,
  type ConversationFile,
  type ConversationInfo,
  type ConversationPage,
  type ConversationSearch,
  type Message,
  type Peer,
  type Profile,
  type Receipt,
  type SearchResult,
  type Share,
  type SyncPair,
  type Transfer,
  type TransferStats
} from '../../shared/types'
import type { WireEvent, WireMessage } from '../../shared/validation'

type Row = Record<string, string | number | null>
/** A peer stays online while its hellos keep arriving; the node re-checks every 5 seconds. */
export const ONLINE_WINDOW = 16_000
// A live device can stop reporting a particular transfer. This only changes the
// sender's activity indicator, never the download or its resumable bytes.
export const RECEIPT_WINDOW = 120_000
// A silent peer may time out before the next connection attempt reports a disconnect.
// Use the same effective state for message cards, the recent list and global statistics.
const RECEIPT_STATE = `CASE WHEN state='transferring' AND
  (expires_at<=? OR peer_id IN (SELECT id FROM peers WHERE last_seen<=?))
  THEN 'paused' ELSE state END`
const RECEIPTS = 'receipts LEFT JOIN receipt_activity USING(file_id,peer_id)'
const ACTIVE_SENDS = `SELECT file_id FROM ${RECEIPTS} WHERE ${RECEIPT_STATE}='transferring'`
const SCHEMA_VERSION = 4
/** Sizes and modification times of a file on both sides right after it was last synced. */
export interface Base {
  size: number
  local: number
  remote: number
}
/** A sync pair as stored; `synced` is set once a baseline exists, even an empty one. */
export type StoredPair = Omit<SyncPair, 'revision'> & { synced?: boolean; verifiedBaseline?: boolean }

export const directId = (a: string, b: string): string =>
  `dm:${createHash('sha256').update([a, b].sort().join(':')).digest('hex')}`

/** Short preview text for a message without text, e.g. in the conversation list. */
export function attachmentSummary(attachments: Pick<Attachment, 'name' | 'mime'>[]): string {
  if (!attachments.length) return ''
  const images = attachments.every((a) => IMAGE_TYPES.has(a.mime))
  const first = images ? '[图片]' : `[文件] ${attachments[0].name}`
  return attachments.length > 1 ? `${first} 等 ${attachments.length} 个` : first
}

/** Use native SQLite for ASCII and Han searches. Only fixed SQL fragments are composed here. */
function searchConditions(keyword: string) {
  const contains = (field: string) => {
    let value = field
    if (/[^\x00-\x7f\p{Script=Han}]/u.test(keyword)) value = `search_fold(${field})`
    else if (/[a-z]/.test(keyword)) {
      value = `lower(${field})`
      // These two non-ASCII letters can lowercase into an ASCII search term.
      if (keyword.includes('i')) value = `replace(${value}, 'İ', 'i\u0307')`
      if (keyword.includes('k')) value = `replace(${value}, 'K', 'k')`
    }
    return `instr(${value}, $keyword)>0`
  }
  return { text: contains('m.text'), file: contains("json_extract(t.metadata,'$.name')") }
}

function matchingFile(row: Row, request: ConversationSearch, query: string): ConversationFile | undefined {
  if (!row.metadata) return
  const { id, name, mime, size } = JSON.parse(row.metadata as string) as Attachment
  if (query && !searchFold(name).includes(query)) return
  if (request.tab === 'media' || request.fileType) {
    const type = fileType(mime, name)
    if (request.tab === 'media' ? type !== 'image' && type !== 'video' : type !== request.fileType) return
  }
  return {
    id,
    name,
    mime,
    size,
    state: row.state as Transfer['state'],
    direction: row.direction as Transfer['direction']
  }
}

export class Store {
  readonly db: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  private cachedProfile?: Profile

  constructor(
    readonly dataDir: string,
    initial: Profile
  ) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(dataDir, 'nearlink.sqlite'))
    this.db.function('search_fold', { deterministic: true }, (value) => searchFold(String(value)))
    // Every statement is idempotent, so an older release can still open this database.
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS peers (id TEXT PRIMARY KEY, profile TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, members TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, read_seq INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL REFERENCES conversations(id), sender_id TEXT NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, seq DESC);
      CREATE TABLE IF NOT EXISTS deliveries (event_id TEXT NOT NULL, message_id TEXT, peer_id TEXT NOT NULL, payload TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event_id, peer_id));
      CREATE INDEX IF NOT EXISTS deliveries_pending ON deliveries(peer_id, done);
      CREATE INDEX IF NOT EXISTS deliveries_message ON deliveries(message_id, done);
      CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, metadata TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES messages(id), sender_id TEXT NOT NULL, direction TEXT NOT NULL, state TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', local_path TEXT NOT NULL DEFAULT '', source_path TEXT NOT NULL DEFAULT '');
      CREATE INDEX IF NOT EXISTS transfers_message ON transfers(message_id);
      CREATE TABLE IF NOT EXISTS receipts (file_id TEXT NOT NULL, peer_id TEXT NOT NULL, state TEXT NOT NULL, progress INTEGER NOT NULL, PRIMARY KEY(file_id,peer_id));
      CREATE TABLE IF NOT EXISTS receipt_activity (
        file_id TEXT NOT NULL, peer_id TEXT NOT NULL, sequence INTEGER, expires_at INTEGER,
        PRIMARY KEY(file_id,peer_id),
        FOREIGN KEY(file_id,peer_id) REFERENCES receipts(file_id,peer_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS receipt_expiry ON receipt_activity(expires_at) WHERE expires_at IS NOT NULL;
      CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_pairs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_baseline (pair_id TEXT NOT NULL, key TEXT NOT NULL, size INTEGER NOT NULL, local REAL NOT NULL, remote REAL NOT NULL, PRIMARY KEY(pair_id,key));
      PRAGMA user_version=${SCHEMA_VERSION};
      UPDATE transfers SET state='paused', error='上次传输尚未完成，点击继续接收。' WHERE state='transferring';
    `)
    if (!this.sql('SELECT key FROM meta WHERE key=?').get('profile')) this.setProfile(initial)
    if (this.profile.id !== initial.id) throw new Error('数据库和设备身份不匹配。请恢复完整的数据目录。')
    // A receipt in a previous process is historical progress, not evidence of a live transfer.
    this.pauseReceipts()
    this.addConversation({
      id: `self:${initial.id}`,
      kind: 'self',
      title: '随手记',
      members: [initial.id],
      createdBy: initial.id,
      createdAt: Date.now()
    })
  }

  /** Prepared statements are compiled once and reused; these run on every request. */
  private sql(query: string): StatementSync {
    let statement = this.statements.get(query)
    if (!statement) this.statements.set(query, (statement = this.db.prepare(query)))
    return statement
  }

  get profile(): Profile {
    this.cachedProfile ??= JSON.parse(
      (this.sql('SELECT value FROM meta WHERE key=?').get('profile') as Row).value as string
    ) as Profile
    return this.cachedProfile
  }
  setProfile(profile: Profile): void {
    this.sql('INSERT OR REPLACE INTO meta VALUES (?,?)').run('profile', JSON.stringify(profile))
    this.cachedProfile = profile
  }

  setting(key: string): string | undefined {
    const row = this.sql('SELECT value FROM meta WHERE key=?').get(`setting:${key}`) as Row | undefined
    return row ? String(row.value) : undefined
  }
  setSetting(key: string, value: string): void {
    this.sql('INSERT OR REPLACE INTO meta VALUES (?,?)').run(`setting:${key}`, value)
  }

  /** Records a successful hello. Returns whether anything visible in the interface changed. */
  upsertPeer(profile: Profile, host: string, port: number): boolean {
    const previous = this.sql('SELECT * FROM peers WHERE id=?').get(profile.id) as Row | undefined
    const json = JSON.stringify(profile)
    const now = Date.now()
    // A new hello must not revive a previous session's progress. Wait for a fresh receipt.
    if (previous && now - Number(previous.last_seen) >= ONLINE_WINDOW) this.pauseReceipts(profile.id)
    this.sql(
      `INSERT INTO peers VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,host=excluded.host,port=excluded.port,last_seen=excluded.last_seen`
    ).run(profile.id, json, host, port, now)
    return (
      !previous ||
      previous.profile !== json ||
      previous.host !== host ||
      Number(previous.port) !== port ||
      now - Number(previous.last_seen) >= ONLINE_WINDOW
    )
  }
  private mapPeer(row: Row, now: number): Peer {
    return {
      ...(JSON.parse(row.profile as string) as Profile),
      host: row.host as string,
      port: Number(row.port),
      lastSeen: Number(row.last_seen),
      online: now - Number(row.last_seen) < ONLINE_WINDOW
    }
  }
  peers(): Peer[] {
    const now = Date.now()
    return (this.sql('SELECT * FROM peers ORDER BY last_seen DESC').all() as Row[]).map((row) =>
      this.mapPeer(row, now)
    )
  }
  peer(id: string): Peer | undefined {
    const row = this.sql('SELECT * FROM peers WHERE id=?').get(id) as Row | undefined
    return row ? this.mapPeer(row, Date.now()) : undefined
  }
  private pauseReceipts(peerId?: string): void {
    if (peerId !== undefined)
      this.sql("UPDATE receipts SET state='paused' WHERE peer_id=? AND state='transferring'").run(peerId)
    else this.sql("UPDATE receipts SET state='paused' WHERE state='transferring'").run()
  }
  offline(id: string): void {
    const cutoff = Date.now() - ONLINE_WINDOW
    const result = this.sql('UPDATE peers SET last_seen=? WHERE id=? AND last_seen>?').run(
      cutoff - 1000,
      id,
      cutoff
    )
    if (result.changes) this.pauseReceipts(id)
  }
  offlineAll(): void {
    this.pauseReceipts()
    this.sql('UPDATE peers SET last_seen=MIN(last_seen,?)').run(Date.now() - ONLINE_WINDOW - 1000)
  }

  addConversation(info: ConversationInfo): void {
    this.sql(
      'INSERT OR IGNORE INTO conversations(id,kind,title,members,created_by,created_at) VALUES (?,?,?,?,?,?)'
    ).run(
      info.id,
      info.kind,
      info.title,
      JSON.stringify([...info.members].sort()),
      info.createdBy,
      info.createdAt
    )
  }
  conversation(id: string): ConversationInfo | undefined {
    const row = this.sql('SELECT * FROM conversations WHERE id=?').get(id) as Row | undefined
    return row
      ? {
          id: row.id as string,
          kind: row.kind as Conversation['kind'],
          title: row.title as string,
          members: JSON.parse(row.members as string),
          createdBy: row.created_by as string,
          createdAt: Number(row.created_at)
        }
      : undefined
  }
  conversations(): Conversation[] {
    const self = this.profile.id
    const names = new Map(this.peers().map((p) => [p.id, p.name]))
    const rows = this.sql(
      `SELECT c.*,
        (SELECT count(*) FROM messages u WHERE u.conversation_id=c.id AND u.seq>c.read_seq AND u.sender_id!=?) AS unread,
        l.seq AS last_seq, l.text AS last_text, l.attachments AS last_attachments, l.sender_id AS last_sender,
        COALESCE(l.created_at, c.created_at) AS updated_at
      FROM conversations c
      LEFT JOIN messages l ON l.seq=(SELECT max(seq) FROM messages WHERE conversation_id=c.id)
      ORDER BY updated_at DESC`
    ).all(self) as Row[]
    return rows.map((r) => {
      const members = JSON.parse(r.members as string) as string[]
      const other = r.kind === 'direct' ? members.find((id) => id !== self) : undefined
      return {
        id: r.id as string,
        kind: r.kind as Conversation['kind'],
        title: (other && names.get(other)) || (r.title as string),
        members,
        createdBy: r.created_by as string,
        createdAt: Number(r.created_at),
        unread: Number(r.unread),
        lastSeq: Number(r.last_seq),
        lastText:
          (r.last_text as string | null) ||
          (r.last_attachments ? attachmentSummary(JSON.parse(r.last_attachments as string)) : ''),
        lastSenderId: (r.last_sender as string | null) || '',
        updatedAt: Number(r.updated_at)
      }
    })
  }
  /** Unread messages across all conversations, for tray and dock badges. */
  unreadTotal(): number {
    return Number(
      (
        this.sql(
          'SELECT count(*) AS n FROM conversations c JOIN messages m ON m.conversation_id=c.id AND m.seq>c.read_seq WHERE m.sender_id!=?'
        ).get(this.profile.id) as Row
      ).n
    )
  }
  read(id: string, through = Number.MAX_SAFE_INTEGER): boolean {
    const row = this.sql('SELECT max(seq) AS seq FROM messages WHERE conversation_id=? AND seq<=?').get(
      id,
      through
    ) as Row
    if (!row.seq) return false
    return (
      Number(
        this.sql('UPDATE conversations SET read_seq=? WHERE id=? AND read_seq<?').run(row.seq, id, row.seq)
          .changes
      ) > 0
    )
  }

  private mapMessage(r: Row): Message {
    const recipients = Number(r.recipients || 0),
      delivered = Number(r.delivered || 0)
    return {
      seq: Number(r.seq),
      id: r.id as string,
      conversationId: r.conversation_id as string,
      senderId: r.sender_id as string,
      text: r.text as string,
      attachments: JSON.parse(r.attachments as string),
      createdAt: Number(r.created_at),
      delivery: recipients ? (delivered < recipients ? 'pending' : 'sent') : 'local',
      delivered,
      recipients
    }
  }
  private readonly messageSelect = `SELECT m.*,(SELECT count(*) FROM deliveries d WHERE d.message_id=m.id) AS recipients,(SELECT count(*) FROM deliveries d WHERE d.message_id=m.id AND d.done=1) AS delivered FROM messages m`
  messages(id: string, before = Number.MAX_SAFE_INTEGER, limit = 100): Message[] {
    return (
      this.sql(`${this.messageSelect} WHERE conversation_id=? AND seq<? ORDER BY seq DESC LIMIT ?`).all(
        id,
        before,
        limit
      ) as Row[]
    )
      .reverse()
      .map((r) => this.mapMessage(r))
  }
  message(id: string): Message | undefined {
    const row = this.sql(`${this.messageSelect} WHERE m.id=?`).get(id) as Row | undefined
    return row ? this.mapMessage(row) : undefined
  }
  search(query: string): SearchResult[] {
    const q = searchFold(query.trim().slice(0, 200))
    if (!q) return []
    const matches = searchConditions(q)
    const titles = new Map(this.conversations().map((c) => [c.id, c.title]))
    return (
      this.sql(
        `${this.messageSelect} WHERE ${matches.text} OR (m.attachments!='[]' AND EXISTS (
           SELECT 1 FROM transfers t WHERE t.message_id=m.id AND ${matches.file}
         )) ORDER BY seq DESC LIMIT 60`
      ).all({ $keyword: q }) as Row[]
    ).map((r) => ({
      ...this.mapMessage(r),
      conversationTitle: titles.get(r.conversation_id as string) || '会话'
    }))
  }

  /** Stream one conversation newest first. Page by message so a multi-file message is never split. */
  searchConversation(request: ConversationSearch): ConversationPage {
    const { conversationId, tab, senderId, from, until, before } = request
    const query = searchFold(request.query.trim())
    const filesOnly = tab === 'files' || tab === 'media'
    const matches = searchConditions(query)
    const page: ConversationPage = { results: [], hasMore: false }
    const rows = this.sql(
      `SELECT m.seq, m.id, m.sender_id, m.created_at, CASE WHEN $files THEN '' ELSE m.text END AS text,
              t.metadata, t.state, t.direction
       FROM messages m LEFT JOIN transfers t ON t.message_id=m.id AND NOT $links
       WHERE m.conversation_id=$id AND m.seq<$before
         AND ($sender IS NULL OR m.sender_id=$sender)
         AND ($from IS NULL OR m.created_at>=$from) AND ($until IS NULL OR m.created_at<$until)
         AND (NOT $links OR instr(m.text, '://')>0)
         AND (NOT $files OR m.attachments!='[]')
         AND ($keyword IS NULL
              OR (NOT $files AND ${matches.text})
              OR (t.metadata IS NOT NULL AND ${matches.file}))
       ORDER BY m.seq DESC`
    ).iterate({
      $id: conversationId,
      $files: Number(filesOnly),
      $links: Number(tab === 'links'),
      $keyword: query || null,
      $before: before ?? Number.MAX_SAFE_INTEGER,
      $sender: senderId ?? null,
      $from: from ?? null,
      $until: until ?? null
    })
    for (const row of rows as Iterable<Row>) {
      const text = row.text as string
      // A text hit in “all” can admit other attachments from the same message.
      const file = matchingFile(row, request, filesOnly ? '' : query)
      if (filesOnly && !file) continue
      if (tab === 'links' && !linkify(text).some((segment) => segment.url)) continue

      let hit = page.results.at(-1)
      if (hit?.seq !== row.seq) {
        if (page.results.length === 40) {
          page.hasMore = true
          break
        }
        hit = {
          id: row.id as string,
          seq: Number(row.seq),
          conversationId,
          senderId: row.sender_id as string,
          createdAt: Number(row.created_at),
          text,
          attachments: []
        }
        page.results.push(hit)
      }
      if (file) hit.attachments.push(file)
    }
    if (
      tab === 'files' &&
      !query &&
      !request.fileType &&
      !senderId &&
      from === undefined &&
      until === undefined &&
      !before
    ) {
      const count = this.sql(
        'SELECT count(*) AS n FROM messages m JOIN transfers t ON t.message_id=m.id WHERE m.conversation_id=?'
      ).get(conversationId) as Row
      page.totalFiles = Number(count.n)
    }
    return page
  }

  private insertMessage(message: WireMessage): void {
    this.sql(
      'INSERT INTO messages(id,conversation_id,sender_id,text,attachments,created_at) VALUES (?,?,?,?,?,?)'
    ).run(
      message.id,
      message.conversationId,
      message.senderId,
      message.text,
      JSON.stringify(message.attachments),
      message.createdAt
    )
  }
  private queue(event: WireEvent, peers: string[]): void {
    const payload = JSON.stringify({
      ...event,
      contacts: this.peers()
        .filter((p) => event.conversation.members.includes(p.id))
        .map((p) => ({ id: p.id, host: p.host, port: p.port }))
    })
    const insert = this.sql(
      'INSERT OR IGNORE INTO deliveries(event_id,message_id,peer_id,payload) VALUES (?,?,?,?)'
    )
    for (const peer of peers)
      insert.run(event.id, event.type === 'message' ? event.message.id : null, peer, payload)
  }
  queueConversation(conversation: ConversationInfo): void {
    if (conversation.kind !== 'group') return
    this.transaction(() => {
      this.addConversation(conversation)
      this.queue(
        { type: 'conversation', id: randomUUID(), conversation: { ...conversation, kind: 'group' } },
        conversation.members.filter((id) => id !== this.profile.id)
      )
    })
  }
  saveOutgoing(conversation: ConversationInfo, message: WireMessage, paths: Map<string, string>): void {
    this.transaction(() => {
      this.insertMessage(message)
      const insert = this.sql(
        `INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state,progress,source_path) VALUES (?,?,?,?,?,?,?,?)`
      )
      for (const file of message.attachments)
        insert.run(
          file.id,
          JSON.stringify(file),
          message.id,
          message.senderId,
          'send',
          'complete',
          file.size,
          paths.get(file.id) || ''
        )
      if (conversation.kind !== 'self')
        this.queue(
          {
            type: 'message',
            id: message.id,
            conversation: { ...conversation, kind: conversation.kind },
            message
          },
          conversation.members.filter((id) => id !== this.profile.id)
        )
      // Only the visible conversation advances its read cursor, never a background forward.
    })
  }
  receive(event: WireEvent): boolean {
    const digest = createHash('sha256').update(JSON.stringify(event)).digest('hex')
    const duplicate = this.sql('SELECT digest FROM inbox WHERE id=?').get(event.id) as Row | undefined
    if (duplicate) {
      if (duplicate.digest !== digest) throw new Error('事件标识冲突。')
      return false
    }
    this.transaction(() => {
      this.addConversation(event.conversation)
      if (event.type === 'message') {
        if (this.message(event.message.id)) throw new Error('消息标识冲突。')
        this.insertMessage(event.message)
        const insert = this.sql(
          `INSERT INTO transfers(id,metadata,message_id,sender_id,direction,state) VALUES (?,?,?,?,?,?)`
        )
        for (const file of event.message.attachments)
          insert.run(
            file.id,
            JSON.stringify(file),
            event.message.id,
            event.message.senderId,
            'receive',
            'offered'
          )
      }
      this.sql('INSERT INTO inbox VALUES (?,?)').run(event.id, digest)
    })
    return true
  }
  /** Read only the next live event. Deleting a later message can still withdraw it. */
  nextPending(peer: string, deferred: ReadonlySet<string>): WireEvent | undefined {
    const row = this.sql(
      `SELECT payload FROM deliveries WHERE peer_id=$peer AND done=0
        AND ($skip IS NULL OR json_extract(payload,'$.conversation.id') NOT IN (SELECT value FROM json_each($skip)))
        ORDER BY rowid LIMIT 1`
    ).get({ $peer: peer, $skip: deferred.size ? JSON.stringify([...deferred]) : null }) as Row | undefined
    return row && JSON.parse(row.payload as string)
  }
  delivered(peer: string, eventId: string): void {
    // SQLite can reuse a deleted rowid while the acknowledgement is in flight.
    this.sql('UPDATE deliveries SET done=1 WHERE peer_id=? AND event_id=?').run(peer, eventId)
  }

  private withReceipts(rows: Row[], now = Date.now()): Transfer[] {
    if (!rows.length) return []
    const receipts = new Map<string, Receipt[]>()
    for (const row of this.sql(
      `SELECT file_id, peer_id, progress, ${RECEIPT_STATE} AS state
       FROM ${RECEIPTS} WHERE file_id IN (SELECT value FROM json_each(?))`
    ).all(now, now - ONLINE_WINDOW, JSON.stringify(rows.map((r) => r.id))) as Row[]) {
      const list = receipts.get(row.file_id as string) || []
      list.push({ peerId: row.peer_id as string, state: row.state as string, progress: Number(row.progress) })
      receipts.set(row.file_id as string, list)
    }
    return rows.map((r) => ({
      ...(JSON.parse(r.metadata as string) as Attachment),
      messageId: r.message_id as string,
      senderId: r.sender_id as string,
      direction: r.direction as Transfer['direction'],
      state: r.state as Transfer['state'],
      progress: Number(r.progress),
      error: r.error as string,
      localPath: r.local_path as string,
      sourcePath: r.source_path as string,
      speed: 0,
      queued: false,
      receipts: receipts.get(r.id as string) || []
    }))
  }
  /** The most recent transfers, plus active ones and any listed ids, newest first. */
  transfers(limit = 300, include: string[] = []): Transfer[] {
    const now = Date.now()
    return this.withReceipts(
      this.sql(
        `SELECT * FROM transfers WHERE rowid IN (SELECT rowid FROM transfers ORDER BY rowid DESC LIMIT ?)
          OR state='transferring' OR id IN (${ACTIVE_SENDS})
          OR id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC`
      ).all(limit, now, now - ONLINE_WINDOW, JSON.stringify(include)) as Row[],
      now
    )
  }
  /** Transfers belonging to the given messages, e.g. one page of history. */
  transfersFor(messageIds: string[]): Transfer[] {
    if (!messageIds.length) return []
    return this.withReceipts(
      this.sql(
        'SELECT * FROM transfers WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY rowid'
      ).all(JSON.stringify(messageIds)) as Row[]
    )
  }
  /** Refresh only the requested attachments, scoped to their conversation. */
  transferStates(conversationId: string, ids: string[]): Transfer[] {
    if (!ids.length) return []
    return this.withReceipts(
      this.sql(
        `SELECT t.* FROM transfers t JOIN messages m ON m.id=t.message_id
         WHERE t.id IN (SELECT value FROM json_each(?)) AND m.conversation_id=?`
      ).all(JSON.stringify(ids), conversationId) as Row[]
    )
  }
  transfer(id: string): Transfer | undefined {
    const row = this.sql('SELECT * FROM transfers WHERE id=?').get(id) as Row | undefined
    return row ? this.withReceipts([row])[0] : undefined
  }
  transferStats(): Omit<TransferStats, 'queued'> {
    const now = Date.now()
    const row = this.sql(
      `SELECT
        coalesce(sum(state='transferring' OR (direction='send' AND id IN
          (${ACTIVE_SENDS}))),0) AS active,
        coalesce(sum(direction='receive' AND state IN ('offered','paused','failed')),0) AS pending,
        coalesce(sum(direction='receive' AND state='complete'),0) AS received,
        coalesce(sum(CASE WHEN direction='receive' AND state='complete' THEN json_extract(metadata,'$.size') END),0) AS received_bytes,
        coalesce(sum(direction='send'),0) AS sent
      FROM transfers`
    ).get(now, now - ONLINE_WINDOW) as Row
    return {
      active: Number(row.active),
      pending: Number(row.pending),
      received: Number(row.received),
      receivedBytes: Number(row.received_bytes),
      sent: Number(row.sent)
    }
  }
  // Allocate before starting the asynchronous request. Persist across restarts and
  // retries, without depending on the wall clocks of either device.
  nextReceiptSequence(): number {
    const row = this.sql(
      `INSERT INTO meta(key,value) VALUES ('receipt-sequence',1)
       ON CONFLICT(key) DO UPDATE SET value=value+1 RETURNING value`
    ).get() as Row
    return Number(row.value)
  }
  expireReceipts(): boolean {
    const now = Date.now()
    if (!this.sql('SELECT 1 FROM receipt_activity WHERE expires_at<=? LIMIT 1').get(now)) return false
    this.transaction(() => {
      this.sql(
        `UPDATE receipts SET state='paused' WHERE state='transferring' AND (file_id,peer_id)
        IN (SELECT file_id,peer_id FROM receipt_activity WHERE expires_at<=?)`
      ).run(now)
      this.sql('UPDATE receipt_activity SET expires_at=NULL WHERE expires_at<=?').run(now)
    })
    return true
  }
  receipt(fileId: string, peerId: string, state: string, progress: number, sequence?: number): void {
    this.transaction(() => {
      const previous = this.sql(
        `SELECT state,progress,sequence FROM ${RECEIPTS} WHERE file_id=? AND peer_id=?`
      ).get(fileId, peerId) as Row | undefined
      if (previous?.state === 'complete') return
      if (previous && previous.sequence !== null) {
        if (sequence === undefined || sequence <= Number(previous.sequence)) return
      } else if (previous && sequence === undefined) {
        // Legacy peers have no ordering information. Allow a forward resume after
        // pausing, but a late progress packet cannot undo a failed hash or cancel.
        if (state === 'transferring' || state === 'paused') {
          if (previous.state === 'failed' || previous.state === 'cancelled') return
          const paused = state === 'paused' && previous.state === 'transferring'
          if (paused ? progress < Number(previous.progress) : progress <= Number(previous.progress)) return
        }
      }
      this.sql(
        `INSERT INTO receipts VALUES (?,?,?,?)
         ON CONFLICT(file_id,peer_id) DO UPDATE SET state=excluded.state,progress=excluded.progress`
      ).run(fileId, peerId, state, progress)
      this.sql(
        `INSERT INTO receipt_activity(file_id,peer_id,sequence,expires_at) VALUES (?,?,?,?)
         ON CONFLICT(file_id,peer_id) DO UPDATE SET sequence=excluded.sequence,expires_at=excluded.expires_at`
      ).run(fileId, peerId, sequence ?? null, state === 'transferring' ? Date.now() + RECEIPT_WINDOW : null)
    })
  }
  updateTransfer(
    id: string,
    values: Partial<Pick<Transfer, 'state' | 'progress' | 'error' | 'localPath'>>
  ): void {
    const map = { state: 'state', progress: 'progress', error: 'error', localPath: 'local_path' } as const
    const entries = Object.entries(values).filter(([k]) => k in map)
    if (!entries.length) return
    this.sql(
      `UPDATE transfers SET ${entries.map(([k]) => `${map[k as keyof typeof map]}=?`).join(',')} WHERE id=?`
    ).run(...entries.map(([, v]) => v as string | number), id)
  }
  /**
   * Deletes a message on this device with its transfers, receipts and undelivered copies.
   * Returns the files it referred to that no other message still uses.
   */
  deleteMessage(id: string): string[] {
    const released: string[] = []
    this.transaction(() => {
      const paths = new Set<string>()
      for (const row of this.sql(
        'SELECT direction, source_path, local_path FROM transfers WHERE message_id=?'
      ).all(id) as Row[]) {
        const path = (row.direction === 'receive' ? row.local_path : row.source_path) as string
        if (path) paths.add(path)
      }
      this.sql('DELETE FROM receipts WHERE file_id IN (SELECT id FROM transfers WHERE message_id=?)').run(id)
      this.sql('DELETE FROM transfers WHERE message_id=?').run(id)
      this.sql('DELETE FROM deliveries WHERE message_id=?').run(id)
      this.sql('DELETE FROM messages WHERE id=?').run(id)
      const used = this.sql('SELECT 1 FROM transfers WHERE source_path=? OR local_path=? LIMIT 1')
      for (const path of paths) if (!used.get(path, path)) released.push(path)
    })
    return released
  }
  /** Folders this device shares, oldest first. */
  shares(): Share[] {
    return (this.sql('SELECT data FROM shares ORDER BY rowid').all() as Row[]).map(
      (row) => JSON.parse(row.data as string) as Share
    )
  }
  saveShare(share: Share): void {
    const { activity: _, ...data } = share
    this.sql('INSERT INTO shares VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(
      share.id,
      JSON.stringify(data)
    )
  }
  deleteShare(id: string): void {
    this.sql('DELETE FROM shares WHERE id=?').run(id)
  }

  pairs(): StoredPair[] {
    return (this.sql('SELECT data FROM sync_pairs ORDER BY rowid').all() as Row[]).map(
      (row) => JSON.parse(row.data as string) as StoredPair
    )
  }
  pair(id: string): StoredPair | undefined {
    const row = this.sql('SELECT data FROM sync_pairs WHERE id=?').get(id) as Row | undefined
    return row ? (JSON.parse(row.data as string) as StoredPair) : undefined
  }
  savePair(pair: StoredPair): void {
    this.sql('INSERT INTO sync_pairs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(
      pair.id,
      JSON.stringify(pair)
    )
  }
  deletePair(id: string): void {
    this.transaction(() => {
      this.sql('DELETE FROM sync_baseline WHERE pair_id=?').run(id)
      this.sql('DELETE FROM sync_pairs WHERE id=?').run(id)
    })
  }
  baseline(pairId: string): Map<string, Base> {
    const rows = this.sql('SELECT key,size,local,remote FROM sync_baseline WHERE pair_id=?').all(
      pairId
    ) as Row[]
    return new Map(
      rows.map((r) => [
        r.key as string,
        { size: Number(r.size), local: Number(r.local), remote: Number(r.remote) }
      ])
    )
  }
  saveBaseline(pairId: string, baseline: Map<string, Base>): void {
    this.transaction(() => {
      this.sql('DELETE FROM sync_baseline WHERE pair_id=?').run(pairId)
      const insert = this.sql('INSERT INTO sync_baseline VALUES (?,?,?,?,?)')
      for (const [key, base] of baseline) insert.run(pairId, key, base.size, base.local, base.remote)
    })
  }
  clearBaseline(pairId: string): void {
    this.sql('DELETE FROM sync_baseline WHERE pair_id=?').run(pairId)
  }

  transaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  close(): void {
    this.statements.clear()
    this.db.close()
  }
}
