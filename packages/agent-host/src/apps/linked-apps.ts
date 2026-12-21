import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/client'
import { errorMessage, LinkedAppCallResult, LinkedAppsResult, oneLineText, type ExternalAppInfo, type LinkedApp, displayName } from '@cc/protocol'
import { NOT_REACHABLE } from '../links/machine-reach.js'
import type { AppCallOutcome, AppRef } from './external/runtime.js'
import { LOOKUP_MS, awayRefusal } from '../links/machine-reach.js'
import { qualify, splitQualified } from '../links/machine-ids.js'
import type { AppsPeer } from '../links/linked-hubs.js'
import { DETACHED_KEEP_MS, RUN_STATUS_TOOL, TOOL_LIST_WAIT_MS } from './app-call-bounds.js'
import { later } from '../kernel/later.js'
import { call } from '../kernel/call-shape.js'

export type LinkedAppsDeps = {
  lookupMs?: number
  chunkMs?: number
}

export type AppsPeers = {
  machines(): AppsPeer[]
  startedBy(sessionId: string): { hub: { id: string; name: string; apps?: boolean }; link: AppsPeer | undefined } | null
}

export type LinkedTool = LinkedApp['tools'] extends (infer T)[] | null ? T : never

export const LINKED_FRESH_MS = 30_000
const FIRST_MS = 5_000
const CHUNK_MS = 60_000
const SLACK_MS = 30_000
const START_LIST_MS = TOOL_LIST_WAIT_MS + SLACK_MS

const LOST_KEPT = 500

export const appsNotAsked = (why: string): string => `could not be asked for its apps (${why})`

export type TellSession = (sessionId: string, body: string, dedupeKey: string) => void

export class LinkedApps {
  private lists = new Map<string, { apps: LinkedApp[]; at: number; missed?: string }>()
  private labels = new Map<string, string>()
  private lost = new Set<string>()
  private into = new Map<string, { open: number; until: number }>()
  private refusedAway = new Map<string, { name: string; sessions: Map<string, Set<string>> }>()
  private mailAway = new Map<string, { name: string; sessions: Map<string, Set<string>> }>()

  readonly peers = later<AppsPeers>('the linked hosts')
  readonly tell = later<TellSession>('the notice that a host is back')

  constructor(private readonly deps: LinkedAppsDeps = {}) {}

  static owns(ref: Pick<AppRef, 'projectId'>): boolean {
    return ref.projectId !== null && splitQualified(ref.projectId) !== null
  }

  infos(sessionId: string): ExternalAppInfo[] {
    return this.peersOf(sessionId).flatMap((peer) => this.listed(peer, sessionId).map((a) => info(peer, a)))
  }

  forget(sessionId: string): void {
    for (const k of this.lists.keys()) if (k.endsWith(`\0${sessionId}`)) this.lists.delete(k)
    for (const host of [...this.refusedAway.values(), ...this.mailAway.values()]) host.sessions.delete(sessionId)
  }

  back(hostId: string): void {
    const told = new Map<string, { apps: string[]; mail: string[] }>()
    const host = this.refusedAway.get(hostId)
    for (const [sessionId, apps] of host?.sessions ?? []) {
      if (!this.peersOf(sessionId).some((p) => p.id === hostId && p.reachable && p.answers)) continue
      host?.sessions.delete(sessionId)
      told.set(sessionId, { apps: [...apps], mail: [] })
    }
    if (host?.sessions.size === 0) this.refusedAway.delete(hostId)
    const mail = this.mailAway.get(hostId)
    this.mailAway.delete(hostId)
    for (const [sessionId, to] of mail?.sessions ?? []) told.set(sessionId, { apps: told.get(sessionId)?.apps ?? [], mail: [...to] })
    const name = host?.name ?? mail?.name ?? hostId
    const now = Date.now()
    for (const [sessionId, t] of told) if (t.apps.length + t.mail.length > 0) this.tell.peek()?.(sessionId, backText(name, t), `reachable-again:${hostId}:${sessionId}:${now}`)
  }

  mailedAway(host: { id: string; name: string }, sessionId: string, to: string): void {
    const kept = this.mailAway.get(host.id) ?? { name: host.name, sessions: new Map<string, Set<string>>() }
    this.mailAway.set(host.id, kept)
    kept.sessions.set(sessionId, (kept.sessions.get(sessionId) ?? new Set<string>()).add(to))
  }

  withheldCall(sessionId: string, name: string): void {
    const hub = this.givingHub(sessionId)
    if (hub && !hub.reachable) this.calledAway(hub, sessionId, name)
  }

  private calledAway(host: AppsPeer, sessionId: string, name: string): void {
    const kept = this.refusedAway.get(host.id) ?? { name: host.name, sessions: new Map<string, Set<string>>() }
    this.refusedAway.set(host.id, kept)
    kept.sessions.set(sessionId, (kept.sessions.get(sessionId) ?? new Set<string>()).add(name))
  }

  givingHub(sessionId: string): AppsPeer | null {
    const started = this.peers.peek()?.startedBy(sessionId)
    if (!started) return null
    if (started.link) return started.link.answers ? started.link : null
    if (started.hub.apps === false) return null
    const { id, name } = started.hub
    return { id, name, reachable: false, answers: true, gives: true, call: () => Promise.reject(new Error(`${name} is ${NOT_REACHABLE}`)) }
  }

  withheldWhy(hub: AppsPeer, appId: string, sessionId: string): string {
    const copy = `This computer's copy of ${appId} is not used in its place.`
    if (!hub.reachable) return `${awayRefusal(hub.name, `${appId} there was not called; nothing ran`)} ${copy}`
    const missed = this.lists.get(key(hub.id, sessionId))?.missed
    if (missed) {
      const what = missed === NOT_REACHABLE ? 'did not answer in time with the apps it offers this session' : appsNotAsked(missed)
      return `${hub.name} ${what}, so ${appId} there was not called; nothing ran. Try again in a moment. ${copy}`
    }
    return `${hub.name} does not offer ${appId} to this session now: there its project may not be trusted, the app may not be able to run, or the session that started this one may be gone. ${copy} Nothing ran.`
  }

  private peersOf(sessionId: string): AppsPeer[] {
    const hub = this.givingHub(sessionId)
    const machines = this.peers.peek()?.machines() ?? []
    return hub ? [...machines, hub] : machines
  }

  private listed(peer: AppsPeer, sessionId: string): LinkedApp[] {
    return this.lists.get(key(peer.id, sessionId))?.apps ?? []
  }

  projects(sessionId: string): { id: string; name: string; machine: string; machineId: string }[] {
    const seen = new Map<string, { id: string; name: string; machine: string; machineId: string }>()
    for (const peer of this.peersOf(sessionId)) {
      for (const a of this.listed(peer, sessionId)) {
        const id = qualify(peer.id, a.projectId)
        if (!seen.has(id)) seen.set(id, { id, name: displayName(a.project, 120) || a.projectId, machine: peer.name, machineId: peer.id })
      }
    }
    return [...seen.values()]
  }

  label(qualifiedProjectId: string): string | undefined {
    return this.labels.get(qualifiedProjectId)
  }

  gives(sessionId: string, ref: AppRef): boolean {
    const hit = this.where(sessionId, ref)
    return !!hit && hit.peer.gives
  }

  knownTools(sessionId: string, ref: AppRef): LinkedTool[] | null {
    return this.where(sessionId, ref)?.app.tools ?? null
  }

  async tools(sessionId: string, ref: AppRef): Promise<LinkedTool[]> {
    await this.refresh(sessionId, this.knownTools(sessionId, ref) ? LINKED_FRESH_MS : 0, ref)
    return this.knownTools(sessionId, ref) ?? []
  }

  async refresh(sessionId: string, maxAgeMs = 0, start?: AppRef, host?: string): Promise<{ away: { name: string; why: string }[] }> {
    const away: { name: string; why: string }[] = []
    const there = start?.projectId ? splitQualified(start.projectId) : null
    const only = there?.machine ?? host
    const peers = this.peersOf(sessionId).filter((p) => !only || p.id === only)
    await Promise.all(
      peers.map(async (peer) => {
        const k = key(peer.id, sessionId)
        const kept = this.lists.get(k)
        if (kept && Date.now() - kept.at < maxAgeMs) return
        if (!peer.reachable || !peer.answers) return void away.push({ name: peer.name, why: NOT_REACHABLE })
        try {
          const params = { session: sessionId, ...(there && start ? { start: { projectId: there.id, appId: start.appId } } : {}) }
          const r = LinkedAppsResult.safeParse(await peer.call('apps', params, there ? START_LIST_MS : (this.deps.lookupMs ?? LOOKUP_MS)))
          if (r.success) {
            const apps = peer.gives ? r.data.apps : r.data.apps.filter((a) => a.root === true)
            this.lists.set(k, { apps, at: Date.now() })
            for (const a of apps) this.labels.set(qualify(peer.id, a.projectId), `${peer.name}/${displayName(a.project, 120) || a.projectId}`)
            return
          }
          away.push({ name: peer.name, why: 'its answer could not be read' })
        } catch {
          away.push({ name: peer.name, why: NOT_REACHABLE })
        }
        this.lists.set(k, { apps: this.listed(peer, sessionId), at: Date.now(), missed: away.at(-1)?.why })
      }),
    )
    return { away }
  }

  async call(
    sessionId: string,
    ref: AppRef,
    tool: string,
    args: Record<string, unknown>,
    opts: { signal?: AbortSignal; onRun?: (runId: string) => void; notListed?: true; name?: string } = {},
  ): Promise<AppCallOutcome> {
    const hit = this.where(sessionId, ref)
    if (!hit) return failed('', 'That app is not offered to this session from its computer now. Nothing ran.')
    const { peer, app } = hit
    const what = `${app.name} on ${peer.name}`
    if (!peer.reachable || !peer.answers) {
      if (!opts.notListed || !app.tools) this.calledAway(peer, sessionId, opts.name ?? ref.appId)
      return failed('', awayRefusal(peer.name, `${what} was not called; nothing ran`))
    }
    this.refusedAway.get(peer.id)?.sessions.get(sessionId)?.delete(opts.name ?? ref.appId)
    const callId = randomUUID()
    let runId = ''
    const cancel = () => void peer.call('appCancel', { call: callId }, this.deps.lookupMs ?? LOOKUP_MS).catch(() => {})
    opts.signal?.addEventListener('abort', cancel, { once: true })
    const into = this.openInto(peer.id, sessionId)
    try {
      for (let wait = Math.min(FIRST_MS, this.deps.chunkMs ?? CHUNK_MS); ; wait = this.deps.chunkMs ?? CHUNK_MS) {
        if (opts.signal?.aborted) return { runId, status: 'cancelled', result: null, error: 'The call was cancelled', durationMs: 0 }
        const params = { call: callId, session: sessionId, projectId: app.projectId, appId: ref.appId, tool, args, waitMs: wait, ...(opts.notListed ? { notListed: true as const } : {}) }
        let raw: unknown
        try {
          raw = await peer.call('appCall', params, wait + SLACK_MS)
        } catch {
          if (opts.signal?.aborted) return { runId, status: 'cancelled', result: null, error: 'The call was cancelled', durationMs: 0 }
          if (runId) this.keepLost(runId)
          into.until = Date.now() + DETACHED_KEEP_MS
          const lost = `The link to ${peer.name} was lost during the call, so ${what} may or may not have done this.`
          if (!runId) return failed(runId, `${lost} Its run id there is not known: check what it did before calling it again.`)
          const status = call('app', 'call', { app: opts.name ?? ref.appId, tool: RUN_STATUS_TOOL, input: { run_id: runId } })
          return failed(runId, `${lost} Do not call it again: once the link is back, ${status} gives its result.`)
        }
        const r = LinkedAppCallResult.safeParse(raw)
        if (!r.success) return failed(runId, `${peer.name} answered in a form this computer does not read; it may or may not have done this.`)
        if (r.data.runId && !runId) {
          runId = r.data.runId
          opts.onRun?.(runId)
        }
        if (r.data.status !== 'running') return outcome(r.data, peer.name)
      }
    } finally {
      opts.signal?.removeEventListener('abort', cancel)
      into.open -= 1
    }
  }

  calledInto(sessionId: string, peer: string): boolean {
    const e = this.into.get(key(peer, sessionId))
    return !!e && (e.open > 0 || e.until > Date.now())
  }

  private openInto(peer: string, sessionId: string): { open: number; until: number } {
    const now = Date.now()
    for (const [k, e] of this.into) if (e.open === 0 && e.until <= now) this.into.delete(k)
    const e = this.into.get(key(peer, sessionId)) ?? { open: 0, until: 0 }
    e.open += 1
    this.into.set(key(peer, sessionId), e)
    return e
  }

  knows(runId: string): boolean {
    return !this.lost.has(runId)
  }

  private keepLost(runId: string): void {
    this.lost.add(runId)
    for (const id of this.lost) if (this.lost.size > LOST_KEPT) this.lost.delete(id)
  }

  async runStatus(sessionId: string, ref: AppRef, runId: string): Promise<AppCallOutcome | 'running' | { notLookedUp: string }> {
    const hit = this.where(sessionId, ref)
    if (!hit) return { notLookedUp: 'That app is not offered to this session from its computer now.' }
    if (!hit.peer.reachable) return { notLookedUp: notLookedUpAway(hit.peer.name, runId) }
    try {
      const raw = await hit.peer.call('appCall', { call: randomUUID(), session: sessionId, projectId: hit.app.projectId, appId: ref.appId, tool: 'run_status', args: { run_id: runId }, waitMs: 1_000 }, this.deps.lookupMs ?? LOOKUP_MS)
      const r = LinkedAppCallResult.safeParse(raw)
      if (!r.success) return { notLookedUp: `${hit.peer.name} answered in a form this computer does not read.` }
      if (r.data.status === 'running') return 'running'
      this.lost.delete(runId)
      return outcome(r.data, hit.peer.name)
    } catch (err) {
      return { notLookedUp: hit.peer.reachable ? `${hit.peer.name}: ${oneLineText(errorMessage(err), 500)}` : notLookedUpAway(hit.peer.name, runId) }
    }
  }

  private where(sessionId: string, ref: AppRef): { peer: AppsPeer; app: LinkedApp } | null {
    const split = ref.projectId === null ? null : splitQualified(ref.projectId)
    if (!split) return null
    const peer = this.peersOf(sessionId).find((p) => p.id === split.machine)
    const app = peer && this.listed(peer, sessionId).find((a) => a.projectId === split.id && a.appId === ref.appId)
    return peer && app ? { peer, app } : null
  }
}

const key = (peer: string, sessionId: string) => `${peer}\0${sessionId}`

function info(peer: AppsPeer, a: LinkedApp): ExternalAppInfo {
  return {
    appId: a.appId,
    projectId: qualify(peer.id, a.projectId),
    dir: '',
    name: displayName(a.name, 120) || a.appId,
    version: null,
    description: a.description,
    home: null,
    trusted: true,
    status: 'stopped',
    error: peer.reachable ? null : `${peer.name} is ${NOT_REACHABLE}`,
    warnings: [],
    machine: peer.id,
    ...(a.root ? { root: true } : {}),
  }
}

function outcome(r: LinkedAppCallResult, host: string): AppCallOutcome {
  const status = r.status === 'running' ? 'error' : r.status
  if (!r.result) return { runId: r.runId, status, result: null, error: r.error, durationMs: r.durationMs }
  const content = r.result.content
  if (!content.every(isContent)) return failed(r.runId, `${host} answered with content this computer does not read; it may or may not have done this.`)
  const result: CallToolResult = { content, ...(r.result.structuredContent ? { structuredContent: r.result.structuredContent } : {}), ...(r.result.isError !== undefined ? { isError: r.result.isError } : {}) }
  return { runId: r.runId, status, result, error: r.error, durationMs: r.durationMs }
}

type Content = CallToolResult['content'][number]

function isContent(c: { type: string } & Record<string, unknown>): c is { type: string } & Content {
  const str = (k: string) => typeof c[k] === 'string'
  switch (c.type) {
    case 'text':
      return str('text')
    case 'image':
    case 'audio':
      return str('data') && str('mimeType')
    case 'resource_link':
      return str('uri') && str('name')
    case 'resource':
      return typeof c.resource === 'object' && c.resource !== null && typeof Reflect.get(c.resource, 'uri') === 'string'
    default:
      return false
  }
}

const notLookedUpAway = (host: string, runId: string): string =>
  `${host} is ${NOT_REACHABLE}, so run ${runId} cannot be looked up; it has not been reported finished. Check again once ${host} is back.`

function failed(runId: string, error: string): AppCallOutcome {
  return { runId, status: 'error', result: null, error, durationMs: 0 }
}

const joinedWithAnd = (names: readonly string[]): string => (names.length === 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

function backText(host: string, t: { apps: string[]; mail: string[] }): string {
  const called = `${joinedWithAnd(t.apps)} ${t.apps.length === 1 ? 'was' : 'were'} not called`
  if (t.mail.length === 0) return `${host} is reachable again; ${called} while it was away. Call ${t.apps.length === 1 ? 'it again if it is' : 'them again if they are'} still needed.`
  const mailed = `your mail to ${joinedWithAnd(t.mail)} was not sent`
  if (t.apps.length === 0) return `${host} is reachable again; ${mailed}. Send it again if needed.`
  return `${host} is reachable again; ${mailed} and ${called}. Retry if needed.`
}
