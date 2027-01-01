import { scriptLabel } from '../transport/script-label.js'
import { displayName, oneLineText, type SessionInfo, type StoredMessage } from '@cc/protocol'
import { asObj, str } from '../kernel/json-value.js'
import { durationText } from '../timing.js'
import type { MessageRecords } from '../dev-services/store/messages.js'
import { clipPreview, lastResponse } from './turn-answer.js'

export type TurnProgress = { quietFor: string; lastStep?: string }

export type MessageReader = Pick<MessageRecords, 'loadMessages' | 'loadMessagesFrom'>

const MEMORY_MESSAGES = 40
const MEMORY_LINE_CHARS = 600

const CONTEXT_SPAN_MSGS = 8
const CONTEXT_MSG_CHARS = 600
const CONTEXT_CHARS = 4000

function payloadHasFrom(payload: unknown): boolean {
  return payload !== null && typeof payload === 'object' && 'from' in payload
}

export type MessageAuthor = { kind: 'person' } | { kind: 'session'; name: string } | { kind: 'app'; name: string } | { kind: 'script'; name: string }

export function authorOf(payload: unknown): MessageAuthor {
  if (payload === null || typeof payload !== 'object') return { kind: 'person' }
  const p = payload as { from?: { name?: unknown }; fromApp?: { name?: unknown }; fromScript?: { credential?: unknown } }
  if (p.fromScript && typeof p.fromScript === 'object') return { kind: 'script', name: scriptLabel(typeof p.fromScript.credential === 'string' ? p.fromScript.credential : '') }
  if (p.fromApp && typeof p.fromApp === 'object') return { kind: 'app', name: displayName(String(p.fromApp.name ?? ''), 120) }
  if (p.from && typeof p.from === 'object') return { kind: 'session', name: displayName(String(p.from.name ?? ''), 120) }
  return { kind: 'person' }
}

const neverReachedTheAgent = (payload: unknown): boolean => asObj(payload).undelivered === true

const LINE_BREAKS = /\r\n|[\n\r\u0085\u2028\u2029]/g
function indentedLines(text: string): string {
  return text.replace(LINE_BREAKS, '\n  ')
}

export function payloadText(payload: unknown): string {
  if (payload === null || typeof payload !== 'object' || !('text' in payload)) return ''
  const text = payload.text
  return typeof text === 'string' ? text : String(text ?? '')
}

export function labelOf(reader: MessageReader, s: SessionInfo): string {
  if (!/^This session is being continued|^Caveat: The messages below/i.test(s.name)) return s.name
  const rows = reader.loadMessages(s.id, 100)
  for (const r of rows) {
    if (r.kind !== 'text' || r.role !== 'user') continue
    const t = payloadText(r.payload).trim()
    if (!t || /^This session is being continued|^Caveat:/i.test(t)) continue
    return `${oneLineText(t, 60)} (resumed session)`
  }
  return `${s.name.slice(0, 40)}…`
}

export function contextAt(
  reader: MessageReader,
  sessionId: string,
  seq: number,
  predecessor = false,
): string {
  const before = reader.loadMessages(sessionId, CONTEXT_SPAN_MSGS, seq + 1)
  const after = reader.loadMessagesFrom(sessionId, seq, CONTEXT_SPAN_MSGS)
  const nearFirst: StoredMessage[] = []
  const b = [...before].reverse()
  for (let i = 0; i < Math.max(b.length, after.length); i++) {
    if (b[i]) nearFirst.push(b[i]!)
    if (after[i]) nearFirst.push(after[i]!)
  }
  let budget = CONTEXT_CHARS
  const chosen: StoredMessage[] = []
  for (const r of nearFirst) {
    if (r.kind !== 'text') continue
    const t = payloadText(r.payload).slice(0, CONTEXT_MSG_CHARS)
    if (!t) continue
    if (budget < t.length) break
    budget -= t.length
    chosen.push(r)
  }
  chosen.sort((x, y) => x.seq - y.seq)
  const parts: string[] = []
  for (const r of chosen) {
    const t = payloadText(r.payload).slice(0, CONTEXT_MSG_CHARS)
    const author = authorOf(r.payload)
    const who =
      r.role !== 'user' ? (predecessor ? 'predecessor' : 'agent')
      : author.kind === 'person' ? (predecessor ? 'person, to the predecessor' : 'person')
      : `${author.kind === 'app' ? 'mini app' : author.kind} ${JSON.stringify(author.name)}`
    parts.push(`[${who}${neverReachedTheAgent(r.payload) ? ', not delivered' : ''}] ${indentedLines(t)}`)
  }
  return parts.join('\n')
}

export function progressOf(reader: MessageReader, sessionId: string, now = Date.now()): TurnProgress | undefined {
  const last = reader.loadMessages(sessionId, 1).at(-1)
  if (!last) return undefined
  const ms = Math.max(0, now - last.ts)
  const summary = (last.payload as { summary?: { title?: unknown; tool?: unknown } } | null)?.summary
  const lastStep =
    last.kind === 'tool_call' && typeof summary?.title === 'string' ? `${typeof summary.tool === 'string' ? summary.tool : 'tool'}: ${summary.title.split('\n')[0]!.slice(0, 100)}`
    : last.kind === 'tool_result' ? 'a tool call returned'
    : last.kind === 'reasoning' ? 'thinking'
    : last.kind === 'text' && last.role === 'assistant' ? 'writing'
    : last.kind === 'text' && last.role === 'user' ? 'took in a message'
    : undefined
  return { quietFor: durationText(ms), ...(lastStep ? { lastStep } : {}) }
}

export function lastActiveOf(reader: MessageReader, sessionId: string): string | undefined {
  const rows = reader.loadMessages(sessionId, 1)
  const ts = rows[rows.length - 1]?.ts
  return ts ? new Date(ts).toISOString().slice(0, 16).replace('T', ' ') : undefined
}

export function timeOf(reader: MessageReader, sessionId: string, seq: number): string | undefined {
  const rows = reader.loadMessages(sessionId, 1, seq + 1)
  const ts = rows[0]?.ts
  return ts ? new Date(ts).toISOString().slice(0, 16).replace('T', ' ') : undefined
}

export function previewOf(reader: MessageReader, sessionId: string, maxChars = 120): string {
  const rows = reader.loadMessages(sessionId, 30)
  const text = lastResponse(rows)
  if (text) return clipPreview(text, maxChars)
  if (rows.some((x) => x.role === 'assistant')) return ''
  for (let i = rows.length - 1; i >= 0; i--) {
    const title = str(asObj(asObj(rows[i]!.payload).summary).title)
    if (rows[i]!.kind === 'tool_call' && title) return title.slice(0, maxChars)
  }
  return ''
}

export function assistantMemory(reader: MessageReader, sessionId: string, beforeSeq: number): string {
  const rows = reader.loadMessages(sessionId, MEMORY_MESSAGES, beforeSeq)
  const lines: string[] = []
  for (const m of rows) {
    if (m.kind !== 'text') continue
    if (m.role !== 'user' && m.role !== 'assistant') continue
    if (m.role === 'user' && authorOf(m.payload).kind !== 'person') continue
    if (payloadHasFrom(m.payload) || neverReachedTheAgent(m.payload)) continue
    const text = payloadText(m.payload).trim()
    if (!text) continue
    lines.push(`${m.role === 'user' ? 'Person' : 'Me'}: ${indentedLines(text.slice(0, MEMORY_LINE_CHARS))}`)
  }
  if (lines.length === 0) return ''
  return [
    '',
    '# Past conversation (before this process started)',
    "A summary pulled from Centralu's record. The context disappeared when the tool changed, but the conversation continues —",
    'do not act like this is a first meeting; look further with recall if needed.',
    ...lines,
  ].join('\n')
}
