import type { z } from 'zod'
import { oneLineText } from '@cc/protocol'
import type { AppToolResult, AppToolSpec, ToolOutput } from '../adapters/contract.js'

/** What a module's command answers (machines, preferences, trust, archive, housekeeping, app upkeep): what it did, or why not */
export type FlowAnswer = { ok: true; text: string } | { ok: false; error: string }

/**
 * A name as one quoted line for a card the person reads before deleting or a line the model reads (#1219): every control and
 * format character (bidi overrides, zero-width ones, C1 controls) is written as an escape, which `trustedJsonText` leaves alone.
 * Whole unless a caller names a `max` it needs (owner 12-05 Q5: no cap nobody stated).
 */
export function plainQuoted(value: string, max = Infinity): string {
  const cut = value.length > max ? `${value.slice(0, max)}…` : value
  return JSON.stringify(cut).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => {
    const code = c.codePointAt(0) ?? 0
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** A card that closed unanswered (its window went, or it was withdrawn), and what was therefore not done */
export const cardWithdrawn = (notDone: string, card = 'The card'): string => `${card} was withdrawn before the person answered, so ${notDone}.`

/** A card the person denied: what therefore stayed as it was (`so`), and not to ask again */
export const cardDenied = (so?: string): string => `The person did not approve it${so ? `, so ${so}` : ''}. Do not ask again unless they tell you to.`

/** The same for a question to the person that closed unanswered (a consent to reach, to start, to relaunch) */
export const questionWithdrawn = (notDone: string): string => `The question to the person was withdrawn before they answered, so ${notDone}.`

/** A sentence to go inside another, without its own full stop */
export const withoutStop = (text: string): string => text.trim().replace(/\.+$/, '')

export const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A schema's complaints, one per argument, the same way for a tool, a command run through centralu_run and an app's tool (#2231) */
export function issuesText(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`).join('; ')
}

/** The first line of an app author's text, on one line */
const authorLine = (text: string | undefined): string => oneLineText((text ?? '').split('\n')[0]?.trim() ?? '', 200)

/** An app tool's arguments as the description writes an action's: `{pr, base?}` (W24) */
function argsOf(t: AppToolSpec): string {
  const props = t.inputSchema.properties
  const required = new Set(Array.isArray(t.inputSchema.required) ? t.inputSchema.required.filter((r): r is string => typeof r === 'string') : [])
  const names = props && typeof props === 'object' && !Array.isArray(props) ? Object.keys(props).map((k) => (required.has(k) ? k : `${k}?`)) : []
  return names.length ? ` {${names.join(', ')}}` : ''
}

/** `app find` with an app: one line per tool, its arguments and the first line of its description (W24) */
export function appToolsText(app: string, tools: readonly AppToolSpec[]): string {
  if (!tools.length) return `${app} lists no tools yet.`
  return tools.map((t) => `- ${t.name}${argsOf(t)}: ${authorLine(t.description)}`).join('\n')
}

/** An app's own result as a tool's answer (#2231): its content and structured part as the app gave them, its text joined for a path that reads text only */
export function toolOutputOf(r: AppToolResult): ToolOutput {
  const text = r.content
    .map((c) => (typeof c === 'object' && c !== null && 'type' in c && c.type === 'text' && 'text' in c && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n')
  return { text, content: r.content, isError: r.isError === true, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) }
}

/** A Centralu that is going away just now, here (`Centralu`) or on a machine; no full stop, so a sentence can end on it */
export const quittingNow = (centralu = 'Centralu'): string => `${centralu} is restarting or quitting; try again once it is back`

/** No agent CLI to start a session with, as the window, an app and an agent read it */
export const NO_AGENT_ADAPTER = 'No agent adapter is available. Install and configure an agent CLI before starting an agent.'
