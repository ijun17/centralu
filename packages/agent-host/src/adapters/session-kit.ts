import { randomUUID } from 'node:crypto'
import { STOP_NOT_CONFIRMED_LABEL, type Attachment, type NormalizedEvent } from '@cc/protocol'
import { withAttachmentPaths, type InputOrigin } from './contract.js'

let notices = 0

export function adapterNotice(sessionId: string, text: string): NormalizedEvent {
  return { type: 'message_delta', sessionId, role: 'assistant', messageId: `centralu-notice-${++notices}`, text }
}

export type PersonsWords = { readonly words?: string }

export function personsWords(text: string, opts: { origin?: InputOrigin; words?: string; attachments?: readonly Attachment[] } = {}): PersonsWords {
  const words = opts.words ?? (opts.origin?.kind === 'human' ? text : undefined)
  return words === undefined ? {} : { words: withAttachmentPaths(words, opts.attachments) }
}

export function undeliveredText(count: number, when: string): string {
  return `${count} message(s) ${when} and were not delivered — please resend`
}

export function undeliveredError(sessionId: string, count: number, when: string): NormalizedEvent {
  return { type: 'error', sessionId, error: { code: 'internal', message: undeliveredText(count, when), retryable: false } }
}

export function undeliveredNotice(sessionId: string, count: number, when: string, mine: readonly string[], closed = false): NormalizedEvent | null {
  if (count === 0) return null
  const text = undeliveredText(count, when)
  const back = mine.map((m) => m.replace(/^\n+/, '')).filter((m) => m !== '')
  return { type: 'notice', sessionId, level: 'warning', text, ...(back.length > 0 ? { undelivered: back, ...(closed ? { closed } : {}) } : {}) }
}

export function stopUndelivered(sessionId: string, count: number, mine: readonly string[]): NormalizedEvent | null {
  return undeliveredNotice(sessionId, count, 'were still queued when the turn stopped', mine)
}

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
    return [...this.cards].filter(([id, card]) => !match || match(card, id)).map(([id]) => id)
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
