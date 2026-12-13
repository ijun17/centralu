import type { EventSink } from '../contract.js'
import { childSteps, CodexChildTracker, launchOf } from './child-tracker.js'

const UNLINKED_CAP = 2_000

export class CodexChildThreads {
  private childCalls = new Map<string, string>()
  private unlinked = new Map<string, { method: string; params?: unknown }[]>()
  private unlinkedCount = 0
  readonly children: CodexChildTracker

  constructor(private readonly host: { readonly sessionId: string; emit: EventSink }) {
    this.children = new CodexChildTracker(host.sessionId)
  }

  onChildNotification(thread: string, n: { method: string; params?: unknown }): void {
    if (n.method !== 'item/started' && n.method !== 'item/completed') return
    const call = this.childCalls.get(thread)
    if (call) {
      for (const e of childSteps(this.host.sessionId, call, n)) this.host.emit(e)
      return
    }
    if (this.unlinkedCount >= UNLINKED_CAP) return
    this.unlinked.set(thread, [...(this.unlinked.get(thread) ?? []), n])
    this.unlinkedCount += 1
  }

  noteSpawn(n: { method: string; params?: unknown }): void {
    const launch = launchOf(n)
    if (!launch) return
    for (const thread of launch.threads) {
      if (this.childCalls.has(thread)) continue
      this.childCalls.set(thread, launch.callId)
      for (const e of this.children.link(thread, launch.callId, launch.description)) this.host.emit(e)
      const held = this.unlinked.get(thread) ?? []
      this.unlinked.delete(thread)
      this.unlinkedCount -= held.length
      for (const early of held) this.onChildNotification(thread, early)
    }
  }

  noteTurnEnd(n: { method: string; params?: unknown }): void {
    if (n.method === 'turn/completed' && this.unlinked.size > 0) {
      console.error(`[codex] ${this.host.sessionId.slice(0, 8)} let go of ${this.unlinkedCount} items from ${this.unlinked.size} threads no launch call named`)
      this.unlinked.clear()
      this.unlinkedCount = 0
    }
  }
}
