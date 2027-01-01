import type { SessionEvents, SessionProcesses } from './port.js'
import type { SessionAccess } from './session-access.js'
import { sep } from 'node:path'
import {
  Attachment,
  ATTACHMENT_MAX_BYTES,
  appViewRecord,
  continuesStreamRow,
  endsStreamRow,
  errorMessage,
  keepsSubagentStep,
  recordedRowKind,
  setsAsideStreamRow,
  streamRowKind,
  subagentStepRow,
  type MessageFile,
  type MessageImage,
  type NormalizedEvent,
  type OpenStreamRow,
  type SessionInfo,
  type StoredMessage,
} from '@cc/protocol'
import {
  mentions,
  readMessageImage,
  resolveMessageFile,
  resolveWrittenPath,
  stripFileLocation,
  writtenForms,
} from './message-image.js'
import { asObj } from '../kernel/json-value.js'
import { ownAttachmentPath, readAttachment, saveAttachment } from '../dev-services/attachments.js'
import { saveSecret } from '../dev-services/secret-files.js'
import type { SessionCore, SessionTable } from './session-core.js'
import { windowAround } from './snippet.js'
import { labelOf } from './transcript-view.js'
import type { SessionsModules } from './other-modules.js'
import { textHead } from '../kernel/quoting.js'
import { later } from '../kernel/later.js'

const TOOL_INPUT_CHARS = 8192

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

export type SessionRecordHost = Pick<SessionCore, 'emit' | 'meta' | 'store' | 'writeSession'> & Pick<SessionTable, 'sessionOf'>

export type SessionRecordOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor'>
  readonly events: Pick<SessionEvents, 'nameCommits'>
  readonly processes: Pick<SessionProcesses, 'running'>
}

export class SessionRecord {
  constructor(
    private readonly host: SessionRecordHost,
    private readonly own: () => SessionRecordOwn,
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
    return m ? resolveWrittenPath(written, this.own().access.cwdFor(m)) : null
  }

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
    const payload = e.type === 'miniapp_view' ? appViewRecord(e) : e
    const msg: StoredMessage = { sessionId: m.id, seq, role: 'system', kind, payload, ts: Date.now() }
    this.host.store.messages.appendMessages([msg])
    this.host.writeSession(m, { lastSeq: seq })
    return seq
  }

  recordToolSettings(e: Extract<NormalizedEvent, { type: 'settings_changed' }>): void {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return
    const live = this.own().processes.running.get(e.sessionId)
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
    if (step.type === 'tool_result') this.own().events.nameCommits(step, m, e.parentCallId)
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

  async saveSecret(sessionId: string, file: string, value: string) {
    this.host.sessionOf(sessionId)
    return saveSecret(file, value)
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
    } catch {
      note = 'a copy could not be kept'
    }
    try {
      this.host.store.messages.upsertMessageNoIndex(row(stored ?? e.path, note))
    } catch {}
  }

  async messageImage(sessionId: string, written: string): Promise<MessageImage> {
    const attached = await ownAttachmentPath(sessionId, written)
    if (attached !== null) return readMessageImage(attached, ATTACHMENT_MAX_BYTES)
    return this.atWritten(sessionId, written, 'read', (abs) => readMessageImage(abs))
  }

  messageFile(sessionId: string, written: string): Promise<MessageFile> {
    return this.atWritten(sessionId, written, 'opened', resolveMessageFile)
  }

  private async atWritten<R extends MessageImage | MessageFile>(sessionId: string, written: string, done: 'read' | 'opened', at: (abs: string) => Promise<R>): Promise<R | Extract<MessageFile, { ok: false }>> {
    const m = this.host.sessionOf(sessionId)
    if (!this.repliesName(sessionId, written)) {
      return { ok: false, reason: 'not_mentioned', message: `No reply in this session names this path, so it is not ${done}` }
    }
    const cwd = this.own().access.cwdFor(m)
    const abs = resolveWrittenPath(written, cwd)
    if (abs === null) return { ok: false, reason: 'not_found', message: `${written} is not a path on this machine` }
    const first = await at(abs)
    if (first.ok || !shouldRetryWithoutLocation(written, first.reason)) return first
    const stripped = stripFileLocation(written)
    if (!stripped) return first
    const fallbackAbs = resolveWrittenPath(stripped, cwd)
    return fallbackAbs === null ? first : at(fallbackAbs)
  }

  async searchMessages(query: string, limit?: number) {
    const hits = await this.host.store.messages.searchMessages(query, limit)
    return hits.map((h) => ({ sessionId: h.sessionId, seq: h.seq, snippet: windowAround(h.body, query, 60) }))
  }

  repliesName(sessionId: string, written: string, names = mentions): boolean {
    const open = this.streams.get(sessionId)
    if (open?.kind === 'text' && names(open.text, written)) return true
    const { messages } = this.host.store
    const reads = [messages.indexedReplyTexts.bind(messages), messages.replyTextsContaining.bind(messages)]
    return reads.some((read) => writtenForms(written).some((form) => read(sessionId, form).some((text) => names(text, written))))
  }

  toolInput(call: { sessionId: string; callId: string; parentCallId?: string | undefined }, secrets: { maskedInput(input: unknown): string }): string | null {
    const input = secrets.maskedInput(this.host.store.messages.toolCall(call.sessionId, call.callId, call.parentCallId)?.payload.input ?? {})
    return input === '{}' ? null : textHead(input, TOOL_INPUT_CHARS)
  }

  mailRow(sessionId: string, mailId: string): { seq: number | null } {
    return { seq: this.host.store.messages.mailRow(sessionId, mailId) }
  }

  loadSubagentMessages(sessionId: string, parentCallId: string, afterSeq: number | undefined, limit: number): StoredMessage[] {
    return this.host.store.messages.loadSubagentMessages(sessionId, parentCallId, { afterSeq, limit })
  }

  private writeOpenReply(sessionId: string): void {
    const run = this.streams.get(sessionId)
    if (!run || run.written === run.text.length) return
    try {
      this.flushStream(sessionId, run)
    } catch (e) {
      console.error(`[agent-host] ${sessionId.slice(0, 8)}: the open reply could not be stored before a read: ${errorMessage(e)}`)
    }
  }

  async loadMessages(sessionId: string, limit: number, beforeSeq?: number, role?: StoredMessage['role']): Promise<StoredMessage[]> {
    this.writeOpenReply(sessionId)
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
          const stored = asObj(r.payload).attachments
          if (!Array.isArray(stored)) return r
          const attachments = await Promise.all(
            stored.map(async (a: unknown) => {
              const { data: image } = Attachment.safeParse(a)
              if (image?.kind !== 'image') return a
              try {
                return { ...image, data: await readAttachment(sessionId, image.path) }
              } catch {
                return image
              }
            }),
          )
          return { ...r, payload: { ...asObj(r.payload), attachments } }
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
