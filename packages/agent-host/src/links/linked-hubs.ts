import { errorMessage, type HubOffer, displayName } from '@cc/protocol'
import { z } from 'zod'
import type { SettingAccess } from '../dev-services/store/settings.js'
import { NOT_REACHABLE } from './machine-reach.js'
import { labelHere } from './machine-ids.js'
import { DAY_MS } from '../kernel/time-constants.js'

export type AppsPeer = {
  id: string
  name: string
  reachable: boolean
  answers: boolean
  gives: boolean
  call(method: 'apps' | 'appCall' | 'appCancel' | 'appNotice' | 'approveAppCall', params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown>
}

type Hub = { id: string; name: string; label: string | null; client: number | null; mail: boolean; apps: boolean; kinds: boolean; you: string | null; upAt: number; offered: boolean }

const MAIL_MS = 30_000

export type StartingHub = { id: string; name: string; apps?: boolean }

export type LinkedHubsDeps = {
  call: (client: number, method: string, params: unknown, opts: { timeoutMs?: number; signal?: AbortSignal }) => Promise<unknown>
  mailTimeoutMs?: number
  record?: (sessionId: string, hub: StartingHub) => void
  settings?: SettingAccess
  machines?: () => Iterable<string>
}

export const MAIL_HUBS_KEY = 'mail_hubs'
const KeptMailHubs = z.array(z.object({ id: z.string().min(1).max(200), name: z.string().max(200), label: z.string().max(200).nullable().default(null), you: z.string().max(200).nullable(), at: z.number() })).max(50)
const KEPT_MAIL_HUB_MS = 30 * DAY_MS
const STAMP_MS = DAY_MS

export class LinkedHubs {
  private hubs = new Map<string, Hub>()
  private readonly waiting = new Map<number, string[]>()

  private readonly mailOffered = new Set<(hubId: string) => void>()
  private stamp: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: LinkedHubsDeps) {
    const raw = deps.settings?.appSetting(MAIL_HUBS_KEY) ?? null
    let kept: unknown = []
    try {
      kept = raw === null ? [] : JSON.parse(raw)
    } catch {}
    const read = KeptMailHubs.safeParse(kept)
    for (const h of read.success ? read.data : []) {
      this.hubs.set(h.id, { id: h.id, name: h.name || h.id, label: h.label, client: null, mail: true, apps: false, kinds: false, you: h.you, upAt: h.at, offered: false })
    }
  }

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

  private stampSafely(): void {
    try {
      this.keepMailHubs()
    } catch (err) {
      console.error(`[agent-host] could not write down the hubs that take mail: ${errorMessage(err)}`)
    }
  }

  private expired(h: Hub): boolean {
    return h.client === null && Date.now() - h.upAt >= KEPT_MAIL_HUB_MS
  }

  private keepMailHubs(): void {
    this.stampWhileUp()
    const now = Date.now()
    for (const h of this.hubs.values()) if (h.client !== null) h.upAt = now
    const list = [...this.hubs.values()].filter((h) => h.mail && !this.expired(h)).map((h) => ({ id: h.id, name: h.name, label: h.label, you: h.you, at: h.upAt }))
    this.deps.settings?.setAppSetting(MAIL_HUBS_KEY, JSON.stringify(list))
  }

  onMailOffer(fn: (hubId: string) => void): void {
    this.mailOffered.add(fn)
  }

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

  appsPeer(hubId: string): AppsPeer | undefined {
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

  appsOn(client: number): { id: string; name: string } | undefined {
    for (const h of this.hubs.values()) if (h.client === client && h.apps) return { id: h.id, name: h.name }
    return undefined
  }

  on(client: number): StartingHub | undefined {
    for (const h of this.hubs.values()) if (h.client === client) return { id: h.id, name: h.name, apps: h.apps }
    return undefined
  }

  peer(hubId: string): { id: string; name: string; label: string; offered: string | null; reachable: boolean; you: string | null; kinds: boolean; call(method: string, params: unknown): Promise<unknown> } | undefined {
    const h = this.hubs.get(hubId)
    if (!h) return undefined
    if (this.expired(h) && h.mail) {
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

  mailHubs(): NonNullable<ReturnType<LinkedHubs['peer']>>[] {
    return [...this.hubs.values()].flatMap((h) => {
      const p = h.mail ? this.peer(h.id) : undefined
      return p && h.mail ? [p] : []
    })
  }

  awaitOffer(client: number, sessionId: string): void {
    this.waiting.set(client, [...(this.waiting.get(client) ?? []), sessionId])
  }
}
