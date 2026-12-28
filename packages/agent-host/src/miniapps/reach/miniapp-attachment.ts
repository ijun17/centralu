import { errorMessage, sameApp, type MiniappInfo } from '@cc/protocol'
import type { AppCallOpts, AppToolResult, AppToolSpec, SessionAppEntry, SessionApps, SessionAppTools } from '../../adapters/contract.js'
import { raceTimeout, withTimeout } from '../../timing.js'
import { LINKED_FRESH_MS, type LinkedTool } from '../linked/linked-miniapps.js'
import type { RiskTool } from '../rules/contract.js'
import { onAnotherComputer } from '../rules/ref.js'
import type { MiniappCallOutcome, MiniappRef, Miniapps } from '../runtime/runtime.js'
import { CALL_JOIN_WAIT_MS, CallCards } from './call-cards.js'
import type { DetachedRun } from './detached-runs.js'
import { RUN_STATUS_TOOL, TOOL_LIST_WAIT_MS } from './miniapp-call-bounds.js'
import { miniappNameOf, namedMiniapp, type NamedMiniapp } from './miniapp-names.js'
import { failure, toResult } from './miniapp-results.js'
import { runStatusAnswer, withRunStatus, type RunStatusHub } from './run-status.js'
import type { MiniappSessionKey } from './session-key.js'
import { schemaIssues, toSpec, type RuntimeTool } from './tool-specs.js'

export type SessionMiniappAttachment = SessionApps & SessionAppTools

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

export type ApprovableCall = { sessionId: string; ref: MiniappRef; app: string; tool: string; found: RiskTool | undefined; args: Record<string, unknown> }

export type AttachmentHub = RunStatusHub & {
  readonly rt: Pick<Miniapps, 'call'>
  readonly opts: {
    runStatus: Omit<AppToolSpec, 'name'>
    toolListWaitMs?: number
    callJoinWaitMs?: number
  }
  appsOf(sessionId: string): MiniappInfo[]
  refsFor(session: MiniappSessionKey): NamedMiniapp[]
  knownTools(sessionId: string, ref: MiniappRef): readonly (RuntimeTool | LinkedTool)[] | null
  listTools(sessionId: string, ref: MiniappRef): Promise<readonly (RuntimeTool | LinkedTool)[]>
  approveCall(call: ApprovableCall, signal: AbortSignal, waitMs?: number): Promise<string | null> | null
  announce(c: SessionMiniappCall): void
  progress(p: SessionMiniappProgress): void
  release(a: Attachment): void
}

export class Attachment implements SessionMiniappAttachment {
  private inflight = new Set<AbortController>()
  private closed = false
  private readonly cards: CallCards

  constructor(
    private hub: AttachmentHub,
    readonly session: MiniappSessionKey,
  ) {
    this.cards = new CallCards(hub.opts.callJoinWaitMs ?? CALL_JOIN_WAIT_MS)
  }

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
    const known = onAnotherComputer(hit.ref) ? null : this.hub.knownTools(this.session.id, hit.ref)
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
      if (onAnotherComputer(hit.ref) && tools.every((t) => t.name === RUN_STATUS_TOOL)) return refused
      return failure(this.hub.opts.texts.appNoTool(miniappNameOf(server), tool, tools.map((t) => t.name)))
    }
    const issues = schemaIssues(spec.inputSchema, args)
    if (issues) return failure(this.hub.opts.texts.appWrongArgs(tool, issues, spec.inputSchema))
    const running = this.begin(opts.signal)
    const deadline = opts.waitMs ? Date.now() + opts.waitMs : null
    const left = () => (deadline === null ? undefined : Math.max(1_000, deadline - Date.now()))
    try {
      const found = tool === RUN_STATUS_TOOL ? { annotations: { readOnlyHint: true } } : this.hub.knownTools(this.session.id, hit.ref)?.find((t) => t.name === tool)
      const call = { sessionId: this.session.id, ref: hit.ref, app: miniappNameOf(server), tool, found, args }
      const refused = await this.hub.approveCall(call, running.signal, left())
      return refused ? failure(refused) : await this.callNow(server, tool, args, { signal: running.signal, waitMs: left(), callId: opts.callId })
    } finally {
      running.end()
    }
  }

  private begin(outer: AbortSignal | undefined): { signal: AbortSignal; end: () => void } {
    const abort = new AbortController()
    const onUp = () => abort.abort()
    if (outer?.aborted) abort.abort()
    else outer?.addEventListener('abort', onUp, { once: true })
    this.inflight.add(abort)
    return {
      signal: abort.signal,
      end: () => {
        this.inflight.delete(abort)
        outer?.removeEventListener('abort', onUp)
      },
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
    if (tool === RUN_STATUS_TOOL) return await runStatusAnswer(this.hub, this.session.id, hit, args)

    const running = this.begin(opts.signal)

    let runId: string | null = null
    let card: Promise<string | null> | null = null
    const sessionId = this.session.id
    const onProgress = (message: string) =>
      void card?.then((callId) => {
        if (callId) this.hub.progress({ sessionId, callId, message })
      })
    const how = { signal: running.signal, onRun: (id: string) => (runId = id), ...(opts.notListed ? { notListed: true as const } : {}) }
    const linked = onAnotherComputer(hit.ref) ? this.hub.opts.linked : undefined
    const pending = (
      linked
        ? linked.call(sessionId, hit.ref, tool, args, { ...how, name: miniappNameOf(server) })
        : this.hub.rt.call(hit.ref, tool, args, { kind: 'session', sessionId: this.session.id }, { ...how, onProgress })
    )
      .catch((err: Error): MiniappCallOutcome => ({ runId: runId ?? '', status: 'error', result: null, error: err.message, durationMs: 0 }))
      .finally(running.end)
    this.hub.announce({
      sessionId: this.session.id,
      ref: hit.ref,
      server,
      tool,
      args,
      callId: (card = this.cards.join(server, tool, args, opts.callId)),
      outcome: pending,
    })
    if (!opts.waitMs) return toResult(await pending, this.hub.opts.texts)

    const first = await raceTimeout(
      pending.then((o) => ({ o })),
      opts.waitMs,
      null,
    )
    if (first) return toResult(first.o, this.hub.opts.texts)
    const entry: DetachedRun = { sessionId: this.session.id, server, startedAt: Date.now() - opts.waitMs, outcome: null }
    this.hub.detached.keep(runId ?? '', entry)
    void pending.then((o) => (entry.outcome = o))
    return { content: [], isError: false, structuredContent: { runId, status: 'running' } }
  }

  cancelAll(): void {
    for (const abort of [...this.inflight]) abort.abort()
  }

  noteCall(callId: string, app: string, tool: string, args: unknown): void {
    if (this.closed || !callId) return
    const server = namedMiniapp(this.hub.refsFor(this.session), app)?.server
    if (server) this.cards.note(callId, server, tool, args)
  }

  callEnded(callId?: string): void {
    this.cards.ended(callId)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.cancelAll()
    this.cards.close()
    this.hub.release(this)
  }

  private find(server: string): NamedMiniapp | null {
    if (this.closed) return null
    return this.hub.refsFor(this.session).find((h) => h.server === server) ?? null
  }
}
