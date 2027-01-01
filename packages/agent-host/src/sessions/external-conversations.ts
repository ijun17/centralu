import type { SessionStarts } from './port.js'
import type { SessionAccess } from './session-access.js'
import { importedSessionIds, isInputId, oneLineText, recordedRowKind, errorMessage } from '@cc/protocol'
import type { ExternalSession, SessionInfo, StoredMessage, ToolName } from '@cc/protocol'
import type { AgentAdapter, HistoryMessage } from '../adapters/contract.js'
import { isCentraluNote } from '../adapters/input-receipts.js'
import { folderBeforeMove } from '../lifecycle/folder-move.js'
import type { SessionCore } from './session-core.js'
import type { SessionsModules } from './other-modules.js'
import { holdsConversation } from './session-facts.js'
import { inTurn } from '../idle.js'
import { isObj } from '../kernel/json-value.js'
import { payloadText } from './transcript-view.js'

const HISTORY_LIMIT = 200

const SYNC_LIMIT = 600

const externalSyncedKey = (sessionId: string) => `external_synced:${sessionId}`

const ownNote = (h: HistoryMessage): boolean => h.role !== 'system' && (h.standIn === true || (h.role === 'user' && isCentraluNote(h.text)))

function historyRow(sessionId: string, seq: number, h: HistoryMessage, fallbackTs: number): StoredMessage {
  const ts = h.ts ?? fallbackTs
  if (h.role === 'system') {
    const payload = { ...h.event, sessionId }
    return { sessionId, seq, role: 'system', kind: recordedRowKind(payload) ?? 'marker', payload, ts }
  }
  return { sessionId, seq, role: h.role, kind: 'text', payload: { text: h.text, ...(h.role === 'user' ? { transcript: true, inputId: h.id } : { messageId: h.id }) }, ts }
}

function lineId(row: StoredMessage): string | undefined {
  const p = isObj(row.payload) ? row.payload : {}
  const id = row.kind === 'text' ? (p.messageId ?? p.inputId) : row.kind === 'marker' ? (p.messageId ?? p.id) : p.callId
  return typeof id === 'string' && !id.startsWith('acp-') ? `${p.cut ? 'cut:' : ''}${row.kind === 'marker' && p.messageId ? 'text' : row.kind}:${id}` : undefined
}

const isSentHere = (h: HistoryMessage): boolean => h.role === 'user' && (isCentraluNote(h.text) || isInputId(h.id))

type Compared = ReturnType<typeof compared>
function compared(stored: readonly StoredMessage[], history: readonly HistoryMessage[]) {
  const held = new Set(stored.map(lineId))
  const ids = history.map((h) => lineId(historyRow('', 0, h, 0)) ?? '')
  const marksAPlace = (h: HistoryMessage, i: number) => h.role === 'assistant' || (i === 0 && h.role === 'system')
  return { stored, history, held, ids, afterHeld: history.findLastIndex((h, i) => held.has(ids[i]) && marksAPlace(h, i)) + 1 }
}

function beginsAtACompactionAfterOurs({ stored, held, ids }: Compared): boolean {
  const said = stored.filter((r) => r.kind === 'text' && r.role === 'assistant')
  return ids[0]?.startsWith('marker:') === true && said.length > 0 && said.every(lineId) && !ids.some((id) => held.has(id))
}

function textToFindByWords({ stored, ids, afterHeld }: Compared): StoredMessage | undefined {
  const heldAt = stored.findLastIndex((r) => afterHeld > 0 && lineId(r) === ids[afterHeld - 1])
  const neverRecorded = (r: StoredMessage) => afterHeld > 0 && r.role === 'assistant' && lineId(r) !== undefined
  return stored.slice(heldAt + 1).findLast((r) => r.kind === 'text' && !ids.includes(lineId(r) ?? 'none') && !neverRecorded(r))
}

function firstNewById({ history, ids, held, afterHeld }: Compared): number {
  if (afterHeld > 0) return afterHeld
  const firstHeld = ids.findIndex((id) => held.has(id))
  return firstHeld >= 0 ? firstHeld : history.findLastIndex(isSentHere) + 1 || history.length
}

function firstNewByWords({ history, afterHeld }: Compared, row: StoredMessage): number {
  const words = payloadText(row.payload).trim()
  const said = history.map((h, i) => (h.role === 'system' || i < afterHeld ? '' : h.text.trim()))
  const wasJoined = !lineId(row) && !said.includes(words)
  const at = said.findLastIndex((text) => text && (wasJoined ? words.endsWith(text) : text === words))
  return at + 1 || afterHeld || history.length
}

function linesNotHeld(stored: readonly StoredMessage[], history: readonly HistoryMessage[]): HistoryMessage[] {
  if (stored.length === 0) return history.filter((h) => !ownNote(h))
  const c = compared(stored, history)
  const row = textToFindByWords(c)
  const from = beginsAtACompactionAfterOurs(c) ? 0 : row ? firstNewByWords(c, row) : firstNewById(c)
  return history.filter((h, i) => i >= from && !c.held.has(c.ids[i]) && !(h.standIn && c.held.has(`cut:${c.ids[i]}`)) && !ownNote(h) && !isSentHere(h))
}

const READ_OWED = 0

const OWN_TURN_SLACK_MS = 10_000

const TURN_ROWS: ReadonlySet<string> = new Set(['text', 'reasoning', 'tool_call', 'tool_result'])
const TURN_ROWS_LOOKED_AT = 50

const EXTERNAL_LIST_LIMIT = 200

export function truncate(s: string, max = 40): string {
  return oneLineText(s, max)
}

export type ExternalConversationsHost = Pick<SessionCore, 'adapters' | 'emit' | 'meta' | 'store' | 'writeSession'>

export type ExternalConversationsOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor'>
  readonly starts: Pick<SessionStarts, 'untrusted'>
}

export class ExternalConversations {
  constructor(
    private readonly host: ExternalConversationsHost,
    private readonly own: () => ExternalConversationsOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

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
    const refused = this.own().starts.untrusted(projectId)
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

  private readUpTo(sessionId: string): number | null {
    const mark = this.host.store.settings.appSetting(externalSyncedKey(sessionId))
    return mark === null ? null : Number(mark)
  }

  private markRead(sessionId: string, upTo: number): void {
    this.host.store.settings.setAppSetting(externalSyncedKey(sessionId), String(upTo))
  }

  async syncImportedHistory(info: Readonly<SessionInfo>, adapter: AgentAdapter): Promise<number> {
    const { externalId } = info
    if (!adapter.readExternalHistory || !externalId || !this.worthReading(info, adapter)) return 0
    if (this.own().starts.untrusted(info.projectId)) return 0
    const cwd = this.own().access.cwdFor(info)

    const readUpTo = this.readUpTo(info.id) ?? READ_OWED
    this.markRead(info.id, READ_OWED)
    const changedAt = await this.changedAt(info, cwd)
    const mark = () => {
      if (changedAt !== null) this.markRead(info.id, changedAt)
    }
    const own = adapter.readCostsAProcess ? this.ownLastTurn(info.id) + OWN_TURN_SLACK_MS : READ_OWED
    if (changedAt !== null && changedAt <= Math.max(readUpTo, own)) {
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

    const fresh = linesNotHeld(this.host.store.messages.loadMessages(info.id, SYNC_LIMIT), history)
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
    this.markRead(info.id, READ_OWED)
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
    this.host.writeSession(info, { lastSeq: last })
    if (info.autoNamed && info.name === 'New session') {
      const firstUser = history.find((h) => h.role === 'user')
      if (firstUser && firstUser.role === 'user') this.host.writeSession(info, { name: truncate(firstUser.text) })
    }
    this.host.store.sessions.upsertSession(info)
    this.host.emit({ type: 'session_title', sessionId: info.id, title: info.name, auto: true })
  }

  processRested(sessionId: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m?.externalId || !this.host.adapters.get(m.tool)?.capabilities.exclusiveWriter) return
    if (inTurn(m.state) || m.state === 'error' || this.readUpTo(sessionId) === READ_OWED) return
    this.markRead(sessionId, Date.now())
  }

  private async changedAt(m: Readonly<SessionInfo>, cwd: string): Promise<number | null> {
    const adapter = this.host.adapters.get(m.tool)
    const id = m.externalId
    const listed = async (folder: string) => (await adapter?.listExternalSessions?.(folder, EXTERNAL_LIST_LIMIT))?.find((r) => r.externalId === id)?.updatedAt
    try {
      const before = folderBeforeMove(cwd)
      const times = await Promise.all([cwd, ...(before === null ? [] : [before])].map((f) => (id && adapter?.externalChangedAt ? adapter.externalChangedAt(id, f) : listed(f))))
      const known = times.filter((t) => typeof t === 'number')
      return known.length > 0 ? Math.max(...known) : null
    } catch {
      return null
    }
  }
}
