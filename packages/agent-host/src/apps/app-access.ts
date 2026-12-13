import { find } from '../kernel/find.js'
import { APP_SERVER_PREFIX, appKeyOf, type ExternalAppInfo, isAssistantKind, sameApp } from '@cc/protocol'
import { unusableAs, type AppRef } from './external/runtime.js'
import { TOOL_LIST_WAIT_MS } from './app-call-bounds.js'
import type { AppSessionKey, OnDemandApps, SessionAppsHub } from './session-apps.js'
import { withTimeout } from '../timing.js'
import type { SettingsRecords } from '../dev-services/store/settings.js'
import { LinkedApps } from './linked-apps.js'
import type { ProjectChoice, SessionProjects } from '../projects/port.js'

type Record_ = {
  projectId: string | null
  appId: string
  server: string
  consent: 'none'
  at: number
}

export type AppAccessStore = {
  settings: Pick<SettingsRecords, 'appSetting' | 'setAppSetting' | 'deleteAppSetting' | 'list'>
}

export type AttachTexts = {
  cannotAttach: string
  attachNeedsProject: string
  appAmbiguous(id: string, refs: readonly string[]): string
  appProjectAmbiguous(project: string, choices: readonly ProjectChoice[]): string
}

export type AppAccessDeps = {
  hub: SessionAppsHub
  texts: AttachTexts
  trustGate(sessionId: string, projectId: string, boundary: string): string | null
  store: AppAccessStore
  session(sessionId: string): AppSessionKey | null
  projects(): readonly { id: string; name: string }[]
  matchProjects: SessionProjects['matchProjects']
  toolListWaitMs?: number
}

export type FoundApp = {
  ref: string
  name: string
  project: string | null
  machine?: string
  description: string
  tools: string[] | null
}

export type NotAttachable =
  | { ref: string; why: 'off' | 'own' | 'untrusted' | 'insideProject' | 'other' }
  | { ref: string; why: 'cannotRun'; status: string; error: string | null }

export type AttachRefused = { ok: false; error: string } | { ok: false; unknown: true } | { ok: false; notAttachable: NotAttachable }

export type AttachOutcome = { ok: true; server: string; tools: string[]; already?: boolean } | AttachRefused


const KEY = (sessionId: string) => `session_apps:${sessionId}`
const OFF_KEY = (ref: { projectId: string; appId: string }) => `app_off:${appKeyOf(ref)}`

export function readAppOff(store: Pick<AppAccessStore['settings'], 'appSetting'>, ref: AppRef): boolean {
  return ref.projectId !== null && store.appSetting(OFF_KEY({ projectId: ref.projectId, appId: ref.appId })) === '1'
}

export function writeAppOff(store: Pick<AppAccessStore['settings'], 'setAppSetting' | 'deleteAppSetting'>, ref: { projectId: string; appId: string }, off: boolean): void {
  if (off) store.setAppSetting(OFF_KEY(ref), '1')
  else store.deleteAppSetting(OFF_KEY(ref))
}

export class AppAccess implements OnDemandApps {
  private cache = new Map<string, Record_[]>()
  private stopGone: () => void

  constructor(private deps: AppAccessDeps) {
    this.stopGone = deps.hub.onSessionGone((id) => this.forget(id))
  }

  attached(sessionId: string): readonly { ref: AppRef; server: string }[] {
    return this.records(sessionId).map((r) => ({ ref: { projectId: r.projectId, appId: r.appId }, server: r.server }))
  }

  allowed(session: AppSessionKey, app: ExternalAppInfo): boolean {
    if (isAssistantKind(session.kind)) return app.projectId === null || (app.root === true && app.status !== 'untrusted')
    const from = session.projectId
    if (from === null || this.deps.trustGate(session.id, from, 'attaching apps')) return false
    if (app.projectId === null) return true
    return app.root === true && app.projectId !== from && app.status !== 'untrusted'
  }

  async refreshLinked(sessionId: string): Promise<{ name: string; why: string }[]> {
    return (await this.deps.hub.opts.linked?.refresh(sessionId))?.away ?? []
  }

  find(sessionId: string, words?: readonly string[]): { ok: true; apps: FoundApp[] } | { ok: false; error: string } {
    const gate = this.gate(sessionId)
    if (!gate.ok) return gate
    const reachable = this.candidates(gate.session)
    const all = reachable.map((a) => this.describe(gate.session.id, a, reachable))
    return { ok: true, apps: find(words, all, (f) => [f.ref, f.name, f.project, f.description, ...(f.tools ?? [])]) }
  }

  async attach(sessionId: string, ref: string): Promise<AttachOutcome> {
    const gate = this.gate(sessionId)
    if (!gate.ok) return gate
    const { session } = gate
    if (ref.includes('/')) await this.refreshLinked(sessionId)
    const already = this.deps.hub.refsFor(session)
    const named = this.resolve(session, ref)
    if (!named.ok) return named
    const app = named.app
    const target: AppRef = { projectId: app.projectId, appId: app.appId }
    const has = already.find((h) => sameApp(h.ref, target))
    if (has) return { ok: true, server: has.server, tools: await this.toolNames(sessionId, target), already: true }
    if (!this.candidates(session).some((a) => sameApp(a, app))) {
      return { ok: false, notAttachable: this.whyNot(session, app) }
    }

    const kept = this.records(sessionId).filter((r) => !(sameApp(r, app)))
    const inUse = [...this.deps.hub.refsFor(session).map((h) => h.server), ...kept.map((r) => r.server)]
    const server = this.deps.hub.claimAttachName(sessionId, target, inUse)
    this.save(sessionId, [...kept, { projectId: app.projectId, appId: app.appId, server, consent: 'none', at: Date.now() }])
    return { ok: true, server, tools: await this.toolNames(sessionId, target) }
  }

  carry(from: string, to: string): void {
    const mine = this.records(from)
    if (mine.length > 0) this.save(to, mine)
  }

  held(sessionId: string): { ref: string; server: string }[] {
    return this.seen(sessionId).filter((x) => x.usable).map((x) => ({ ref: x.ref, server: x.server }))
  }

  notHeld(sessionId: string): string[] {
    return this.seen(sessionId).filter((x) => !x.usable).map((x) => x.ref)
  }

  private seen(sessionId: string): { ref: string; server: string; usable: boolean }[] {
    const session = this.deps.session(sessionId)
    const have = session ? this.deps.hub.refsFor(session) : []
    return this.records(sessionId).map((r) => ({ ref: this.refOf(r), server: r.server, usable: have.some((h) => h.server === r.server) }))
  }

  attachedRefs(sessionId: string): string[] {
    return this.records(sessionId).map((r) => this.refOf(r))
  }

  reload(): void {
    this.cache.clear()
  }

  dispose(): void {
    this.stopGone()
  }

  private gate(sessionId: string): { ok: true; session: AppSessionKey } | { ok: false; error: string } {
    const session = this.deps.session(sessionId)
    if (!session) return { ok: false, error: this.deps.texts.cannotAttach }
    if (isAssistantKind(session.kind)) return { ok: true, session }
    if (session.projectId === null) return { ok: false, error: this.deps.texts.attachNeedsProject }
    const untrusted = this.deps.trustGate(sessionId, session.projectId, 'attaching apps')
    return untrusted ? { ok: false, error: untrusted } : { ok: true, session }
  }

  private candidates(session: AppSessionKey): ExternalAppInfo[] {
    const have = this.deps.hub.refsFor(session)
    const assistant = isAssistantKind(session.kind)
    return this.deps.hub
      .appsOf(session.id)
      .filter((a) => unusableAs(a) === null)
      .filter((a) => a.projectId === null || (a.root === true && (assistant || a.projectId !== session.projectId)))
      .filter((a) => !have.some((h) => sameApp(h.ref, a)))
      .sort((x, y) => this.refOf(x).localeCompare(this.refOf(y)))
  }

  private whyNot(session: AppSessionKey, app: ExternalAppInfo): NotAttachable {
    const ref = this.refOf(app)
    if (app.off === true) return { ref, why: 'off' }
    if (app.projectId !== null && app.projectId === session.projectId) return { ref, why: 'own' }
    if (app.status === 'untrusted') return { ref, why: 'untrusted' }
    if (unusableAs(app) !== null) return { ref, why: 'cannotRun', status: app.status, error: app.error ? (app.error.split('\n')[0] ?? '') : null }
    if (app.projectId !== null && app.root !== true) return { ref, why: 'insideProject' }
    return { ref, why: 'other' }
  }

  private resolve(session: AppSessionKey, ref: string): { ok: true; app: ExternalAppInfo } | AttachRefused {
    const sessionId = session.id
    const want = ref.trim()
    const all = this.deps.hub.appsOf(sessionId)
    const slash = want.lastIndexOf('/')
    let app: ExternalAppInfo | undefined
    if (slash === -1) {
      const id = want.startsWith(APP_SERVER_PREFIX) && !all.some((a) => a.appId === want) ? want.slice(APP_SERVER_PREFIX.length) : want
      const have = this.deps.hub.refsFor(session)
      const usable = this.candidates(session)
      const named = all.filter((a) => a.appId === id)
      const mine = named.filter((a) => usable.some((u) => sameApp(u, a)) || have.some((h) => sameApp(h.ref, a)))
      const userFolder = mine.find((a) => a.projectId === null)
      if (mine.length > 1 && !userFolder) {
        return { ok: false, error: this.deps.texts.appAmbiguous(id, mine.map((a) => this.refOf(a))) }
      }
      app = userFolder ?? mine[0] ?? (named.length === 1 ? named[0] : undefined)
    } else {
      const project = want.slice(0, slash).trim()
      const id = want.slice(slash + 1).trim()
      const p = this.deps.projects().find((x) => x.id === project) ?? this.deps.projects().find((x) => x.name === project)
      const there = p ? [] : this.deps.matchProjects(project, this.deps.hub.opts.linked?.projects(sessionId) ?? [])
      if (there.length > 1) {
        return { ok: false, error: this.deps.texts.appProjectAmbiguous(project, there.map((t) => ({ name: t.name, id: t.id, machine: t.machine }))) }
      }
      const projectId = p?.id ?? there[0]?.id
      app = projectId ? all.find((a) => a.projectId === projectId && a.appId === id) : undefined
    }
    if (!app) return { ok: false, unknown: true }
    return { ok: true, app }
  }

  private match(mine: Record_[], ref: string): Record_ | undefined {
    return mine.find((r) => r.server === ref || this.refOf(r) === ref || (r.projectId !== null && appKeyOf(r.projectId, r.appId) === ref)) ?? mine.find((r) => r.appId === ref)
  }

  private describe(sessionId: string, a: ExternalAppInfo, among: readonly ExternalAppInfo[]): FoundApp {
    const known = this.deps.hub.knownTools(sessionId, { projectId: a.projectId, appId: a.appId })
    const there = this.linkedMachine(a.projectId)
    const line = (a.description ?? '').split('\n')[0]!.trim()
    return {
      ref: among.some((x) => x.appId === a.appId && !sameApp(x, a)) ? this.refOf(a) : a.appId,
      name: a.name ?? a.appId,
      project: a.projectId === null ? null : (there?.project ?? this.projectName(a.projectId)),
      ...(there ? { machine: there.name } : {}),
      description: line.length > 140 ? `${line.slice(0, 139)}…` : line,
      tools: known ? known.map((t) => t.name) : null,
    }
  }

  private refOf(a: { projectId: string | null; appId: string }): string {
    return a.projectId === null ? a.appId : `${this.projectName(a.projectId)}/${a.appId}`
  }

  private projectName(id: string): string {
    return this.deps.projects().find((p) => p.id === id)?.name ?? (LinkedApps.owns({ projectId: id }) ? this.deps.hub.opts.linked?.label(id) : undefined) ?? id
  }

  private linkedMachine(projectId: string | null): { name: string; project: string } | undefined {
    const label = projectId !== null && LinkedApps.owns({ projectId }) ? this.deps.hub.opts.linked?.label(projectId) : undefined
    const slash = label?.indexOf('/') ?? -1
    return label && slash > 0 ? { name: label.slice(0, slash), project: label.slice(slash + 1) } : undefined
  }

  private async toolNames(sessionId: string, ref: AppRef): Promise<string[]> {
    const known = this.deps.hub.knownTools(sessionId, ref)
    if (known) return known.map((t) => t.name)
    try {
      return (await withTimeout(this.deps.hub.listTools(sessionId, ref), this.deps.toolListWaitMs ?? TOOL_LIST_WAIT_MS, 'Its tool list')).map((t) => t.name)
    } catch {
      return []
    }
  }

  private records(sessionId: string): Record_[] {
    let r = this.cache.get(sessionId)
    if (!r) {
      r = this.stored(sessionId).read()
      this.cache.set(sessionId, r)
    }
    return r
  }

  private save(sessionId: string, list: Record_[]): void {
    this.cache.set(sessionId, list)
    this.stored(sessionId).write(list)
  }

  private stored(sessionId: string) {
    return this.deps.store.settings.list<Record_>(KEY(sessionId), isUsableRecord)
  }

  private forget(sessionId: string): void {
    this.cache.delete(sessionId)
    this.deps.store.settings.deleteAppSetting(KEY(sessionId))
  }
}

function isUsableRecord(x: Record<string, unknown>): boolean {
  return (
    (typeof x.projectId === 'string' || x.projectId === null) &&
    typeof x.appId === 'string' &&
    typeof x.server === 'string' &&
    x.server.startsWith(APP_SERVER_PREFIX) &&
    x.consent === 'none'
  )
}
