import { createListeners } from '@cc/common'
import { APP_CALL, asksAbout, errorMessage, isAssistantKind, sameApp } from '@cc/protocol'
import type { AppReach, LinkedApproveParams, LinkedApproveResult, MiniappInfo, PermissionPreset } from '@cc/protocol'
import type { AppToolSpec } from '../../adapters/contract.js'
import { runsUnasked, type RiskTool } from '../rules/contract.js'
import { mayCall } from '../rules/reach.js'
import { onAnotherComputer } from '../rules/ref.js'
import { unusableAs, type MiniappRef, type Miniapps } from '../runtime/runtime.js'
import type { LinkedMiniapps, LinkedTool } from '../linked/linked-miniapps.js'
import { splitQualified } from '../../links/machine-ids.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { runsNotHere, standIns } from '../linked/linked-session-miniapps.js'
import type { MiniappCallTexts } from './miniapp-results.js'
import type { Later } from '../../kernel/later.js'
import { DetachedRuns } from './detached-runs.js'
import { Attachment, type ApprovableCall, type AttachmentHub, type SessionMiniappAttachment, type SessionMiniappCall, type SessionMiniappProgress } from './miniapp-attachment.js'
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

export type LinkedApprove = (peer: string, p: LinkedApproveParams, signal: AbortSignal) => Promise<LinkedApproveResult> | null

const unaskedHere = (found: RiskTool | undefined, own: boolean, args: Record<string, unknown>): boolean =>
  !!found && (found.annotations?.readOnlyHint === true || runsUnasked(found, { own, args }))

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
      approval?: MiniappApproval
      linked?: LinkedMiniapps
      linkedApprovals?: Later<LinkedApprove>
    },
  ) {
    this.names = new SessionMiniappNames(opts.names, opts.projectName)
    rt.approveCallsWith((sessionId, call, signal, waitMs) => this.approveChainHop(sessionId, call, signal, waitMs))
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

  approveCall(
    call: ApprovableCall,
    signal: AbortSignal,
    waitMs?: number,
  ): Promise<string | null> | null {
    const approval = this.opts.approval
    if (!approval) return null
    const session = this.live.get(call.sessionId)?.session
    const own = !!session && !isAssistantKind(session.kind) && call.ref.projectId !== null && (call.ref.projectId === session.projectId || this.gives(session, call.ref))
    return this.decide(call, unaskedHere(call.found, own, call.args), approval, signal, waitMs)
  }

  private approveChainHop(sessionId: string, call: { ref: MiniappRef; app: string; tool: RiskTool & { name: string }; args: Record<string, unknown> }, signal: AbortSignal, waitMs: number): Promise<string | null> | null {
    const linked = splitQualified(sessionId)
    if (!linked || !this.opts.approval) return this.approveCall({ sessionId, ...call, tool: call.tool.name, found: call.tool }, signal, waitMs)
    const unasked = unaskedHere(call.tool, false, call.args)
    return this.askLinked(linked, { session: linked.id, app: call.app, tool: call.tool.name, args: call.args, unasked, waitMs }, signal)
  }

  approveForLinked(peer: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<string | null> | null {
    if (!this.opts.linked?.calledInto(p.session, peer.id)) throw rpcError(`That session called no mini app on ${peer.name}`)
    const approval = this.opts.approval
    return approval ? this.decide({ sessionId: p.session, app: `${p.app} on ${peer.name}`, tool: p.tool, args: p.args }, p.unasked, approval, signal, p.waitMs) : null
  }

  private decide(call: { sessionId: string; app: string; tool: string; args: Record<string, unknown> }, unasked: boolean, approval: MiniappApproval, signal: AbortSignal, waitMs: number | undefined): Promise<string | null> | null {
    if (!asksAbout(approval.preset(call.sessionId), 'appTool', !unasked)) return null
    return this.cardFor(call, approval, signal, waitMs)
  }

  private async askLinked(peer: { machine: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<string | null> {
    const asked = this.opts.linkedApprovals?.peek()?.(peer.machine, p, signal)
    if (!asked) return this.opts.texts.appLinkedCannotAsk
    try {
      return (await asked).refused
    } catch (e) {
      return /Unknown method/.test(errorMessage(e)) ? this.opts.texts.appLinkedCannotAsk : `${errorMessage(e).replace(/\.$/, '')}. Nothing ran.`
    }
  }

  private async cardFor(call: { sessionId: string; app: string; tool: string; args: Record<string, unknown> }, approval: MiniappApproval, signal: AbortSignal, waitMs: number | undefined): Promise<string | null> {
    const card = new AbortController()
    const withdraw = () => card.abort()
    signal.addEventListener('abort', withdraw, { once: true })
    let late = false
    const timer = waitMs === undefined ? null : setTimeout(() => ((late = true), card.abort()), waitMs)
    try {
      const raw = `${call.app}: ${call.tool} ${JSON.stringify(call.args).slice(0, 300)}`
      const answer = await approval.ask(call.sessionId, { kind: 'other', raw, about: APP_CALL }, card.signal)
      const texts = this.opts.texts
      if (answer === 'deny') return texts.appCallDenied
      if (answer !== null) return null
      return late ? texts.appCardLate(Math.round(waitMs! / 1000)) : texts.appCardWithdrawn
    } finally {
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', withdraw)
    }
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

export type MiniappApproval = {
  preset(sessionId: string): PermissionPreset
  ask(sessionId: string, detail: { kind: 'other'; raw: string; about: typeof APP_CALL }, signal: AbortSignal): Promise<'allow' | 'always' | 'deny' | null>
}
