import type { StoredMessage } from '@cc/protocol'
import { asObj } from '../kernel/json-value.js'

function isNote(m: StoredMessage): boolean {
  if (m.role !== 'user' || m.kind !== 'text') return false
  const p = asObj(m.payload)
  return !!(p.from || p.fromApp || p.fromScript)
}

export function turnAnswer(messages: readonly StoredMessage[], opts: AnswerOpts = {}): string {
  return answerRows(messages, opts)
    .map((m) => String((m.payload as { text?: unknown }).text ?? ''))
    .join('\n\n')
    .trim()
}

export function turnAnswerSeq(messages: readonly StoredMessage[], opts: AnswerOpts = {}): number | null {
  return answerRows(messages, opts)[0]?.seq ?? null
}

type AnswerOpts = { afterSeq?: number; acrossNotes?: boolean }

function answerRows(messages: readonly StoredMessage[], opts: AnswerOpts): StoredMessage[] {
  const rows: StoredMessage[] = []
  let callAfter = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (opts.afterSeq !== undefined && m.seq <= opts.afterSeq) break
    if ((m.role === 'assistant' && m.kind === 'reasoning') || (m.kind === 'tool_result' && rows.length === 0)) continue
    if (m.kind === 'tool_call' && rows.length === 0) {
      callAfter ||= m.seq
      continue
    }
    if (m.role === 'assistant' && m.kind === 'text') {
      if (callAfter > grewAfter(m)) break
      callAfter = 0
      rows.unshift(m)
      continue
    }
    if (opts.acrossNotes && isNote(m)) continue
    break
  }
  return rows
}

function grewAfter(m: StoredMessage): number {
  const v = asObj(m.payload).grewAfter
  return typeof v === 'number' ? v : 0
}

export type TurnRows = { after: number; through?: number }

function responseRows(messages: readonly StoredMessage[], turn: TurnRows | undefined): readonly StoredMessage[] {
  const rows = turn === undefined ? messages : messages.filter((m) => m.seq > turn.after && (turn.through === undefined || m.seq <= turn.through))
  let end = rows.length
  while (end > 0 && !(rows[end - 1]!.role === 'assistant' && rows[end - 1]!.kind === 'text')) end--
  return rows.slice(0, end)
}

export function lastResponseSeq(messages: readonly StoredMessage[], turn?: TurnRows): number | null {
  return turnAnswerSeq(responseRows(messages, turn), turn === undefined ? {} : { acrossNotes: true })
}

export function lastResponse(messages: readonly StoredMessage[], turn?: TurnRows): string {
  return turnAnswer(responseRows(messages, turn), turn === undefined ? {} : { acrossNotes: true })
}

export function clipPreview(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}
