import { z } from 'zod'
import { createListeners } from '@cc/common'
import { APP_SERVER_PREFIX, appKeyOf, appServerName, APP_CALL, asksAbout, errorMessage, isAssistantKind, sameApp } from '@cc/protocol'
import type { AppReach, MiniappInfo, PermissionPreset, SessionKind } from '@cc/protocol'
import type { AppCallOpts, AppToolResult, AppToolSpec, SessionAppEntry, SessionApps, SessionAppTools } from '../../adapters/contract.js'
import { runsUnasked, type RiskTool } from '../rules/contract.js'
import { mayCall } from '../rules/reach.js'
import { issuesText } from '../../kernel/tool-answers.js'
import { unusableAs, type MiniappCallOutcome, type MiniappRef, type Miniapps } from '../runtime/runtime.js'
import { LINKED_FRESH_MS, LinkedMiniapps, type LinkedTool } from '../linked/linked-miniapps.js'
import { splitQualified } from '../../links/machine-ids.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { LinkedApproveParams, LinkedApproveResult } from '@cc/protocol'
import { linkedRunStatus, runsNotHere, standIns, type GivenMiniapp } from '../linked/linked-session-miniapps.js'
import { failure, toResult, type MiniappCallTexts } from './miniapp-results.js'
import { raceTimeout, withTimeout } from '../../timing.js'
import { DETACHED_KEEP_MS, RUN_NEEDS_ID, RUN_STATUS_TOOL, TOOL_LIST_WAIT_MS, unknownRun } from './miniapp-call-bounds.js'
import type { Later } from '../../kernel/later.js'

export type MiniappSessionKey = { id: string; kind: SessionKind; projectId: string | null; only?: MiniappRef }

const DETACHED_PER_SESSION = 50

type Detached = { sessionId: string; server: string; startedAt: number; outcome: MiniappCallOutcome | null }
const detachedKey = (sessionId: string, runId: string) => `${sessionId}\0${runId}`

export const CALL_JOIN_WAIT_MS = 5_000
const NOTED_KEEP_MS = 60_000
const NOTED_MAX = 64

type Noted = { callId: string; server: string; tool: string; args: string; at: number }
type Waiter = { server: string; tool: string; args: string; resolve: (callId: string | null) => void; timer: NodeJS.Timeout }

export type SessionMiniappProgress = { sessionId: string; callId: string; message: string }

export type SessionMiniappCall = {
  sessionId: string
  ref: MiniappRef
  server: string
  tool: string
  args: Record<string, unknown>
  callId: Promise<string | null>
  outcome: Promise<MiniappCallOutcome>
}

type Hit = { ref: MiniappRef; server: string; withheld?: string }

export type OnDemandMiniapps = {
  attached(sessionId: string): readonly Hit[]
  allowed(session: MiniappSessionKey, app: MiniappInfo): boolean
}

function givesMiniapp(session: MiniappSessionKey, app: Pick<MiniappInfo, 'appId' | 'projectId'>): boolean {
  if (session.only) return sameApp(app, session.only)
  return !isAssistantKind(session.kind) && session.projectId !== null && app.projectId === session.projectId
}

export type MiniappNameBook = {
  load(sessionId: string): Record<string, string>
  save(sessionId: string, names: Record<string, string>): void
}

export const MINIAPP_NAMES_PREFIX = 'session_app_names:'

const nameSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/, '')

export function freeServerName(appId: string, taken: ReadonlySet<string> | readonly string[], qualifier?: string): string {
  const has = (name: string) => (Array.isArray(taken) ? taken.includes(name) : (taken as ReadonlySet<string>).has(name))
  const base = appServerName(appId)
  if (!has(base)) return base
  const stem = qualifier ? `${base}-${qualifier}` : base
  for (let n = qualifier ? 1 : 2; ; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`
    if (!has(name)) return name
  }
}

export const miniappNameOf = (server: string): string => (server.startsWith(APP_SERVER_PREFIX) ? server.slice(APP_SERVER_PREFIX.length) : server)

const byNameOrder = (x: Pick<MiniappInfo, 'appId' | 'projectId'>, y: Pick<MiniappInfo, 'appId' | 'projectId'>): number =>
  x.appId.localeCompare(y.appId) || (x.projectId === y.projectId ? 0 : x.projectId === null ? -1 : y.projectId === null ? 1 : x.projectId.localeCompare(y.projectId))

export type LinkedApprove = (peer: string, p: LinkedApproveParams, signal: AbortSignal) => Promise<LinkedApproveResult> | null

const unaskedHere = (found: RiskTool | undefined, own: boolean, args: Record<string, unknown>): boolean =>
  !!found && (found.annotations?.readOnlyHint === true || runsUnasked(found, { own, args }))

export class SessionMiniappsHub {
  private live = new Map<string, Attachment>()
  readonly detached = new Map<string, Detached>()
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
    rt.approveCallsWith((sessionId, call, signal, waitMs) => this.approveChainHop(sessionId, call, signal, waitMs))
  }

  appsOf(sessionId: string): MiniappInfo[] {
    const linked = this.opts.linked?.infos(sessionId) ?? []
    return linked.length ? [...this.rt.list(), ...linked] : this.rt.list()
  }

  knownTools(sessionId: string, ref: MiniappRef): readonly (RuntimeTool | LinkedTool)[] | null {
    return LinkedMiniapps.owns(ref) ? (this.opts.linked?.knownTools(sessionId, ref) ?? null) : this.rt.knownTools(ref, 'model')
  }

  listTools(sessionId: string, ref: MiniappRef): Promise<readonly (RuntimeTool | LinkedTool)[]> {
    if (!LinkedMiniapps.owns(ref)) return this.rt.tools(ref, 'model')
    return this.opts.linked ? this.opts.linked.tools(sessionId, ref) : Promise.resolve([])
  }

  approveCall(
    call: { sessionId: string; ref: MiniappRef; app: string; tool: string; found: RiskTool | undefined; args: Record<string, unknown> },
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
    return LinkedMiniapps.owns(app) ? !!this.opts.linked?.gives(session.id, { projectId: app.projectId, appId: app.appId }) : givesMiniapp(session, app)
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

  refsFor(session: MiniappSessionKey): Hit[] {
    const usable = this.appsOf(session.id).filter((a) => unusableAs(a) === null || runsNotHere(this.opts.linked, session, a))
    const given = standIns(this.opts.linked, session, usable.filter((a) => this.gives(session, a)))
    const hits = this.named(session, given).sort((x, y) => x.server.localeCompare(y.server))
    const taken = new Set(hits.map((h) => h.server))
    for (const x of this.opts.onDemand?.attached(session.id) ?? []) {
      const app = usable.find((a) => sameApp(a, x.ref))
      if (!app || taken.has(x.server) || hits.some((h) => sameApp(h.ref, x.ref))) continue
      if (!this.opts.onDemand!.allowed(session, app)) continue
      hits.push({ ref: x.ref, server: x.server })
      taken.add(x.server)
    }
    return hits
  }

  private names = new Map<string, Record<string, string>>()

  reloadNames(): void {
    this.names.clear()
  }

  private named(session: MiniappSessionKey, apps: readonly GivenMiniapp[]): Hit[] {
    const book = this.bookOf(session.id)
    const taken = new Set([...Object.values(book), ...(this.opts.onDemand?.attached(session.id) ?? []).map((x) => x.server)])
    let added = false
    const hits: Hit[] = []
    for (const { app, nameAs: a, withheld } of [...apps].sort((x, y) => byNameOrder(x.nameAs, y.nameAs))) {
      const key = appKeyOf(a.projectId, a.appId)
      let server = book[key]
      if (!server) {
        const base = appServerName(a.appId)
        const slug = a.projectId ? nameSlug(this.opts.projectName?.(a.projectId) ?? '') || a.projectId.slice(0, 8).toLowerCase() : 'user'
        server = !taken.has(base) ? base : freeServerName(a.appId, taken, slug)
        book[key] = server
        taken.add(server)
        added = true
      }
      hits.push({ ref: { projectId: app.projectId, appId: app.appId }, server, ...(withheld ? { withheld } : {}) })
    }
    if (added) this.opts.names?.save(session.id, book)
    return hits
  }

  private bookOf(sessionId: string): Record<string, string> {
    let book = this.names.get(sessionId)
    if (!book) {
      book = { ...(this.opts.names?.load(sessionId) ?? {}) }
      this.names.set(sessionId, book)
    }
    return book
  }

  claimAttachName(sessionId: string, ref: MiniappRef, inUse: readonly string[]): string {
    const book = this.bookOf(sessionId)
    const key = appKeyOf(ref)
    const taken = new Set([...inUse, ...Object.entries(book).filter(([k]) => k !== key).map(([, server]) => server)])
    const had = book[key]
    const server = had && !taken.has(had) ? had : freeServerName(ref.appId, taken)
    if (had !== server) {
      book[key] = server
      this.opts.names?.save(sessionId, book)
    }
    return server
  }

  reach(session: MiniappSessionKey | null, ref: MiniappRef): AppReach {
    const app = this.rt.list().find((a) => sameApp(a, ref))
    if (!app) return { reachable: false, reason: 'unavailable' }
    const own = session?.id ? this.opts.onDemand?.attached(session.id).find((x) => sameApp(x.ref, ref)) : undefined
    const onDemand = !!session && !!own && this.opts.onDemand!.allowed(session, app)
    const selfServed = !!session && !own && isAssistantKind(session.kind) && mayCall(app, session.projectId) && !!this.opts.onDemand
    const lostTrust = !!own && app.status === 'untrusted'
    if (!session || (!givesMiniapp(session, app) && !onDemand && !selfServed && !lostTrust)) return { reachable: false, reason: 'other-project' }
    if (runsNotHere(this.opts.linked, session, app)) return { reachable: false, reason: 'unavailable' }
    if (app.status === 'untrusted') return { reachable: false, reason: 'untrusted' }
    const unusable = unusableAs(app)
    if (unusable !== null) return { reachable: false, reason: 'app-unusable', status: unusable }
    if (selfServed && !this.opts.onDemand!.allowed(session, app)) return { reachable: false, reason: 'other-project' }
    return { reachable: true }
  }

  remember(runId: string, d: Detached): void {
    const now = Date.now()
    for (const [id, x] of this.detached) {
      if (x.outcome && now - x.startedAt > DETACHED_KEEP_MS) this.detached.delete(id)
    }
    const mine = [...this.detached].filter(([, x]) => x.sessionId === d.sessionId)
    for (const [id, x] of mine.slice(0, Math.max(0, mine.length - DETACHED_PER_SESSION + 1))) {
      if (x.outcome) this.detached.delete(id)
    }
    this.detached.set(detachedKey(d.sessionId, runId), d)
  }

  dispose(): void {
    this.callListeners.clear()
    this.goneListeners.clear()
    for (const a of [...this.live.values()]) a.close()
  }
}

export function namedMiniapp<T extends { server: string }>(apps: readonly T[], name: string): T | undefined {
  const n = name.trim()
  return apps.find((a) => a.server === appServerName(n)) ?? apps.find((a) => a.server === n)
}

export type SessionMiniappAttachment = SessionApps & SessionAppTools

export type MiniappApproval = {
  preset(sessionId: string): PermissionPreset
  ask(sessionId: string, detail: { kind: 'other'; raw: string; about: typeof APP_CALL }, signal: AbortSignal): Promise<'allow' | 'always' | 'deny' | null>
}

class Attachment implements SessionMiniappAttachment {
  private inflight = new Set<AbortController>()
  private closed = false
  private noted: Noted[] = []
  private waiters: Waiter[] = []

  constructor(
    private hub: SessionMiniappsHub,
    readonly session: MiniappSessionKey,
  ) {}

  async ready(): Promise<void> {
    if (!this.closed) await this.hub.opts.linked?.refresh(this.session.id, LINKED_FRESH_MS)
  }

  current(): SessionAppEntry[] {
    if (this.closed) return []
    const infos = this.hub.appsOf(this.session.id)
    return this.hub.refsFor(this.session).map(({ ref, server, withheld }) => {
      const known = this.hub.knownTools(this.session.id, ref)
      const info = infos.find((a) => sameApp(a, ref))
      return {
        name: miniappNameOf(server),
        server,
        appId: ref.appId,
        title: info?.name ?? ref.appId,
        description: info?.description ?? '',
        tools: withheld ? [] : known ? withRunStatus(known.map(toSpec), this.hub.opts.runStatus) : null,
      }
    })
  }

  async tools(server: string): Promise<AppToolSpec[]> {
    const hit = this.find(server)
    if (!hit) throw new Error(this.hub.opts.texts.appNotHere(miniappNameOf(server)))
    if (hit.withheld) return []
    const known = LinkedMiniapps.owns(hit.ref) ? null : this.hub.knownTools(this.session.id, hit.ref)
    if (known) return withRunStatus(known.map(toSpec), this.hub.opts.runStatus)
    try {
      return withRunStatus((await withTimeout(this.hub.listTools(this.session.id, hit.ref), this.hub.opts.toolListWaitMs ?? TOOL_LIST_WAIT_MS, 'Its tool list')).map(toSpec), this.hub.opts.runStatus)
    } catch (err) {
      console.error(`[mini apps] ${server} listed no tools for now: ${errorMessage(err).split('\n')[0]}`)
      return withRunStatus([], this.hub.opts.runStatus)
    }
  }

  async call(server: string, tool: string, args: Record<string, unknown>, opts: AppCallOpts = {}): Promise<AppToolResult> {
    let hit = this.closed ? null : this.find(server)
    if (hit?.withheld) {
      await this.ready()
      hit = this.find(server)
    }
    if (!hit) return failure(this.hub.opts.texts.appNotHere(miniappNameOf(server)))
    if (hit.withheld) {
      this.hub.opts.linked?.withheldCall(this.session.id, miniappNameOf(server))
      return failure(hit.withheld)
    }
    const tools = await this.tools(server)
    const spec = tools.find((t) => t.name === tool)
    if (!spec) {
      const refused = await this.callNow(server, tool, args, { notListed: true, ...(opts.callId ? { callId: opts.callId } : {}) })
      if (LinkedMiniapps.owns(hit.ref) && tools.every((t) => t.name === RUN_STATUS_TOOL)) return refused
      return failure(this.hub.opts.texts.appNoTool(miniappNameOf(server), tool, tools.map((t) => t.name)))
    }
    const issues = schemaIssues(spec.inputSchema, args)
    if (issues) return failure(this.hub.opts.texts.appWrongArgs(tool, issues, spec.inputSchema))
    const abort = new AbortController()
    const onUp = () => abort.abort()
    if (opts.signal?.aborted) abort.abort()
    else opts.signal?.addEventListener('abort', onUp, { once: true })
    this.inflight.add(abort)
    const deadline = opts.waitMs ? Date.now() + opts.waitMs : null
    const left = () => (deadline === null ? undefined : Math.max(1_000, deadline - Date.now()))
    try {
      const found = tool === RUN_STATUS_TOOL ? { annotations: { readOnlyHint: true } } : this.hub.knownTools(this.session.id, hit.ref)?.find((t) => t.name === tool)
      const call = { sessionId: this.session.id, ref: hit.ref, app: miniappNameOf(server), tool, found, args }
      const refused = await this.hub.approveCall(call, abort.signal, left())
      return refused ? failure(refused) : await this.callNow(server, tool, args, { signal: abort.signal, waitMs: left(), callId: opts.callId })
    } finally {
      this.inflight.delete(abort)
      opts.signal?.removeEventListener('abort', onUp)
    }
  }

  private async callNow(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    opts: { signal?: AbortSignal; waitMs?: number; callId?: string; notListed?: true },
  ): Promise<AppToolResult> {
    const hit = this.find(server)
    if (!hit) return failure(this.hub.opts.texts.appNotHere(miniappNameOf(server)))
    if (hit.withheld) return failure(hit.withheld)
    if (tool === RUN_STATUS_TOOL) return await this.runStatus(hit, args)

    const abort = new AbortController()
    const onUp = () => abort.abort()
    if (opts.signal?.aborted) abort.abort()
    else opts.signal?.addEventListener('abort', onUp, { once: true })
    this.inflight.add(abort)

    let runId: string | null = null
    let card: Promise<string | null> | null = null
    const sessionId = this.session.id
    const onProgress = (message: string) =>
      void card?.then((callId) => {
        if (callId) this.hub.progress({ sessionId, callId, message })
      })
    const how = { signal: abort.signal, onRun: (id: string) => (runId = id), ...(opts.notListed ? { notListed: true as const } : {}) }
    const linked = LinkedMiniapps.owns(hit.ref) ? this.hub.opts.linked : undefined
    const pending = (
      linked
        ? linked.call(sessionId, hit.ref, tool, args, { ...how, name: miniappNameOf(server) })
        : this.hub.rt.call(hit.ref, tool, args, { kind: 'session', sessionId: this.session.id }, { ...how, onProgress })
    )
      .catch((err: Error): MiniappCallOutcome => ({ runId: runId ?? '', status: 'error', result: null, error: err.message, durationMs: 0 }))
      .finally(() => {
        this.inflight.delete(abort)
        opts.signal?.removeEventListener('abort', onUp)
      })
    this.hub.announce({
      sessionId: this.session.id,
      ref: hit.ref,
      server,
      tool,
      args,
      callId: (card = this.joinCall(server, tool, args, opts.callId)),
      outcome: pending,
    })
    if (!opts.waitMs) return toResult(await pending, this.hub.opts.texts)

    const first = await raceTimeout(
      pending.then((o) => ({ o })),
      opts.waitMs,
      null,
    )
    if (first) return toResult(first.o, this.hub.opts.texts)
    const entry: Detached = { sessionId: this.session.id, server, startedAt: Date.now() - opts.waitMs, outcome: null }
    this.hub.remember(runId!, entry)
    void pending.then((o) => (entry.outcome = o))
    return { content: [], isError: false, structuredContent: { runId, status: 'running' } }
  }

  private async runStatus(hit: Hit, args: Record<string, unknown>): Promise<AppToolResult> {
    const runId = typeof args.run_id === 'string' ? args.run_id.trim() : ''
    const texts = this.hub.opts.texts
    if (!runId) return failure(RUN_NEEDS_ID)
    const d = this.hub.detached.get(detachedKey(this.session.id, runId))
    const linked = LinkedMiniapps.owns(hit.ref) ? this.hub.opts.linked : undefined
    if (linked && !(d && (!d.outcome || linked.knows(runId)))) return linkedRunStatus(linked, this.session.id, hit.ref, runId, texts)
    if (d && d.sessionId === this.session.id && d.server === hit.server) {
      if (!d.outcome) {
        const seconds = Math.round((Date.now() - d.startedAt) / 1000)
        return {
          content: [{ type: 'text', text: texts.runRunning(runId, seconds) }],
          isError: false,
          structuredContent: { runId, status: 'running' },
        }
      }
      const o = d.outcome
      const done = toResult(o, texts)
      return {
        content: [{ type: 'text', text: texts.runFinished(runId, o.status, o.durationMs) }, ...done.content],
        isError: done.isError,
        structuredContent: { runId, status: o.status, ...(done.structuredContent ? { result: done.structuredContent } : {}) },
      }
    }
    const row = linked ? undefined : this.hub.rt.runs(hit.ref, 500).find((r) => r.id === runId && r.callerKind === 'session' && r.callerSessionId === this.session.id)
    if (!row) return failure(unknownRun(runId))
    return {
      content: [{ type: 'text', text: texts.runLogged(runId, row.status, row.error ?? null) }],
      isError: row.status !== 'ok' && row.status !== 'running',
      structuredContent: { runId, status: row.status },
    }
  }

  cancelAll(): void {
    for (const abort of [...this.inflight]) abort.abort()
  }

  noteCall(callId: string, app: string, tool: string, args: unknown): void {
    if (this.closed || !callId) return
    const server = namedMiniapp(this.hub.refsFor(this.session), app)?.server
    if (!server) return
    const key = argsKey(args)
    const w = this.waiters.findIndex((x) => x.server === server && x.tool === tool && x.args === key)
    if (w !== -1) {
      const [waiter] = this.waiters.splice(w, 1)
      clearTimeout(waiter!.timer)
      waiter!.resolve(callId)
      return
    }
    this.pruneNoted()
    this.noted.push({ callId, server, tool, args: key, at: Date.now() })
    if (this.noted.length > NOTED_MAX) this.noted.shift()
  }

  callEnded(callId: string): void {
    this.noted = this.noted.filter((n) => n.callId !== callId)
  }

  private joinCall(server: string, tool: string, args: Record<string, unknown>, explicit?: string): Promise<string | null> {
    if (explicit) {
      this.callEnded(explicit)
      return Promise.resolve(explicit)
    }
    const key = argsKey(args)
    this.pruneNoted()
    const i = this.noted.findIndex((n) => n.server === server && n.tool === tool && n.args === key)
    if (i !== -1) return Promise.resolve(this.noted.splice(i, 1)[0]!.callId)
    if (this.closed) return Promise.resolve(null)
    const waitMs = this.hub.opts.callJoinWaitMs ?? CALL_JOIN_WAIT_MS
    return new Promise((resolve) => {
      const waiter: Waiter = {
        server,
        tool,
        args: key,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== waiter)
          resolve(null)
        }, waitMs),
      }
      waiter.timer.unref?.()
      this.waiters.push(waiter)
    })
  }

  private pruneNoted(): void {
    const cutoff = Date.now() - NOTED_KEEP_MS
    if (this.noted.length && this.noted[0]!.at < cutoff) this.noted = this.noted.filter((n) => n.at >= cutoff)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.cancelAll()
    this.noted = []
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.resolve(null)
    }
    this.hub.release(this)
  }

  private find(server: string): Hit | null {
    if (this.closed) return null
    return this.hub.refsFor(this.session).find((h) => h.server === server) ?? null
  }
}

type RuntimeTool = Awaited<ReturnType<Miniapps['tools']>>[number]

function argsKey(args: unknown): string {
  let v = args
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v) as unknown
    } catch {
      return v as string
    }
  }
  return stable(v ?? {})
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

function withRunStatus(tools: AppToolSpec[], spec: Omit<AppToolSpec, 'name'>): AppToolSpec[] {
  return [...tools.filter((t) => t.name !== RUN_STATUS_TOOL), { name: RUN_STATUS_TOOL, ...spec }]
}

function toSpec(t: RuntimeTool | LinkedTool): AppToolSpec {
  return {
    name: t.name,
    ...(t.title !== undefined ? { title: t.title } : {}),
    ...(t.description !== undefined ? { description: t.description } : {}),
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
    ...('_meta' in t && t._meta ? { _meta: t._meta } : {}),
  }
}

function schemaIssues(schema: Record<string, unknown>, args: Record<string, unknown>): string | null {
  let checked
  try {
    checked = z.fromJSONSchema(schema).safeParse(args, { reportInput: true })
  } catch {
    return null
  }
  return checked.success ? null : issuesText(checked.error)
}
