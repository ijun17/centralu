import type { SessionProcesses } from './port.js'
import type { SessionAccess } from './session-access.js'
import type { ToolRegistry } from './tool-registry.js'
import { importedSessionIds, oneLineText, recordedRowKind, errorMessage } from '@cc/protocol'
import { remember } from './folder-cache.js'
import type { ExternalSession, SessionInfo, StoredMessage, ToolName } from '@cc/protocol'
import type { AgentAdapter, HistoryMessage } from '../adapters/contract.js'
import { isCentraluNote } from '../adapters/input-receipts.js'
import { folderBeforeMove } from '../lifecycle/folder-move.js'
import type { SessionCore } from './session-core.js'
import type { SessionsModules } from './other-modules.js'
import { holdsConversation } from './session-facts.js'

const HISTORY_LIMIT = 200

const SYNC_LIMIT = 600

const externalSyncedKey = (sessionId: string) => `external_synced:${sessionId}`

const ownNote = (h: HistoryMessage): boolean => h.role === 'user' && isCentraluNote(h.text)

function historyRow(sessionId: string, seq: number, h: HistoryMessage, fallbackTs: number): StoredMessage {
  const ts = h.ts ?? fallbackTs
  if (h.role === 'system') {
    const payload = { ...h.event, sessionId }
    return { sessionId, seq, role: 'system', kind: recordedRowKind(payload) ?? 'marker', payload, ts }
  }
  return { sessionId, seq, role: h.role, kind: 'text', payload: { text: h.text, ...(h.role === 'user' ? { transcript: true } : {}) }, ts }
}

function eventKey(row: StoredMessage): string | null {
  const p = row.payload as { type?: string; failed?: boolean; callId?: string } | null
  if (row.kind === 'marker') return p?.type === 'compaction' && !p.failed ? 'compaction' : null
  if (row.kind === 'tool_call' || row.kind === 'tool_result') return `${row.kind}:${p?.callId ?? ''}`
  return null
}

const OWN_TURN_SLACK_MS = 10_000

const TURN_ROWS: ReadonlySet<string> = new Set(['text', 'reasoning', 'tool_call', 'tool_result'])
const TURN_ROWS_LOOKED_AT = 50

const EXTERNAL_LIST_LIMIT = 200

export function truncate(s: string, max = 40): string {
  return oneLineText(s, max)
}

export type ExternalConversationsHost = Pick<SessionCore, 'adapters' | 'emit' | 'handles' | 'meta' | 'store' | 'writeSession'>

export type ExternalConversationsOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor'>
  readonly processes: Pick<SessionProcesses, 'startRefusal'>
  readonly toolRegistry: Pick<ToolRegistry, 'refusal'>
}

export class ExternalConversations {
  constructor(
    private readonly host: ExternalConversationsHost,
    private readonly own: () => ExternalConversationsOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  private readonly externalIndex = new Map<string, { ids: Map<string, number>; complete: boolean; at: number }>()

  async listExternalSessions(
    projectId: string,
    tool: ToolName,
    limit: number,
  ): Promise<{ supported: boolean; reason?: string; sessions: ExternalSession[] }> {
    const project = this.host.store.projects.listProjects().find((p) => p.id === projectId)
    if (!project) return { supported: false, reason: 'Project not found', sessions: [] }

    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listExternalSessions) {
      return { supported: false, reason: `${tool} does not support listing past sessions`, sessions: [] }
    }
    const refused = this.listRefusal(tool, adapter, projectId)
    if (refused) return { supported: false, reason: refused, sessions: [] }

    try {
      const rows = await adapter.listExternalSessions(project.path, limit)
      const known = importedSessionIds(this.host.meta.values(), tool)
      return {
        supported: true,
        sessions: rows.map((r) => ({
          externalId: r.externalId,
          tool,
          title: r.title,
          updatedAt: r.updatedAt,
          createdAt: r.createdAt ?? null,
          branch: r.branch ?? null,
          imported: known.has(r.externalId),
          importedAs: known.get(r.externalId) ?? null,
        })),
      }
    } catch (err) {
      return { supported: false, reason: errorMessage(err), sessions: [] }
    }
  }

  private worthReading(m: SessionInfo, adapter: AgentAdapter): boolean {
    return !adapter.readCostsAProcess || m.importedFrom !== null
  }

  private ownLastTurn(sessionId: string): number {
    const turn = this.host.store.messages.loadMessages(sessionId, TURN_ROWS_LOOKED_AT).findLast((r) => TURN_ROWS.has(r.kind))
    return turn?.ts ?? Number.NEGATIVE_INFINITY
  }

  private listRefusal(tool: ToolName, adapter: AgentAdapter, projectId: string): string | null {
    return this.modules().projects.registry.trustGate(null, projectId, 'starting sessions') ?? this.own().toolRegistry.refusal(tool, { projectTrusted: true })
  }

  holderOf(externalId: string, exceptSessionId?: string): SessionInfo | null {
    for (const s of this.host.meta.values()) {
      if (s.id === exceptSessionId || !this.host.handles.has(s.id)) continue
      if (holdsConversation(s, externalId)) return s
    }
    return null
  }

  async syncImportedHistory(info: Readonly<SessionInfo>, adapter: AgentAdapter): Promise<number> {
    const externalId = info.externalId ?? info.importedFrom
    if (!adapter.readExternalHistory || !externalId || !this.worthReading(info, adapter)) return 0
    if (this.own().processes.startRefusal(info)) return 0
    const cwd = this.own().access.cwdFor(info)

    const changedAt = (await this.externalIndexOf(info, cwd))?.ids.get(externalId) ?? null
    const key = externalSyncedKey(info.id)
    if (changedAt !== null && changedAt <= Number(this.host.store.settings.appSetting(key) ?? '-1')) return 0
    const mark = () => {
      if (changedAt !== null) this.host.store.settings.setAppSetting(key, String(changedAt))
    }
    if (adapter.readCostsAProcess && changedAt !== null && changedAt <= this.ownLastTurn(info.id) + OWN_TURN_SLACK_MS) {
      mark()
      return 0
    }

    let history: HistoryMessage[]
    try {
      history = await adapter.readExternalHistory(externalId, cwd, SYNC_LIMIT)
    } catch {
      return 0
    }
    if (!holdsConversation(info, externalId)) return 0
    if (history.length === 0) {
      mark()
      return 0
    }

    const ours = this.host.store.messages.loadMessages(info.id, SYNC_LIMIT)
    const lastMessageText = (): string | undefined => {
      const parts: string[] = []
      for (let i = ours.length - 1; i >= 0; i--) {
        const r = ours[i]!
        if (r.kind !== 'text') {
          if (parts.length > 0) break
          continue
        }
        const t = (r.payload as { text?: string }).text ?? ''
        if (r.role !== 'assistant') return parts.length > 0 ? parts.join('') : t
        parts.unshift(t)
      }
      return parts.length > 0 ? parts.join('') : undefined
    }
    const lastText = lastMessageText()?.trim()

    const said = lastText ? history.findLastIndex((h) => h.role !== 'system' && h.text.trim() === lastText) : -1
    const wrote = history.findLastIndex((h) => h.role === 'user' && h.sent === true)
    let start = -1
    if (ours.length === 0) start = 0
    else if (said >= 0 || (!lastText && wrote >= 0)) start = Math.max(said, wrote) + 1
    if (start < 0 || start >= history.length) {
      mark()
      return 0
    }

    const known = new Map<string, number>()
    let trailing = true
    for (let i = ours.length - 1; i >= 0; i--) {
      if (ours[i]!.kind === 'text') trailing = false
      const key = eventKey(ours[i]!)
      if (key && (key !== 'compaction' || trailing)) known.set(key, (known.get(key) ?? 0) + 1)
    }
    let end = start
    while (history[end]?.role === 'system') end++
    const introducesHeldCall = (at: number): boolean => {
      const next = history[at + 1]
      return history[at]?.role === 'assistant' && next?.role === 'system' && next.event.type === 'tool_call' && known.has(`tool_call:${next.event.callId}`)
    }
    const fresh = history.slice(start).filter((h, i) => {
      if (ownNote(h) || introducesHeldCall(start + i)) return false
      const key = eventKey(historyRow(info.id, 0, h, 0))
      const left = key && (key !== 'compaction' || start + i < end) ? (known.get(key) ?? 0) : 0
      if (!key || left === 0) return true
      known.set(key, left - 1)
      return false
    })
    if (fresh.length === 0) {
      mark()
      return 0
    }
    const base = this.host.store.messages.nextSeq(info.id)
    this.host.store.messages.appendMessages(fresh.map((h, i) => historyRow(info.id, base + i, h, Date.now())))
    this.host.writeSession(info, { lastSeq: base + fresh.length - 1 })
    this.host.store.sessions.upsertSession(info)
    mark()
    return fresh.length
  }

  async importHistory(
    info: SessionInfo,
    adapter: AgentAdapter,
    externalId: string,
    cwd: string,
  ): Promise<void> {
    if (!adapter.readExternalHistory) return
    let history: HistoryMessage[]
    try {
      history = await adapter.readExternalHistory(externalId, cwd, HISTORY_LIMIT)
    } catch (err) {
      this.host.emit({
        type: 'error',
        sessionId: info.id,
        error: {
          code: 'internal',
          message: `Could not load past conversation: ${errorMessage(err)}`,
          retryable: false,
        },
      })
      return
    }
    history = history.filter((h) => !ownNote(h))
    if (history.length === 0) return

    const base = this.host.store.messages.nextSeq(info.id)
    const rows: StoredMessage[] = history.map((h, i) => historyRow(info.id, base + i, h, info.createdAt))
    this.host.store.messages.appendMessages(rows)

    const last = rows[rows.length - 1]!.seq
    this.host.writeSession(info, { lastSeq: last, lastReadSeq: last })
    if (info.autoNamed && info.name === 'New session') {
      const firstUser = history.find((h) => h.role === 'user')
      if (firstUser && firstUser.role === 'user') this.host.writeSession(info, { name: truncate(firstUser.text) })
    }
    this.host.store.sessions.upsertSession(info)
    this.host.emit({ type: 'session_title', sessionId: info.id, title: info.name, auto: true })
  }

  stampExternalSynced(sessionId: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m || !(m.externalId ?? m.importedFrom)) return
    if (!this.host.adapters.get(m.tool)?.capabilities.exclusiveWriter) return
    this.host.store.settings.setAppSetting(externalSyncedKey(sessionId), String(Date.now()))
  }

  async externalGone(m: SessionInfo, cwd: string): Promise<boolean> {
    const id = m.externalId ?? m.importedFrom
    const adapter = this.host.adapters.get(m.tool)
    if (!id || !adapter || !this.worthReading(m, adapter)) return false
    const index = await this.externalIndexOf(m, cwd)
    if (!index) return false
    const { ids, complete } = index
    if (ids.has(id) || (m.importedFrom && ids.has(m.importedFrom))) return false
    return complete
  }

  private async externalIndexOf(
    m: SessionInfo,
    cwd: string,
  ): Promise<{
    ids: Map<string, number>
    complete: boolean
  } | null> {
    const tool = m.tool
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listExternalSessions || this.own().processes.startRefusal(m)) return null

    const key = `${tool}:${cwd}`
    const cached = this.externalIndex.get(key)
    if (cached && Date.now() - cached.at < 30_000) return cached
    try {
      const before = folderBeforeMove(cwd)
      const list = adapter.listExternalSessions.bind(adapter)
      const lists = await Promise.all([cwd, ...(before === null ? [] : [before])].map((f) => list(f, EXTERNAL_LIST_LIMIT)))
      const rows = lists.flat()
      const index = { ids: new Map(rows.map((r) => [r.externalId, r.updatedAt])), complete: lists.every((l) => l.complete ?? l.length < EXTERNAL_LIST_LIMIT) }
      remember(this.externalIndex, key, { ...index, at: Date.now() })
      return index
    } catch {
      return null
    }
  }
}
