import {
  isRecord,
  AGENT_UPDATE_LABEL,
  BACKGROUND_TASK_LABEL,
  COMPACT_LABELS,
  DEPRECATION_LABEL,
  SIGN_IN_REFRESH_LABEL,
  subagentStepRow,
  UPDATE_LABEL,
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
import { withPiece, withStored, type Unbroken } from './streamedText.js'

export type ChatAttachment = Attachment & { data?: string; readable?: true }

export type ChatItem =
  (
    | {
        kind: 'user'
        seq: number
        text: string
        attachments?: ChatAttachment[]
        pending?: boolean
        inputId?: string
        after?: number
        from?: { sessionId: string; name: string }
        fromApp?: { appId: string; projectId: string | null; name: string }
        fromScript?: { credential: string }
      }
    | { kind: 'assistant'; seq: number; text: string; messageId?: string; unbroken?: Unbroken | undefined }
    | { kind: 'reasoning'; seq: number; text: string; unbroken?: Unbroken | undefined }
    | { kind: 'image'; seq: number; readable?: true; path?: string; name?: string; note?: string }
    | {
        kind: 'tool'
        seq: number
        tool: string
        title: string
        paths?: string[]
        centralu?: ToolSummary['centralu']
        callId?: string
        result?: string
        ok?: boolean
        live?: string
      }
    | { kind: 'approval'; seq: number; requestId: string; summary: string; decision?: string }
    | { kind: 'mark'; seq: number; text: string; mark: MarkKind; notice?: NoticeLine; pickModel?: true }
  ) & {
    storedSeq?: number
    at?: number
  }

let chatSeq = 0

export function nextChatKey(): number {
  return ++chatSeq
}

export function bumpChatKeysAbove(items: { seq: number }[]): void {
  for (const it of items) if (it.seq > chatSeq) chatSeq = it.seq
}

export const isOpenCall = (item: ChatItem): item is Extract<ChatItem, { kind: 'tool' }> => item.kind === 'tool' && item.result === undefined && item.ok === undefined

function ownerOf(items: ChatItem[], callId: string): number {
  return callId ? items.findLastIndex((i) => i.kind === 'tool' && i.callId === callId) : -1
}

export const LIVE_OUTPUT_CHARS = 4000

const stored = (seq: number | undefined): { storedSeq?: number } =>
  seq === undefined ? {} : { storedSeq: seq }

const withAttachments = (all: ChatAttachment[] | undefined): { attachments?: ChatAttachment[] } => {
  const read = Array.isArray(all) ? all.filter(isRecord) : []
  return read.length ? { attachments: read.map(({ data, ...a }) => (data ? { ...a, readable: true } : a)) } : {}
}

function holds(items: ChatItem[], seq: number | undefined): boolean {
  return seq !== undefined && items.some((i) => i.storedSeq === seq)
}

function continues<K extends 'assistant' | 'reasoning'>(
  last: ChatItem | undefined,
  kind: K,
  seq: number | undefined,
): last is Extract<ChatItem, { kind: K }> {
  return last?.kind === kind && (seq === undefined || last.storedSeq === undefined || last.storedSeq === seq)
}

export function settledAt(items: ChatItem[], index: number, item: ChatItem, storedSeq: number): ChatItem[] {
  const rest = [...items.slice(0, index), ...items.slice(index + 1)]
  const after = rest.findLastIndex((i) => i.storedSeq !== undefined && i.storedSeq < storedSeq) + 1
  const before = rest.findIndex((i) => i.storedSeq !== undefined && i.storedSeq > storedSeq)
  const at = before < 0 ? Math.max(index, after) : Math.min(Math.max(index, after), before)
  return [...rest.slice(0, at), item, ...rest.slice(at)]
}

export function inPlace(items: ChatItem[], storedSeq: number): ChatItem[] {
  const row = items.find((i) => i.storedSeq === storedSeq)
  return row ? settledAt(items, items.indexOf(row), row, storedSeq) : items
}

function replaceAt(items: ChatItem[], index: number, item: ChatItem): ChatItem[] {
  const next = items.slice()
  next[index] = item
  return next
}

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
    ...(Array.isArray(summary.paths) && summary.paths.length ? { paths: summary.paths } : {}),
    ...(summary.centralu ? { centralu: summary.centralu } : {}),
    ...(callId ? { callId } : {}),
  }
}

type Piece = Pick<Extract<NormalizedEvent, { type: 'message_delta' }>, 'seq' | 'text' | 'messageId' | 'storedTextLength'>

function appendText(items: ChatItem[], kind: 'assistant' | 'reasoning', e: Piece): ChatItem[] {
  const last = items[items.length - 1]
  if (continues(last, kind, e.seq)) {
    return replaceAt(items, items.length - 1, {
      ...last,
      ...withPiece(last, e),
      ...(last.storedSeq === undefined ? stored(e.seq) : {}),
    })
  }
  const at = e.seq === undefined ? -1 : items.findLastIndex((i) => i.kind === kind && i.storedSeq === e.seq)
  const aside = items[at]
  if (continues(aside, kind, e.seq)) return replaceAt(items, at, { ...aside, ...withPiece(aside, e) })
  if (!e.text) return items
  return [...items, { kind, seq: ++chatSeq, ...stored(e.seq), ...withPiece({ text: '' }, e), ...(e.messageId ? { messageId: e.messageId } : {}) }]
}

export function streamedAs(live: ChatItem, row: ChatItem): ReturnType<typeof withStored> | undefined {
  if ((live.kind !== 'assistant' && live.kind !== 'reasoning') || row.kind !== live.kind) return undefined
  const joined = withStored(live, row.text)
  return joined.text === live.text ? live : joined
}

export function appendChat(items: ChatItem[], e: NormalizedEvent): ChatItem[] {
  switch (e.type) {
    case 'message_delta':
      return appendText(items, 'assistant', e)
    case 'reasoning_delta':
      return e.text ? appendText(items, 'reasoning', { seq: e.seq, text: e.text, storedTextLength: e.storedTextLength }) : items
    case 'tool_call':
      if (holds(items, e.seq)) return items
      return [...items, toolItem(++chatSeq, stored(e.seq), e.callId, e.summary)]
    case 'message_image':
      if (holds(items, e.seq)) return items
      return [
        ...items,
        {
          kind: 'image',
          seq: ++chatSeq,
          ...stored(e.seq),
          ...(e.data ? { readable: true } : {}),
          path: e.path,
          name: e.name,
          note: e.note,
        },
      ]
    case 'tool_result': {
      const real = ownerOf(items, e.callId)
      if (real === -1) return items
      const target = items[real] as Extract<ChatItem, { kind: 'tool' }>
      return replaceAt(items, real, { ...target, result: e.summary, ok: e.ok, live: undefined })
    }
    case 'tool_output_delta': {
      const real = ownerOf(items, e.callId)
      if (real === -1) return items
      const target = items[real] as Extract<ChatItem, { kind: 'tool' }>
      if (target.result !== undefined) return items
      const live = ((target.live ?? '') + e.text).slice(-LIVE_OUTPUT_CHARS)
      return replaceAt(items, real, { ...target, live })
    }
    case 'approval_request':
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
      if (holds(items, e.seq)) return items
      const origin = {
        ...(e.from ? { from: e.from } : {}),
        ...(e.fromApp ? { fromApp: e.fromApp } : {}),
        ...(e.fromScript ? { fromScript: e.fromScript } : {}),
      }
      const idx = items.findIndex((i) => i.kind === 'user' && e.inputId !== undefined && i.inputId === e.inputId)
      const sent = items[idx]
      if (sent?.kind !== 'user')
        return [
          ...items,
          {
            kind: 'user',
            seq: ++chatSeq,
            storedSeq: e.seq,
            text: e.text,
            ...origin,
            ...withAttachments(e.attachments),
          },
        ]
      return settledAt(items, idx, { ...sent, ...withAttachments(sent.attachments), ...origin, pending: false, storedSeq: e.seq }, e.seq)
    }
    case 'history_synced':
      return items
    case 'compaction':
      if (holds(items, e.seq)) return items
      return [...items, { kind: 'mark', seq: ++chatSeq, ...stored(e.seq), ...markerParts(e) }]
    case 'conversation_reset':
    case 'notice':
      if (holds(items, e.seq)) return items
      return [...items, { kind: 'mark', seq: ++chatSeq, ...stored(e.seq), ...markerParts(e) }]
    case 'error':
      if (holds(items, e.seq)) return items
      return [...items, { kind: 'mark', seq: ++chatSeq, ...stored(e.seq), ...markerParts(e) }]
    default:
      return items
  }
}

function compactionText(e: Extract<NormalizedEvent, { type: 'compaction' }>): string {
  return e.failed ? `Compaction failed — ${e.reason ?? 'unknown reason'}` : 'Earlier messages were compacted here'
}

function resetText(e: Extract<NormalizedEvent, { type: 'conversation_reset' }>): string {
  return e.trigger === 'clear'
    ? 'Conversation cleared — the agent remembers nothing above this line'
    : 'The agent started a new conversation here — it remembers nothing above this line'
}

const KNOWN_MARKERS: ReadonlySet<string> = new Set([
  'compaction',
  'error',
  'conversation_reset',
  'notice',
])

type Marker = Extract<NormalizedEvent, { type: 'compaction' | 'error' | 'conversation_reset' | 'notice' }>

export type FoldFacts = { hasView: (callId: string) => boolean; withPerson: (mailId: string) => boolean }

export function foldable(item: ChatItem, { hasView, withPerson }: FoldFacts): boolean {
  if (item.kind === 'reasoning') return true
  if (item.kind === 'approval') return item.decision !== undefined
  if (item.kind === 'mark') return item.notice?.mail ? !mailIdsIn([item]).some(withPerson) : !!item.notice?.folds
  if (item.kind !== 'tool') return false
  if (/propose_worktree_session$/.test(item.tool)) return false
  return !(item.callId && hasView(item.callId))
}

export const mailIdsIn = (items: readonly ChatItem[]): string[] =>
  items.flatMap((it) => (it.kind === 'mark' ? (it.notice?.delivered?.map((d) => d.messageId) ?? []) : []))

function markerText(e: Marker): string {
  switch (e.type) {
    case 'error':
      return errorText(e)
    case 'conversation_reset':
      return resetText(e)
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

export type NoticeLine = {
  head: string
  audience?: 'you' | 'centralu'
  body: string
  summary?: string
  items?: string[]
  hint?: string
  original?: string
  from: string
  mail?: true
  delivered?: MailDelivered[]
  sent?: true
  folds?: 'in turn' | 'new turn'
}

const FOLD_IN_TURN: ReadonlySet<string | undefined> = new Set([BACKGROUND_TASK_LABEL, COMPACT_LABELS.contextFilling, DEPRECATION_LABEL])
const FOLD_AT_NEW_TURN: ReadonlySet<string | undefined> = new Set([UPDATE_LABEL, AGENT_UPDATE_LABEL, SIGN_IN_REFRESH_LABEL, COMPACT_LABELS.stepAfter, COMPACT_LABELS.refused, COMPACT_LABELS.wentOnAfterRestart, COMPACT_LABELS.restarted])

function foldOf(e: Extract<NormalizedEvent, { type: 'notice' }>): NoticeLine['folds'] {
  if (e.from !== 'Centralu' && e.audience !== 'centralu') return undefined
  if (e.label === AGENT_UPDATE_LABEL && e.level !== 'info') return undefined
  if (FOLD_IN_TURN.has(e.label)) return 'in turn'
  return FOLD_AT_NEW_TURN.has(e.label) ? 'new turn' : undefined
}

function noticeLine(e: Extract<NormalizedEvent, { type: 'notice' }>): NoticeLine | null {
  if (!e.from) return null
  if (e.from === 'Centralu' && e.label === 'mail') return { head: '', from: e.from, body: e.text.replace(/^✉\s*/, ''), mail: true, ...(e.mail?.length ? { delivered: e.mail } : {}), ...(e.sent ? { sent: true } : {}) }
  const folds = foldOf(e)
  return {
    head: e.label ? `${e.from} · ${e.label}` : e.from,
    from: e.from,
    body: e.summary ?? e.text,
    ...(e.audience ? { audience: e.audience } : {}),
    ...(e.summary ? { summary: e.summary, original: e.text } : {}),
    ...(e.items?.length ? { items: e.items } : {}),
    ...(e.hint ? { hint: e.hint } : {}),
    ...(folds ? { folds } : {}),
  }
}

export function audienceText(a: 'you' | 'centralu'): string {
  return a === 'you' ? 'for you' : 'for Centralu'
}

export function audienceShown(n: Pick<NoticeLine, 'audience' | 'from'>): 'you' | 'centralu' | null {
  if (!n.audience) return null
  return n.audience === 'centralu' && n.from === 'Centralu' ? null : n.audience
}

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

export function lastTurnRefusedModel(items: readonly ChatItem[] | undefined): boolean {
  const it = items?.findLast((x) => (x.kind === 'user' && !x.pending) || (x.kind === 'mark' && x.mark === 'failed'))
  return it?.kind === 'mark' && !!it.pickModel
}

function refusedModel(e: Extract<NormalizedEvent, { type: 'error' }>): string | null {
  const data: unknown = e.error.data
  if (typeof data !== 'object' || data === null || !('reason' in data) || data.reason !== 'model_rejected') return null
  return 'model' in data && typeof data.model === 'string' ? data.model : null
}

function errorText(e: Extract<NormalizedEvent, { type: 'error' }>): string {
  if (e.error.code === 'conversation_locked') return `Could not open this conversation — ${e.error.message}`
  return e.error.message || 'The agent stopped and gave no reason'
}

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
        inputId?: string
      }
      items.push({
        kind: 'user',
        seq: m.seq,
        storedSeq: m.seq,
        text: String(p?.text ?? ''),
        ...(p?.from ? { from: p.from } : {}),
        ...(p?.fromApp ? { fromApp: p.fromApp } : {}),
        ...(p?.fromScript ? { fromScript: p.fromScript } : {}),
        ...withAttachments(p?.attachments),
        ...(p?.inputId ? { inputId: p.inputId } : {}),
      })
    } else if (m.kind === 'text' || m.kind === 'reasoning') {
      const e = m.payload as { text?: string; messageId?: string }
      items.push({
        kind: m.kind === 'text' ? 'assistant' : 'reasoning',
        seq: m.seq,
        storedSeq: m.seq,
        text: String(e.text ?? ''),
        ...(e.messageId ? { messageId: e.messageId } : {}),
      })
    } else if (m.kind === 'marker') {
      const e = m.payload as Marker
      if (typeof e.type !== 'string' || !KNOWN_MARKERS.has(e.type)) return
      items.push({ kind: 'mark', seq: m.seq, storedSeq: m.seq, ...markerParts(e) })
    } else if (m.kind === 'tool_call') {
      const e = m.payload as {
        callId?: string
        summary?: { tool: string; title: string; paths?: string[]; centralu?: ToolSummary['centralu'] }
      }
      if (e.summary) items.push(toolItem(m.seq, { storedSeq: m.seq }, e.callId, e.summary))
    } else if (m.kind === 'tool_result') {
      const e = m.payload as { callId?: string; summary?: string; ok?: boolean }
      const i = ownerOf(items, e.callId ?? '')
      const it = items[i]
      if (it?.kind === 'tool') items[i] = { ...it, result: e.summary ?? '', ok: e.ok }
    } else if (m.kind === 'image') {
      const e = m.payload as { data?: string; path?: string; name?: string; note?: string }
      items.push({
        kind: 'image',
        seq: m.seq,
        storedSeq: m.seq,
        ...(e.data ? { readable: true } : {}),
        path: e.path,
        name: e.name,
        note: e.note,
      })
    }
  }
}
