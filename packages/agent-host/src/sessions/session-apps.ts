import { z } from 'zod'
import { createListeners } from '@cc/common'
import { APP_SERVER_PREFIX, appKeyOf, appServerName, APP_CALL, asksAbout, errorMessage, isAssistantKind, sameApp } from '@cc/protocol'
import type { AppReach, ExternalAppInfo, PermissionPreset, SessionKind } from '@cc/protocol'
import type { AppCallOpts, AppToolResult, AppToolSpec, SessionAppEntry, SessionApps, SessionAppTools } from '../adapters/contract.js'
import { runsUnasked, type RiskTool } from '../apps/contract.js'
import { issuesText } from '../tool-answers.js'
import { unusableAs, type AppCallOutcome, type AppRef, type ExternalApps } from '../apps/external/runtime.js'
import { LINKED_FRESH_MS, LinkedApps, type LinkedTool } from '../links/linked-apps.js'
import { splitQualified } from '../links/machine-ids.js'
import { rpcError } from '../rpc-error.js'
import type { LinkedApproveParams, LinkedApproveResult } from '@cc/protocol'
import { linkedRunStatus, runsNotHere, standIns, type GivenApp } from './linked-session-apps.js'
import { failure, toResult, type AppCallTexts } from './app-results.js'
import { raceTimeout, withTimeout } from '../timing.js'
import { DETACHED_KEEP_MS, RUN_STATUS_TOOL, TOOL_LIST_WAIT_MS } from './app-call-bounds.js'

/**
 * Attaches external apps to a session (M4 A-5) — **which session gets which app**, and the path a session's agent calls an app
 * through, are both decided once, here. The adapter does not know this decision. It attaches the list it is given in its own
 * way (Claude through an in-process proxy server, Codex through a stdio bridge), and every call goes through `call`. `call`
 * invokes the runtime's single path (`ExternalApps.call`) with the caller `{ kind: 'session' }` so a call made by an agent
 * passes the same visibility check, gets the same run id and is recorded as one made by the UI is (A-4, A-6). The one door the
 * core knows about external apps through is `apps/external/runtime.ts` (`host-core-blind-to-apps`). This file uses only that
 * door too.
 */

/**
 * The shape of a session needed to decide which apps to attach — this is the whole of what
 * decision 4 sees. `builderOf` is the app that session is building (M4 C-3): a building session
 * always receives its own app.
 */
export type AppSessionKey = { id: string; kind: SessionKind; projectId: string | null; builderOf?: AppRef | null }

/** The number of early-returned calls one session may hold — past this, the oldest finished ones are dropped first */
const DETACHED_PER_SESSION = 50

/** One call that was already handed back early — filled in once its outcome arrives */
type Detached = { sessionId: string; server: string; startedAt: number; outcome: AppCallOutcome | null }
/** Where one is kept (`SessionAppsHub.detached`): by session and run id */
const detachedKey = (sessionId: string, runId: string) => `${sessionId}\0${runId}`

/**
 * Card-id joining (M4 B-1) — how long a call start seen by the adapter and a call that came in
 * through the bridge wait for each other. Since both are two paths inside the same host (the
 * adapter's stdout, the bridge's WebSocket), they usually meet within a few ms. If the wait is
 * exceeded, that call simply gets no in-conversation card (the call itself keeps running).
 */
export const CALL_JOIN_WAIT_MS = 5_000
/** How long, and how many, unmatched call starts are kept — past this, the oldest are dropped first */
const NOTED_KEEP_MS = 60_000
const NOTED_MAX = 64

type Noted = { callId: string; server: string; tool: string; args: string; at: number }
type Waiter = { server: string; tool: string; args: string; resolve: (callId: string | null) => void; timer: NodeJS.Timeout }

/**
 * One instance of a session's agent calling an app tool (M4 B-1) — listened to by the
 * in-conversation UI.
 *
 * Announced the moment the call is made (does not wait for the outcome). The UI gets tool-input
 * when the call starts and tool-result when it ends — the order of these two promises follows
 * the order of the protocol.
 */
/** A progress line sent by a session's app call — which conversation, which card, and the one line */
export type SessionAppProgress = { sessionId: string; callId: string; message: string }

export type SessionAppCall = {
  sessionId: string
  ref: AppRef
  server: string
  tool: string
  args: Record<string, unknown>
  /** The conversation's tool-card id — either told to us by the adapter or joined by us. null if it is never found */
  callId: Promise<string | null>
  /** The call's outcome (the real one, even for a call that was already handed back early) */
  outcome: Promise<AppCallOutcome>
}

/** An app of the session by its server name; `withheld`: a checkout's copy it is not run as, and why (`standIns`) */
type Hit = { ref: AppRef; server: string; withheld?: string }

/**
 * Apps a session attached **itself**, outside decision 4's scope (#371 part A, an `app` call): a
 * project app another project shares, or a user-folder app attached to a project's session. The
 * hub does not keep them or judge them; it asks this port (sessions/app-access.ts) every time it
 * counts a session's apps, so the answer is never a copy that outlives the person's choice.
 *
 *   attached   what the session attached, with the server name chosen when it did (stable for the
 *              session, so a Codex thread and a later call agree on it)
 *   allowed    whether the session may still use it: the app still shared, the pair of projects still
 *              allowed. Asked again on every count and therefore on every call (`find`), the same
 *              way trust is: turning sharing off takes the tools away from a Claude session at once,
 *              and a Codex thread that still holds the names is refused at the call
 */
export type OnDemandApps = {
  attached(sessionId: string): readonly Hit[]
  allowed(session: AppSessionKey, app: ExternalAppInfo): boolean
}

/**
 * Decision 4's scope, apart from the app's state: whether this session is ever given this app. The
 * assistant gets the user-folder apps, a project's sessions that project's apps (its root app included),
 * and a building session its own app as well (see `refsFor`).
 *
 * Not the root apps for the Assistant (#1205): each one was its own MCP server in every Assistant
 * request, so the list grew with every project the person trusted (#1141 had given them all). It finds and
 * attaches the one it needs (`app` find, sessions/app-access.ts), as a project's session does.
 * The user-folder apps stay: an MCP server the person approved for the Assistant is one (A-7), and it is
 * promised from the start.
 */
function givesApp(session: AppSessionKey, app: Pick<ExternalAppInfo, 'appId' | 'projectId'>): boolean {
  return (
    (isAssistantKind(session.kind) ? app.projectId === null : session.projectId !== null && app.projectId === session.projectId) ||
    (session.builderOf != null && sameApp(session.builderOf, app))
  )
}

/**
 * Where the names a session has seen are kept (#1141): app key → server name, per session. A name a session's agent has
 * called (and a Codex thread keeps for its life) must never come to mean another app, so once given it stays with its
 * app for the session's life, across a host restart and a swap; the key goes with the session (`<name>:<session id>`
 * is purged with it). Absent (tests), names are remembered for this hub's life only.
 */
export type AppNameBook = {
  load(sessionId: string): Record<string, string>
  save(sessionId: string, names: Record<string, string>): void
}

/** `session_app_names:<session id>` in the store's settings: one JSON object per session */
export const APP_NAMES_PREFIX = 'session_app_names:'

/** A project's name as one segment of a server name: lowercase letters, digits and single hyphens */
const nameSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/, '')

/**
 * `app-<id>` when `taken` does not hold it; else, with a `qualifier` (a project's slug), `app-<id>-<qualifier>`, then
 * `-2`, `-3`, …; without one, `app-<id>-2`, `-3`, ….
 */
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

/**
 * An app's name in a session as the model writes it (#2231): its server name of before without `app-` (`board`,
 * `board-centralu`, `board-2`). The book (#1141) keeps the server names, which a session's earlier turns used.
 */
export const appNameOf = (server: string): string => (server.startsWith(APP_SERVER_PREFIX) ? server.slice(APP_SERVER_PREFIX.length) : server)

/**
 * The order apps new to a session are named in, when several arrive in one count: by id, the user folder's first, then
 * by project. Only the first naming follows it; after that a name stays with its app (`AppNameBook`).
 */
const byNameOrder = (x: Pick<ExternalAppInfo, 'appId' | 'projectId'>, y: Pick<ExternalAppInfo, 'appId' | 'projectId'>): number =>
  x.appId.localeCompare(y.appId) || (x.projectId === y.projectId ? 0 : x.projectId === null ? -1 : y.projectId === null ? 1 : x.projectId.localeCompare(y.projectId))

/** Asks a linked host to decide a hop for one of its sessions; null when that host is not linked here */
export type LinkedApprove = (peer: string, p: LinkedApproveParams, signal: AbortSignal) => Promise<LinkedApproveResult> | null

/** Whether a tool runs without a card, as this host reads it: read-only, or unasked by its risk; one this host has not listed asks */
const unaskedHere = (found: RiskTool | undefined, own: boolean, args: Record<string, unknown>): boolean =>
  !!found && (found.annotations?.readOnlyHint === true || runsUnasked(found, { own, args }))

export class SessionAppsHub {
  /** session id → the attachment of the handle currently alive for it. Swapping the handle out lets a new one take its place */
  private live = new Map<string, Attachment>()
  /**
   * `<session id>\0<run id>` → an early-returned call (`detachedKey`): a linked host chooses its run ids, so two sessions
   * may hold the same one (#1938). **Kept on the hub, not on the handle** — even after a
   * session respawns (resume, restart), the same session's agent must be able to keep asking
   * about it with the same id.
   */
  readonly detached = new Map<string, Detached>()
  private callListeners = createListeners<SessionAppCall>((err) => console.error(`[apps] session-call listener failed:`, err))
  private progressListeners = createListeners<SessionAppProgress>((err) => console.error(`[apps] session-call progress listener failed:`, err))
  private goneListeners = createListeners<string>((err) => console.error(`[apps] session-gone listener failed:`, err))

  constructor(
    readonly rt: ExternalApps,
    readonly opts: {
      /** The words of a call's refusals (tools/app-call-texts.ts) */
      texts: AppCallTexts
      /** The host's `run_status` tool, added to every app's list (tools/app-call-texts.ts `RUN_STATUS_SPEC`) */
      runStatus: AppToolSpec
      toolListWaitMs?: number
      callJoinWaitMs?: number
      onDemand?: OnDemandApps
      /** Where the names a session has seen are kept (#1141) */
      names?: AppNameBook
      /** A project's name, for the name of a later app with an id another app of the session already has */
      projectName?: (projectId: string) => string | undefined
      /**
       * The person's say on an app tool that does not run unasked (#2231, decision 5): the host decides at the call, with
       * its arguments, on every CLI. Absent only in tests that run no card, where every call runs
       */
      approval?: AppApproval
      /**
       * The apps of linked hosts (#1938, links/linked-apps.ts): a machine's project apps a hub's session attaches, and a
       * hub's apps a session it started on a machine is given. Absent: this host's apps only
       */
      linked?: LinkedApps
    },
  ) {
    rt.approveCallsWith((sessionId, call, signal, waitMs) => this.approveChainHop(sessionId, call, signal, waitMs))
  }

  /** The apps a session may be given or attach: this host's, and what its linked hosts last listed for it (#1938) */
  appsOf(sessionId: string): ExternalAppInfo[] {
    const linked = this.opts.linked?.infos(sessionId) ?? []
    return linked.length ? [...this.rt.list(), ...linked] : this.rt.list()
  }

  /** An app's model tools as last listed: this host's runtime's, or what the app's linked host listed for this session */
  knownTools(sessionId: string, ref: AppRef): readonly (RuntimeTool | LinkedTool)[] | null {
    return LinkedApps.owns(ref) ? (this.opts.linked?.knownTools(sessionId, ref) ?? null) : this.rt.knownTools(ref, 'model')
  }

  /** An app's model tools, read now: this host's app is started to list them; a linked host is asked again when its list is old */
  listTools(sessionId: string, ref: AppRef): Promise<readonly (RuntimeTool | LinkedTool)[]> {
    if (!LinkedApps.owns(ref)) return this.rt.tools(ref, 'model')
    return this.opts.linked ? this.opts.linked.tools(sessionId, ref) : Promise.resolve([])
  }

  /**
   * The person's say on one call of an app tool made for this session (#2231, owner 12-06), wherever it comes from: its own
   * `app` call, an inline view in its conversation or a chain of app calls it started (`madeFor` (apps/external/chain-start.ts)). null when the
   * call may run, else why not. A tool that runs unasked never asks (`runsUnasked`; "own" is read from the session, as a
   * tool the list does not show is not); otherwise the preset decides (`PRESET_ASKS.appTool`), with the card in the
   * session's slot. A card the person has not answered within `waitMs` is withdrawn, so a bridge's ceiling never cuts a
   * call that is waiting on them. null at once when no card stands, so a call that asks nothing waits on nothing
   */
  approveCall(
    call: { sessionId: string; ref: AppRef; app: string; tool: string; found: RiskTool | undefined; args: Record<string, unknown> },
    signal: AbortSignal,
    waitMs?: number,
  ): Promise<string | null> | null {
    const approval = this.opts.approval
    if (!approval) return null
    const session = this.live.get(call.sessionId)?.session
    /*
     * "Own" is read from the session, not from the app: the app is a project's own when the session belongs to that project
     * (`givesApp`), and only an app whose project is trusted is found. The Assistant has no project, and an app the session
     * attached itself belongs to another project or to the user: neither is covered by this project's trust
     */
    const own = !!session && !isAssistantKind(session.kind) && call.ref.projectId !== null && (call.ref.projectId === session.projectId || this.gives(session, call.ref))
    return this.decide(call, unaskedHere(call.found, own, call.args), approval, signal, waitMs)
  }

  /**
   * A call an app makes in a chain a session started. A linked host's session (`<machine>.<id>`): its own host decides, as for one of its own
   * sessions (owner 12-06), never "own" here; any other as the session's own call
   */
  private approveChainHop(sessionId: string, call: { ref: AppRef; app: string; tool: RiskTool & { name: string }; args: Record<string, unknown> }, signal: AbortSignal, waitMs: number): Promise<string | null> | null {
    const linked = splitQualified(sessionId)
    if (!linked || !this.opts.approval) return this.approveCall({ sessionId, ...call, tool: call.tool.name, found: call.tool }, signal, waitMs)
    const unasked = unaskedHere(call.tool, false, call.args)
    return this.askLinked(linked, { session: linked.id, app: call.app, tool: call.tool.name, args: call.args, unasked, waitMs }, signal)
  }

  /**
   * A linked host's ask for one of the sessions here (`host.approveAppCall`, `hub.approveAppCall`), decided as its own calls are, the card
   * naming that host. Taken only for a session with a call into that host (`LinkedApps.calledInto`, review H1): any other raises no card
   */
  approveForLinked(peer: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<string | null> | null {
    if (!this.opts.linked?.calledInto(p.session, peer.id)) throw rpcError(`That session called no app on ${peer.name}`)
    const approval = this.opts.approval
    return approval ? this.decide({ sessionId: p.session, app: `${p.app} on ${peer.name}`, tool: p.tool, args: p.args }, p.unasked, approval, signal, p.waitMs) : null
  }

  private decide(call: { sessionId: string; app: string; tool: string; args: Record<string, unknown> }, unasked: boolean, approval: AppApproval, signal: AbortSignal, waitMs: number | undefined): Promise<string | null> | null {
    if (!asksAbout(approval.preset(call.sessionId), 'appTool', !unasked)) return null
    return this.cardFor(call, approval, signal, waitMs)
  }

  private linkedApprove: LinkedApprove | null = null

  useLinkedApprovals(fn: LinkedApprove): void {
    this.linkedApprove = fn
  }

  /** The session's own host decides; an older one that does not know the ask, or none linked, refuses the hop */
  private async askLinked(peer: { machine: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<string | null> {
    const asked = this.linkedApprove?.(peer.machine, p, signal)
    if (!asked) return this.opts.texts.appLinkedCannotAsk
    try {
      return (await asked).refused
    } catch (e) {
      // The words are the only sign: a build without the ask answers it as any method it lacks, `internal` with no data (rpc.ts, reverse-calls.ts)
      return /Unknown method/.test(errorMessage(e)) ? this.opts.texts.appLinkedCannotAsk : `${errorMessage(e).replace(/\.$/, '')}. Nothing ran.`
    }
  }

  private async cardFor(call: { sessionId: string; app: string; tool: string; args: Record<string, unknown> }, approval: AppApproval, signal: AbortSignal, waitMs: number | undefined): Promise<string | null> {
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

  /** Whether the session is given this app (decision 4), a linked host's included: a started agent's parent project's (§13.5) */
  gives(session: AppSessionKey, app: Pick<ExternalAppInfo, 'appId' | 'projectId'>): boolean {
    return LinkedApps.owns(app) ? !!this.opts.linked?.gives(session.id, { projectId: app.projectId, appId: app.appId }) : givesApp(session, app)
  }

  /**
   * A session moved into a project behind its handle's back (#1141: a user-folder app's builder or agent, when the app's
   * folder became a project in place). The live attachment's view of the session follows — its project, and the app it
   * builds now under that project — and is counted again, so the builder is given its own app without a restart.
   */
  sessionMoved(sessionId: string, projectId: string): void {
    const a = this.live.get(sessionId)
    if (!a) return
    a.session.projectId = projectId
    if (a.session.builderOf && a.session.builderOf.projectId === null) a.session.builderOf = { projectId, appId: a.session.builderOf.appId }
  }

  /** Creates the attachment for one handle — handed to the adapter, and closed by the adapter when the handle closes */
  attach(session: AppSessionKey): SessionAppAttachment {
    const a = new Attachment(this, session)
    this.live.set(session.id, a)
    return a
  }

  /**
   * The door the `app` tool comes in through (#2231), on every CLI: the attachment of the session's **currently live
   * handle**, or null when it has none (asleep or closed), so no app is called in the name of a session with no handle.
   */
  liveFor(sessionId: string): SessionAppAttachment | null {
    return this.live.get(sessionId) ?? null
  }

  /**
   * Listens for a session's app calls (M4 B-1). The in-conversation UI checks here whether a
   * tool has a screen attached and opens it. This layer does not know about the UI — it only
   * announces.
   */
  onCall(listener: (c: SessionAppCall) => void): () => void {
    return this.callListeners.add(listener)
  }

  /**
   * Listens for progress lines sent by a session's app call (M4 D) — a one-liner such as
   * "waiting on the person" received from an app's intermediary. The manager attaches it to that
   * session's tool card as running output. This layer does not know about the conversation — it
   * only announces.
   */
  onCallProgress(listener: (p: SessionAppProgress) => void): () => void {
    return this.progressListeners.add(listener)
  }

  /** @internal The attachment announces one progress line */
  progress(p: SessionAppProgress): void {
    this.progressListeners.emit(p)
  }

  /** A session has **been deleted** (different from being asleep — an asleep session wakes back up). The signal to tear down that session's UI */
  onSessionGone(listener: (sessionId: string) => void): () => void {
    return this.goneListeners.add(listener)
  }

  /** Called by the manager when it deletes a session */
  sessionGone(sessionId: string): void {
    this.opts.linked?.forget(sessionId)
    this.goneListeners.emit(sessionId)
  }

  /** @internal The attachment announces one call — a listener's failure does not block the call */
  announce(c: SessionAppCall): void {
    this.callListeners.emit(c)
  }

  /** @internal A closed attachment vacates its spot — does not touch it if a new handle has already taken over */
  release(a: Attachment): void {
    if (this.live.get(a.session.id) === a) this.live.delete(a.session.id)
  }

  /**
   * The apps this session receives (decision 4). The assistant: the user-folder apps — it belongs to no project, so it gets no
   * project's inner apps, and it attaches a root app when it needs one (#1205, `givesApp`); a project's session: that project's
   * apps, only if the project is trusted. A worktree session carries the same project id, so it receives the root's apps too
   * (A-2: one instance per project); no project: none; a building session (C-3): the above, plus **its own app** — the building
   * session of a user-folder app has no project, so the rule above would give it nothing. Calling the tools of the app it is
   * building is exactly that session's job. Trust is read from the runtime's state (`untrusted`), the one source of truth (the
   * store), fresh on every call: a copy here would keep answering "yes" after trust is revoked.
   */
  refsFor(session: AppSessionKey): Hit[] {
    /*
     * An untrusted project's apps attach nowhere (owner, #1141): its root app and the apps inside it, to no session, its
     * own project's included, and under `auto` too. #603's opening of an untrusted project's apps to an auto session
     * no longer applies to apps; the project's sessions still run and may read its code
     */
    /*
     * A started agent on a machine works for its parent's project on the hub (#1938): its checkout's copies never run for it,
     * so one that cannot run here (off on this computer, §13.7, or broken) still holds its name for the hub's app
     */
    const usable = this.appsOf(session.id).filter((a) => unusableAs(a) === null || runsNotHere(this.opts.linked, session, a))
    const given = standIns(this.opts.linked, session, usable.filter((a) => this.gives(session, a)))
    const hits = this.named(session, given).sort((x, y) => x.server.localeCompare(y.server))
    /*
     * Then what the session attached itself (#371 part A), after decision 4's apps and in the order it
     * attached them. One the rule already gives is not added twice, and one whose server name is taken
     * (an app that later appeared in the session's own project under the same name) steps back: the
     * session's own app keeps its name, which every earlier turn of the conversation used.
     */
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

  /** Names this hub has given, per session: the book's, read once, and what it gave since */
  private names = new Map<string, Record<string, string>>()

  /** The books changed behind this hub (#1141: an app moved into a project carries its names to its new key): read again */
  reloadNames(): void {
    this.names.clear()
  }

  /**
   * The server names of the apps decision 4 gives a session (#1141): a name the session has seen stays with its app for
   * the session's life, even while the app is gone, so it never comes to mean another app; an app new to the session
   * gets `app-<id>` when no app of the session holds it, else a name qualified by its project
   * (`app-<id>-<project>`, then `-2`, … if that is taken too). What it attached itself keeps the names it was given
   * then (`OnDemandApps`), and those are taken as well.
   */
  private named(session: AppSessionKey, apps: readonly GivenApp[]): Hit[] {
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

  /** The names this session has seen its apps under, by app key (#1141): the book's, read once, and what was given since */
  private bookOf(sessionId: string): Record<string, string> {
    let book = this.names.get(sessionId)
    if (!book) {
      book = { ...(this.opts.names?.load(sessionId) ?? {}) }
      this.names.set(sessionId, book)
    }
    return book
  }

  /**
   * The server name an `app` call gives an app (#1141, third review): the one this session saw it under before, if no other
   * app of the session holds it now, else the first free `app-<id>`, `app-<id>-2`, …. Never a name the session's book
   * gives another app, so an app gone for a moment (its manifest broken while it is edited) finds its name free when it
   * returns, and the name is written in the book, so it stays with this app too. `inUse` is what the session holds now.
   */
  claimAttachName(sessionId: string, ref: AppRef, inUse: readonly string[]): string {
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

  /**
   * Whether a session can use one app's tools right now, and if not, why (#308, `apps.reach`). The same
   * rule as `refsFor`, asked the other way round so the answer can name what fails first: an app this
   * session is never given (`other-project`) before one it would be given but cannot be attached
   * (trust, then the app's own state). `session` is null for a session that gets no apps at all (one stood
   * up by an app, manager `appsFor`). Every agent reaches its apps through Centralu's `app` tool (#2231), so
   * what the rule gives is what the agent can call, at once. A root app the Assistant may attach and has not
   * is reachable (#1205): its agent attaches it with an `app` call, and the person has nothing to do.
   */
  reach(session: AppSessionKey | null, ref: AppRef): AppReach {
    const app = this.rt.list().find((a) => sameApp(a, ref))
    if (!app) return { reachable: false, reason: 'unavailable' }
    // An app the session attached itself (#371 part A) counts like one the rule gives, under the name it was given
    const own = session?.id ? this.opts.onDemand?.attached(session.id).find((x) => sameApp(x.ref, ref)) : undefined
    const onDemand = !!session && !!own && this.opts.onDemand!.allowed(session, app)
    // A root app the Assistant has not attached (#1205): it attaches it itself, with nothing for the person to do
    const selfServed = !!session && !own && isAssistantKind(session.kind) && app.root === true && !!this.opts.onDemand
    // One it attached whose project has since lost trust: the person is told to trust the project, not that it is another's
    const lostTrust = !!own && app.status === 'untrusted'
    if (!session || (!givesApp(session, app) && !onDemand && !selfServed && !lostTrust)) return { reachable: false, reason: 'other-project' }
    // A checkout's copy a started agent never runs (#1938, `standIns`): its hub's app or nothing
    if (runsNotHere(this.opts.linked, session, app)) return { reachable: false, reason: 'unavailable' }
    // An untrusted project's apps attach nowhere, auto included (owner, #1141)
    if (app.status === 'untrusted') return { reachable: false, reason: 'untrusted' }
    const unusable = unusableAs(app)
    if (unusable !== null) return { reachable: false, reason: 'app-unusable', status: unusable }
    if (selfServed && !this.opts.onDemand!.allowed(session, app)) return { reachable: false, reason: 'other-project' }
    return { reachable: true }
  }

  /** @internal Records an early-returned call — sweeps out old ones every time it does */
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

/**
 * The app a name means in this session (#2231): the name the `app` tool lists (`board`), or the server name a session's
 * earlier turns used (`app-board`). The listed name wins where both would match.
 */
export function namedApp<T extends { server: string }>(apps: readonly T[], name: string): T | undefined {
  const n = name.trim()
  return apps.find((a) => a.server === appServerName(n)) ?? apps.find((a) => a.server === n)
}

/** What the `app` tool and the adapter see of a session's live attachment (#2231) */
export type SessionAppAttachment = SessionApps & SessionAppTools

/**
 * The person's say on an app call (#2231): the session's preset now, and the host's card in the session's approval slot
 * (`HostCards.askHost`). The person's own CLI settings are not read: a session under them gets the card (owner 12-06)
 */
export type AppApproval = {
  preset(sessionId: string): PermissionPreset
  ask(sessionId: string, detail: { kind: 'other'; raw: string; about: typeof APP_CALL }, signal: AbortSignal): Promise<'allow' | 'always' | 'deny' | null>
}

/** The attachment for one handle — what the adapter and the `app` tool see of a session's apps */
class Attachment implements SessionAppAttachment {
  /**
   * Calls made by this handle that have not finished yet (including early-returned ones, and ones waiting on the person's
   * card). When the session stops or the handle closes, everything here is cancelled — the cancellation is carried by the
   * runtime all the way down to the app (notifications/cancelled) and any intermediary work beneath it (A-4's parent
   * signal), and a card still standing is withdrawn.
   */
  private inflight = new Set<AbortController>()
  private closed = false
  /** Card-id joining (B-1) — call starts seen by the adapter, and calls waiting to be joined */
  private noted: Noted[] = []
  private waiters: Waiter[] = []

  constructor(
    private hub: SessionAppsHub,
    readonly session: AppSessionKey,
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
        name: appNameOf(server),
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
    if (!hit) throw new Error(this.hub.opts.texts.appNotHere(appNameOf(server)))
    if (hit.withheld) return []
    const known = LinkedApps.owns(hit.ref) ? null : this.hub.knownTools(this.session.id, hit.ref)
    if (known) return withRunStatus(known.map(toSpec), this.hub.opts.runStatus)
    /*
     * This is the first moment it is needed — spin up the app and read its list. If the cap is exceeded or it fails to
     * start, answer with an empty list and log the reason. Starting itself keeps going in the background, and the next
     * listing has the tools.
     */
    try {
      return withRunStatus((await withTimeout(this.hub.listTools(this.session.id, hit.ref), this.hub.opts.toolListWaitMs ?? TOOL_LIST_WAIT_MS, 'Its tool list')).map(toSpec), this.hub.opts.runStatus)
    } catch (err) {
      console.error(`[apps] ${server} listed no tools for now: ${errorMessage(err).split('\n')[0]}`)
      return withRunStatus([], this.hub.opts.runStatus)
    }
  }

  /**
   * One call of the `app` tool (#2231), in order: the app must be this session's now; the tool must exist and the arguments
   * fit its schema, or the answer is the schema and nothing runs; the person's card where the preset asks (`approve`); then
   * the runtime's one call path.
   */
  async call(server: string, tool: string, args: Record<string, unknown>, opts: AppCallOpts = {}): Promise<AppToolResult> {
    let hit = this.closed ? null : this.find(server)
    // A copy withheld for its hub's app (#1938): the hub's list is read first, which may name its app in the copy's place
    if (hit?.withheld) {
      await this.ready()
      hit = this.find(server)
    }
    if (!hit) return failure(this.hub.opts.texts.appNotHere(appNameOf(server)))
    if (hit.withheld) {
      this.hub.opts.linked?.withheldCall(this.session.id, appNameOf(server))
      return failure(hit.withheld)
    }
    const tools = await this.tools(server)
    const spec = tools.find((t) => t.name === tool)
    /*
     * A tool not in the session's list (an app-only tool, a guess) goes to the runtime all the same, unasked: it is refused
     * there and recorded as every refused call is (`notListed`), so the app's runs show what an agent tried. Never run
     */
    if (!spec) {
      const refused = await this.callNow(server, tool, args, { notListed: true, ...(opts.callId ? { callId: opts.callId } : {}) })
      // A linked host's app with no list here (its host away since this host started): that host's answer says why
      if (LinkedApps.owns(hit.ref) && tools.every((t) => t.name === RUN_STATUS_TOOL)) return refused
      return failure(this.hub.opts.texts.appNoTool(appNameOf(server), tool, tools.map((t) => t.name)))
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
      // The host's `run_status` only reads; the tool as last listed, none when this host has not read the list (it asks)
      const found = tool === RUN_STATUS_TOOL ? { annotations: { readOnlyHint: true } } : this.hub.knownTools(this.session.id, hit.ref)?.find((t) => t.name === tool)
      const call = { sessionId: this.session.id, ref: hit.ref, app: appNameOf(server), tool, found, args }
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
    // An unattached app never reaches the runtime — the only apps this session can call are the ones decision 4 gave it
    if (!hit) return failure(this.hub.opts.texts.appNotHere(appNameOf(server)))
    if (hit.withheld) return failure(hit.withheld)
    if (tool === RUN_STATUS_TOOL) return await this.runStatus(hit, args)

    /*
     * One cancellation handle per call — whichever comes first pulls it, either the caller's
     * signal (the CLI's notifications/cancelled) or this session stopping (cancelAll). Even a
     * call that was already handed back early stays here until it actually finishes.
     */
    const abort = new AbortController()
    const onUp = () => abort.abort()
    if (opts.signal?.aborted) abort.abort()
    else opts.signal?.addEventListener('abort', onUp, { once: true })
    this.inflight.add(abort)

    let runId: string | null = null
    /** This call's conversation card — joined below. Progress lines arrive after the call reaches the app, by which point it is set */
    let card: Promise<string | null> | null = null
    const sessionId = this.session.id
    const onProgress = (message: string) =>
      void card?.then((callId) => {
        // A call with no card (e.g. a call from a Claude subagent) has nowhere to attach the message — the call itself keeps running
        if (callId) this.hub.progress({ sessionId, callId, message })
      })
    const how = { signal: abort.signal, onRun: (id: string) => (runId = id), ...(opts.notListed ? { notListed: true as const } : {}) }
    // An app of a linked host is called there (#1938): the same card, wait and record here, its run on the app's host
    const linked = LinkedApps.owns(hit.ref) ? this.hub.opts.linked : undefined
    const pending = (
      linked
        ? linked.call(sessionId, hit.ref, tool, args, { ...how, name: appNameOf(server) })
        : this.hub.rt.call(hit.ref, tool, args, { kind: 'session', sessionId: this.session.id }, { ...how, onProgress })
    )
      // Vanished mid-call (the app's folder was deleted) — return it as a failed call instead of throwing
      .catch((err: Error): AppCallOutcome => ({ runId: runId ?? '', status: 'error', result: null, error: err.message, durationMs: 0 }))
      .finally(() => {
        this.inflight.delete(abort)
        opts.signal?.removeEventListener('abort', onUp)
      })
    // The in-conversation UI (B-1) listens here — every call goes through joining: each call must consume its own noted start, or a leftover entry could be joined to the wrong call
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

    /*
     * **The call on the timed-out side** (the plan's "long-running calls"). Codex cuts off an MCP
     * tool call at 300 seconds. Before that (at 240 seconds), the run id and "still running" are
     * handed back early, and the call is left running — its result still lands in the app's UI
     * and record, and the agent follows up with `run_status`. Left to be cut off, the app's work
     * would keep going while the agent lost any way to get the result.
     */
    const first = await raceTimeout(
      pending.then((o) => ({ o })),
      opts.waitMs,
      null,
    )
    if (first) return toResult(first.o, this.hub.opts.texts)
    const entry: Detached = { sessionId: this.session.id, server, startedAt: Date.now() - opts.waitMs, outcome: null }
    this.hub.remember(runId!, entry)
    void pending.then((o) => (entry.outcome = o))
    // The app tool words it from the run id (tools/app-tool.ts stillRunningText)
    return { content: [], isError: false, structuredContent: { runId, status: 'running' } }
  }

  /**
   * `run_status` — sees only the runs this session made **to this app**. A run made by another
   * session or by the UI is invisible, since its result belongs to that other side (even knowing
   * its run id does not help).
   *
   * An early-returned run answers with the full result body; every other run (one that finished
   * in time, or an old one) answers only with whatever status and reason the record knows — the
   * record keeps no result body (A-6: even the arguments are kept only as a summary).
   */
  private async runStatus(hit: Hit, args: Record<string, unknown>): Promise<AppToolResult> {
    const runId = typeof args.run_id === 'string' ? args.run_id.trim() : ''
    const texts = this.hub.opts.texts
    if (!runId) return failure(texts.runNeedsId)
    const d = this.hub.detached.get(detachedKey(this.session.id, runId))
    const linked = LinkedApps.owns(hit.ref) ? this.hub.opts.linked : undefined
    // A run on a linked host whose call lost its link (#1938): its outcome is that host's to say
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
    if (!row) return failure(texts.runUnknown(runId))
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
    const server = namedApp(this.hub.refsFor(this.session), app)?.server
    if (!server) return
    const key = argsKey(args)
    // The bridge arrived first — the waiting call is exactly this card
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

  /**
   * This call's card id (B-1).
   *
   * **If the adapter tells us the id, that is the answer** — it is the id the agent's MCP client
   * sent along with the request, so no joining is needed. Any noted start under the same id is
   * discarded (the case where both paths announced it). If there is none, it is the oldest noted
   * start whose (server, tool, args) match. If there is not one of those yet either, wait a
   * moment — the adapter's notification can arrive later than the bridge's call.
   */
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
    // A closed handle's calls have nowhere to be received — stop even the early-returned ones
    this.cancelAll()
    this.noted = []
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.resolve(null)
    }
    this.hub.release(this)
  }

  /**
   * server name → app. **Decision 4 is re-checked on every call** — even an app that was attached
   * when the session spawned is not called if it has since lost trust or halted. Codex cannot
   * change the servers attached while a thread is running, so this check is the actual place that
   * blocks a detached app.
   */
  private find(server: string): Hit | null {
    if (this.closed) return null
    return this.hub.refsFor(this.session).find((h) => h.server === server) ?? null
  }
}

type RuntimeTool = Awaited<ReturnType<ExternalApps['tools']>>[number]

/**
 * The comparison key for arguments — JSON that ignores key order. The arguments the adapter sees
 * may be a string (Codex's `item.arguments`) or an object. If it is a string, it is parsed and
 * brought to the same shape.
 */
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

/** Adds the host's `run_status` to an app's tool list — an app tool with the same name is hidden */
function withRunStatus(tools: AppToolSpec[], spec: AppToolSpec): AppToolSpec[] {
  return [...tools.filter((t) => t.name !== RUN_STATUS_TOOL), spec]
}

/** A runtime tool (MCP `Tool`) → the shape exposed to a session. outputSchema is dropped (see below) */
function toSpec(t: RuntimeTool | LinkedTool): AppToolSpec {
  /*
   * Why outputSchema is not carried over: a result that has gone through the proxy server can
   * disagree with the shape the app declared — a refusal or a cancellation is a one-line message
   * made by the host. If a receiving client trusts the declaration and validates against it, that
   * one line turns into "the shape is wrong," and the real reason gets hidden. structuredContent
   * is still carried through on the result as-is.
   */
  return {
    name: t.name,
    ...(t.title !== undefined ? { title: t.title } : {}),
    ...(t.description !== undefined ? { description: t.description } : {}),
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
    ...('_meta' in t && t._meta ? { _meta: t._meta } : {}),
  }
}

/**
 * What a tool's input schema refuses in a call's arguments, or null (#2231): read with zod's JSON Schema reader, so the
 * check is the one Centralu's own tools get. A schema zod cannot read is not checked, as neither CLI checked it before.
 */
function schemaIssues(schema: Record<string, unknown>, args: Record<string, unknown>): string | null {
  let checked
  try {
    checked = z.fromJSONSchema(schema).safeParse(args)
  } catch {
    return null
  }
  return checked.success ? null : issuesText(checked.error)
}
