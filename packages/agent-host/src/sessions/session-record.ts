import { sep } from 'node:path'
import type { SessionContext } from './context/port.js'
import {
  appViewRecord,
  continuesStreamRow,
  endsStreamRow,
  keepsSubagentStep,
  recordedRowKind,
  setsAsideStreamRow,
  streamRowKind,
  subagentStepRow,
  type Attachment,
  type MessageFile,
  type MessageImage,
  type NormalizedEvent,
  type OpenStreamRow,
  type SessionInfo,
  type StoredMessage,
} from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import {
  mentions,
  readMessageImage,
  resolveMessageFile,
  resolveWrittenPath,
  stripFileLocation,
  writtenForms,
} from './message-image.js'
import { saveAttachment, sweepAttachments } from '../dev-services/attachments.js'
import type { RunningConfig, SessionCore } from './session-core.js'
import { windowAround } from './snippet.js'
import { labelOf } from './transcript-view.js'
import type { SessionsModules } from './other-modules.js'
import { later } from '../kernel/later.js'

export const STREAM_FLUSH_CHARS = 2000

export const STREAM_FLUSH_MS = 2000

type StreamRun = OpenStreamRow & {
  seq: number
  kind: 'text' | 'reasoning'
  payload: Record<string, unknown>
  text: string
  written: number
  lastWrite: number
  indexed: number
}

export type SessionRecordHost = {
  readonly modelWindows: SessionContext['modelWindows']
  readonly emit: (e: NormalizedEvent) => void
  readonly meta: SessionCore['meta']
  writeSession: SessionCore['writeSession']
  observeCommit: (e: Extract<NormalizedEvent, { type: "tool_call" | "tool_result"; }>, m: Readonly<SessionInfo>) => void
  readonly running: Map<string, RunningConfig>
  readonly store: Store
  cwdFor: (m: SessionInfo) => string
  sessionOf: (sessionId: string) => Readonly<SessionInfo>
}

export class SessionRecord {
  constructor(
    private readonly host: SessionRecordHost,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
  ) {}

  labelOf(s: SessionInfo): string {
    return labelOf(this.host.store.messages, s)
  }

  readonly streams = new Map<string, StreamRun>()

  readonly replies = later<(sessionId: string, text: string) => void>('the reports a reply links')

  projectOf(sessionId: string): { projectId: string | null } | null {
    const m = this.host.meta.get(sessionId)
    return m ? { projectId: m.projectId ?? null } : null
  }

  writtenPath(sessionId: string, written: string): string | null {
    const m = this.host.meta.get(sessionId)
    return m ? resolveWrittenPath(written, this.host.cwdFor(m)) : null
  }

  readonly unborn = new Map<string, NormalizedEvent[]>()

  readonly startingIn = new Map<string, { projectId: string | null; cwd: string }>()

  persistMessage(e: NormalizedEvent, m: Readonly<SessionInfo>): number | null {
    const streamKind = streamRowKind(e)
    if (streamKind) {
      const text = (e as { text?: string }).text ?? ''
      const run = this.streams.get(m.id)
      if (run && continuesStreamRow(run, e)) {
        if (run.aside) run.payload.grewAfter = m.lastSeq
        run.text += text
        if (run.text.length - run.written >= STREAM_FLUSH_CHARS || Date.now() - run.lastWrite >= STREAM_FLUSH_MS) {
          this.flushStream(m.id, run)
        }
        this.host.writeSession(m, { lastSeq: Math.max(m.lastSeq, run.seq) })
        return run.seq
      }
      if (run) this.closeStream(m.id)
      const first = streamKind === 'reasoning' ? text.replace(/^\s+/, '') : text
      if (!first) return null
      const seq = this.host.store.messages.nextSeq(m.id)
      const fresh = { seq, kind: streamKind, payload: { ...e } as Record<string, unknown>, text: first, written: 0, lastWrite: 0, indexed: -1 }
      this.streams.set(m.id, fresh)
      this.flushStream(m.id, fresh)
      this.host.writeSession(m, { lastSeq: seq })
      return seq
    }

    const kind = recordedRowKind(e)
    if (endsStreamRow(e)) {
      const run = this.streams.get(m.id)
      if (run && setsAsideStreamRow(run, e)) {
        run.aside = true
        if (run.indexed !== run.text.length) this.writeIndexed(m.id, run)
      } else this.closeStream(m.id)
    }
    if (e.type === 'message_image') return this.persistImage(e, m)
    if (!kind) return null
    const seq = this.host.store.messages.nextSeq(m.id)
    const payload = e.type === 'app_view' ? appViewRecord(e) : e
    const msg: StoredMessage = { sessionId: m.id, seq, role: 'system', kind, payload, ts: Date.now() }
    this.host.store.messages.appendMessages([msg])
    this.host.writeSession(m, { lastSeq: seq })
    return seq
  }

  recordToolSettings(e: Extract<NormalizedEvent, { type: 'settings_changed' }>): void {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return
    const live = this.host.running.get(e.sessionId)
    if (e.model !== undefined && e.model !== (live ?? m).model) this.modules().usage.ledger.note(e.sessionId, 'model_change')
    let changed = false
    for (const k of ['model', 'effort', 'verbosity', 'serviceTier'] as const) {
      const v = e[k]
      if (v === undefined || v === (live ?? m)[k]) continue
      const pending = !!live && m[k] !== live[k]
      if (live) live[k] = v
      if (pending) continue
      this.host.writeSession(m, { [k]: v })
      changed = true
    }
    if (!changed) return
    this.host.store.sessions.upsertSession(m)
    this.host.emit({
      type: 'settings_changed',
      sessionId: m.id,
      model: m.model,
      effort: m.effort,
      verbosity: m.verbosity,
      serviceTier: m.serviceTier,
      by: 'tool',
    })
  }

  recordSubagentStep(e: Extract<NormalizedEvent, { type: 'subagent_event' }>): void {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return
    const step = e.step
    if (!keepsSubagentStep(step)) return
    const stepSeq = this.host.store.messages.appendSubagentMessage(m.id, e.parentCallId, { ...subagentStepRow(step), payload: step, ts: Date.now() })
    if (step.type === 'tool_call' || step.type === 'tool_result') this.host.observeCommit(step, m)
    this.host.emit({ ...e, stepSeq })
  }

  flushStream(sessionId: string, run: StreamRun): void {
    this.host.store.messages.upsertMessageNoIndex({
      sessionId, seq: run.seq, role: 'assistant', kind: run.kind,
      payload: { ...run.payload, text: run.text }, ts: Date.now(),
    })
    run.written = run.text.length
    run.lastWrite = Date.now()
  }

  closeStream(sessionId: string): void {
    const run = this.streams.get(sessionId)
    if (!run) return
    this.streams.delete(sessionId)
    this.writeIndexed(sessionId, run)
    if (run.kind === 'text') this.replies.peek()?.(sessionId, run.text)
  }

  private writeIndexed(sessionId: string, run: StreamRun): void {
    this.host.store.messages.appendMessages([
      {
        sessionId, seq: run.seq, role: 'assistant', kind: run.kind,
        payload: { ...run.payload, text: run.text }, ts: Date.now(),
      },
    ])
    run.written = run.indexed = run.text.length
    run.lastWrite = Date.now()
  }

  saveAttachment(sessionId: string, name: string, mime: string, dataBase64: string) {
    return saveAttachment(sessionId, name, mime, dataBase64)
  }

  persistImage(e: Extract<NormalizedEvent, { type: 'message_image' }>, m: Readonly<SessionInfo>): number {
    const ts = Date.now()
    const seq = this.host.store.messages.nextSeq(m.id)
    const name = e.path
    const row = (path: string | undefined, note: string | undefined): StoredMessage => ({
      sessionId: m.id, seq, role: 'system', kind: 'image', ts,
      payload: { type: 'message_image', sessionId: m.id, mime: e.mime, data: '', path, note, ...(name ? { name } : {}) } satisfies NormalizedEvent,
    })
    this.host.store.messages.appendMessages([row(e.path, e.note)])
    this.host.writeSession(m, { lastSeq: seq })
    if (e.data) void this.saveImage(e, m, row)
    return seq
  }

  private async saveImage(
    e: Extract<NormalizedEvent, { type: 'message_image' }>,
    m: SessionInfo,
    row: (path: string | undefined, note: string | undefined) => StoredMessage,
  ): Promise<void> {
    let stored: string | undefined
    let note = e.note
    try {
      stored = (await saveAttachment(m.id, 'agent-image', e.mime, e.data)).path
      void sweepAttachments().catch(() => {})
    } catch {
      note = 'a copy could not be kept'
    }
    try {
      this.host.store.messages.upsertMessageNoIndex(row(stored ?? e.path, note))
    } catch {}
  }

  async messageImage(sessionId: string, written: string): Promise<MessageImage> {
    const m = this.host.sessionOf(sessionId)
    if (!this.repliesName(sessionId, written)) {
      return { ok: false, reason: 'not_mentioned', message: 'No reply in this session names this path, so it is not read' }
    }
    const cwd = this.host.cwdFor(m)
    const abs = resolveWrittenPath(written, cwd)
    if (abs === null) return { ok: false, reason: 'not_found', message: `${written} is not a path on this machine` }
    const first = await readMessageImage(abs)
    if (first.ok || !shouldRetryWithoutLocation(written, first.reason)) return first
    const stripped = stripFileLocation(written)
    if (!stripped) return first
    const fallbackAbs = resolveWrittenPath(stripped, cwd)
    return fallbackAbs === null ? first : readMessageImage(fallbackAbs)
  }

  searchMessages(query: string, limit?: number) {
    return this.host.store
      .messages.searchMessages(query, limit)
      .map((h) => ({ sessionId: h.sessionId, seq: h.seq, snippet: windowAround(h.body, query, 60) }))
  }

  async messageFile(sessionId: string, written: string): Promise<MessageFile> {
    const m = this.host.sessionOf(sessionId)
    if (!this.repliesName(sessionId, written)) {
      return { ok: false, reason: 'not_mentioned', message: 'No reply in this session names this path, so it is not opened' }
    }
    const cwd = this.host.cwdFor(m)
    const abs = resolveWrittenPath(written, cwd)
    if (abs === null) return { ok: false, reason: 'not_found', message: `${written} is not a path on this machine` }
    const first = await resolveMessageFile(abs)
    if (first.ok || !shouldRetryWithoutLocation(written, first.reason)) return first
    const stripped = stripFileLocation(written)
    if (!stripped) return first
    const fallbackAbs = resolveWrittenPath(stripped, cwd)
    return fallbackAbs === null ? first : resolveMessageFile(fallbackAbs)
  }

  repliesName(sessionId: string, written: string): boolean {
    const open = this.streams.get(sessionId)
    if (open?.kind === 'text' && mentions(open.text, written)) return true
    return writtenForms(written).some((form) => this.host.store.messages.replyTextsContaining(sessionId, form).some((text) => mentions(text, written)))
  }

  loadSubagentMessages(sessionId: string, parentCallId: string, afterSeq: number | undefined, limit: number): StoredMessage[] {
    return this.host.store.messages.loadSubagentMessages(sessionId, parentCallId, { afterSeq, limit })
  }

  async loadMessages(sessionId: string, limit: number, beforeSeq?: number, role?: StoredMessage['role']): Promise<StoredMessage[]> {
    const rows = this.host.store.messages.loadMessages(sessionId, limit, beforeSeq, role)
    const { readFile } = await import('node:fs/promises')
    return Promise.all(
      rows.map(async (r) => {
        if (r.kind === 'image') {
          const p = r.payload as Extract<NormalizedEvent, { type: 'message_image' }>
          if (!p.path || p.note) return r
          try {
            const data = (await readFile(p.path)).toString('base64')
            return { ...r, payload: { ...p, data } }
          } catch {
            return { ...r, payload: { ...p, note: 'the saved copy was cleared (total-size cap)' } }
          }
        }
        if (r.kind === 'text' && r.role === 'user') {
          const p = r.payload as { attachments?: Attachment[] }
          if (!p?.attachments?.some((a) => a.kind === 'image')) return r
          const attachments = await Promise.all(
            p.attachments.map(async (a) => {
              if (a.kind !== 'image') return a
              try {
                return { ...a, data: (await readFile(a.path)).toString('base64') }
              } catch {
                return a
              }
            }),
          )
          return { ...r, payload: { ...p, attachments } }
        }
        return r
      }),
    )
  }
}

function shouldRetryWithoutLocation(written: string, reason: string): boolean {
  if (reason === 'not_found') return true
  return sep === '\\' && reason === 'unreadable' && /:\d+(?::\d+)?(?:#.*)?$/.test(written)
}
