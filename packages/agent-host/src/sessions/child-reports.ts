import { workTasks, type BackgroundTask } from '@cc/protocol'
import type { DelegationHost } from './delegation-flow.js'
import { labelOf } from './transcript-view.js'

/** The sender Centralu's own words to a session are recorded under in its conversation (#673): like `HUB_SENDER`, no session's id */
const HOST_SENDER = '_centralu'
/**
 * What a child's reports reach of the session manager (#428), typed as the manager declares each member. The manager
 * builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type ChildReportsHost = Pick<DelegationHost, 'deliver' | 'disposing' | 'meta' | 'store'> & {
    /** Centralu's own word as a notice in the session's mail (`MailSessionsView.mailNotice`): false when its seat cannot read mail */
    mailNotice(sessionId: string, body: string, dedupeKey: string): boolean
  }

/** Centralu's own word to a session, the one guarded way of telling a session anything; what it reaches of the manager is `ChildReportsHost` */
export class ChildReports {
  constructor(private readonly host: ChildReportsHost) {}
  /** The background work the session's tool lists as running, which a turn ending now does not end (#721). A timer the tool holds (`/loop`, a scheduled prompt) is not work: a report is not held for it, or a loop would hold it for good */
  ownTasksRunning(sessionId: string): BackgroundTask[] {
    const m = this.host.meta.get(sessionId)
    return m ? workTasks(m.backgroundTasks) : []
  }
  /** A session as Centralu's word names it to another, as sessions find lists it (`labelOf`), or its id once it is gone */
  nameOf(sessionId: string): string {
    const m = this.host.meta.get(sessionId)
    return m ? labelOf(this.host.store.messages, m) : sessionId
  }

  /**
   * Tells a session something in its conversation (#428): never while this host is leaving, never to a session that is gone, and never throwing.
   * `relayed`: the text is about another session (`from`), shown as from it; the model reads `forModel` with the source's id (#1186, #120).
   * A notice that could not be delivered is kept in memory and delivered once the session takes a message again (`deliverHeld`)
   */
  async tellSession(
    sessionId: string,
    text: string,
    from: { sessionId: string; name: string },
    relayed: boolean,
    forModel: string = text,
    /** Told when it went in, now or from the held notices */
    onDelivered?: () => void,
  ): Promise<boolean> {
    if (this.host.disposing || !this.host.meta.has(sessionId)) return false
    const modelText = `${forModel}\nsourceSessionId: ${from.sessionId}`
    try {
      await this.host.deliver(sessionId, text, undefined, from, relayed, undefined, 'inline', undefined, undefined, relayed ? modelText : undefined)
      onDelivered?.()
      return true
    } catch (e) {
      // The session may be asleep or deleted — a notice must not destabilize the host
      if (this.host.disposing || !this.host.meta.has(sessionId)) return false
      const list = this.held.get(sessionId) ?? []
      if (list.length >= HELD_NOTICES_MAX) list.shift()
      list.push({ text, from, relayed, forModel, ...(onDelivered ? { onDelivered } : {}) })
      this.held.set(sessionId, list)
      console.error(`[sessions] ${sessionId.slice(0, 8)}: a notice about ${from.sessionId.slice(0, 8)} could not be delivered (${(e as Error).message}); kept for its next message`)
      return false
    }
  }

  /**
   * Centralu's own word to a session (#1948 B4/B5): a notice in its mail where its seat reads mail, else in its conversation. `dedupeKey` names
   * the event, so it is told once; nothing is said while this host leaves
   */
  tellFromCentralu(sessionId: string, text: string, dedupeKey: string, relayed: boolean): Promise<boolean> {
    if (this.host.disposing) return Promise.resolve(false)
    if (this.host.mailNotice(sessionId, text, dedupeKey)) return Promise.resolve(true)
    return this.tellSession(sessionId, text, { sessionId: HOST_SENDER, name: 'Centralu' }, relayed)
  }

  /** Notices that could not be delivered, by the session they are for (`tellSession`) */
  private readonly held = new Map<string, { text: string; from: { sessionId: string; name: string }; relayed: boolean; forModel: string; onDelivered?: () => void }[]>()

  /** The session was deleted: the notices kept for it go with it (#1186), and a cut its answer was to tell */
  forgetHeld(sessionId: string): void {
    this.held.delete(sessionId)
  }

  /** The session took a message: the notices kept for it go in now, oldest first, each told as it was (#1186) */
  deliverHeld(sessionId: string): void {
    const list = this.held.get(sessionId)
    if (!list) return
    this.held.delete(sessionId)
    void (async () => {
      for (const n of list) await this.tellSession(sessionId, n.text, n.from, n.relayed, n.forModel, n.onDelivered)
    })()
  }
}

/** The most notices kept for one session that could not be woken: the oldest goes first past it */
const HELD_NOTICES_MAX = 20
