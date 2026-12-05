import { createListeners } from '@cc/common'
import { errorMessage } from '@cc/protocol'

/** `arrived`: the message itself is new, not a change to one already stored (what the person's OS notification is raised for, #1630) */
export type MailChange = { messageId: string; rootId: string; recipients: string[]; arrived?: true }

/**
 * The mailbox's units of work and who hears them (`Mailbox.onChange`): what a unit queued goes out once it has committed, one change
 * per message, and is dropped if it did not. A listener that throws is said on stderr
 */
export class MailChanges {
  private readonly listeners = createListeners<MailChange>((e) => console.error(`[mail] a listener failed: ${errorMessage(e)}`))
  private queued: MailChange[] = []
  private running = false

  constructor(private readonly transaction: <T>(fn: () => T) => T) {}

  onChange(listener: (c: MailChange) => void): () => void {
    return this.listeners.add(listener)
  }

  /** Heard at once, outside any unit */
  emit(c: MailChange): void {
    this.listeners.emit(c)
  }

  /** For the unit running now */
  queue(c: MailChange): void {
    this.queued.push(c)
  }

  /** One unit of work; one inside another is part of it */
  run<T>(fn: () => T): T {
    if (this.running) return fn()
    this.running = true
    this.queued = []
    let result: T
    try {
      result = this.transaction(fn)
    } catch (e) {
      this.queued = []
      throw e
    } finally {
      this.running = false
    }
    const merged = new Map<string, MailChange>()
    for (const c of this.queued) {
      const kept = merged.get(c.messageId)
      merged.set(c.messageId, kept ? { ...kept, ...c, recipients: [...new Set([...kept.recipients, ...c.recipients])], ...(kept.arrived ? { arrived: true } : {}) } : c)
    }
    this.queued = []
    for (const c of merged.values()) this.listeners.emit(c)
    return result
  }
}
