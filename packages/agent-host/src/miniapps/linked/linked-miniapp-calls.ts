import { appKeyOf, sameApp, type MiniappInfo, type LinkedApp, type LinkedAppCallParams, type LinkedAppCallResult } from '@cc/protocol'
import { unusableAs, type MiniappCallOutcome, type MiniappRef, type Miniapps } from '../runtime/runtime.js'
import { DETACHED_KEEP_MS, RUN_NEEDS_ID, RUN_STATUS_TOOL, TOOL_LIST_WAIT_MS, unknownRun } from '../reach/miniapp-call-bounds.js'
import { isObj } from '../../kernel/json-value.js'
import { raceTimeout } from '../../timing.js'
import { qualify } from '../../links/machine-ids.js'

export type LinkedCaller = { id: string; name: string }

export type LinkedMiniappCallsDeps = {
  rt: Pick<Miniapps, 'list' | 'knownTools' | 'tools' | 'call' | 'runs'>
  reach(from: LinkedCaller, session: string, app: MiniappInfo): boolean
  refusal(from: LinkedCaller, session: string): string | null
  appRefusal(app: MiniappInfo): string | null
  projectName(projectId: string): string
}

const RUN_STATUSES = ['ok', 'error', 'cancelled', 'rejected', 'running'] as const
const KEPT_PER_LINK = 200

type Open = { from: string; session: string; runId: string; started: number; outcome: Promise<MiniappCallOutcome>; done: MiniappCallOutcome | null; abort: AbortController }

export class LinkedMiniappCalls {
  private calls = new Map<string, Open>()
  private withdrawn = new Map<string, number>()

  constructor(private readonly deps: LinkedMiniappCallsDeps) {}

  async list(from: LinkedCaller, session: string, start?: MiniappRef): Promise<LinkedApp[]> {
    if (this.deps.refusal(from, session)) return []
    const first = start ? this.reachable(from, session).find((a) => sameApp(a, start)) : undefined
    if (first && start && !this.deps.rt.knownTools(start, 'model')) await raceTimeout(this.deps.rt.tools(start, 'model').catch(() => []), TOOL_LIST_WAIT_MS, null)
    return this.reachable(from, session).flatMap((a) => {
      if (a.projectId === null) return []
      const ref = { projectId: a.projectId, appId: a.appId }
      const known = this.deps.rt.knownTools(ref, 'model')
      return {
        projectId: ref.projectId,
        project: this.deps.projectName(ref.projectId).slice(0, 500),
        appId: a.appId,
        name: (a.name ?? a.appId).slice(0, 500),
        description: (a.description ?? '').slice(0, 4000),
        ...(a.root === true ? { root: true } : {}),
        tools: known
          ? known
              .filter((t) => t.name.length <= 200)
              .slice(0, 500)
              .map(({ name, title, description, inputSchema, annotations }) => ({
                name,
                ...(title !== undefined ? { title: title.slice(0, 500) } : {}),
                ...(description !== undefined ? { description: description.slice(0, 20_000) } : {}),
                inputSchema,
                ...(annotations ? { annotations } : {}),
              }))
          : null,
      }
    })
  }

  async call(from: LinkedCaller, p: LinkedAppCallParams): Promise<LinkedAppCallResult> {
    const key = `${from.id}\0${p.call}`
    if (this.withdrawn.has(key)) return { status: 'cancelled', runId: '', result: null, error: 'The call was cancelled', durationMs: 0 }
    let open = this.calls.get(key)
    if (open && open.session !== p.session) return rejected('That call id is another session\'s. Nothing ran.')
    if (!open) {
      const ref: MiniappRef = { projectId: p.projectId, appId: p.appId }
      const refused = this.deps.refusal(from, p.session)
      const app = refused ? undefined : this.reachable(from, p.session).find((a) => sameApp(a, ref))
      if (!app) return rejected(refused ?? this.whyNot(ref) ?? `${from.name} cannot use that mini app of this computer now: its project is not trusted, or it is gone. Nothing ran.`)
      if (p.tool === RUN_STATUS_TOOL) return this.runStatus(from, p.session, ref, p.args)
      open = this.start(key, from, p, ref)
    }
    const first = await raceTimeout(open.outcome.then((o) => ({ o })), p.waitMs, null)
    if (first) return asCallResult(first.o)
    return { status: 'running', runId: open.runId, result: null, error: null, durationMs: Date.now() - open.started }
  }

  cancel(from: LinkedCaller, call: string): void {
    const key = `${from.id}\0${call}`
    const open = this.calls.get(key)
    if (open) return open.abort.abort()
    this.withdrawn.set(key, Date.now())
    for (const [k, at] of this.withdrawn) if (Date.now() - at > DETACHED_KEEP_MS || this.withdrawn.size > KEPT_PER_LINK) this.withdrawn.delete(k)
  }

  private whyNot(ref: MiniappRef): string | null {
    const here = this.deps.rt.list().find((a) => sameApp(a, ref))
    return here ? this.deps.appRefusal(here) : null
  }

  private reachable(from: LinkedCaller, session: string): MiniappInfo[] {
    return this.deps.rt
      .list()
      .filter((a) => a.projectId !== null && unusableAs(a) === null && this.deps.reach(from, session, a))
      .sort((x, y) => appKeyOf(x).localeCompare(appKeyOf(y)))
  }

  private start(key: string, from: LinkedCaller, p: LinkedAppCallParams, ref: MiniappRef): Open {
    this.prune(from.id)
    const abort = new AbortController()
    let runId = ''
    const outcome = this.deps.rt
      .call(ref, p.tool, p.args, { kind: 'session', sessionId: qualify(from.id, p.session) }, { signal: abort.signal, onRun: (id) => (runId = id), ...(p.notListed ? { notListed: true as const } : {}) })
      .catch((err: Error): MiniappCallOutcome => ({ runId, status: 'error', result: null, error: err.message, durationMs: 0 }))
    const open: Open = { from: from.id, session: p.session, runId, started: Date.now(), outcome, done: null, abort }
    open.runId = runId
    void outcome.then((o) => (open.done = o))
    this.calls.set(key, open)
    return open
  }

  private runStatus(from: LinkedCaller, session: string, ref: MiniappRef, args: Record<string, unknown>): LinkedAppCallResult {
    const runId = typeof args.run_id === 'string' ? args.run_id.trim() : ''
    if (!runId) return rejected(RUN_NEEDS_ID)
    const kept = [...this.calls.values()].find((c) => c.from === from.id && c.session === session && c.runId === runId)
    if (kept?.done) return asCallResult(kept.done)
    if (kept) return { status: 'running', runId, result: null, error: null, durationMs: Date.now() - kept.started }
    const caller = qualify(from.id, session)
    const row = this.deps.rt.runs(ref, 500).find((r) => r.id === runId && r.callerKind === 'session' && r.callerSessionId === caller)
    if (!row) return rejected(unknownRun(runId))
    const status = RUN_STATUSES.find((s) => s === row.status) ?? 'error'
    return { status, runId, result: null, error: row.error ?? (status === 'running' ? null : 'its result is no longer kept'), durationMs: 0 }
  }

  private prune(from: string): void {
    const now = Date.now()
    const ended = [...this.calls].filter(([, c]) => c.from === from && c.done)
    for (const [key, c] of ended) if (now - c.started > DETACHED_KEEP_MS) this.calls.delete(key)
    const left = ended.filter(([key]) => this.calls.has(key))
    for (const [key] of left.slice(0, Math.max(0, left.length - KEPT_PER_LINK + 1))) this.calls.delete(key)
  }
}

function asCallResult(o: MiniappCallOutcome): LinkedAppCallResult {
  const r = o.result
  return {
    status: o.status,
    runId: o.runId,
    result: r ? { content: r.content, ...(isObj(r.structuredContent) ? { structuredContent: r.structuredContent } : {}), ...(r.isError !== undefined ? { isError: r.isError } : {}) } : null,
    error: o.error === null ? null : o.error.slice(0, 20_000),
    durationMs: o.durationMs,
  }
}

function rejected(error: string): LinkedAppCallResult {
  return { status: 'rejected', runId: '', result: null, error, durationMs: 0 }
}
