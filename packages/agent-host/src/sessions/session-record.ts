import { sep } from 'node:path'
import type { SessionContext } from './context/port.js'
import type { CacheLedger } from '../usage/cache-ledger.js'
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

/**
 * Interval for flushing to disk during streaming (#66).
 *
 * Now that one message is one row, the per-delta safety net is replaced by a periodic flush —
 * the most that can be lost on a crash is the last 2 seconds (or 2,000 characters). Why not
 * flush on every delta: it would rewrite the whole growing body every time, so the amount
 * written grows quadratically for a long answer.
 */
export const STREAM_FLUSH_CHARS = 2000

export const STREAM_FLUSH_MS = 2000

type StreamRun = OpenStreamRow & {
  seq: number
  kind: 'text' | 'reasoning'
  payload: Record<string, unknown>
  text: string
  written: number
  lastWrite: number
  /** The length of the text the search index holds; -1 none */
  indexed: number
}

/**
 * What the session record reaches of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields, so each is read when used, never kept.
 */
export type SessionRecordHost = {
  readonly cacheLedger: CacheLedger
  /** Each model's context window as the tools reported it (sessions/context) */
  readonly modelWindows: SessionContext['modelWindows']
  readonly emit: (e: NormalizedEvent) => void
  readonly meta: SessionCore['meta']
  writeSession: SessionCore['writeSession']
  observeCommit: (e: Extract<NormalizedEvent, { type: "tool_call" | "tool_result"; }>, m: Readonly<SessionInfo>) => void
  readonly running: Map<string, RunningConfig>
  readonly store: Store
  /** Where the session actually runs: the stored path, derived once for an old row (#28) */
  cwdFor: (m: SessionInfo) => string
  /** A session's row, or `session_not_found` */
  sessionOf: (sessionId: string) => Readonly<SessionInfo>
}

/**
 * What a session's events leave in the store (#66, #304): the message being streamed and its flushes, the rows each
 * event writes, the images and attachments it names, the settings a tool reported, a subagent's steps, and the events
 * a session sent before it existed. Moved out of the session manager as it was (#428); what it reaches of the manager
 * is `SessionRecordHost`.
 */
export class SessionRecord {
  constructor(private readonly host: SessionRecordHost) {}

  /** A session's name as the sessions tool lists it: a compacted conversation goes by its first instruction */
  labelOf(s: SessionInfo): string {
    return labelOf(this.host.store.messages, s)
  }

  /**
   * The message currently streaming — one per session (#66).
   *
   * Now that the unit of storage changed from delta to message, this is where we hold "which row
   * is this session's open message". As deltas arrive the body grows (periodic flush), and when a
   * boundary is hit (tool call, turn end, the person's message, process exit) it closes and gets
   * indexed at that point. A tool's row only sets aside a message that names itself (`setsAsideStreamRow`), which
   * indexes it as it stands then.
   */
  readonly streams = new Map<string, StreamRun>()

  /**
   * Events a session's tool sent while `createSession` was still waiting for it to come up (#304). The session is
   * registered only once the adapter answers (a failed start must leave no ghost), so anything emitted before then
   * had no session to be recorded under: it went out unnumbered and was never stored. Measured with codex-cli 0.160.0:
   * `configWarning` arrives while `thread/start` is being answered, and its notice was lost from the record while the
   * thread's own `warning` with the same text was stored. Held here and replayed once the session exists; dropped
   * with it if the start fails.
   */
  readonly unborn = new Map<string, NormalizedEvent[]>()

  /**
   * Only saves events meant to become part of the conversation record. If it was saved, returns the in-session seq assigned to
   * it — carried in the broadcast, it is the basis for the UI's unread tracking. **A streaming delta never creates a row — it
   * grows the row already open** (#66). A row per delta would make one sentence nine rows, 84% of the DB fragments, pagination
   * meaningless while it counts rows, and the trigram index could not index a 1-2 character body, which kills search. So a
   * single row is created when a message starts (the first chunk is written there and then, so at least the start survives a
   * crash), and every chunk after that is appended to the body and flushed only periodically. It is indexed when the stream
   * closes, and when a tool's row sets it aside.
   */
  persistMessage(e: NormalizedEvent, m: Readonly<SessionInfo>): number | null {
    // Which chunks grow a row and where a message ends are shared with the mock (protocol transcript-rows.ts)
    const streamKind = streamRowKind(e)
    if (streamKind) {
      const text = (e as { text?: string }).text ?? ''
      const run = this.streams.get(m.id)
      if (run && continuesStreamRow(run, e)) {
        // The rows up to here came while it was written: a turn's answer reads past them (`turnAnswer`)
        if (run.aside) run.payload.grewAfter = m.lastSeq
        run.text += text
        if (run.text.length - run.written >= STREAM_FLUSH_CHARS || Date.now() - run.lastWrite >= STREAM_FLUSH_MS) {
          this.flushStream(m.id, run)
        }
        // A row set aside is below the tool rows after it
        this.host.writeSession(m, { lastSeq: Math.max(m.lastSeq, run.seq) })
        return run.seq
      }
      // If the kind changes (answer <-> reasoning) or the message does, that point is a boundary
      if (run) this.closeStream(m.id)
      /*
       * A reasoning row never starts with a blank line (#1464): the adapter puts one before the first chunk of a second
       * reasoning item to keep its heading off the one before, and it cannot tell when the row it meant to continue was
       * closed here (an answer chunk, the person's message), so the first chunk of a row has them taken off
       */
      const first = streamKind === 'reasoning' ? text.replace(/^\s+/, '') : text
      // A row is never started with an empty chunk — the "" delta codex sends at the end once created 1,853
      // empty rows
      if (!first) return null
      const seq = this.host.store.messages.nextSeq(m.id)
      const fresh = { seq, kind: streamKind, payload: { ...e } as Record<string, unknown>, text: first, written: 0, lastWrite: 0, indexed: -1 }
      this.streams.set(m.id, fresh)
      this.flushStream(m.id, fresh)
      this.host.writeSession(m, { lastSeq: seq })
      return seq
    }

    // Any recorded event that is not a stream, and the end of a turn, is a message boundary (`endsStreamRow`)
    const kind = recordedRowKind(e)
    if (endsStreamRow(e)) {
      const run = this.streams.get(m.id)
      if (run && setsAsideStreamRow(run, e)) {
        run.aside = true
        /*
         * Written and searchable as it stands (#2666): the row may stay open while tools run for minutes, and a crash
         * then would leave it out of search. Once per new text: tool rows in a row with no chunk between are not re-indexed
         */
        if (run.indexed !== run.text.length) this.writeIndexed(m.id, run)
      } else this.closeStream(m.id)
    }
    if (e.type === 'message_image') return this.persistImage(e, m)
    if (!kind) return null
    const seq = this.host.store.messages.nextSeq(m.id)
    // The record of an app view never carries the body (`appViewRecord`)
    const payload = e.type === 'app_view' ? appViewRecord(e) : e
    const msg: StoredMessage = { sessionId: m.id, seq, role: 'system', kind, payload, ts: Date.now() }
    this.host.store.messages.appendMessages([msg])
    this.host.writeSession(m, { lastSeq: seq })
    return seq
  }

  /**
   * The agent tool switched a setting by itself (#304): Claude Code's refusal fallback, another Codex client changing
   * the thread. The process already runs with the new value, so this is recorded, not applied: no restart, and the
   * process's launch record (`running`) moves along with it so `settingsDrifted` does not read it as a change the person
   * still wants made. Only the fields that differ from that launch record are taken — the adapter's snapshot is its own
   * view. A field the person changed mid-turn (saved, waiting for the turn to end) keeps the person's value: the launch
   * record still moves, so the restart at the turn's end applies their choice over the tool's. The project's remembered
   * default is left alone: the person did not choose this. The broadcast is the host's full snapshot.
   */
  recordToolSettings(e: Extract<NormalizedEvent, { type: 'settings_changed' }>): void {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return
    const live = this.host.running.get(e.sessionId)
    // The tool switched models by itself (a refusal's fallback, #304): the next request reads none of the cache
    if (e.model !== undefined && e.model !== (live ?? m).model) this.host.cacheLedger.note(e.sessionId, 'model_change')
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

  /**
   * A native subagent's step (#222): kept under the card that launched it, then sent on as its card.
   *
   * It is **not the conversation**, so it skips everything `onEvent` does with the parent's events: it moves no state
   * (a background agent's steps arrive while the parent waits for the person), it does not close the parent's open
   * text row (that split the parent's paragraph mid-word, #98), it takes no conversation seq (so it is never unread),
   * and it is not indexed. A step's text arrives whole (see `SubagentStep`), so it is one row as it comes.
   *
   * Two things a subagent does are still the session's: a file it edited (the adapter reports `files_touched` as the
   * parent's) and a commit it made, which is attributed to this session like the parent's own (#50).
   */
  recordSubagentStep(e: Extract<NormalizedEvent, { type: 'subagent_event' }>): void {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return
    const step = e.step
    if (!keepsSubagentStep(step)) return
    const stepSeq = this.host.store.messages.appendSubagentMessage(m.id, e.parentCallId, { ...subagentStepRow(step), payload: step, ts: Date.now() })
    if (step.type === 'tool_call' || step.type === 'tool_result') this.host.observeCommit(step, m)
    this.host.emit({ ...e, stepSeq })
  }

  /** Writes an open stream row to disk exactly as it stands right now, not indexed (#66) */
  flushStream(sessionId: string, run: StreamRun): void {
    this.host.store.messages.upsertMessageNoIndex({
      sessionId, seq: run.seq, role: 'assistant', kind: run.kind,
      payload: { ...run.payload, text: run.text }, ts: Date.now(),
    })
    run.written = run.text.length
    run.lastWrite = Date.now()
  }

  /** The message has ended — its final form is written and it is only now put into the search index (#66) */
  closeStream(sessionId: string): void {
    const run = this.streams.get(sessionId)
    if (!run) return
    this.streams.delete(sessionId)
    this.writeIndexed(sessionId, run)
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

  /**
   * Persistence for an image the agent produces (#40, second decision on 2026-08-26: display-only
   * -> persisted, with a 500MB total cap). Bytes go to an attachments file, and only the path goes
   * into the DB row — the same structure as a user-to-agent attachment, so the DB always stays
   * text-only.
   */
  /**
   * **Its row is taken at once, in the order the image came** (#868), and the file is written after. The row is not taken only
   * once the file is saved: the text that follows the image could take its number first and be stored above it. The row first
   * holds what the event says (a path the tool gave, a note); once the bytes are in a file it is rewritten with that file's
   * path, or with why it could not be saved. Returns the row's number.
   */
  persistImage(e: Extract<NormalizedEvent, { type: 'message_image' }>, m: Readonly<SessionInfo>): number {
    const ts = Date.now()
    const seq = this.host.store.messages.nextSeq(m.id)
    // The file the agent viewed, kept apart from `path`, which becomes this host's own copy (#1464)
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

  /** Writes an image's bytes to an attachment file and points its row at it */
  private async saveImage(
    e: Extract<NormalizedEvent, { type: 'message_image' }>,
    m: SessionInfo,
    row: (path: string | undefined, note: string | undefined) => StoredMessage,
  ): Promise<void> {
    let stored: string | undefined
    let note = e.note
    try {
      stored = (await saveAttachment(m.id, 'agent-image', e.mime, e.data)).path
      // Keeping under the cap is the writer's responsibility — once it overflows, the oldest files are
      // swept first
      void sweepAttachments().catch(() => {})
    } catch {
      // Not the system's message: it names the path, and the card shows the file
      note = 'a copy could not be kept'
    }
    try {
      this.host.store.messages.upsertMessageNoIndex(row(stored ?? e.path, note))
    } catch {
      // The store is closed (the host is leaving): the row keeps what it was written with
    }
  }

  /**
   * A local image one of this session's replies names (`messages.image`; dev-services/message-image.ts).
   *
   * The reply is asked first, before the path is resolved or anything on disk is touched: a path no reply of this
   * session wrote is refused without saying whether it exists. A reply still streaming is asked too, from memory: its
   * row is written every two seconds (`STREAM_FLUSH_MS`), and the window draws the image as soon as the `)` arrives.
   * A relative path is read against the folder the session runs in, as the agent that wrote it meant it.
   */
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

  /**
   * Search for the command palette. The store now returns the whole body, so **it is cut down to one
   * line right here** (the palette only ever shows one line). The Assistant's recall cuts a much
   * wider window from that same body — how much is needed is up to whoever is using it.
   */
  searchMessages(query: string, limit?: number) {
    return this.host.store
      .messages.searchMessages(query, limit)
      .map((h) => ({ sessionId: h.sessionId, seq: h.seq, snippet: windowAround(h.body, query, 60) }))
  }

  /**
   * Resolves a local file or folder one of this session's replies linked (`messages.resolveFile`).
   * Checks `repliesName` before touching disk so unmentioned paths learn nothing about existence.
   */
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

  /**
   * The steps of the subagent one card launched (#222) — the only read of them, asked when the person opens that
   * card's steps. As cards: a tool's `input` and `output` stay in the store, as for a history page (#221).
   * A archived session's cards can be opened in its read-only view, so this does not refuse the session archive.
   */
  loadSubagentMessages(sessionId: string, parentCallId: string, afterSeq: number | undefined, limit: number): StoredMessage[] {
    return this.host.store.messages.loadSubagentMessages(sessionId, parentCallId, { afterSeq, limit })
  }

  async loadMessages(sessionId: string, limit: number, beforeSeq?: number): Promise<StoredMessage[]> {
    const rows = this.host.store.messages.loadMessages(sessionId, limit, beforeSeq)
    /*
     * An image row stores only a path (#40) — the bytes are loaded back in when handing it to the
     * screen. If the file is gone (cleaned up by the 500MB cap, or deleted outside), the reason is
     * loaded instead of a silent blank.
     */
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
        // A user attachment's own image follows the same rule — bytes are loaded if the file is still
        // there, and if it was cleaned up the path alone is left quietly (the screen falls back to a name
        // chip)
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

/**
 * Whether a failed literal lookup should retry with a trailing `#L…` / `:line` suffix stripped.
 * On Windows, `:` is rejected by `walkLinks` (`unchecked` -> `unreadable`) before `realpath` runs,
 * so a `:line` suffix retries there too while POSIX `EACCES`/`EPERM` on a literal file still refuses.
 */
function shouldRetryWithoutLocation(written: string, reason: string): boolean {
  if (reason === 'not_found') return true
  return sep === '\\' && reason === 'unreadable' && /:\d+(?::\d+)?(?:#.*)?$/.test(written)
}
