import { isDeepStrictEqual } from 'node:util'
import { RpcMethods, SessionInfo, callBudgetMs, readNumberOf, stopOfReadNumbered, unheard, type RpcMethodName, type StopMark } from '@cc/protocol'
import type { CallContext } from '../transport/server.js'
import { decodeNumber, encodeNumber, findMachine, qualifiedMachine } from './machine-ids.js'
import { awaySentence, windowAwaySentence } from './machine-reach.js'
import type { Qualifier } from './qualifier.js'
import { SCRIPT_TEXT, type Route } from './routes.js'
import { isObj, type Obj } from '../kernel/json-value.js'
import { refusedWith, rpcError } from '../kernel/rpc-error.js'
import { parseMailId } from '../kernel/ids.js'
import { raceTimeout } from '../timing.js'

export type RpcHandler = (method: string, params: unknown, ctx?: CallContext) => Promise<unknown>

const ReadNumbered = SessionInfo.pick({ state: true, interruption: true, lastSeq: true, lastReadSeq: true })

function asLastHeard(s: unknown): unknown {
  if (!isObj(s)) return s
  const row = unheard(s)
  const read = ReadNumbered.safeParse(row)
  return read.success ? { ...row, lastReadSeq: readNumberOf({ ...read.data, interruption: stopOfReadNumbered(read.data) }) } : row
}

export interface RoutedMachine {
  readonly id: string
  readonly name: string
  readonly q: Qualifier
  readonly reachable: boolean
  call(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  lastKnown(kind: 'sessions' | 'projects'): unknown[] | null
  askList(kind: 'sessions' | 'projects', ask: () => Promise<unknown>): Promise<unknown>
  hides(session: unknown): boolean
  unshown?(sessionId: string): unknown
  allUnshown?(): unknown[]
  readonly waitsForPerson?: boolean
  readonly attemptUnderWay?: boolean
  settled?(): Promise<void>
  reachForCall?(): Promise<void>
  offerAnswered?(): Promise<void>
  readonly callWindowMs?: number
  continuesCutTurns?(): boolean
  readonly whyDown?: string | null
  readonly pendingDeletes?: { keep(projectId: string): void }
  readonly sessionMarks?: { keep(sessionId: string, mark: StopMark, clear: boolean): { cleared: boolean; newer: false } }
}

const callOn = (m: RoutedMachine, method: string, params: unknown, ctx?: CallContext): Promise<unknown> =>
  m.call(method, params, ctx === undefined ? undefined : callBudgetMs(method))

const FIRST_SCREEN_LISTS: ReadonlySet<string> = new Set(['sessions.list', 'projects.list', 'apps.list'])
const FIRST_SCREEN_LIST_MS = 10_000
const MERGED_READ_MS = 25_000
const REPORTS_WAIT_MS = 300

const readForMerge = (m: RoutedMachine, method: string, params: unknown, ctx?: CallContext): Promise<unknown> =>
  ctx?.window ? m.call(method, params, FIRST_SCREEN_LISTS.has(method) ? FIRST_SCREEN_LIST_MS : MERGED_READ_MS) : callOn(m, method, params, ctx)

export interface ProjectOrder {
  read(): string[]
  write(orderedIds: readonly string[]): void
}

export type RouterOptions = {
  local: RpcHandler
  routes: ReadonlyMap<string, Route>
  machines: () => Iterable<RoutedMachine>
  order?: ProjectOrder
  linkedViews?: { openLinked(id: string, holder: number | null): void; oweLinkedClose(id: string): void }
  reportsChanged: () => void
}

type ReportsHeard = { reports: unknown; read: number; announced: boolean }

export class MachineUnreachableError extends Error {
  readonly code = 'internal'
  readonly retryable = true
  readonly data: { machine: string; reason: 'unreachable' }
  constructor(readonly machine: RoutedMachine, forPerson: boolean) {
    super((forPerson ? windowAwaySentence : awaySentence)(machine, 'this works again once its link is back'))
    this.data = { machine: machine.id, reason: 'unreachable' }
  }
}

class AcrossMachinesError extends Error {
  readonly code = 'internal'
  readonly retryable = false
  constructor(method: string) {
    super(`A mini app view reaches only the machine it is open on; ${method} named another machine too`)
  }
}

export class Router {
  private readonly reportsHeard = new WeakMap<RoutedMachine, ReportsHeard>()
  private reportReads = 0

  constructor(private readonly opts: RouterOptions) {}

  readonly handle: RpcHandler = async (method, params, ctx) => {
    const route = this.opts.routes.get(method)
    if (!route) return this.opts.local(method, params, ctx)
    switch (route.kind) {
      case 'hub':
      case 'internal':
        return this.opts.local(method, params, ctx)
      case 'session':
        return this.byKey(method, params, 'sessionId', route, ctx)
      case 'project':
        return this.byKey(method, params, route.key ?? 'projectId', route, ctx)
      case 'terminal':
        return this.byKey(method, params, 'terminalId', route, ctx)
      case 'chain':
        return this.byKey(method, params, 'id', { ...route, accepts: isMailId }, ctx).catch((e: unknown) => this.hubCopy(e, method, params, ctx))
      case 'view':
        return this.byView(method, params, route, ctx)
      case 'noRemote': {
        if (this.owner(isObj(params) ? params[route.key] : undefined)) {
          if (route.refuse) return route.refuse()
          throw refusedWith(`${method} is not available for a project on another machine yet`, { reason: 'not_on_remote', method })
        }
        return this.opts.local(method, params, ctx)
      }
      case 'machine':
        return this.byMachine(method, params, route, ctx)
      case 'merge':
        if (method === 'apps.list' && isObj(params) && typeof params.machine === 'string') {
          return this.byMachine(method, params, { result: (r, q) => (Array.isArray(r) ? r.map((a) => q.app(a)) : r) }, ctx)
        }
        return this.merge(method as RpcMethodName, params, ctx)
    }
  }

  private async hubCopy(err: unknown, method: string, params: unknown, ctx?: CallContext): Promise<unknown> {
    if (!(err instanceof MachineUnreachableError) || !isObj(params) || typeof params.id !== 'string') throw err
    const own = { ...params, id: err.machine.q.strip(params.id, 'The id') }
    return this.opts.local(method, own, ctx).catch(() => {
      throw err
    })
  }

  private owner(value: unknown, accepts?: (id: string) => boolean): RoutedMachine | null {
    const found = typeof value === 'string' ? qualifiedMachine(this.opts.machines(), value) : null
    return found && (accepts?.(found.id) ?? true) ? found.machine : null
  }

  private machineById(id: unknown): RoutedMachine | null {
    return typeof id === 'string' ? findMachine(this.opts.machines(), id) : null
  }

  private async forward(m: RoutedMachine, method: string, params: unknown, ctx?: CallContext): Promise<unknown> {
    if (ctx?.rights === 'limited' && SCRIPT_TEXT.has(method)) {
      throw rpcError(`A script's message is not sent to ${m.name}: Centralu there would store it as the person's. Run the script on ${m.name} instead.`)
    }
    if (!m.reachable && ctx === undefined) await m.reachForCall?.()
    if (!m.reachable) {
      if (method === 'projects.delete' && m.pendingDeletes && isObj(params) && typeof params.projectId === 'string') {
        m.pendingDeletes.keep(params.projectId)
        return params.deleteFiles === true ? { ok: true, folder: 'stayed', reason: 'it is not connected' } : { ok: true }
      }
      const done = method === 'sessions.markRead' || method === 'sessions.clearError' ? RpcMethods[method].params.safeParse(params) : null
      if (m.sessionMarks && done?.success) {
        const { sessionId, ...mark } = done.data
        const kept = m.sessionMarks.keep(sessionId, mark, method === 'sessions.clearError')
        return method === 'sessions.clearError' ? { ok: true, ...kept } : { ok: true }
      }
      throw new MachineUnreachableError(m, ctx?.window === true)
    }
    return callOn(m, method, params, ctx)
  }

  private async byKey(
    method: string,
    params: unknown,
    key: string,
    route: { params?: (p: Obj, q: Qualifier) => Obj; result?: (r: unknown, q: Qualifier) => unknown; orMachine?: boolean; leasedHere?: boolean; accepts?: (id: string) => boolean },
    ctx?: CallContext,
  ): Promise<unknown> {
    if (!isObj(params)) return this.opts.local(method, params, ctx)
    if (route.orMachine && (params[key] === null || params[key] === undefined) && typeof params.machine === 'string') {
      const m = this.machineById(params.machine)
      if (!m) throw rpcError(`No linked machine ${String(params.machine)}`)
      const { machine: _machine, ...rest } = params
      const r = await this.forward(m, method, route.params ? route.params(rest, m.q) : rest, ctx)
      return this.leased(route.leasedHere === true && params.lease === true, route.result ? route.result(r, m.q) : r, ctx)
    }
    const m = this.owner(params[key], route.accepts)
    if (!m) return this.opts.local(method, params, ctx)
    const { machine: _machine, ...own } = params
    let p: Obj = { ...(route.orMachine ? own : params), [key]: m.q.strip(params[key], 'The id') }
    if (route.params) p = route.params(p, m.q)
    const r = await this.forward(m, method, p, ctx)
    return this.leased(route.leasedHere === true && params.lease === true, route.result ? route.result(r, m.q) : r, ctx)
  }

  private leased(wanted: boolean, view: unknown, ctx?: CallContext): unknown {
    if (wanted && ctx && isObj(view) && typeof view.instanceId === 'string') this.opts.linkedViews?.openLinked(view.instanceId, ctx.signal?.aborted ? null : ctx.client)
    return view
  }

  private async byView(
    method: string,
    params: unknown,
    route: { keys: readonly string[]; result?: (r: unknown, q: Qualifier) => unknown; orMachine?: boolean; thenHere?: boolean },
    ctx?: CallContext,
  ) {
    if (!isObj(params)) return this.opts.local(method, params, ctx)
    let target: RoutedMachine | null | undefined
    for (const key of route.keys) {
      const value = params[key]
      if (typeof value !== 'string') continue
      const m = this.owner(value)
      if (target === undefined) target = m
      else if (target !== m) throw new AcrossMachinesError(method)
    }
    if (route.orMachine && typeof params.machine === 'string') {
      const named = this.machineById(params.machine)
      if (!named) throw rpcError(`No linked machine ${params.machine}`)
      if (target === undefined) target = named
      else if (target !== named) throw new AcrossMachinesError(method)
    }
    if (!target) return this.opts.local(method, params, ctx)
    const { machine: _machine, ...own } = params
    const p: Obj = route.orMachine ? own : { ...params }
    for (const key of route.keys) if (typeof p[key] === 'string') p[key] = target.q.strip(p[key], 'The id')
    const r = await this.forward(target, method, p, ctx).catch((e: unknown) => {
      if (route.thenHere && typeof params.instanceId === 'string') this.opts.linkedViews?.oweLinkedClose(params.instanceId)
      throw e
    })
    if (route.thenHere) await this.opts.local(method, params, ctx)
    return route.result ? route.result(r, target.q) : r
  }

  private async byMachine(
    method: string,
    params: unknown,
    route: { result?: (r: unknown, q: Qualifier) => unknown; sharesAccount?: boolean },
    ctx?: CallContext,
  ): Promise<unknown> {
    if (!isObj(params) || params.machine === undefined || params.machine === null) return this.opts.local(method, params, ctx)
    const m = this.machineById(params.machine)
    if (!m) throw rpcError(`No linked machine ${String(params.machine)}`)
    const { machine: _machine, ...rest } = params
    if (route.sharesAccount && m.reachable) {
      const shared = await this.sameAccountAnswer(m, method, rest, ctx)
      if (shared) return route.result ? route.result(shared, m.q) : shared
    }
    const r = await this.forward(m, method, rest, ctx)
    return route.result ? route.result(r, m.q) : r
  }

  private async sameAccountAnswer(m: RoutedMachine, method: string, params: Obj, ctx?: CallContext): Promise<Obj | undefined> {
    const tool = params.tool
    if (typeof tool !== 'string' || params.limits === false) return undefined
    try {
      const [mine, theirs] = await Promise.all([this.opts.local('agents.account', { tool }), callOn(m, 'agents.account', { tool }, ctx)])
      const a = isObj(mine) ? mine.fingerprint : null
      const b = isObj(theirs) ? theirs.fingerprint : null
      if (typeof a !== 'string' || a === '' || a !== b) return undefined
      const own = await this.opts.local(method, { tool, ...(params.poll === true ? { poll: true } : {}) }, ctx)
      if (!isObj(own) || own.supported !== true || !own.usage) return undefined
      const there = await callOn(m, method, { tool, limits: false }, ctx)
      const cache = isObj(there) ? there.cache : undefined
      const age = typeof own.readAgeMs === 'number' ? { readAgeMs: own.readAgeMs } : {}
      return { supported: true, usage: own.usage, sameAccountAsHub: true, ...age, ...(cache ? { cache } : {}) }
    } catch {
      return undefined
    }
  }

  private async merge(method: RpcMethodName, params: unknown, ctx?: CallContext): Promise<unknown> {
    const machines = [...this.opts.machines()]
    switch (method) {
      case 'sessions.list':
        return this.mergeLists(machines, 'sessions', params, ctx)
      case 'projects.list':
        return this.mergeLists(machines, 'projects', params, ctx)
      case 'projects.reorder':
        return this.reorderProjects(machines, params, ctx)
      case 'approvals.deleteRule':
        return this.deleteRule(machines, params, ctx)
      default:
        return this.mergeSimple(method, machines, params, ctx)
    }
  }

  private async mergeLists(machines: RoutedMachine[], kind: 'sessions' | 'projects', params: unknown, ctx?: CallContext): Promise<unknown> {
    const method = kind === 'sessions' ? 'sessions.list' : 'projects.list'
    const withoutGit = kind === 'projects' && isObj(params) && params.withoutGit === true
    const [local, ...remote] = await Promise.all([
      this.opts.local(method, params) as Promise<unknown[]>,
      ...machines.map((m) => this.listOf(m, kind, ctx, withoutGit)),
    ])
    const all = [...local, ...remote.flat()]
    return kind === 'projects' && machines.length > 0 ? this.inPersonsOrder(all) : all
  }

  private async listOf(m: RoutedMachine, kind: 'sessions' | 'projects', ctx?: CallContext, withoutGit = false): Promise<unknown[]> {
    if (m.reachable) {
      try {
        const ask = () => readForMerge(m, kind === 'sessions' ? 'sessions.list' : 'projects.list', withoutGit ? { withoutGit } : {}, ctx)
        const list = await (withoutGit ? ask() : m.askList(kind, ask))
        if (Array.isArray(list)) return this.present(m, kind, list, false)
      } catch {}
    }
    return this.present(m, kind, m.lastKnown(kind) ?? [], true)
  }

  private inPersonsOrder(list: unknown[]): unknown[] {
    const saved = this.opts.order?.read() ?? []
    if (saved.length === 0) return list
    const rank = new Map(saved.map((id, i) => [id, i]))
    const at = (p: unknown) => {
      const id = isObj(p) ? p.id : undefined
      return typeof id === 'string' ? (rank.get(id) ?? Infinity) : Infinity
    }
    return list
      .map((p, i) => ({ p, i, r: at(p) }))
      .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r - b.r))
      .map((x) => x.p)
  }

  private present(m: RoutedMachine, kind: 'sessions' | 'projects', list: unknown[], unreachable: boolean): unknown[] {
    const mark = (x: unknown) => (unreachable && isObj(x) ? { ...x, unreachable: true } : x)
    if (kind === 'projects') return list.map((p) => mark(m.q.project(p)))
    return list.filter((s) => !m.hides(s)).map((s) => mark(m.q.session(unreachable ? asLastHeard(s) : s)))
  }

  private async reorderProjects(machines: RoutedMachine[], params: unknown, ctx?: CallContext): Promise<unknown> {
    const { orderedIds } = RpcMethods['projects.reorder'].params.parse(params)
    const kept = this.opts.order?.read() ?? []
    const full = keepUnseen(orderedIds, kept)
    const perMachine = new Map<RoutedMachine, string[]>()
    const local: string[] = []
    for (const id of full) {
      const m = this.owner(id)
      if (!m) local.push(id)
      else perMachine.set(m, [...(perMachine.get(m) ?? []), m.q.strip(id, 'A project')])
    }
    const [mine, ...theirs] = await Promise.all([
      this.opts.local('projects.reorder', { ...(isObj(params) ? params : {}), orderedIds: local }) as Promise<unknown[]>,
      ...machines.map(async (m) => {
        const ordered = perMachine.get(m)
        if (!ordered) return this.listOf(m, 'projects', ctx)
        try {
          return m.q.projects(await this.forward(m, 'projects.reorder', { orderedIds: ordered }, ctx)) as unknown[]
        } catch {
          return this.present(m, 'projects', m.lastKnown('projects') ?? [], true)
        }
      }),
    ])
    const all = [...mine, ...theirs.flat()]
    if (this.opts.order) {
      const listed = new Set(all.map((p) => (isObj(p) ? p.id : undefined)))
      this.opts.order.write(full.filter((id) => listed.has(id) || this.owner(id) !== null))
    }
    return machines.length > 0 ? this.inPersonsOrder(all) : all
  }

  private async deleteRule(machines: RoutedMachine[], params: unknown, ctx?: CallContext): Promise<unknown> {
    const id = isObj(params) ? params.id : undefined
    const folded = typeof id === 'number' ? decodeNumber(id) : null
    if (!folded) return this.opts.local('approvals.deleteRule', params)
    const m = machines.find((x) => x.q.slot === folded.slot)
    if (!m) throw rpcError('That rule belongs to a machine that is no longer linked')
    return this.forward(m, 'approvals.deleteRule', { id: folded.n }, ctx)
  }

  private partOf(m: RoutedMachine, method: RpcMethodName, params: unknown, ctx?: CallContext): Promise<unknown> {
    if (method === 'trash.empty') return callOn(m, method, params, ctx)
    const read = readForMerge(m, method, params, ctx)
    return method === 'reports.list' && ctx?.window ? this.reportsSoon(m, read) : read
  }

  private async reportsSoon(m: RoutedMachine, read: Promise<unknown>): Promise<unknown> {
    const turn = ++this.reportReads
    let shown: { reports: unknown } | null = null
    const answered = read.then((reports) => {
      const newest = this.newestReports(m, reports, turn)
      if (shown && !newest.announced && !isDeepStrictEqual(shown.reports, newest.reports)) {
        newest.announced = true
        this.opts.reportsChanged()
      }
      return newest
    })
    shown = (await raceTimeout(answered, REPORTS_WAIT_MS, null)) ?? this.reportsHeard.get(m) ?? { reports: [] }
    return shown.reports
  }

  private newestReports(m: RoutedMachine, reports: unknown, read: number): ReportsHeard {
    const last = this.reportsHeard.get(m)
    if (last && last.read > read) return last
    const newest = { reports, read, announced: !!last?.announced && isDeepStrictEqual(last.reports, reports) }
    this.reportsHeard.set(m, newest)
    return newest
  }

  private async mergeSimple(method: RpcMethodName, machines: RoutedMachine[], params: unknown, ctx?: CallContext): Promise<unknown> {
    const local = await this.opts.local(method, params)
    const missed: RoutedMachine[] = machines.filter((m) => !m.reachable)
    const answers = await Promise.all(
      machines
        .filter((m) => m.reachable)
        .map(async (m) => {
          try {
            return { m, r: await this.partOf(m, method, params, ctx) }
          } catch {
            missed.push(m)
            return null
          }
        }),
    )
    let out = local
    for (const a of answers) {
      if (!a) continue
      const { m, r } = a
      out = combine(method, out, r, m.q)
    }
    if (method === 'trash.list' && isObj(out) && Array.isArray(out.sessions)) out = { ...out, sessions: newestBy(out.sessions, 'deletedAt') }
    if (method === 'reports.list' && Array.isArray(out)) out = newestBy(out, 'modifiedAt')
    if (method === 'trash.empty' && missed.length && isObj(out)) {
      const failed = Array.isArray(out.failed) ? out.failed : []
      out = { ...out, failed: [...failed, ...missed.map((m) => ({ sessionId: m.id, name: m.name, error: 'this machine could not be reached, so its archived sessions were not deleted' }))] }
    }
    if ((method === 'trash.list' || method === 'subagents.usage') && missed.length && isObj(out)) {
      out = { ...out, unreached: missed.map((m) => ({ machineId: m.id, name: m.name })) }
    }
    return out
  }
}

function newestBy(rows: readonly unknown[], key: string): unknown[] {
  const at = (t: unknown) => (isObj(t) && typeof t[key] === 'number' ? t[key] : 0)
  return rows.slice().sort((a, b) => at(b) - at(a))
}

const isMailId = (id: string): boolean => parseMailId(id)?.kind === 'message'

function combine(method: RpcMethodName, acc: unknown, r: unknown, q: Qualifier): unknown {
  const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : [])
  switch (method) {
    case 'messages.search':
      return [...list(acc), ...list(q.hits(r))]
    case 'apps.list':
      return [...list(acc), ...list(r).map((a) => q.app(a))]
    case 'reports.list':
      return [...list(acc), ...list(r).map((x) => q.report(x))]
    case 'approvals.rules':
      return [...list(acc), ...list(r).map((x) => q.rule(x, (n) => encodeNumber(q.slot, n)))]
    case 'trash.list': {
      const a = isObj(acc) ? acc : { sessions: [], bytes: 0 }
      const b = isObj(r) ? r : { sessions: [], bytes: 0 }
      const runs = [...list(a.runs), ...list(b.runs).map((t) => q.trashedRun(t))]
      return {
        ...a,
        sessions: [...list(a.sessions), ...list(b.sessions).map((t) => q.trashed(t))],
        ...(runs.length ? { runs } : {}),
        bytes: (typeof a.bytes === 'number' ? a.bytes : 0) + (typeof b.bytes === 'number' ? b.bytes : 0),
        ...('subagentSteps' in a || 'subagentSteps' in b
          ? { subagentSteps: [...list(a.subagentSteps), ...list(b.subagentSteps).map((t) => q.subagentSteps(t))] }
          : {}),
      }
    }
    case 'subagents.usage': {
      const a = isObj(acc) ? acc : { sessions: [] }
      const b = isObj(r) ? r : { sessions: [] }
      return { ...a, sessions: [...list(a.sessions), ...list(b.sessions).map((t) => q.subagentSteps(t))] }
    }
    case 'trash.empty': {
      const a = isObj(acc) ? acc : { purged: 0, failed: [] }
      const b = isObj(r) ? r : { purged: 0, failed: [] }
      return {
        ...a,
        purged: (typeof a.purged === 'number' ? a.purged : 0) + (typeof b.purged === 'number' ? b.purged : 0),
        failed: [...list(a.failed), ...list(b.failed).map((f) => (isObj(f) ? { ...f, sessionId: q.maybeId(f.sessionId) } : f))],
      }
    }
    default:
      return acc
  }
}

export function keepUnseen(ordered: readonly string[], kept: readonly string[]): string[] {
  const out = [...ordered]
  const present = new Set(out)
  let previous: string | null = null
  for (const id of kept) {
    if (!present.has(id)) {
      out.splice(previous === null ? 0 : out.indexOf(previous) + 1, 0, id)
      present.add(id)
    }
    previous = id
  }
  return out
}

