import type { StoredMessage } from '@cc/protocol'
import { asObj, isFilled, str } from '../kernel/json-value.js'
import { authorOf, payloadText } from './transcript-view.js'
import type { SessionTexts } from './session-texts.js'
import type { SessionReadOpts } from './ports.js'

const LINE_MAX_CHARS = 2000
const LINE_WINDOW_CHARS = 8000

const READ_BUDGET_CHARS = 12_000
const READ_BUDGET_MIN = 2000
const READ_BUDGET_MAX = 40_000

export type ToolLines = 'none' | 'titles' | 'full'
export const toolLinesOf = (tools: boolean | ToolLines | undefined): ToolLines => (tools === true ? 'full' : tools === false || tools === undefined ? 'titles' : tools)
export const readArgsOf = (o: SessionReadOpts) =>
  [
    o.turns === undefined ? undefined : o.turns * 2,
    {
      tools: toolLinesOf(o.full === true),
      ...(o.around !== undefined ? { around: o.around } : {}),
      ...(o.before !== undefined ? { before: o.before } : {}),
      ...(o.from !== undefined ? { from: o.from } : {}),
    },
  ] as const
export const budgetOf = (maxChars: number | undefined): number => Math.min(READ_BUDGET_MAX, Math.max(READ_BUDGET_MIN, Math.floor(maxChars ?? READ_BUDGET_CHARS)))

export type SessionLine = { seq: number; fields: Record<string, unknown> }

function byWhom(payload: unknown): Record<string, string> {
  const author = authorOf(payload)
  return author.kind === 'session' ? { from: author.name } : author.kind === 'app' ? { fromApp: author.name } : author.kind === 'script' ? { fromScript: author.name } : {}
}

const stamp = (ts: number) => new Date(ts).toISOString().slice(0, 16).replace('T', ' ')

export function sessionLines(rows: readonly StoredMessage[], opts: { tools?: boolean | ToolLines } = {}): SessionLine[] {
  const lines: SessionLine[] = []
  const tools = toolLinesOf(opts.tools)
  let afterLeftOutTool = false
  for (const r of rows) {
    const { summary, undelivered } = asObj(r.payload)
    const { tool, title: whole } = asObj(summary)
    const title = str(whole)
    if (r.kind === 'text' && r.role === 'assistant') {
      const text = payloadText(r.payload)
      const last = lines[lines.length - 1]
      if (last && last.fields.role === 'assistant' && !afterLeftOutTool) {
        const before = String(last.fields.text ?? '')
        last.fields.text = before ? `${before}\n\n${text}` : text
      } else {
        lines.push({ seq: r.seq, fields: { ts: stamp(r.ts), role: 'assistant', text } })
      }
      afterLeftOutTool = false
    } else if (r.kind === 'text') {
      lines.push({ seq: r.seq, fields: { ts: stamp(r.ts), role: 'user', ...byWhom(r.payload), ...(undelivered === true ? { note: 'not delivered' } : {}), text: payloadText(r.payload) } })
    } else if (r.role === 'system' && (r.payload as { type?: unknown } | null)?.type === 'error') {
      const error = (r.payload as { error?: { message?: unknown } }).error
      lines.push({ seq: r.seq, fields: { ts: stamp(r.ts), role: 'error', text: String(error?.message ?? '') } })
    } else if (r.kind === 'marker' && Array.isArray(undelivered)) {
      lines.push({ seq: r.seq, fields: { ts: stamp(r.ts), role: 'notice', text: [payloadText(r.payload), ...undelivered.filter(isFilled)].join('\n') } })
    } else if (r.kind === 'tool_call' && title && tools === 'none') {
      afterLeftOutTool = true
    } else if (r.kind === 'tool_call' && title) {
      lines.push({ seq: r.seq, fields: { ts: stamp(r.ts), role: 'tool', tool: str(tool, '?'), title: tools === 'full' ? title : title.split('\n')[0]!.slice(0, 100) } })
    }
  }
  return lines
}

export function lineText(line: SessionLine, texts: ReadTexts, max = LINE_MAX_CHARS): string {
  const key = typeof line.fields.text === 'string' ? 'text' : typeof line.fields.title === 'string' ? 'title' : null
  if (!key) return JSON.stringify(line.fields)
  const whole = line.fields[key] as string
  if (whole.length <= max) return JSON.stringify(line.fields)
  return JSON.stringify({ ...line.fields, [key]: whole.slice(0, max), shown: texts.lineShown(0, max, whole.length) })
}

export const lineCutOf = (maxChars: number): number => Math.min(LINE_WINDOW_CHARS, Math.max(LINE_MAX_CHARS, Math.floor(maxChars / 6)))

type Window = { lo: number; hi: number }

function pick(texts: readonly string[], start: number, sides: 'older' | 'both' | 'newer', budget: number): Window {
  const w = { lo: start, hi: start }
  let size = (texts[start]?.length ?? 0) + 1
  const take = (older: boolean): boolean => {
    const at = older ? w.lo - 1 : w.hi + 1
    const text = texts[at]
    if (text === undefined || size + text.length + 1 > budget) return false
    size += text.length + 1
    if (older) w.lo = at
    else w.hi = at
    return true
  }
  for (let older = sides !== 'newer'; take(older) || (sides === 'both' && take(!older)); ) if (sides === 'both') older = !older
  return w
}

function fitWith(texts: readonly string[], start: number, sides: 'older' | 'both' | 'newer', maxChars: number, notes: (w: Window) => { older?: string; newer?: string }): string[] {
  if (texts.length === 0) return []
  let budget = maxChars
  for (;;) {
    const w = pick(texts, start, sides, budget)
    const n = notes(w)
    const out = [...(n.older ? [n.older] : []), ...texts.slice(w.lo, w.hi + 1), ...(n.newer ? [n.newer] : [])]
    const total = out.reduce((sum, t) => sum + t.length + 1, 0)
    if (total <= maxChars || w.lo === w.hi) return out
    budget -= total - maxChars
  }
}

export type Fill = 'back' | 'forward' | { around: number }

export type ReadTexts = Pick<SessionTexts, 'lineShown' | 'readStopped'>

export type ReadOn = { viaHub?: boolean }

export function fitLines(lines: readonly SessionLine[], fill: Fill, maxChars: number, texts: ReadTexts, readOn: ReadOn = {}): string[] {
  const cut = lineCutOf(maxChars)
  const shown = lines.map((l) => lineText(l, texts, cut))
  const note = (count: number, side: 'older' | 'newer', seq: number) =>
    JSON.stringify({ note: texts.readStopped({ budget: maxChars, count, side, seq, viaHub: readOn.viaHub === true }) })
  const start = fill === 'back' ? lines.length - 1 : fill === 'forward' ? 0 : fill.around
  const sides = fill === 'back' ? 'older' : fill === 'forward' ? 'newer' : 'both'
  return fitWith(shown, start, sides, maxChars, (w) => ({
    ...(w.lo > 0 ? { older: note(w.lo, 'older', lines[w.lo]?.seq ?? 0) } : {}),
    ...(w.hi < lines.length - 1 ? { newer: note(lines.length - 1 - w.hi, 'newer', lines[w.hi + 1]?.seq ?? 0) } : {}),
  }))
}

const isNote = (line: string | undefined): boolean => line?.startsWith('{"note":') === true

export function fitMachineLines(lines: readonly string[], maxChars: number, center: number | null, texts: Pick<SessionTexts, 'machineReadStopped'>): string[] {
  if (lines.reduce((sum, l) => sum + l.length + 1, 0) <= maxChars) return [...lines]
  const head = isNote(lines[0]) ? lines.slice(0, 1) : []
  const tail = lines.length > head.length && isNote(lines[lines.length - 1]) ? lines.slice(-1) : []
  const body = lines.slice(head.length, lines.length - tail.length)
  const room = maxChars - [...head, ...tail].reduce((sum, l) => sum + l.length + 1, 0)
  const start = center === null ? body.length - 1 : Math.max(0, Math.min(center - head.length, body.length - 1))
  const note = (count: number, side: 'older' | 'newer') => JSON.stringify({ note: texts.machineReadStopped({ budget: maxChars, count, side }) })
  const out = fitWith(body, start, center === null ? 'older' : 'both', Math.max(room, 1), (w) => ({
    ...(w.lo > 0 ? { older: note(w.lo, 'older') } : {}),
    ...(w.hi < body.length - 1 ? { newer: note(body.length - 1 - w.hi, 'newer') } : {}),
  }))
  return [...head, ...out, ...tail]
}

export function asPredecessor(lines: readonly SessionLine[], sessionId: string): SessionLine[] {
  return lines.map((l) => {
    const { ts, role, ...rest } = l.fields
    return { seq: l.seq, fields: { ts, role: role === 'assistant' ? 'predecessor' : role, predecessor: sessionId, ...rest } }
  })
}
