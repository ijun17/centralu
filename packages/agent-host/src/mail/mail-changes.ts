import { createListeners } from '@cc/common'
import { errorMessage } from '@cc/protocol'

export type MailChange = { messageId: string; rootId: string; recipients: string[]; arrived?: true }

export class MailChanges {
  private readonly listeners = createListeners<MailChange>((e) => console.error(`[mail] a listener failed: ${errorMessage(e)}`))
  private queued: MailChange[] = []
  private running = false

  constructor(private readonly transaction: <T>(fn: () => T) => T) {}

  onChange(listener: (c: MailChange) => void): () => void {
    return this.listeners.add(listener)
  }

  emit(c: MailChange): void {
    this.listeners.emit(c)
  }

  queue(c: MailChange): void {
    this.queued.push(c)
  }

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
