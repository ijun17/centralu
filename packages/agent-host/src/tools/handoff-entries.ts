import { withAttachmentPaths, type StoredMessage } from '@cc/protocol'
import { z } from 'zod'
import { scriptLabel } from '../transport/script-label.js'
import { num, textHead } from '../kernel/quoting.js'
import { asObj, isFilled, str, trustedJsonText } from '../kernel/json-value.js'

export const RESULT_HEAD = 500
const TOUCHED_MAX = 60
const distinct = (xs: string[]) => [...new Set(xs)]

export type ToolEntry = {
  kind: 'tool'
  seq: number
  tool: string
  title: string
  paths: string[]
  ok: boolean | null
  result: string
}
export type TextEntry = { kind: 'text'; seq: number; text: string; report?: string; picture?: true }
export type Entry = ToolEntry | TextEntry

const text = z.string().optional().catch(undefined)
const RowPayload = z.object({
  text,
  path: text,
  name: text,
  note: text,
  attachments: z.array(z.object({ path: z.string() })).optional().catch(undefined),
  callId: text,
  ok: z.boolean().optional().catch(undefined),
  summary: z.unknown().optional(),
  from: z.object({ sessionId: text, name: text }).optional().catch(undefined),
  fromApp: z.object({ appId: text, name: text }).optional().catch(undefined),
  fromScript: z.object({ credential: text }).optional().catch(undefined),
  undelivered: z.literal(true).optional().catch(undefined),
}).catch({})

export function toEntries(rows: StoredMessage[]): Entry[] {
  const out: Entry[] = []
  const byCall = new Map<string, ToolEntry>()
  for (const r of rows) {
    const p = RowPayload.parse(r.payload)
    if (r.kind === 'text') {
      const text = withAttachmentPaths(p.text ?? '', p.attachments).trim()
      if (!text) continue
      out.push({
        kind: 'text',
        seq: r.seq,
        text: r.role === 'user' ? userLine(p, text) : `[${r.role}] ${hang(text)}`,
        ...(r.role === 'assistant' ? { report: text } : {}),
      })
    } else if (r.kind === 'image') {
      const kept = p.note ? `, not kept: ${escapedLine(p.note)}` : p.path ? `: ${escapedLine(p.name ?? p.path)}` : ', not kept'
      out.push({ kind: 'text', seq: r.seq, text: `[agent] (a picture from its work${kept})`, picture: true })
    } else if (r.kind === 'tool_call') {
      const s = asObj(p.summary)
      const e: ToolEntry = {
        kind: 'tool',
        seq: r.seq,
        tool: str(s.tool, '?'),
        title: str(s.title),
        paths: Array.isArray(s.paths) ? s.paths.filter(isFilled) : [],
        ok: null,
        result: '',
      }
      out.push(e)
      if (p.callId) byCall.set(p.callId, e)
    } else if (r.kind === 'tool_result') {
      const call = p.callId ? byCall.get(p.callId) : undefined
      if (call) {
        call.ok = p.ok !== false
        call.result = typeof p.summary === 'string' ? p.summary.trim() : ''
      }
    }
  }
  return out
}

function userLine(p: { from?: { sessionId?: string; name?: string }; fromApp?: { appId?: string; name?: string }; fromScript?: { credential?: string }; undelivered?: true }, text: string): string {
  const fate = p.undelivered ? ', not delivered' : ''
  if (p.fromScript) return `[from the script ${trustedJsonText(scriptLabel(p.fromScript.credential ?? ''))}, not the person${fate}; its text as JSON] ${trustedJsonText(text)}`
  if (p.fromApp) return `[from the mini app ${trustedJsonText(p.fromApp.name ?? p.fromApp.appId ?? '?')}, not the person${fate}; its text as JSON] ${trustedJsonText(text)}`
  if (p.from) return `[from the session ${trustedJsonText(p.from.name ?? '?')} (${p.from.sessionId ?? '?'}), not the person; its text as JSON] ${trustedJsonText(text)}`
  return `[user${fate}] ${hang(text)}`
}

const hang = (s: string) => s.replace(/\r\n?|\n|\u2028|\u2029/g, '\n    ')

export const escapedLine = (s: string) => trustedJsonText(s).slice(1, -1)

export const isTool = (e: Entry): e is ToolEntry => e.kind === 'tool'

export const toolLine = (e: ToolEntry) =>
  `[${e.seq}] ${escapedLine(e.tool)}${e.title ? ` ${escapedLine(e.title)}` : ''}${e.ok == null ? '' : e.ok ? ' (ok)' : ' (failed)'}`

export const indent = (s: string) => s.replace(/^/gm, '    ')

export function collapsedLine(list: ToolEntry[]): string {
  const counts = new Map<string, number>()
  for (const e of list) counts.set(e.tool, (counts.get(e.tool) ?? 0) + 1)
  const kinds = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, n]) => `${escapedLine(t)} ×${num(n)}`)
    .join(', ')
  const paths = distinct(list.flatMap((e) => e.paths)).slice(0, TOUCHED_MAX)
  const where = paths.length ? ` — ${paths.map(escapedLine).join(', ')}` : ''
  return `[${list.at(0)?.seq ?? '?'}–${list.at(-1)?.seq ?? '?'}] ${num(list.length)} earlier tool calls (${kinds})${where}`
}

export function touchedPaths(entries: Entry[]): string[] {
  const seen: string[] = []
  for (let i = entries.length - 1; i >= 0 && seen.length < TOUCHED_MAX; i--) {
    const e = entries[i]
    if (!e || !isTool(e)) continue
    for (const p of e.paths) if (!seen.includes(p)) seen.push(p)
  }
  return seen.slice(0, TOUCHED_MAX)
}

export function endingReplies(entries: Entry[]): { seq: number; text: string }[] {
  const out: { seq: number; text: string }[] = []
  let last: { seq: number; text: string } | null = null
  for (const e of entries) {
    if (isTool(e)) last = null
    else if (e.picture) continue
    else if (e.report !== undefined) last = { seq: e.seq, text: e.report }
    else {
      if (last) out.push(last)
      last = null
    }
  }
  if (last) out.push(last)
  return out
}

export const resultHead = (result: string): string => textHead(result, RESULT_HEAD, ' — re-run it to see the rest')
