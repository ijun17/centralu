import { errorMessage, sameApp, type MiniappInfo } from '@cc/protocol'
import type { AppCallOpts, AppToolResult, AppToolSpec, PlannedCall, SessionAppEntry, SessionApps, SessionAppTools } from '../../adapters/contract.js'
import { raceTimeout, withTimeout } from '../../timing.js'
import { LINKED_FRESH_MS, type LinkedTool } from '../linked/linked-miniapps.js'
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
  whyGone(ref: MiniappRef, name: string): string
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
    if (hit.withheld) throw new Error(hit.withheld)
    const known = onAnotherComputer(hit.ref) ? null : this.hub.knownTools(this.session.id, hit.ref)
    const notListed = (err: unknown) => Promise.reject(new Error(this.hub.opts.texts.appNoList(miniappNameOf(server), errorMessage(err))))
    const tools = known ?? (await withTimeout(this.hub.listTools(this.session.id, hit.ref), this.hub.opts.toolListWaitMs ?? TOOL_LIST_WAIT_MS, 'the start').catch(notListed))
    return withRunStatus(tools.map(toSpec), this.hub.opts.runStatus)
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
    const fit = await this.fitting(server, tool, args)
    if ('refused' in fit) {
      const refused = fit.unlisted && (await this.callNow(hit, tool, args, { notListed: true, ...(opts.callId ? { callId: opts.callId } : {}) }))
      return refused && fit.unlisted === 'unknown' ? refused : failure(fit.refused)
    }
    const running = this.begin(opts.signal)
    try {
      return await this.callNow(hit, tool, args, { signal: running.signal, waitMs: opts.waitMs, callId: opts.callId, onRun: opts.onRun })
    } finally {
      running.end()
    }
  }

  async planned(server: string, tool: string, args: Record<string, unknown>): Promise<PlannedCall> {
    const hit = this.find(server)
    if (!hit || hit.withheld) return { refused: hit?.withheld ?? this.hub.opts.texts.appNotHere(miniappNameOf(server)) }
    const fit = await this.fitting(server, tool, args)
    return 'refused' in fit ? { refused: fit.refused } : { ref: hit.ref, title: fit.spec.title ?? tool, elsewhere: onAnotherComputer(hit.ref) }
  }

  private async fitting(server: string, tool: string, args: Record<string, unknown>): Promise<{ spec: AppToolSpec } | { refused: string; unlisted?: 'unknown' | 'absent' }> {
    const { texts } = this.hub.opts
    const tools = await this.tools(server).catch(errorMessage)
    if (typeof tools === 'string') return { refused: `${tools} Nothing ran.`, unlisted: 'unknown' }
    const spec = tools.find((t) => t.name === tool)
    if (!spec) return { refused: texts.appNoTool(miniappNameOf(server), tool, tools.map((t) => t.name)), unlisted: 'absent' }
    const issues = schemaIssues(spec.inputSchema, args)
    return issues ? { refused: texts.appWrongArgs(tool, issues, spec.inputSchema) } : { spec }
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
    { ref, server }: NamedMiniapp,
    tool: string,
    args: Record<string, unknown>,
    opts: { signal?: AbortSignal; waitMs?: number; callId?: string; notListed?: true; onRun?: AppCallOpts['onRun'] },
  ): Promise<AppToolResult> {
    const hit = this.find(server)
    if (!hit) return failure(this.hub.whyGone(ref, miniappNameOf(server)))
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
    const onRun = (id: string) => {
      runId = id
      opts.onRun?.(id)
    }
    const how = { signal: running.signal, onRun, ...(opts.notListed ? { notListed: true as const } : {}) }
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
