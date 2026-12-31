import { randomUUID } from 'node:crypto'
import { asObj, str } from '../kernel/json-value.js'
import { textHead } from '../kernel/quoting.js'
import { STOP_NOT_CONFIRMED_LABEL, type NormalizedEvent } from '@cc/protocol'

let notices = 0

export function adapterNotice(sessionId: string, text: string): NormalizedEvent {
  return { type: 'message_delta', sessionId, role: 'assistant', messageId: `centralu-notice-${++notices}`, text }
}

export function undeliveredNotice(sessionId: string, count: number, when: string, mine: readonly string[], closed = false): NormalizedEvent | null {
  if (count === 0) return null
  const text = `${count} message(s) ${when} and were not delivered — please resend`
  const back = mine.map((m) => m.replace(/^\n+/, '')).filter((m) => m !== '')
  return { type: 'notice', sessionId, level: 'warning', text, ...(back.length > 0 ? { undelivered: back, ...(closed ? { closed } : {}) } : {}) }
}

export const NOTE_STOPPED = 'The parent note was stopped before it finished'
export const QUEUED_AT_STOP = 'were still queued when the turn stopped'
export const QUEUED_AT_CLOSE = 'were still queued when the session closed'
export const noTurnFrom = (label: string): string => `got no turn from ${label}`

export const isCommand = (input: string): boolean => /^\/[\w:.-]+(\s|$)/.test(input)

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

export const runsShell = (tool: string): boolean => SHELL_TOOLS.has(tool)

export function askRefused(sessionId: string, agent: string, asked: string, params: unknown): NormalizedEvent {
  const { reason, message, command, questions } = asObj(params)
  const said = [reason, message, command, ...(Array.isArray(questions) ? questions.map((q) => asObj(q).question) : [])].map((word) => str(word)).filter(Boolean).join(' ')
  const text = `${agent} ${asked}. Centralu cannot show this request, so it was refused.${said ? ` The request said: "${said}"` : ''}`
  return { type: 'notice', sessionId, level: 'warning', text: textHead(text, 2000), from: agent, label: `${asked}, refused`, oncePerSession: !said }
}

export const askedMcpInput = (server: unknown): string => `asked for input for the MCP server "${str(server)}"`

export class PendingCards<T> {
  private readonly cards = new Map<string, T>()

  get size(): number {
    return this.cards.size
  }

  set(requestId: string, card: T): void {
    this.cards.set(requestId, card)
  }

  take(requestId: string): T | undefined {
    const card = this.cards.get(requestId)
    this.cards.delete(requestId)
    return card
  }

  ids(match?: (card: T, requestId: string) => boolean): string[] {
    return [...this.cards].filter(([id, card]) => !match || match(card, id)).map(([id]) => id).reverse()
  }

  release(close: (requestId: string, card: T) => void, match?: (card: T, requestId: string) => boolean): void {
    for (const id of this.ids(match)) {
      const card = this.take(id)
      if (card !== undefined) close(id, card)
    }
  }
}

export function couldNotStop(sessionId: string, err: Error): NormalizedEvent {
  return { type: 'error', sessionId, error: { code: 'internal', message: `Could not stop: ${err.message}`, retryable: true } }
}

export function stopNotConfirmed(sessionId: string, text: string): NormalizedEvent {
  return { type: 'notice', sessionId, level: 'warning', text, from: 'Centralu', label: STOP_NOT_CONFIRMED_LABEL }
}

export const stopNotEnded = (sessionId: string, label: string) => stopNotConfirmed(sessionId, `${label} has not confirmed the stop; the turn may still be running.`)

export class CardIds {
  private counter = 0
  private readonly tag = randomUUID().slice(0, 8)

  next(prefix: string): string {
    return `${prefix}-${this.tag}-${++this.counter}`
  }
}
