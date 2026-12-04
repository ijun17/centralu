import type { z } from 'zod'
import { oneLineText } from '@cc/protocol'
import type { AppToolResult, AppToolSpec } from '../adapters/contract.js'
import type { ToolOutput } from '../apps/contract.js'
import { call } from '../call-shape.js'
import { shortId } from '../session-ref.js'


/**
 * A name as one quoted line for a card the person reads before deleting or a line the model reads (#1219): every control and
 * format character (bidi overrides, zero-width ones, C1 controls) is written as an escape, which `trustedJsonText` leaves alone.
 * Cut to `max` characters.
 */
export function plainQuoted(value: string, max = 60): string {
  const cut = value.length > max ? `${value.slice(0, max)}…` : value
  return JSON.stringify(cut).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => {
    const code = c.codePointAt(0)!
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/**
 * Said wherever a child's answer reaches its parent (#690): a parent left fourteen used children in the person's list.
 * In the answer rather than a description, which rides in every request, so it is read when the result is used.
 */
export function cleanUpLine(sessionId: string): string {
  return `Archive it once its answer is used: ${call('sessions', 'archive', { sessionId: shortId(sessionId) })}. Keep it only if more work on the same thing is coming soon, and archive it when that is done. Work not on the trunk is kept in the session archive.`
}

/** A card that closed unanswered (its window went, or it was withdrawn), and what was therefore not done */
export const cardWithdrawn = (notDone: string, card = 'The card'): string => `${card} was withdrawn before the person answered, so ${notDone}.`

/** The same for a question to the person that closed unanswered (a consent to reach, to start, to relaunch) */
export const questionWithdrawn = (notDone: string): string => `The question to the person was withdrawn before they answered, so ${notDone}.`

/** A card allowed after what it would change was removed: nothing done, `notDone` saying what */
export const removedWhileCardStood = (what: string, notDone: string): string => `${what} was removed while the card stood, so nothing was ${notDone}.`

/** A card answered after what it named went away by other means */
export const goneWhileCardStood = (what: string): string => `${what} was already gone while the card stood; nothing more was done.`

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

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
