import { errorMessage, type HubOffer, displayName } from '@cc/protocol'
import { z } from 'zod'
import type { SettingAccess } from '../dev-services/store/settings.js'
import { NOT_REACHABLE } from './machine-reach.js'
import { labelHere } from './machine-ids.js'
import { DAY_MS } from '../kernel/time-constants.js'

/** A linked host whose apps a session here may use */
export type AppsPeer = {
  id: string
  name: string
  reachable: boolean
  /** It said it answers app calls on this connection (`apps` on the offer or its answer); false until it did: not reachable yet */
  answers: boolean
  /** Its apps are the session's own, with no attach step: a hub's, for a session it started here (§13.5) */
  gives: boolean
  /** `apps`, `appCall`, `appCancel`, `appNotice` or `approveAppCall` on the link: `host.*` from a hub, `hub.*` from a machine. `signal` withdraws it there */
  call(method: 'apps' | 'appCall' | 'appCancel' | 'appNotice' | 'approveAppCall', params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown>
}

/**
 * The hubs linked to this host (#550, docs/plans/remote-hub.md §12.7). Each hub offers itself (`host.hubOffer`) on the connection
 * it opened, and is called back on that connection only (`HostServer.call`), never by an address of its own choosing.
 *   - **Several hubs** appear to sessions by their own names.
 *   - **Mail** (#2067, docs/plans/linked-mail.md §3): a hub that takes mail is kept, and a session it started mails its parent
 *     there through that hub only.
 */

/** `mail`: it takes mail from the sessions it started here */
type Hub = { id: string; name: string; label: string | null; client: number | null; mail: boolean; apps: boolean; kinds: boolean; you: string | null; upAt: number; offered: boolean }
// `upAt`: the last time its link was known up (an offer, or the end of the connection it offered on). `offered`: it offered on
// this run; a hub kept from an earlier run (`MAIL_HUBS_KEY`) has not, and stands only for mail to the person until it does

/** How long a message to a hub may take before the send is refused as not known to have arrived */
const MAIL_MS = 30_000

/** A hub that started a session here: `apps`, whether it offered its apps then (#1938); absent in a record from before it */
export type StartingHub = { id: string; name: string; apps?: boolean }

export type LinkedHubsDeps = {
  /** A call to a connected client (`HostServer.call`) */
  call: (client: number, method: string, params: unknown, opts: { timeoutMs?: number; signal?: AbortSignal }) => Promise<unknown>
  /** How long one message may wait for the hub's answer (30 s when absent). For tests */
  mailTimeoutMs?: number
  /** Records the hub that started a session here (`recordStartingHub`), for one created before that hub offered (`awaitOffer`) */
  record?: (sessionId: string, hub: StartingHub) => void
  /** Where the hubs that offer mail here are kept (`MAIL_HUBS_KEY`), so a host that starts while they are away still knows them (#1987) */
  settings?: SettingAccess
  /** The ids of the machines this host links, when it is a hub too: no hub's label here is one of them (`labelHere`) */
  machines?: () => Iterable<string>
}

/**
 * The hubs that offered mail here, as last offered: a host that starts again knows them before they offer, as away, so mail to the person
 * written while a hub is away is refused naming it rather than kept here unseen (#1987). An app setting, no store step: an older build never reads it
 */
export const MAIL_HUBS_KEY = 'mail_hubs'
const KeptMailHubs = z.array(z.object({ id: z.string().min(1).max(200), name: z.string().max(200), label: z.string().max(200).nullable().default(null), you: z.string().max(200).nullable(), at: z.number() })).max(50)
/**
 * How long a hub that takes mail is known after its link was last up. This host cannot learn that a hub was removed while
 * away, so mail to the person names it as away meanwhile, which is the right answer for one that is only off. 30 days
 * outlasts a hub computer left off over a holiday or a long trip, and stops naming one that is gone within a month
 */
const KEPT_MAIL_HUB_MS = 30 * DAY_MS
/**
 * How often the hubs that take mail are written again while one is connected: a host that ends without its connections
 * ending (a crash, a power cut) then finds them up within a day of its end, not as of their last offer
 */
const STAMP_MS = DAY_MS

export class LinkedHubs {
  private hubs = new Map<string, Hub>()
  /** Sessions a hub created on a connection before it offered there, by connection (`awaitOffer`) */
  private readonly waiting = new Map<number, string[]>()

  /** Run each time a hub offers mail on a connection (`onMailOffer`) */
  private readonly mailOffered = new Set<(hubId: string) => void>()
  /**
   * While a hub that takes mail is connected, the list is written again each `STAMP_MS` (`stampWhileUp`). No stop step:
   * it is unref'd, and a host that stops closes its connections first, whose `gone` stops it
   */
  private stamp: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: LinkedHubsDeps) {
    const raw = deps.settings?.appSetting(MAIL_HUBS_KEY) ?? null
    let kept: unknown = []
    try {
      kept = raw === null ? [] : JSON.parse(raw)
    } catch {
      // Not JSON: no hub is kept, as for any value that does not read
    }
    const read = KeptMailHubs.safeParse(kept)
    // One down past `KEPT_MAIL_HUB_MS` is forgotten at its first use (`peer`)
    for (const h of read.success ? read.data : []) {
      this.hubs.set(h.id, { id: h.id, name: h.name || h.id, label: h.label, client: null, mail: true, apps: false, kinds: false, you: h.you, upAt: h.at, offered: false })
    }
  }

  /** The daily write runs while a hub that takes mail is connected, and not otherwise (`keepMailHubs` keeps it so) */
  private stampWhileUp(): void {
    const up = [...this.hubs.values()].some((h) => h.mail && h.client !== null)
    if (up && !this.stamp) {
      this.stamp = setInterval(() => this.stampSafely(), STAMP_MS)
      this.stamp.unref?.()
    } else if (!up && this.stamp) {
      clearInterval(this.stamp)
      this.stamp = null
    }
  }

  /** The daily write, from a timer: a write that throws (a locked or closed store, a full disk) is logged, not a crash of the host */
  private stampSafely(): void {
    try {
      this.keepMailHubs()
    } catch (err) {
      console.error(`[agent-host] could not write down the hubs that take mail: ${errorMessage(err)}`)
    }
  }

  /** A hub that takes mail whose link has been down longer than `KEPT_MAIL_HUB_MS`: no longer known for mail */
  private expired(h: Hub): boolean {
    return h.client === null && Date.now() - h.upAt >= KEPT_MAIL_HUB_MS
  }

  /**
   * The hubs that take mail, kept for the next start (`MAIL_HUBS_KEY`). Every change in whether one is connected comes
   * through here, so the daily write is started or stopped here too
   */
  private keepMailHubs(): void {
    this.stampWhileUp()
    // A hub connected now is up now
    const now = Date.now()
    for (const h of this.hubs.values()) if (h.client !== null) h.upAt = now
    const list = [...this.hubs.values()].filter((h) => h.mail && !this.expired(h)).map((h) => ({ id: h.id, name: h.name, label: h.label, you: h.you, at: h.upAt }))
    this.deps.settings?.setAppSetting(MAIL_HUBS_KEY, JSON.stringify(list))
  }

  /** `fn` runs each time a hub offers mail here, at each connect: what crossed while it was away is told then (#2067) */
  onMailOffer(fn: (hubId: string) => void): void {
    this.mailOffered.add(fn)
  }

  /** A hub's offer, on the connection it came in on. Without mail and without apps it forgets the hub */
  offer(client: number, o: HubOffer): void {
    const mail = o.mail === true
    const apps = o.apps === true
    if (!mail && !apps) {
      if (this.hubs.delete(o.hub.id)) this.keepMailHubs()
      return
    }
    const prev = this.hubs.get(o.hub.id)
    const name = displayName(o.hub.name, 120) || o.hub.id
    this.hubs.set(o.hub.id, { id: o.hub.id, name, label: o.hub.label ?? null, client, mail, apps, kinds: o.mailKinds === true, you: o.you ?? null, upAt: Date.now(), offered: true })
    if (mail || prev?.mail) this.keepMailHubs()
    const waiting = this.waiting.get(client)
    this.waiting.delete(client)
    for (const id of waiting ?? []) this.deps.record?.(id, { id: o.hub.id, name, apps })
    if (mail) for (const fn of this.mailOffered) fn(o.hub.id)
  }

  /** A connection ended: a hub it carried is not reachable until it offers again */
  gone(client: number): void {
    this.waiting.delete(client)
    let mail = false
    for (const h of this.hubs.values()) {
      if (h.client !== client) continue
      h.client = null
      h.upAt = Date.now()
      mail ||= h.mail
    }
    if (mail) this.keepMailHubs()
  }

  /**
   * A hub's apps for a session it started here (#1938, docs/plans/remote-hub.md §13.5), called on the connection it
   * offered on and no other. `answers`: it said it answers `hub.apps`; one that did not is never called, since a hub from
   * before it leaves a call from a machine unanswered
   */
  appsPeer(hubId: string): AppsPeer | undefined {
    // A hub kept from an earlier run that has not offered on this one says nothing of apps: the session's record of it decides (`givingHub`)
    const h = this.hubs.get(hubId)
    if (!h?.offered) return undefined
    return {
      id: h.id,
      name: h.name,
      reachable: h.client !== null,
      answers: h.apps,
      gives: true,
      call: (method, params, timeoutMs, signal) => {
        const client = this.hubs.get(hubId)?.client
        if (client === null || client === undefined) return Promise.reject(new Error(`${h.name} is ${NOT_REACHABLE}`))
        return this.deps.call(client, `hub.${method}`, params, { timeoutMs, ...(signal ? { signal } : {}) })
      },
    }
  }

  /** The hub that offered apps on this connection, if one did: only it calls `host.apps` and `host.appCall` here (#1938) */
  appsOn(client: number): { id: string; name: string } | undefined {
    for (const h of this.hubs.values()) if (h.client === client && h.apps) return { id: h.id, name: h.name }
    return undefined
  }

  /** The hub that offered on this connection, if one did (`startedByHub`: the hub a session it creates here records) */
  on(client: number): StartingHub | undefined {
    for (const h of this.hubs.values()) if (h.client === client) return { id: h.id, name: h.name, apps: h.apps }
    return undefined
  }

  /**
   * A hub that takes mail (#2067), as mail across calls it (`MailAcross`, docs/plans/linked-mail.md §6): on the connection
   * it offered on and no other. `you`: this machine's id there, which a hub that offers no mail does not say. `label`: the
   * prefix its own sessions go under here (`labelHere`, remote-hub.md §3.3); `offered`: the one it offered, which its other machines use
   */
  peer(hubId: string): { id: string; name: string; label: string; offered: string | null; reachable: boolean; you: string | null; kinds: boolean; call(method: string, params: unknown): Promise<unknown> } | undefined {
    const h = this.hubs.get(hubId)
    if (!h) return undefined
    if (this.expired(h) && h.mail) {
      // Down past `KEPT_MAIL_HUB_MS`: forgotten for mail, and altogether when mail was all it offered
      h.mail = false
      const forgotten = !h.apps
      if (forgotten) this.hubs.delete(h.id)
      this.keepMailHubs()
      if (forgotten) return undefined
    }
    return {
      id: h.id,
      name: h.name,
      label: this.labelOf(h),
      offered: h.label,
      reachable: h.client !== null,
      you: h.you,
      kinds: h.kinds,
      call: (method, params) => {
        const client = this.hubs.get(hubId)?.client
        if (client === null || client === undefined) return Promise.reject(new Error(`${h.name} is ${NOT_REACHABLE}`))
        return this.deps.call(client, method, params, { timeoutMs: this.deps.mailTimeoutMs ?? MAIL_MS })
      },
    }
  }

  private labelOf(h: Hub): string {
    return labelHere(h.label, h.name, [...(h.you ? [h.you] : []), ...(this.deps.machines?.() ?? [])])
  }

  /** Every hub that takes mail, for a search across them */
  mailHubs(): NonNullable<ReturnType<LinkedHubs['peer']>>[] {
    return [...this.hubs.values()].flatMap((h) => {
      const p = h.mail ? this.peer(h.id) : undefined
      return p && h.mail ? [p] : []
    })
  }

  /**
   * A session a hub created on this connection before it offered here (item 1's open case): recorded under the hub that
   * then offers on the connection (`deps.record`), so its `parent` reaches that hub. A connection that ends first forgets it
   */
  awaitOffer(client: number, sessionId: string): void {
    this.waiting.set(client, [...(this.waiting.get(client) ?? []), sessionId])
  }
}
