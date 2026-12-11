import { formatCount } from '../app/format.js'
import {
  subagentStepRow,
  type Attachment,
  type MailDelivered,
  type NormalizedEvent,
  type StoredMessage,
  type SubagentStep,
  type ToolSummary,
} from '@cc/protocol/client'
import {
  agentStartQuestion,
  centraluUpdateQuestion,
  projectAccessQuestion,
  projectCreateQuestion,
} from '@cc/core'

// A conversation's rows, built by one set of rules from live events (`appendChat`) and stored history
// (`messagesToChat`), so both paths draw the same screen. Pure; the store wires it in.

/**
 * `data` only draws the thumbnail; storage and transfer go by path. Sending fills it from the bytes at hand; after a
 * restart the host supplies it in `loadMessages`.
 */
export type ChatAttachment = Attachment & { data?: string }

export type ChatItem =
  /**
   * pending: drawn before the host's `user_message` confirmed it. from: sent by another session, not the person (FR-11).
   * attachments: kept apart from the text, so what is drawn and what was sent never differ (#75).
   */
  (
    | {
        kind: 'user'
        seq: number
        text: string
        attachments?: ChatAttachment[]
        pending?: boolean
        from?: { sessionId: string; name: string }
        /** Sent by an in-conversation app view (apps-plan B-1): the person sent it, the app wrote it */
        fromApp?: { appId: string; projectId: string | null; name: string }
        /** A first message a script wrote, drawn as the script's */
        fromScript?: { credential: string }
      }
    | { kind: 'assistant'; seq: number; text: string }
    /** Only codex gives reasoning text (#58); claude's thinking shows only as the session's thinkingTokens */
    | { kind: 'reasoning'; seq: number; text: string }
    // An agent's image (#40), a file under attachments/ (500MB cap); with `data` empty, `note` says why
    | { kind: 'image'; seq: number; mime: string; data: string; path?: string; name?: string; note?: string }
    /** live: the output's tail while running, dropped once `result` holds it all (#58). callId: see `ownerOf`. */
    | {
        kind: 'tool'
        seq: number
        tool: string
        title: string
        /** The files the call names, so the card can link them */
        paths?: string[]
        /** A call to one of Centralu's own servers (#730), drawn apart from the rest */
        centralu?: ToolSummary['centralu']
        callId?: string
        result?: string
        ok?: boolean
        live?: string
      }
    | { kind: 'approval'; seq: number; requestId: string; summary: string; decision?: string }
    /**
     * A fact about the conversation, not part of it (a compaction point). `mark` comes from the event (#2338), never
     * guessed from the words; `notice` is a tool's notice the host made readable (#342).
     */
    | { kind: 'mark'; seq: number; text: string; mark: MarkKind; notice?: NoticeLine; pickModel?: true }
  ) & {
    /**
     * The host's number for the stored row (`messages.seq`, #79), not `seq`, the render key shared across sessions. The
     * history cursor and the merge go only by this: a leaked render key appends the conversation twice. Absent on rows
     * never stored; a merged message carries its first chunk's number, as `loadMessages` does.
     */
    storedSeq?: number
    /** Epoch ms: the stored `ts`, or when a live row arrived; a live answer's moves with each chunk, so it reads as finished */
    at?: number
  }

/**
 * One render key counter (React and virtual-scroll key) for every session. It must never overlap an item read back
 * from the store, or two items draw in one spot: `bumpChatKeysAbove` pushes it past each.
 */
let chatSeq = 0

export function nextChatKey(): number {
  return ++chatSeq
}

export function bumpChatKeysAbove(items: { seq: number }[]): void {
  for (const it of items) if (it.seq > chatSeq) chatSeq = it.seq
}

/**
 * By `callId` (#98): a background agent's card stays open while its parent uses other tools, so position would misattach.
 * Measured 2026-09-25: no `callId` collision within a session across 44,140 `tool_call` rows (28,517 claude, 15,623 codex).
 */
function ownerOf(items: ChatItem[], callId: string): number {
  return callId ? items.findIndex((i) => i.kind === 'tool' && i.callId === callId) : -1
}

const stored = (seq: number | undefined): { storedSeq?: number } =>
  seq === undefined ? {} : { storedSeq: seq }

/**
 * A history page can arrive before an event for the same row (a pen replay), which would draw it twice (#79). Not for
 * streaming chunks, which repeat their number by design.
 */
function holds(items: ChatItem[], seq: number | undefined): boolean {
  return seq !== undefined && items.some((i) => i.storedSeq === seq)
}

/**
 * Whether a stored message is the host's copy of the person's unconfirmed send (#75), live or from a history page (#79):
 * the same text, unlabelled or labelled as a script's. The host labels a send by the connection's credential, so a
 * window holding the limited one gets its own send back as a script's (#2469); that copy takes the bubble's place with
 * the host's label. A send never comes back as another session's or an app's (FR-11), so those stay rows of their own
 * and never take the bubble, its attachments or its undo on a failed send. A real script sending the same text while
 * the send is pending cannot be told apart without a request id on the copy: it takes the bubble, and the send's own
 * copy draws after it.
 */
export function isPendingSend(item: ChatItem, msg: { text: string; from?: unknown; fromApp?: unknown }): boolean {
  return item.kind === 'user' && !!item.pending && !msg.from && !msg.fromApp && item.text === msg.text
}

/**
 * A different stored number is a different message (#77): every chunk carries its row's number, and two replies with no
 * human message between would otherwise run into one paragraph. An unnumbered side still appends.
 */
function continues<K extends 'assistant' | 'reasoning'>(
  last: ChatItem | undefined,
  kind: K,
  seq: number | undefined,
): last is Extract<ChatItem, { kind: K }> {
  return last?.kind === kind && (seq === undefined || last.storedSeq === undefined || last.storedSeq === seq)
}

/**
 * One copy per streaming delta (docs/state-management.md §4): a focused conversation can hold thousands of rows (2,200
 * in docs/spikes/2026-10-memory-heavy-store.md).
 */
function replaceAt(items: ChatItem[], index: number, item: ChatItem): ChatItem[] {
  const next = items.slice()
  next[index] = item
  return next
}

/** A tool call's row, the same whether it arrived live or was read back (`appendChat`, `pushStored`) */
function toolItem(
  seq: number,
  storedSeq: { storedSeq?: number },
  callId: string | undefined,
  summary: { tool: string; title: string; paths?: string[]; centralu?: ToolSummary['centralu'] },
): ChatItem {
  return {
    kind: 'tool',
    seq,
    ...storedSeq,
    tool: summary.tool,
    title: summary.title,
    ...(summary.paths?.length ? { paths: summary.paths } : {}),
    ...(summary.centralu ? { centralu: summary.centralu } : {}),
    ...(callId ? { callId } : {}),
  }
}

function appendText(items: ChatItem[], kind: 'assistant' | 'reasoning', e: { seq?: number; text: string }): ChatItem[] {
  const last = items[items.length - 1]
  if (continues(last, kind, e.seq)) {
    // A message whose first chunk came unnumbered takes the first number learned
    return replaceAt(items, items.length - 1, {
      ...last,
      text: last.text + e.text,
      ...(last.storedSeq === undefined ? stored(e.seq) : {}),
    })
  }
  // The host's row a tool's rows set aside (protocol transcript-rows.ts `setsAsideStreamRow`) grows where it is
  const at = e.seq === undefined ? -1 : items.findLastIndex((i) => i.kind === kind && i.storedSeq === e.seq)
  const aside = items[at]
  if (continues(aside, kind, e.seq)) return replaceAt(items, at, { ...aside, text: aside.text + e.text })
  // A row older than one on screen is not new: a trim cut it off, or history was not read that far. Read back, it comes
  // whole; a bubble of this chunk alone would stand in its place (#2667)
  const seq = e.seq
  if (seq !== undefined && items.some((i) => i.storedSeq !== undefined && i.storedSeq > seq)) return items
  // As the host's record (`persistMessage`): an empty chunk starts no item, or it is a bubble with nothing in it (#2447)
  if (!e.text) return items
  return [...items, { kind, seq: ++chatSeq, ...stored(e.seq), text: e.text }]
}

export function appendChat(items: ChatItem[], e: NormalizedEvent): ChatItem[] {
  switch (e.type) {
    case 'message_delta':
      return appendText(items, 'assistant', e)
    case 'reasoning_delta':
      // A chunk with no text (claude's token estimate) belongs to session state (`thinkingTokens`), not the conversation
      return e.text ? appendText(items, 'reasoning', { seq: e.seq, text: e.text }) : items
    case 'tool_call':
      if (holds(items, e.seq)) return items
      return [...items, toolItem(++chatSeq, stored(e.seq), e.callId, e.summary)]
    case 'message_image':
      // Matched by number (#868): the host's row holds a path, not bytes, so a re-read cannot pair it by content
      if (holds(items, e.seq)) return items
      return [
        ...items,
        {
          kind: 'image',
          seq: ++chatSeq,
          ...stored(e.seq),
          mime: e.mime,
          data: e.data,
          path: e.path,
          name: e.name,
          note: e.note,
        },
      ]
    case 'tool_result': {
      // Its own call's row (#98), the same rule as `messagesToChat`
      const real = ownerOf(items, e.callId)
      if (real === -1) return items
      const target = items[real] as Extract<ChatItem, { kind: 'tool' }>
      return replaceAt(items, real, { ...target, result: e.summary, ok: e.ok, live: undefined })
    }
    // Never onto a closed row: its result holds the whole output. Only the tail shows what is coming out now (#58).
    case 'tool_output_delta': {
      const real = ownerOf(items, e.callId)
      if (real === -1) return items
      const target = items[real] as Extract<ChatItem, { kind: 'tool' }>
      if (target.result !== undefined) return items
      const live = ((target.live ?? '') + e.text).slice(-4000)
      return replaceAt(items, real, { ...target, live })
    }
    case 'approval_request':
      // The host re-raises a card it raised once the card over it closes (#371); it has a row already
      if (
        items.some(
          (it) => it.kind === 'approval' && it.requestId === e.requestId && it.decision === undefined,
        )
      )
        return items
      if (holds(items, e.seq)) return items
      return [
        ...items,
        {
          kind: 'approval',
          seq: ++chatSeq,
          ...stored(e.seq),
          requestId: e.requestId,
          summary:
            e.detail.kind === 'command'
              ? e.detail.command
              : e.detail.kind === 'file_edit'
                ? e.detail.path
                : e.detail.kind === 'project_access'
                    ? projectAccessQuestion(e.detail)
                    : e.detail.kind === 'project_create'
                      ? projectCreateQuestion(e.detail)
                      : e.detail.kind === 'project_add'
                        ? e.detail.text
                      : e.detail.kind === 'agent_start'
                        ? agentStartQuestion(e.detail)
                        : e.detail.kind === 'centralu_update'
                          ? centraluUpdateQuestion(e.detail)
                          : e.detail.raw,
        },
      ]
    case 'approval_resolved':
      return items.map((it) =>
        it.kind === 'approval' && it.requestId === e.requestId ? { ...it, decision: e.decision } : it,
      )
    case 'user_message': {
      /*
       * Confirms the person's pending bubble (`isPendingSend`), or draws another sender's message, which has no other way
       * on screen. A history page may have confirmed it already (#79).
       */
      if (holds(items, e.seq)) return items
      const origin = {
        ...(e.from ? { from: e.from } : {}),
        ...(e.fromApp ? { fromApp: e.fromApp } : {}),
        ...(e.fromScript ? { fromScript: e.fromScript } : {}),
      }
      const idx = items.findIndex((i) => isPendingSend(i, e))
      if (idx === -1)
        return [
          ...items,
          {
            kind: 'user',
            seq: ++chatSeq,
            storedSeq: e.seq,
            text: e.text,
            ...origin,
            // Host-inserted (apps-plan C-5): a path and a name only; image bytes come with a history re-read
            ...(e.attachments?.length ? { attachments: e.attachments } : {}),
          },
        ]
      return items.map((it, i) =>
        i === idx ? { ...(it as Extract<ChatItem, { kind: 'user' }>), ...origin, pending: false, storedSeq: e.seq } : it,
      )
    }
    case 'history_synced':
      // The actual content already went into the store — the screen re-reads it outside `dispatchEvent`
      return items
    case 'compaction':
      // Only the model's context was folded; the mark shows where, so one can read back past it
      if (holds(items, e.seq)) return items
      return [...items, { kind: 'mark', seq: ++chatSeq, ...stored(e.seq), ...markerParts(e) }]
    // A fresh conversation inside the session and a tool's notice: one quiet line each (#304)
    case 'conversation_reset':
    case 'notice':
      if (holds(items, e.seq)) return items
      return [...items, { kind: 'mark', seq: ++chatSeq, ...stored(e.seq), ...markerParts(e) }]
    // A failed turn stays in the conversation (#107): a state change alone reads as nothing having happened
    case 'error':
      // Matched by number like every stored row (#161)
      if (holds(items, e.seq)) return items
      return [...items, { kind: 'mark', seq: ++chatSeq, ...stored(e.seq), ...markerParts(e) }]
    default:
      return items
  }
}

/** A failure must not read as success; how much it shrank hints when the next compaction comes */
function compactionText(e: Extract<NormalizedEvent, { type: 'compaction' }>): string {
  if (e.failed) return `Compaction failed — ${e.reason ?? 'unknown reason'}`
  if (e.before != null && e.after != null) {
    return `Context compacted here · ${formatCount(e.before)} → ${formatCount(e.after)}`
  }
  return 'Earlier messages were compacted here'
}

/** The model knows nothing above this line, the record does: why the line exists (#304) */
function resetText(e: Extract<NormalizedEvent, { type: 'conversation_reset' }>): string {
  return e.trigger === 'clear'
    ? 'Conversation cleared — the agent remembers nothing above this line'
    : 'The agent started a new conversation here — it remembers nothing above this line'
}

/**
 * The stored marker kinds this build draws a line for (`markerText`). A handoff has none: the successor's first message
 * is its record (#2360).
 */
const KNOWN_MARKERS: ReadonlySet<string> = new Set([
  'compaction',
  'error',
  'conversation_reset',
  'notice',
])

type Marker = Extract<NormalizedEvent, { type: 'compaction' | 'error' | 'conversation_reset' | 'notice' }>

/** The live and restored paths must never word the same marker differently */
function markerText(e: Marker): string {
  switch (e.type) {
    case 'error':
      return errorText(e)
    case 'conversation_reset':
      return resetText(e)
    // The tool's own sentence as is (#304); a readable notice leads with who and what (#342)
    case 'notice': {
      const line = noticeLine(e)
      if (!line) return e.text
      if (line.mail) return line.body
      const shown = audienceShown(line)
      return [line.head, shown && audienceText(shown)].filter(Boolean).join(' · ') + `: ${line.body}`
    }
    default:
      return compactionText(e)
  }
}

/**
 * Two notices can read alike while only one is the person's to act on (#342), so the line says who and what (`head`),
 * whose (`audience`), and the host's plain explanation with the tool's own words (`original`) one click away.
 */
export type NoticeLine = {
  /** "Codex · config warning" */
  head: string
  audience?: 'you' | 'centralu'
  body: string
  summary?: string
  items?: string[]
  hint?: string
  /** Absent when the tool's words are the line itself */
  original?: string
  from: string
  /** A line Centralu's mail left: drawn as the mail capsule, with no head (#2332) */
  mail?: true
  /** What a delivery's line folds open to (#2333); absent from an older host's line and an older row */
  delivered?: MailDelivered[]
}

/** null for a notice stored before #342: it reads as its text alone */
function noticeLine(e: Extract<NormalizedEvent, { type: 'notice' }>): NoticeLine | null {
  if (!e.from) return null
  // A row stored before #2332 starts with the ✉ the host wrote then; the capsule's icon stands for it now (the old comma stays)
  if (e.from === 'Centralu' && e.label === 'mail')
    return {
      head: '',
      from: e.from,
      body: e.text.replace(/^✉\s*/, ''),
      mail: true,
      ...(e.mail?.length ? { delivered: e.mail } : {}),
      // A mail to the person, drawn open where it was sent (mail-kinds §4)
      ...(e.audience === 'you' && e.summary ? { audience: 'you' as const, summary: e.summary } : {}),
    }
  return {
    head: e.label ? `${e.from} · ${e.label}` : e.from,
    from: e.from,
    body: e.summary ?? e.text,
    ...(e.audience ? { audience: e.audience } : {}),
    ...(e.summary ? { summary: e.summary, original: e.text } : {}),
    ...(e.items?.length ? { items: e.items } : {}),
    ...(e.hint ? { hint: e.hint } : {}),
  }
}

export function audienceText(a: 'you' | 'centralu'): string {
  return a === 'you' ? 'for you' : 'for Centralu'
}

/**
 * null for Centralu's notice for Centralu: "for Centralu" adds nothing to its speaker (owner, 2026-11-18). One answer
 * for the capsule and the copied text.
 */
export function audienceShown(n: Pick<NoticeLine, 'audience' | 'from'>): 'you' | 'centralu' | null {
  if (!n.audience) return null
  return n.audience === 'centralu' && n.from === 'Centralu' ? null : n.audience
}

/**
 * The line's look (#2338), never taken from its words: its icon (`MarkIcon`), and `failed` draws a dashed box, every
 * other kind a capsule; the window adds `notice` lines too
 */
export type MarkKind = 'compaction' | 'reset' | 'notice' | 'failed'

function markKind(e: Marker): MarkKind {
  if (e.type === 'error' || (e.type === 'compaction' && e.failed)) return 'failed'
  return e.type === 'conversation_reset' ? 'reset' : e.type
}

function markerParts(e: Marker): {
  text: string
  mark: MarkKind
  notice?: NoticeLine
  pickModel?: true
} {
  const notice = e.type === 'notice' ? noticeLine(e) : null
  const line = { text: markerText(e), mark: markKind(e) }
  if (e.type === 'error' && refusedModel(e)) return { ...line, pickModel: true }
  return notice ? { ...line, notice } : line
}

/**
 * The provider refused the model of the last turn (#1369): its failure line, after the person's last message, says so.
 * Trying again cannot help; picking another model can, and the stop note offers it (#2360). The newest failure line
 * decides: a failure after the refusal is the one the note is about.
 */
export function lastTurnRefusedModel(items: readonly ChatItem[] | undefined): boolean {
  // A message still being sent has not started a turn: the note stands until the session works
  const it = items?.findLast((x) => (x.kind === 'user' && !x.pending) || (x.kind === 'mark' && x.mark === 'failed'))
  return it?.kind === 'mark' && !!it.pickModel
}

/** The host marks a refused model in `error.data` (#1369) */
function refusedModel(e: Extract<NormalizedEvent, { type: 'error' }>): string | null {
  const data: unknown = e.error.data
  if (typeof data !== 'object' || data === null || !('reason' in data) || data.reason !== 'model_rejected') return null
  return 'model' in data && typeof data.model === 'string' ? data.model : null
}

/**
 * The tool's own sentence as is: rewording it would erase the cause (#107). That the turn stopped is the note's to say
 * ("Stopped: error"), so the line does not say it again (#2360).
 */
function errorText(e: Extract<NormalizedEvent, { type: 'error' }>): string {
  // No turn was running: the conversation could not be opened at all (#168)
  if (e.error.code === 'conversation_locked') return `Could not open this conversation — ${e.error.message}`
  // A failure with no words of its own is still a line, not an empty box
  return e.error.message || 'The agent stopped and gave no reason'
}

/** A live subagent step as the stored row the host would read back (#222) — the same shape `messagesToChat` draws */
export function subagentRow(sessionId: string, seq: number, step: SubagentStep): StoredMessage {
  return { sessionId, seq, ...subagentStepRow(step), payload: step, ts: Date.now() }
}

export function messagesToChat(msgs: StoredMessage[]): ChatItem[] {
  const items: ChatItem[] = []
  for (const m of msgs) {
    const before = items.length
    pushStored(items, m)
    for (let k = before; k < items.length; k++) items[k] = stampSaid(items[k]!, m.ts)
  }
  return items
}

export function stampSaid(item: ChatItem, at: number): ChatItem {
  return { ...item, at }
}

function pushStored(items: ChatItem[], m: StoredMessage): void {
  {
    if (m.kind === 'text' && m.role === 'user') {
      const p = m.payload as {
        text?: string
        from?: { sessionId: string; name: string }
        fromApp?: { appId: string; projectId: string | null; name: string }
        fromScript?: { credential: string }
        attachments?: ChatAttachment[]
      }
      items.push({
        kind: 'user',
        seq: m.seq,
        storedSeq: m.seq,
        text: String(p?.text ?? ''),
        ...(p?.from ? { from: p.from } : {}),
        ...(p?.fromApp ? { fromApp: p.fromApp } : {}),
        ...(p?.fromScript ? { fromScript: p.fromScript } : {}),
        ...(p?.attachments?.length ? { attachments: p.attachments } : {}),
      })
    } else if (m.kind === 'text' || m.kind === 'reasoning') {
      // One row is one message (#77), the rule live's `continues` follows
      const e = m.payload as { text?: string }
      items.push({
        kind: m.kind === 'text' ? 'assistant' : 'reasoning',
        seq: m.seq,
        storedSeq: m.seq,
        text: e.text ?? '',
      })
    } else if (m.kind === 'marker') {
      // The stored payload is the event itself
      const e = m.payload as Marker
      // A kind with no line here (a handoff, a newer host's kind) is left out: drawn as a known kind, it would be worded wrongly
      if (typeof e.type !== 'string' || !KNOWN_MARKERS.has(e.type)) return
      items.push({ kind: 'mark', seq: m.seq, storedSeq: m.seq, ...markerParts(e) })
    } else if (m.kind === 'tool_call') {
      const e = m.payload as {
        callId?: string
        summary?: { tool: string; title: string; paths?: string[]; centralu?: ToolSummary['centralu'] }
      }
      if (e.summary) items.push(toolItem(m.seq, { storedSeq: m.seq }, e.callId, e.summary))
    } else if (m.kind === 'tool_result') {
      // Onto its own call's row (#98); with the call outside this page it is dropped, as a new row would invent a message
      const e = m.payload as { callId?: string; summary?: string; ok?: boolean }
      const i = ownerOf(items, e.callId ?? '')
      const it = items[i]
      if (it?.kind === 'tool') items[i] = { ...it, result: e.summary ?? '', ok: e.ok }
    } else if (m.kind === 'image') {
      // The host reads the persisted file again for the bytes (#40)
      const e = m.payload as { mime?: string; data?: string; path?: string; name?: string; note?: string }
      items.push({
        kind: 'image',
        seq: m.seq,
        storedSeq: m.seq,
        mime: e.mime ?? '',
        data: e.data ?? '',
        path: e.path,
        name: e.name,
        note: e.note,
      })
    }
  }
}
