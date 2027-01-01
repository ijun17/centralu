import { createListeners } from '@cc/common'
import { isAssistantKind, sameApp } from '@cc/protocol'
import type { AppReach, MiniappInfo } from '@cc/protocol'
import type { AppCallOpts, AppToolSpec } from '../../adapters/contract.js'
import { mayCall } from '../rules/reach.js'
import { onAnotherComputer } from '../rules/ref.js'
import { unusableAs, type MiniappRef, type Miniapps } from '../runtime/runtime.js'
import { NOT_OFFERED_NOW, type LinkedMiniapps, type LinkedTool } from '../linked/linked-miniapps.js'
import { runsNotHere, standIns } from '../linked/linked-session-miniapps.js'
import { callError, toResult, type MiniappCallTexts } from './miniapp-results.js'
import { DetachedRuns } from './detached-runs.js'
import { Attachment, type AttachmentHub, type SessionMiniappAttachment, type SessionMiniappCall, type SessionMiniappProgress } from './miniapp-attachment.js'
import { SessionMiniappNames, type MiniappNameBook, type NamedMiniapp } from './miniapp-names.js'
import type { MiniappSessionKey } from './session-key.js'
import type { RuntimeTool } from './tool-specs.js'

export type OnDemandMiniapps = {
  attached(sessionId: string): readonly NamedMiniapp[]
  allowed(session: MiniappSessionKey, app: MiniappInfo): boolean
}

function givesMiniapp(session: MiniappSessionKey, app: Pick<MiniappInfo, 'appId' | 'projectId'>): boolean {
  if (session.only) return sameApp(app, session.only)
  return !isAssistantKind(session.kind) && session.projectId !== null && app.projectId === session.projectId
}

export class SessionMiniappsHub implements AttachmentHub {
  private live = new Map<string, Attachment>()
  readonly detached = new DetachedRuns()
  readonly names: SessionMiniappNames
  private callListeners = createListeners<SessionMiniappCall>((err) => console.error(`[mini apps] session-call listener failed:`, err))
  private progressListeners = createListeners<SessionMiniappProgress>((err) => console.error(`[mini apps] session-call progress listener failed:`, err))
  private goneListeners = createListeners<string>((err) => console.error(`[mini apps] session-gone listener failed:`, err))

  constructor(
    readonly rt: Miniapps,
    readonly opts: {
      texts: MiniappCallTexts
      runStatus: Omit<AppToolSpec, 'name'>
      toolListWaitMs?: number
      callJoinWaitMs?: number
      onDemand?: OnDemandMiniapps
      names?: MiniappNameBook
      projectName?: (projectId: string) => string | undefined
      linked?: LinkedMiniapps
    },
  ) {
    this.names = new SessionMiniappNames(opts.names, opts.projectName)
  }

  appsOf(sessionId: string): MiniappInfo[] {
    const linked = this.opts.linked?.infos(sessionId) ?? []
    return linked.length ? [...this.rt.list(), ...linked] : this.rt.list()
  }

  knownTools(sessionId: string, ref: MiniappRef): readonly (RuntimeTool | LinkedTool)[] | null {
    return onAnotherComputer(ref) ? (this.opts.linked?.knownTools(sessionId, ref) ?? null) : this.rt.knownTools(ref, 'model')
  }

  listTools(sessionId: string, ref: MiniappRef): Promise<readonly (RuntimeTool | LinkedTool)[]> {
    if (!onAnotherComputer(ref)) return this.rt.tools(ref, 'model')
    return this.opts.linked ? this.opts.linked.tools(sessionId, ref) : Promise.resolve([])
  }

  gives(session: MiniappSessionKey, app: Pick<MiniappInfo, 'appId' | 'projectId'>): boolean {
    return onAnotherComputer(app) ? !!this.opts.linked?.gives(session.id, { projectId: app.projectId, appId: app.appId }) : givesMiniapp(session, app)
  }

  sessionMoved(sessionId: string, projectId: string): void {
    const a = this.live.get(sessionId)
    if (!a) return
    a.session.projectId = projectId
    if (a.session.only?.projectId === null) a.session.only = { ...a.session.only, projectId }
  }

  attach(session: MiniappSessionKey): SessionMiniappAttachment {
    const a = new Attachment(this, session)
    this.live.set(session.id, a)
    return a
  }

  whyGone(ref: MiniappRef, name = ref.appId): string {
    return onAnotherComputer(ref) ? `${NOT_OFFERED_NOW} Nothing ran.` : (this.rt.refusal(ref) ?? this.opts.texts.appNotHere(name))
  }

  async callAs(session: MiniappSessionKey, ref: MiniappRef, tool: string, args: Record<string, unknown>, opts: Pick<AppCallOpts, 'onRun'>): Promise<string | null> {
    const server = this.refsFor(session).find((h) => sameApp(h.ref, ref))?.server
    if (!server) return this.whyGone(ref)
    const gone = new AbortController()
    const heard = this.onSessionGone((id) => id === session.id && gone.abort())
    return callError(await new Attachment(this, session).call(server, tool, args, { ...opts, signal: gone.signal }).finally(heard))
  }

  async callAsPerson(ref: MiniappRef, tool: string, args: Record<string, unknown>, opts: Pick<AppCallOpts, 'onRun'>): Promise<string | null> {
    const o = await this.rt.call(ref, tool, args, { kind: 'view' }, opts)
    return o.error ?? callError(toResult(o, this.opts.texts))
  }

  liveFor(sessionId: string): SessionMiniappAttachment | null {
    return this.live.get(sessionId) ?? null
  }

  onCall(listener: (c: SessionMiniappCall) => void): () => void {
    return this.callListeners.add(listener)
  }

  onCallProgress(listener: (p: SessionMiniappProgress) => void): () => void {
    return this.progressListeners.add(listener)
  }

  progress(p: SessionMiniappProgress): void {
    this.progressListeners.emit(p)
  }

  onSessionGone(listener: (sessionId: string) => void): () => void {
    return this.goneListeners.add(listener)
  }

  sessionGone(sessionId: string): void {
    this.opts.linked?.forget(sessionId)
    this.goneListeners.emit(sessionId)
  }

  announce(c: SessionMiniappCall): void {
    this.callListeners.emit(c)
  }

  release(a: Attachment): void {
    if (this.live.get(a.session.id) === a) this.live.delete(a.session.id)
  }

  refsFor(session: MiniappSessionKey): NamedMiniapp[] {
    const usable = this.appsOf(session.id).filter((a) => unusableAs(a) === null || runsNotHere(this.opts.linked, session, a))
    const given = standIns(this.opts.linked, session, usable.filter((a) => this.gives(session, a)))
    const attached = this.opts.onDemand?.attached(session.id) ?? []
    const hits = this.names.give(session.id, given, attached.map((x) => x.server)).sort((x, y) => x.server.localeCompare(y.server))
    const taken = new Set(hits.map((h) => h.server))
    for (const x of attached) {
      const app = usable.find((a) => sameApp(a, x.ref))
      if (!app || taken.has(x.server) || hits.some((h) => sameApp(h.ref, x.ref))) continue
      if (!this.opts.onDemand!.allowed(session, app)) continue
      hits.push({ ref: x.ref, server: x.server })
      taken.add(x.server)
    }
    return hits
  }

  reach(session: MiniappSessionKey | null, ref: MiniappRef): AppReach {
    const app = this.rt.list().find((a) => sameApp(a, ref))
    if (!app) return { reachable: false, reason: 'unavailable' }
    const own = session?.id ? this.opts.onDemand?.attached(session.id).find((x) => sameApp(x.ref, ref)) : undefined
    const onDemand = !!session && !!own && this.opts.onDemand!.allowed(session, app)
    const given = !!session && givesMiniapp(session, app)
    const attachable = !!session && !session.only && !own && !!this.opts.onDemand && mayCall(app, session.projectId)
    const lostTrust = !!own && app.status === 'untrusted'
    if (!session || (!given && !onDemand && !attachable && !lostTrust)) return { reachable: false, reason: session?.only && app.root ? 'unavailable' : 'other-project' }
    if (runsNotHere(this.opts.linked, session, app)) return { reachable: false, reason: 'unavailable' }
    if (app.status === 'untrusted') return { reachable: false, reason: 'untrusted' }
    const unusable = unusableAs(app)
    if (unusable !== null) return { reachable: false, reason: 'app-unusable', status: unusable }
    if (!given && !onDemand && !(isAssistantKind(session.kind) && this.opts.onDemand?.allowed(session, app))) return { reachable: false, reason: 'other-project' }
    return { reachable: true }
  }

  dispose(): void {
    this.callListeners.clear()
    this.goneListeners.clear()
    for (const a of [...this.live.values()]) a.close()
  }
}
