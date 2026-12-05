import { durationText } from '../../timing.js'
import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { NOTICE_TOOL, type BrokerCall, type BrokerToolName } from './broker.js'
import {
  HOST_CAPABILITIES,
  capabilityKey,
  hostCapabilityText,
  isHostCapability,
  usesStamp,
  type Capability,
  type CapabilityBook,
  type HostCapability,
} from './capabilities.js'
import type { AppManifest } from './manifest.js'
import type { AppRef } from './ref.js'
import { RunRow, type RunLedger } from './runs.js'
import { appKeyOf, sameApp } from '@cc/protocol'
import { NO_AGENT_ADAPTER } from '../../tool-answers.js'

/**
 * The broker desk (M4 D) — the **one place** that resolves what an app requests over fd 3.
 *
 * Once the gatekeeper (`broker.ts`) checks only "is there a run currently open for this pipe's app"
 * and hands it off, this is where a single request is fully processed: did the manifest declare it
 * (`uses`), what resolves it (each tool's own body), and what gets returned. Anything not declared is
 * refused before it ever reaches the body (treating an absent declaration as "everything" would be
 * dangerous, see manifest.ts). What is declared is the consent (#2237): the person decided to run the
 * app with its `uses` shown (the project's trust, the user folder, an import's review), so a declared
 * request runs with no card, unless a caller is under `safe` (`permit`).
 *
 * The part of the body that only the host's core can do (starting an agent session) is received
 * through `BrokerHost`. The runtime knows nothing about sessions
 * (`host-app-runtime-physics-only`) — the shape needed is declared here, and the manager fills it in
 * when it receives the runtime (`useExternalApps`).
 */

/** A requesting app — the app the pipe identified, and the manifest read when its process started */
export type DeskApp = {
  ref: AppRef
  /** The name a person reads (the manifest's `name`) */
  name: string
  manifest: AppManifest
}

/** A session an app starts (D-1, design §7) — the shape the desk hands to the host after checking the declaration and the tool */
export type AgentRunRequest = {
  app: AppRef
  appName: string
  /** The tool the desk chose — one the manifest allows */
  tool: string
  /** The words of the mail that is the session's work, needing a reply */
  task: string
  /** The choices that mail offers, if any */
  choices?: string[]
  /**
   * Who has a call open into the requesting app now, whatever run id the app cited (`DeskApps.agentCallers`): the agent
   * never runs above the lowest of them (owner decision 2026-11-05, `appAgentPreset`)
   */
  callers: AgentCaller[]
}

/**
 * Where one open call into an app starts (`AppCalls.agentCallers`): a session (its own call, or an inline view in its
 * conversation), a screen the person opened in the window, or a chain that can no longer be followed
 */
export type AgentCaller = { kind: 'session'; sessionId: string } | { kind: 'person' } | { kind: 'unknown' }

/** The session a request started and the mail that is its work: the app reads that mail's replies itself (`BrokerHost.appAnswers`) */
export type AgentRunResult = { sessionId: string; mailId: string }

/**
 * What the desk asks of the runtime — the app list, and the single path for calling an app's tool
 * (`ExternalApps.call`). It receives only these two so it never has to look inside the runtime: a
 * call between apps (D-2) also has to pass through the same path a screen's or a session's call does
 * (audience, run id, cancellation, the ledger).
 */
export type DeskApps = {
  /** Whether an app with this name is in the list — this also includes an app with an invalid manifest or an untrusted project's app (calling it gets refused with that reason) */
  has(ref: AppRef): boolean
  /** The root apps (#1141) with this id, whatever their project — a project that is an app is reached by its id, as a user-folder app was */
  roots(id: string): AppRef[]
  /** The name a person reads for an app — the manifest's `name`, or the id if absent */
  name(ref: AppRef): string
  /** A function that masks this app's stored secrets — arguments and reasons written to the ledger (D-6) are masked by the same rule as a tool call's own record */
  redactor(ref: AppRef): (text: string) => string
  /**
   * The chain leading up to this run (D-5) — from the call that started the chain to this run, with
   * one of an app's tool calls as one hop. Runaway prevention checks depth and repetition against
   * this.
   */
  chain(runId: string): { ref: AppRef; tool: string }[]
  /**
   * **Who started** the chain this run belongs to (D-4) — walking up through parents to the first
   * caller that is not an app. If it is a session, the question is attributed to that session; if a
   * screen, to that app's fixed screen. Returns null if the chain can no longer be followed (the
   * parent has already ended).
   */
  origin(runId: string): CapabilityOrigin | null
  /**
   * Where every call open into this app now starts (owner decision 2026-11-05), not only the cited run's: an app could
   * cite a run of its own that a screen holds open while it serves a session's call. A call another app made counts
   * that app's own callers, so an app called through `call_app` inherits its caller's cap
   */
  agentCallers(ref: AppRef): AgentCaller[]
  /**
   * The person denied this run's request (D-4) — either they pressed Deny right there, or it is a
   * remembered denial. If the requesting app's tool fails because of this, that failure is not a bug
   * in the app, it is the person's decision: the runtime records it in the error bundle so the screen
   * can state it that way (alongside C-6).
   */
  denied(runId: string, denial: CapabilityDenial): void
  /** The session a notice address names, if this app was given it with a call (#1161 item 1, `notices.ts`) */
  noticeSession(ref: AppRef, address: string): string | null
  call(
    ref: AppRef,
    tool: string,
    args: Record<string, unknown>,
    caller: { kind: 'app'; parentRunId: string },
    opts: { signal: AbortSignal },
  ): Promise<{ status: string; result: CallToolResult | null; error: string | null }>
}

/** One capability the person denied — which app tried to do what (the exact wording shown in the question). The place to reverse it is that app's runs panel */
export type CapabilityDenial = { app: AppRef; name: string; capability: string; text: string }

/** Where a question is attributed — the session that started the chain, or the app of the screen that started it */
export type CapabilityOrigin = { kind: 'session'; sessionId: string } | { kind: 'view'; app: AppRef }

/** One thing asked of the person (D-4) — built by the desk and handed to the host */
export type CapabilityQuestion = {
  /** The app that wants to use the capability */
  app: AppRef
  appName: string
  /** The memory key (`capabilityKey`) */
  capability: string
  /** What it wants to do — "run an agent (Claude Code) in a new session" */
  text: string
  origin: CapabilityOrigin
  /**
   * When it was asked. Comes from **the same clock read** as the expiry — if the receiving side read
   * `Date.now()` separately instead, the 1ms drift between the two would turn a "5-minute question"
   * into 4 minutes 59.999 seconds (a test occasionally caught exactly that).
   */
  askedAt: number
  /** If there is no answer by this time, the desk closes it as a denial */
  expiresAt: number
}

/** The part of the broker's body the host's core fills in */
export type BrokerHost = {
  /** The default agent tool for this scope — the project's default tool for a project app, the Assistant's tool for a user-folder app */
  defaultAgentTool(projectId: string | null): string | null
  /**
   * Starts a new session under the app and mails it the task from the app (design §7), then answers at once. If the tool
   * is unavailable (not installed, not logged in), throws with a reason — that reason is exactly the message the app receives.
   */
  startAgent(req: AgentRunRequest): Promise<AgentRunResult>
  /**
   * Reads one piece of host data (D-3). Called only after the desk has already checked the name
   * (against the closed list) and the declaration. The app decides the scope: a project app gets that
   * project, a user-folder app gets the whole user. If it cannot be given (a user-folder app asking
   * for git.status), this throws with a reason.
   */
  hostData(name: HostCapability, app: AppRef): Promise<Record<string, unknown>>
  /** The human-readable name of an agent tool — written into the question ("Claude Code") */
  agentLabel(tool: string): string
  /**
   * Asks the person (D-4) — through that session's approval card if the chain started from a
   * session, or on that app's fixed screen if it started from a screen. If the signal fires (time
   * ran out, the request was cancelled), withdraws the question and resolves with null. Remembering
   * the answer is the desk's job.
   */
  askCapability(q: CapabilityQuestion, signal: AbortSignal): Promise<'allow' | 'deny' | null>
  /**
   * Whether the person is asked before a declared request runs (#2237): only when the lowest preset among the calls open
   * into the app is `safe`, the same reading that holds the app's agent (`appAgentPreset`), so the two cannot disagree
   */
  asksPerson(callers: AgentCaller[]): boolean
  /**
   * Mails a session that called the app, from the app, needing no reply (#1161 item 1, design §12). Throws with a reason the
   * app reads when it cannot be sent (the session is gone)
   */
  appNotice?(sessionId: string, text: string, app: { appId: string; projectId: string | null; name: string }): Promise<void>
  /** The replies to mail `mailId` the app sent and where it stands (design §7, §12); null when it is not mail the app sent */
  appAnswers?(app: AppRef, mailId: string): Record<string, unknown> | null
  /** Archives session `sessionId` when app `app` started it (design §7): what it answers, or why it is refused */
  appArchive?(app: AppRef, sessionId: string): Promise<{ archived: string } | { refused: string }>
}

/**
 * The app call chain limit (M4 D-5, design §7 "남김") — an app is code, and a loop in code runs hundreds of times before a
 * person ever sees it, and apps calling each other without end would spend the person's machine and usage. Sessions an app
 * starts are not counted (design §7: no cap, warnings only). So this is what the broker counts:
 *
 *   chain depth  an app call chain goes at most 3 hops — the app a screen (or session) calls is hop
 *                1, the app that app calls is hop 2, the app that one calls is hop 3. "The screen's
 *                app → an app that does the work → an app that supplies data" is the longest
 *                combination we design for. A chain deeper than that is more often a loop than a
 *                design. It is a constant, so it is easy to raise
 *   repetition   if the same (app, tool) appears again within one chain, it is refused — A.t → B.x →
 *                A.t is already a loop before it ever reaches the depth cap
 */
const CHAIN_DEPTH_MAX = 3

const CallAppArgs = z.object({
  app: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
})

/**
 * A name an app calls another app by → the app (D-2). Same shape as the rule sessions use to resolve
 * an app (decision 4): a project app calls **its own project's app first**, then the user-folder app
 * of the same name, then the root app of that id (#1141): a project that is an app takes the
 * user-folder app's place, so an app that called a user-folder app by its id still reaches it once
 * it has moved into a project. Only when exactly one project's root app has that id: with two, there
 * is no basis for picking one. Another project's inner app is never reachable even under the same
 * name (trust differs per project, and its own project's sessions are its audience).
 */
export function resolveCallTarget(asker: AppRef, id: string, has: (ref: AppRef) => boolean, roots: (id: string) => AppRef[] = () => []): AppRef | null {
  if (asker.projectId !== null) {
    const same = { projectId: asker.projectId, appId: id }
    if (has(same)) return same
  }
  const user = { projectId: null, appId: id }
  if (has(user)) return user
  const found = roots(id)
  return found.length === 1 ? found[0]! : null
}

const HostDataArgs = z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() })

const RunAgentArgs = z.object({
  task: z.string(),
  choices: z.array(z.string()).optional(),
  tool: z.string().optional(),
})

/** The visible shape of one remembered answer (`apps.permissions`) */
export type CapabilityDecisionListed = { capability: string; text: string; decision: 'allow' | 'deny'; decidedAt: number; current: boolean }

/** The text of a denial — this goes both into the app's result and its stderr. Also states how to reverse it */
function deniedText(tool: BrokerToolName, appName: string, text: string): string {
  return `${tool} refused: the person did not allow ${appName} to ${text}. They can change this in the app's Runs panel (Permissions → Forget).`
}

const NOT_DECLARED = 'this app did not declare "uses": { "agent": … } in centralu.app.json — an app may run an agent only if its manifest says so'

/**
 * One answer from the desk — the result to return to the app, and the outcome to record in the
 * ledger (D-6). `rejected` is policy blocking something (outside the declaration, not allowed by the
 * person, a limit), and `error` is the request being malformed or something going wrong while
 * resolving it (empty text, a bad schema, an agent failing). The runs panel shows these with
 * different words (refused / failed) — to someone fixing the app, "blocked" and "wrong" are
 * different things.
 *
 * `delegated` means call_app reached the called app. That app's own run row (caller kind `app`,
 * parent = the run that triggered this request) is already this request's record — the same event is
 * never written as two rows.
 */
type Answer = { status: 'ok' | 'error' | 'rejected' | 'delegated'; result: CallToolResult }

const refuse = (text: string): Answer => ({ status: 'rejected', result: { content: [{ type: 'text', text }], isError: true } })
const fail = (text: string): Answer => ({ status: 'error', result: { content: [{ type: 'text', text }], isError: true } })
const firstText = (r: CallToolResult): string => r.content.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ?? ''

/**
 * The ledger row for one broker request (D-6) — the requesting app's `broker` row, with its parent
 * being the run that triggered it. Kept in the same table as a tool call's row, under the same rules
 * (arguments as a masked summary and a hash, original text kept only for failures). So following one
 * app's ledger down from the root reads as a single chain: "the tool the screen pressed → the agent
 * the app requested".
 *
 * A row is created the first time it is needed (`open`) — for run_agent and host_data, as soon as the
 * request arrives (an agent can run for minutes, and a running row has to be visible), and for
 * call_app, only if it ends without ever reaching the called app (if it does reach it, that app's own
 * row is the record).
 */
function brokerRow(ledger: RunLedger | null, app: AppRef, tool: BrokerToolName | typeof NOTICE_TOOL, args: Record<string, unknown>, parentRunId: string | null, redact: (text: string) => string): RunRow {
  return new RunRow(
    ledger,
    {
      id: `run_${randomUUID()}`,
      projectId: app.projectId,
      appId: app.appId,
      kind: 'broker',
      tool,
      // The requester is this app — who started the chain comes from walking up through parents
      callerKind: 'app',
      callerSessionId: null,
      parentRunId,
      createdAt: Date.now(),
    },
    args,
    redact,
  )
}

/**
 * Checks a requested tool against the declaration (D-1). `true` allows only the person's default
 * agent, and a list allows only the tools it names. A request that names no tool resolves to the
 * default tool — if the default is not in the list, it resolves to the list's first tool instead (it
 * never resolves outside the declaration).
 */
function pickAgentTool(declared: boolean | string[] | undefined, requested: string | undefined, fallback: string | null): { tool: string } | { error: string } {
  if (declared === true) {
    if (!fallback) return { error: NO_AGENT_ADAPTER }
    if (requested !== undefined && requested !== fallback) {
      return {
        error:
          `this app declared "agent": true, which lets it use the person's default agent (${fallback}) only. ` +
          `To ask for ${requested} by name, list it in centralu.app.json: "uses": { "agent": ["${requested}"] }`,
      }
    }
    return { tool: fallback }
  }
  const list = Array.isArray(declared) ? declared : []
  if (list.length === 0) return { error: NOT_DECLARED }
  if (requested !== undefined) {
    return list.includes(requested) ? { tool: requested } : { error: `${requested} is not in this app's "uses.agent" (${list.join(', ')})` }
  }
  return { tool: fallback && list.includes(fallback) ? fallback : list[0]! }
}

export class BrokerDesk {
  private host: BrokerHost | null = null
  /**
   * What is currently being asked of the person — one per (app, capability). If two requests from the
   * same app try to use the same capability at the same time, only one question is asked (the second
   * waits on the first's answer). The question is withdrawn once every waiter has left, or once time
   * runs out.
   */
  private asking = new Map<string, { answer: Promise<'allow' | 'deny' | null>; waiters: number; withdraw: AbortController; timedOut: boolean }>()

  constructor(
    private apps: DeskApps,
    private book: CapabilityBook,
    /** The cap on waiting for the person's answer (the runtime's timing — reduced by tests) */
    private timing: () => { questionMs: number },
    /** Where a row is kept per request (D-6) — the same thing as the runtime's run ledger. Nothing is kept if absent */
    private ledger: RunLedger | null = null,
  ) {}

  private questionMs(): number {
    return this.timing().questionMs
  }

  /** The host's core fills in the body (`SessionAppWiring.useExternalApps`). Empties it if null */
  attach(host: BrokerHost | null): void {
    this.host = host
  }

  /**
   * Runs one request all the way through — and **records a row no matter how it ends** (D-6). A
   * denial, a failure, a cancellation, all of them. This is where the person building the requesting
   * app reads "why didn't the agent run" in the runs panel, and where a person reads "what did this
   * app do in my name".
   */
  async handle(app: DeskApp, tool: BrokerToolName, args: Record<string, unknown>, call: BrokerCall): Promise<CallToolResult> {
    const row = brokerRow(this.ledger, app.ref, tool, args, call.parentRunId, this.apps.redactor(app.ref))
    if (tool !== 'call_app') row.open()
    try {
      const a =
        tool === 'run_agent' ? await this.runAgent(app, args, call, row) : tool === 'call_app' ? await this.callApp(app, args, call) : await this.hostData(app, args, call)
      if (a.status !== 'delegated') row.close(a.status, a.status === 'ok' ? null : firstText(a.result), a.status === 'error' ? a.result : null)
      return a.result
    } catch (e) {
      row.close(call.signal.aborted ? 'cancelled' : 'error', (e as Error).message)
      throw e
    }
  }

  /**
   * A request the gatekeeper never accepted is also a row (D-6) — either there was no run id, or the
   * presented id was not open for this app. There is no parent: recording the presented id as the
   * parent would let an app nest a row into someone else's chain with a made-up id. The presented id
   * survives only inside the reason text.
   */
  refused(app: DeskApp, tool: BrokerToolName, args: Record<string, unknown>, why: string): void {
    brokerRow(this.ledger, app.ref, tool, args, null, this.apps.redactor(app.ref)).close('rejected', why)
  }

  /**
   * Mail an app sends a session that called it (#1161 item 1, `notify`, design §12: one path with mail), needing no reply — a
   * request besides `busy` and `answers` without a run id: the app's queue or timer speaks when nothing is calling it. Only
   * with `uses.notices` declared, and only to an address it was given with a call (`notices.ts`). Recorded as a run row with
   * no parent, sent or refused, so the person reads in the app's Runs panel what it told which session. Answers the refusal,
   * or null once sent.
   */
  async notice(app: DeskApp, address: string, text: string): Promise<string | null> {
    // The session it names, recorded with the text: which session the app told what
    const sessionId = this.apps.noticeSession(app.ref, address)
    const row = brokerRow(this.ledger, app.ref, NOTICE_TOOL, { session: sessionId, text }, null, this.apps.redactor(app.ref))
    const refuse = (why: string) => {
      row.close('rejected', why)
      return why
    }
    if (!app.manifest.uses.notices) {
      return refuse('notify refused: this app does not declare "uses": { "notices": true } in centralu.app.json')
    }
    if (!sessionId) return refuse('notify refused: not an address this app was given with a call (a session that called it)')
    const host = this.host
    if (!host?.appNotice) return refuse('notify is unavailable: this Centralu has no sessions to tell')
    row.open()
    try {
      await host.appNotice(sessionId, text, { appId: app.ref.appId, projectId: app.ref.projectId, name: app.name })
    } catch (e) {
      return refuse(`notify was not sent: ${(e as Error).message}`)
    }
    row.close('ok', null)
    return null
  }

  /** Archives a session the app started (design §7, `archive`): only with `uses.agent` declared, as only then can it have started one */
  async archive(app: DeskApp, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const declared = app.manifest.uses.agent
    if (!declared || (Array.isArray(declared) && declared.length === 0)) return { refused: `archive refused: ${NOT_DECLARED}` }
    return (await this.host?.appArchive?.(app.ref, sessionId)) ?? { refused: 'archive is unavailable: this Centralu has no agent sessions' }
  }

  /** The replies to a mail app `ref` sent, and where it stands (design §7, `answers`): the host reads only the app's own mail */
  answers(ref: AppRef, mailId: string): { answers: Record<string, unknown> } | { refused: string } {
    const answers = this.host?.appAnswers?.(ref, mailId)
    return answers ? { answers } : { refused: `answers refused: ${JSON.stringify(mailId)} is not a mail this app sent` }
  }

  /**
   * `host_data` (D-3) — only a name from the closed list, and only one the manifest listed in
   * `uses.host`. Both default to refusal: a name outside the list is not a capability at all, and one
   * the manifest never listed is a capability it declared it would not use. The answer is one JSON
   * value (the same text as `structuredContent`).
   */
  private async hostData(app: DeskApp, raw: Record<string, unknown>, call: BrokerCall): Promise<Answer> {
    const parsed = HostDataArgs.safeParse(raw)
    if (!parsed.success) return fail(`host_data: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { name } = parsed.data
    if (!isHostCapability(name)) {
      return refuse(`host_data: Centralu has no host capability "${name}" — it can give: ${HOST_CAPABILITIES.join(', ')}`)
    }
    const declared = app.manifest.uses.host ?? []
    if (!declared.includes(name)) {
      return refuse(`host_data refused: "${name}" is not in this app's "uses.host" — declare it in centralu.app.json: "uses": { "host": ["${name}"] }`)
    }
    const host = this.host
    if (!host) return refuse('host_data is unavailable: this Centralu has no host data to give')
    const denied = await this.permit('host_data', app, { kind: 'host', name }, hostCapabilityText(name, app.ref.projectId === null ? 'user' : 'project'), call)
    if (denied) return denied
    const data = await host.hostData(name, app.ref)
    return { status: 'ok', result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } }
  }

  /**
   * `run_agent` (D-1, design §7) — checking the declaration and choosing a tool, then the host starts a session whose work is
   * a mail from the app, and the app has the session and mail ids at once. The text's length is the mailbox's rule.
   */
  private async runAgent(app: DeskApp, raw: Record<string, unknown>, call: BrokerCall, row: RunRow): Promise<Answer> {
    const parsed = RunAgentArgs.safeParse(raw)
    if (!parsed.success) return fail(`run_agent: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { task, choices, tool: requested } = parsed.data
    if (!task.trim()) return fail('run_agent needs a task')
    // The declaration is checked first — an app that never declared this is refused for the same reason no matter what the host could lend it
    const declared = app.manifest.uses.agent
    if (!declared || (Array.isArray(declared) && declared.length === 0)) return refuse(`run_agent refused: ${NOT_DECLARED}`)
    const host = this.host
    if (!host) return refuse('run_agent is unavailable: this Centralu has no agent sessions to lend')
    const picked = pickAgentTool(declared, requested, host.defaultAgentTool(app.ref.projectId))
    if ('error' in picked) return refuse(`run_agent refused: ${picked.error}`)

    const denied = await this.permit('run_agent', app, { kind: 'agent', tool: picked.tool }, `run an agent (${host.agentLabel(picked.tool)}) in a new session`, call)
    if (denied) return denied

    const r = await host.startAgent({ app: app.ref, appName: app.name, tool: picked.tool, task, ...(choices?.length ? { choices } : {}), callers: this.apps.agentCallers(app.ref) })
    row.agent = { request: task }
    row.link(r.sessionId)
    const out = { sessionId: r.sessionId, mailId: r.mailId }
    return { status: 'ok', result: { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out } }
  }

  /**
   * `call_app` (D-2) — only the agent-facing (`model`) tools of an app listed in `uses.apps`, under
   * the same scoping rule as a session.
   *
   * The call itself goes through the runtime's one path (caller `app`, parent = the run that
   * triggered this request). So audience checking (a screen-only tool is refused), refusing an
   * untrusted or stopped app, run ids, and the ledger all happen exactly as they would for any other
   * call, and this call is cancelled too if the parent run ends or is cancelled. The called app's
   * answer is returned as-is — if it answered with a failure, it stays a failure.
   */
  private async callApp(app: DeskApp, raw: Record<string, unknown>, call: BrokerCall): Promise<Answer> {
    const parsed = CallAppArgs.safeParse(raw)
    if (!parsed.success) return fail(`call_app: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { app: id, tool, args } = parsed.data
    const listed = app.manifest.uses.apps ?? []
    if (!listed.includes(id)) {
      return refuse(
        `call_app refused: "${id}" is not in this app's "uses.apps"${listed.length ? ` (${listed.join(', ')})` : ''} — ` +
          'an app may call only the apps its manifest lists',
      )
    }
    const target = resolveCallTarget(app.ref, id, (r) => this.apps.has(r), (i) => this.apps.roots(i))
    if (!target) {
      const several = this.apps.roots(id).length > 1
      return fail(
        several
          ? `call_app: more than one project is an app called "${id}", so it is not clear which one to call`
          : app.ref.projectId === null
            ? `call_app: there is no app "${id}" in your user folder, and no project is an app called that`
            : `call_app: there is no app "${id}" in this project or in your user folder, and no project is an app called that`,
      )
    }
    // Runaway prevention (D-5) — before asking the person: they are never bothered with a request that would be refused anyway
    const path = this.apps.chain(call.parentRunId)
    const shown = [...path, { ref: target, tool }].map((p) => `${p.ref.appId}.${p.tool}`).join(' → ')
    if (path.some((p) => sameApp(p.ref, target) && p.tool === tool)) {
      return refuse(`call_app refused: ${id}.${tool} is already running in this chain (${shown}) — calling it again would go round in a loop`)
    }
    if (path.length >= CHAIN_DEPTH_MAX) {
      return refuse(
        `call_app refused: this chain would be ${path.length + 1} app calls deep (${shown}) — ` +
          `Centralu stops a chain at ${CHAIN_DEPTH_MAX} so apps cannot call each other without end`,
      )
    }
    const where = target.projectId === null && app.ref.projectId !== null ? ' from your user folder' : ''
    const denied = await this.permit('call_app', app, { kind: 'app', target }, `call the app "${this.apps.name(target)}"${where}`, call)
    if (denied) return denied
    const o = await this.apps.call(target, tool, args ?? {}, { kind: 'app', parentRunId: call.parentRunId }, { signal: call.signal })
    // From here, the record is the called app's own row (`Answer`'s delegated). If the called app answered, its answer is returned as-is (if it was a failure, it stays a failure)
    if (o.result) return { status: 'delegated', result: o.status === 'ok' ? o.result : { ...o.result, isError: true } }
    const how = o.status === 'cancelled' ? 'was cancelled' : o.status === 'rejected' ? 'was refused' : 'failed'
    return { status: 'delegated', result: { content: [{ type: 'text', text: `call_app: ${id}.${tool} ${how} — ${o.error ?? 'no reason was given'}` }], isError: true } }
  }

  /**
   * Capability approval (D-4, #2237) — the one decision on a request past the declaration. Returns the
   * result to give the app if denied, or null if allowed. In this order:
   *
   * 1. A remembered deny (or any word but `allow`) refuses, whatever `uses` it was given against: with
   *    no card after it, a deny that lapsed on a manifest change would become an allow nobody gave. It
   *    holds until forgotten.
   * 2. A remembered allow given against the current `uses` allows.
   * 3. Otherwise the request runs with no card and nothing remembered: the declaration is the consent,
   *    read where it is enforced (an app runs only once the person trusted it with its `uses`), so
   *    nothing is stored that could outlive it. Except:
   * 4. When the lowest preset among the calls open into the app is `safe` (`BrokerHost.asksPerson`),
   *    the person is asked once per (app, capability), where the chain started, and the answer is
   *    remembered with the `uses` fingerprint: a `safe` session never gains through an app what
   *    `start_agent` would ask it for (#673, #606). A changed `uses` asks it again.
   *
   * The app's call stays alive while this waits (a progress notification over the broker conduit,
   * `broker.ts`). If the person never answers and the cap (5 minutes) passes, this closes as a
   * denial, but **remembers nothing** — that is not an answer. It asks again the next time this is
   * used.
   */
  private async permit(tool: BrokerToolName, app: DeskApp, capability: Capability, text: string, call: BrokerCall): Promise<Answer | null> {
    const key = capabilityKey(capability)
    const stamp = usesStamp(app.manifest.uses)
    const known = this.book.get(app.ref, key)
    const denied = (): Answer => {
      this.apps.denied(call.parentRunId, { app: app.ref, name: app.name, capability: key, text })
      return refuse(deniedText(tool, app.name, text))
    }
    // A word a newer build stored is not an allow this build can read (#384): it refuses with the denies
    if (known && known.decision !== 'allow') return denied()
    if (known && known.stamp === stamp) return null
    const host = this.host
    if (!host) return refuse('the broker is unavailable: there is no one to ask for permission')
    if (!host.asksPerson(this.apps.agentCallers(app.ref))) return null

    const slot = `${appKeyOf(app.ref)} ${key}`
    let q = this.asking.get(slot)
    if (!q) {
      const withdraw = new AbortController()
      const askedAt = Date.now()
      const expiresAt = askedAt + this.questionMs()
      const entry = {
        answer: host.askCapability(
          { app: app.ref, appName: app.name, capability: key, text, origin: this.apps.origin(call.parentRunId) ?? { kind: 'view', app: app.ref }, askedAt, expiresAt },
          withdraw.signal,
        ),
        waiters: 0,
        withdraw,
        timedOut: false,
      }
      const timer = setTimeout(() => {
        entry.timedOut = true
        withdraw.abort()
      }, expiresAt - Date.now())
      timer.unref?.()
      void entry.answer.finally(() => {
        clearTimeout(timer)
        if (this.asking.get(slot) === entry) this.asking.delete(slot)
      })
      this.asking.set(slot, entry)
      q = entry
    }
    const asked = q
    asked.waiters += 1
    call.progress(`waiting for the person to allow ${app.name} to ${text}`)
    let left = false
    const leave = () => {
      if (left) return
      left = true
      asked.waiters -= 1
      // Every waiter has left — there is no longer a reason to ask
      if (asked.waiters === 0) asked.withdraw.abort()
    }
    call.signal.addEventListener('abort', leave, { once: true })
    let answer: 'allow' | 'deny' | null
    try {
      answer = await Promise.race([
        asked.answer,
        new Promise<null>((resolve) => (call.signal.aborted ? resolve(null) : call.signal.addEventListener('abort', () => resolve(null), { once: true }))),
      ])
    } finally {
      call.signal.removeEventListener('abort', leave)
      leave()
    }
    if (call.signal.aborted) throw new Error('cancelled while waiting for the person')
    if (answer === null) {
      return refuse(
        asked.timedOut
          ? `${tool} refused: the person did not answer within ${durationText(this.questionMs())} whether ${app.name} may ${text}. Nothing was remembered — Centralu asks again next time.`
          : `${tool} refused: the question to the person was withdrawn before an answer`,
      )
    }
    // Even if the answer reaches more than one waiter, it only needs to be remembered once — writing the same value again is harmless
    this.book.put(app.ref, { capability: key, text, decision: answer, stamp, decidedAt: Date.now() })
    return answer === 'allow' ? null : denied()
  }

  /**
   * The remembered answers for one app (D-4) — shown and forgettable in the runs panel. `current`
   * means the answer is still used: a deny always (`permit` rule 1), an allow when it was given against
   * the manifest's current declaration (otherwise a `safe` caller is asked again).
   */
  permissions(ref: AppRef, manifestUses: unknown | null): (CapabilityDecisionListed)[] {
    const stamp = manifestUses === null ? null : usesStamp(manifestUses)
    return this.book
      .list(ref)
      .sort((a, b) => b.decidedAt - a.decidedAt)
      .map((d) => ({ capability: d.capability, text: d.text, decision: d.decision, decidedAt: d.decidedAt, current: d.decision !== 'allow' || d.stamp === stamp }))
  }

  forgetPermission(ref: AppRef, capability: string): void {
    this.book.forget(ref, capability)
  }
}
