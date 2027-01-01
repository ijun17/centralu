import { join } from 'node:path'
import type { ListResourcesResult, ReadResourceResult, Tool } from '@modelcontextprotocol/client'
import { createListeners } from '@cc/common'
import { appKeyOf, appLabel, noSuchAppText, sameApp, secretValueProblem, type AgentUse, type MiniappInfo, type HookPoint } from '@cc/protocol'
import { DirWatchers } from '../../dev-services/watch.js'
import type { MiniappProcess } from '../process/miniapp-process.js'
import { BrokerDesk, type BrokerHost } from '../broker/desk.js'
import type { MiniappCheckReport } from './check.js'
import { MiniappCalls, type MiniappCallOptions } from './miniapp-calls.js'
import { checkMiniapp } from './miniapp-check.js'
import { installRootMiniapp, type FoldersHost, type MakeProject, type ServerMiniappSpec } from './miniapp-folders.js'
import { MiniappLifecycle } from './miniapp-lifecycle.js'
import { ChangeReflector } from './change-reflector.js'
import { ErrorLog } from './error-log.js'
import { MiniappUnavailableError } from '../rules/unavailable.js'
import type { HeldErrorBundle, NewError } from './errors.js'
import { scanProject } from '../found/discovery.js'
import { announcingLedger, maskedJson, type MiniappRunListed } from '../rules/runs.js'
import { SecretStore } from '../process/secrets.js'
import { MiniappStartEnv } from './miniapp-start-env.js'
import { MiniappResourceReads } from './miniapp-resources.js'
import { BusyBook } from './busy-book.js'
import { NoticeAddresses } from './notices.js'
import type { MiniappRef } from '../rules/ref.js'
import { MiniappHandover } from './handover.js'
import { carryMiniappFiles, sweepCarryLeftovers } from './carry.js'
import type { Snapshot } from './versions.js'
import type { Audience } from '../rules/visibility.js'

export type { MiniappRef } from '../rules/ref.js'
export { MANIFEST_FILE } from '../rules/manifest.js'
export { invalidReason } from './miniapp-entry.js'
export { hasManifest } from '../found/discovery.js'

export type { MiniappCheckReport } from './check.js'
export type { AgentRunRequest, AgentRunResult, BrokerHost } from '../broker/desk.js'

export type { RunLedger, MiniappRunRow } from '../rules/runs.js'
export { miniappPlaces, type MiniappPlaces } from '../found/discovery.js'
export { resourceUriOf } from '../rules/visibility.js'

export type { MiniappCaller, MiniappCallOutcome, RuntimeDeps, RuntimeTiming } from './runtime-types.js'
import { miniappOf, invalidReason, keepsVersions, newEntry, reachesMiniapp, resetLife, type MiniappEntry, type Blocker, type Scope } from './miniapp-entry.js'
import { DEFAULT_TIMING, type MiniappHook, type MiniappCaller, type MiniappCallOutcome, type RuntimeDeps, type RuntimeTiming } from './runtime-types.js'
import { offForPerson, offRefusal } from '../rules/unusable.js'
import { DAY_MS } from '../../kernel/time-constants.js'

export { resultText } from './miniapp-calls.js'
export { insideProjectRefusal, offRefusal, unusableAs } from '../rules/unusable.js'

const RUN_RETENTION_MS = 30 * DAY_MS

export class Miniapps {
  private scopes = new Map<string, { scope: Scope; apps: Map<string, MiniappEntry> }>()
  private watchers: DirWatchers
  private disposed = false
  private timing: RuntimeTiming
  private secrets: SecretStore
  private startEnv: MiniappStartEnv
  private resources: MiniappResourceReads
  private appsListeners = createListeners((err) => console.error('[mini apps] apps-changed listener failed:', err))
  private appsNotePending = false
  private unplaced: readonly MiniappInfo[] = []
  private errorLog = new ErrorLog(() => this.appsChanged())
  private desk: BrokerDesk
  private handover: MiniappHandover

  private busyBook: BusyBook
  private resumeTimer: NodeJS.Timeout | null = null
  private resumeScheduled = false
  private notices: NoticeAddresses

  private lifecycle: MiniappLifecycle
  private reflector: ChangeReflector
  private calls: MiniappCalls

  constructor(private deps: RuntimeDeps) {
    this.timing = { ...DEFAULT_TIMING, ...deps.timing }
    this.busyBook = new BusyBook(join(deps.dataRoot, 'app-busy.json'))
    this.notices = new NoticeAddresses(join(deps.dataRoot, 'app-notice.key'))
    this.lifecycle = new MiniappLifecycle({
      timing: this.timing,
      disposed: () => this.disposed,
      appsChanged: () => this.appsChanged(),
      recordError: (e, b, proc) => this.recordError(e, b, proc),
      blocker: (e) => this.blocker(e),
      spawnSpec: (e, pipeId) => this.startEnv.spawnSpec(e, pipeId),
      snapshot: (e, stamp) => void this.handover.snapshot(appKeyOf(e.ref), e.dir, 'started', stamp),
      folderChanged: (e) => this.reflector.folderChanged(e),
      label: (ref) => this.label(ref),
      busyRecorded: (e, reason) =>
        this.busyBook.set(appKeyOf(e.ref), reason === null ? null : { projectId: e.ref.projectId, appId: e.ref.appId, reason, at: Date.now() }),
    })
    this.reflector = new ChangeReflector({
      timing: this.timing,
      disposed: () => this.disposed,
      lifecycle: this.lifecycle,
      find: (ref) => this.find(ref),
      label: (ref) => this.label(ref),
      blocker: (e, opts) => this.blocker(e, opts),
      appsChanged: () => this.appsChanged(),
      shown: (ref) => this.deps.openViews?.().some((v) => sameApp(this.resolve(v.app), ref)) ?? false,
      emitChanged: (ref) => this.deps.emitChanged?.(ref),
    })
    deps.usedIn?.onChanged(({ miniapp }) => this.usedInChanged(miniapp))
    const notify = deps.emitRunsChanged
    if (deps.runs && notify) this.deps = { ...deps, runs: announcingLedger(deps.runs, notify) }
    this.calls = new MiniappCalls({
      timing: this.timing,
      lifecycle: this.lifecycle,
      runs: this.deps.runs ?? null,
      blocker: (e) => this.blocker(e),
      masker: (ref) => this.startEnv.masker(ref),
      recordError: (e, b, proc) => this.recordError(e, b, proc),
      emitChanged: (ref, caller) => this.deps.emitChanged?.(ref, caller),
      noticeAddress: (e, sessionId) => (e.manifest?.uses.notices ? this.notices.mint(this.startEnv.appKey(e.ref), sessionId) : null),
    })
    this.desk = new BrokerDesk(
      {
        called: (id) => [...this.scopes.values()].flatMap(({ apps }) => [...apps.values()]).filter((e) => e.scope.trusted && e.ref.appId === id).map(miniappOf),
        name: (ref) => this.find(ref)?.manifest?.name ?? ref.appId,
        redactor: (ref) => this.startEnv.masker(ref),
        chain: (runId) => this.calls.chainOf(runId),
        call: (ref, tool, args, caller, opts) => this.call(ref, tool, args, caller, opts),
        noticeSession: (ref, address) => this.notices.open(this.startEnv.appKey(ref), address),
        resources: (ref) => this.deps.resources?.open(miniappOf(this.require(ref))) ?? null,
      },
      this.deps.runs ?? null,
    )
    this.secrets = new SecretStore(deps.dataRoot)
    this.startEnv = new MiniappStartEnv(this.deps, this.timing, this.secrets, this.calls, this.desk, this.lifecycle)
    this.resources = new MiniappResourceReads(this.timing, this.lifecycle, (ref) => this.require(ref))
    this.watchers = new DirWatchers((key, dirs) => this.rescan(key, dirs), deps.watchFlushMs)
    const settled = deps.runs?.settleUnfinished('the host stopped before this call finished') ?? 0
    const pruned = deps.runs?.prune(Date.now() - RUN_RETENTION_MS) ?? 0
    if (settled || pruned) console.error(`[mini apps] run records: ${settled} unfinished closed, ${pruned} past retention removed`)
    this.handover = new MiniappHandover(deps.dataRoot, deps.handover)
  }

  errors(ref: MiniappRef): { latest: HeldErrorBundle | null; recent: HeldErrorBundle[] } {
    ref = this.resolve(ref)
    return this.errorLog.errors(appKeyOf(ref))
  }

  private recordError(e: MiniappEntry, b: NewError, proc: MiniappProcess | null = null): void {
    this.errorLog.record(appKeyOf(e.ref), `${e.manifest?.name ?? e.ref.appId} (${this.label(e.ref)})`, b, proc)
  }

  attachBrokerHost(host: BrokerHost | null): void {
    this.desk.attach(host)
  }

  agentUse(ref: MiniappRef): { day: AgentUse; month: AgentUse } {
    ref = this.resolve(ref)
    const now = Date.now()
    const none = { runs: 0, durationMs: 0, tokens: null }
    const ledger = this.deps.runs
    return {
      day: ledger?.agentUse(ref.projectId, ref.appId, now - DAY_MS) ?? none,
      month: ledger?.agentUse(ref.projectId, ref.appId, now - RUN_RETENTION_MS) ?? none,
    }
  }

  runs(ref: MiniappRef, limit = 100, open = false): MiniappRunListed[] {
    ref = this.resolve(ref)
    if (open) return this.calls.openOf(this.require(ref))
    return this.deps.runs?.list(ref.projectId, ref.appId, limit) ?? []
  }

  refresh(): void {
    if (this.disposed) return
    const want = new Map<string, Scope>()
    for (const p of this.deps.projects()) {
      want.set(p.id, { key: p.id, projectId: p.id, root: p.path, trusted: p.trusted })
    }
    for (const key of [...this.scopes.keys()]) {
      if (!want.has(key)) this.dropScope(key)
    }
    for (const scope of want.values()) {
      const cur = this.scopes.get(scope.key)
      if (cur) cur.scope = scope
      else this.scopes.set(scope.key, { scope, apps: new Map() })
      this.rescan(scope.key)
    }
    if (!this.resumeScheduled) {
      this.resumeScheduled = true
      this.resumeTimer = setTimeout(() => {
        this.resumeTimer = null
        this.resumeBusy()
      }, this.timing.resumeBusyMs)
      this.resumeTimer.unref()
    }
  }

  resumeAdopted(): void {
    this.resumeBusy(this.busyBook.list().filter((rec) => rec.projectId === null))
  }

  private resumeBusy(records = this.busyBook.list()): void {
    if (this.disposed) return
    for (const rec of records) {
      const ref = { projectId: rec.projectId, appId: rec.appId }
      const now = this.resolve(ref)
      if (now.projectId === null) continue
      this.busyBook.set(appKeyOf(ref), null)
      const e = this.find(now)
      if (!e || this.blocker(e) || !e.manifest?.uses.background) continue
      console.error(`[mini apps] ${this.label(ref)} was busy (${rec.reason}) when Centralu last stopped — starting it again`)
      this.lifecycle.use(e, async () => undefined).catch((err: Error) => console.error(`[mini apps] ${this.label(ref)} could not start again: ${err.message}`))
    }
  }

  listUnplaced(apps: readonly MiniappInfo[]): void {
    this.unplaced = apps
    this.appsChanged()
  }

  list(): MiniappInfo[] {
    const out: MiniappInfo[] = [...this.unplaced]
    for (const { apps } of this.scopes.values()) {
      for (const e of apps.values()) out.push(this.info(e))
    }
    return out
  }

  hooksAt(point: HookPoint, opts: { fresh?: boolean } = {}): MiniappHook[] {
    const hooked: MiniappHook[] = []
    for (const { apps } of this.scopes.values()) {
      for (const e of apps.values()) {
        const tool = e.manifest?.uses.hooks?.[point]
        if (e.manifest && tool !== undefined && !this.blocker(e, opts)) hooked.push({ miniapp: miniappOf(e), name: e.manifest.name, tool })
      }
    }
    return hooked
  }

  async tools(ref: MiniappRef, audience?: Audience): Promise<Tool[]> {
    ref = this.resolve(ref)
    const e = this.require(ref)
    const all = await this.lifecycle.use(e, async () => e.life.tools ?? [])
    return all.filter((t) => !audience || t.visibility.includes(audience)).map((t) => t.tool)
  }

  knownTools(ref: MiniappRef, audience?: Audience): Tool[] | null {
    ref = this.resolve(ref)
    const known = this.require(ref).life.known
    if (!known) return null
    return known.filter((t) => !audience || t.visibility.includes(audience)).map((t) => t.tool)
  }

  onAppsChanged(listener: () => void): () => void {
    return this.appsListeners.add(listener)
  }

  private usedInChanged(ref: MiniappRef): void {
    const e = this.find(ref)
    if (e && this.blocker(e)?.kind === 'off') void this.lifecycle.halt(e, 'turned off on this computer')
    this.appsChanged()
  }

  private appsChanged(): void {
    if (this.appsNotePending || this.disposed) return
    this.appsNotePending = true
    queueMicrotask(() => {
      this.appsNotePending = false
      if (this.disposed) return
      this.appsListeners.emit()
    })
  }

  async call(ref: MiniappRef, name: string, args: Record<string, unknown>, caller: MiniappCaller, opts: MiniappCallOptions = {}): Promise<MiniappCallOutcome> {
    ref = this.resolve(ref)
    return this.calls.call(this.require(ref), name, args, caller, opts)
  }

  readResource(ref: MiniappRef, uri: string): Promise<ReadResourceResult> {
    ref = this.resolve(ref)
    return this.resources.readResource(ref, uri)
  }

  listResources(ref: MiniappRef, maxPages?: number): Promise<ListResourcesResult['resources']> {
    ref = this.resolve(ref)
    return this.resources.listResources(ref, maxPages)
  }

  homeView(ref: MiniappRef): Promise<{ tool: string; resourceUri: string }> {
    ref = this.resolve(ref)
    return this.resources.homeView(ref)
  }

  viewOrigin(ref: MiniappRef): 'opaque' | 'app' {
    ref = this.resolve(ref)
    return this.find(ref)?.manifest?.view?.origin ?? 'opaque'
  }

  exists(ref: MiniappRef): boolean {
    ref = this.resolve(ref)
    return this.find(ref) !== undefined
  }

  async restart(ref: MiniappRef): Promise<void> {
    ref = this.resolve(ref)
    const e = this.require(ref)
    await this.lifecycle.halt(e, 'restart requested')
    this.busyBook.set(appKeyOf(e.ref), null)
    resetLife(e.life)
    this.appsChanged()
  }

  installRootApp(spec: ServerMiniappSpec, makeProject: MakeProject): Promise<MiniappInfo> {
    return installRootMiniapp(this.folderHost, spec, makeProject)
  }

  async check(ref: MiniappRef): Promise<MiniappCheckReport> {
    ref = this.resolve(ref)
    return checkMiniapp(
      {
        timing: this.timing,
        lifecycle: this.lifecycle,
        rescanNow: (r) => this.rescanScopeOf(r),
        find: (r) => this.find(r),
        blocker: (e, opts) => this.blocker(e, opts),
        appsChanged: () => this.appsChanged(),
      },
      ref,
    )
  }

  private get folderHost(): FoldersHost {
    return {
      disposed: () => this.disposed,
      deps: this.deps,
      refresh: () => this.refresh(),
      rootEntry: (appId) => [...this.scopes.values()].flatMap(({ apps }) => [...apps.values()]).find((e) => e.found.root === true && e.ref.appId === appId),
      find: (ref) => this.find(ref),
      info: (e) => this.info(e),
    }
  }

  private rescanScopeOf(ref: MiniappRef): void {
    if (ref.projectId !== null && this.scopes.has(ref.projectId)) this.rescan(ref.projectId)
    else this.refresh()
  }

  forgetProject(projectId: string): void {
    this.deps.usedIn?.forgetProject(projectId)
    try {
      this.secrets.forgetScope(projectId)
    } catch (e) {
      console.error(`[mini apps] could not forget the secrets of deleted project ${projectId}: ${(e as Error).message}`)
    }
  }

  async carryAppState(from: MiniappRef, to: MiniappRef): Promise<void> {
    await carryMiniappFiles(this.deps.dataRoot, this.startEnv.appKey(from), this.startEnv.appKey(to))
    this.secrets.carry(this.startEnv.appKey(from), this.startEnv.appKey(to))
  }

  sweepCarryLeftovers(): void {
    sweepCarryLeftovers(this.deps.dataRoot)
  }

  maskedInput(input: unknown): string {
    return maskedJson(input, this.secrets.redactAll())
  }

  setSecret(ref: MiniappRef, name: string, value: string | null): void {
    ref = this.resolve(ref)
    this.secrets.set(this.startEnv.appKey(ref), name, value)
  }

  updateSecret(ref: MiniappRef, name: string, value: string | null): void {
    ref = this.resolve(ref)
    const e = this.require(ref)
    if (value !== null) {
      if (!e.manifest) throw new MiniappUnavailableError(invalidReason(e))
      if (!(e.manifest.secrets ?? []).includes(name)) throw new MiniappUnavailableError(`This mini app does not declare a secret named ${name}`)
      const problem = secretValueProblem(value)
      if (problem) throw new MiniappUnavailableError(problem)
    }
    this.secrets.set(this.startEnv.appKey(ref), name, value)
    const L = e.life
    const fresh = () => {
      if (!L.proc && !L.starting) resetLife(L)
      this.appsChanged()
    }
    if (L.proc || L.starting) void this.lifecycle.haltWhenDrained(e, 'a secret changed; the next need starts it with the new value').then(fresh)
    else fresh()
    this.appsChanged()
  }

  keepsVersions(ref: MiniappRef): boolean {
    ref = this.resolve(ref)
    const e = this.find(ref)
    return e !== undefined && keepsVersions(e)
  }

  snapshots(ref: MiniappRef): (Snapshot & { current: boolean })[] {
    ref = this.resolve(ref)
    this.rescanScopeOf(ref)
    if (!this.keepsVersions(ref)) throw new MiniappUnavailableError('Project mini apps are versioned by git')
    return this.handover.versionsOf(appKeyOf(ref), this.require(ref).dir)
  }

  restoreVersion(ref: MiniappRef, id: string): MiniappInfo {
    ref = this.resolve(ref)
    this.rescanScopeOf(ref)
    if (!this.keepsVersions(ref)) throw new MiniappUnavailableError("A project mini app's versions are its git history; restore it with git")
    const before = this.require(ref)
    this.handover.restore(appKeyOf(ref), id, before.dir)
    this.rescanScopeOf(ref)
    const e = this.require(ref)
    resetLife(e.life)
    void this.reflector.reloadIfChanged(ref, 'a previous version was restored')
    this.appsChanged()
    return this.info(e)
  }

  async dispose({ awaitTree = false }: { awaitTree?: boolean } = {}): Promise<void> {
    this.disposed = true
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    this.watchers.close()
    this.reflector.dispose()
    this.appsListeners.clear()
    const all = [...this.scopes.values()].flatMap((s) => [...s.apps.values()])
    this.scopes.clear()
    await this.lifecycle.stopAll(all, { awaitTree })
  }

  private forgetErrors(ref: MiniappRef): void {
    this.errorLog.forget(appKeyOf(ref))
  }

  private label(ref: MiniappRef): string {
    return appLabel(ref)
  }

  resolve(ref: MiniappRef): MiniappRef {
    if (ref.projectId !== null) return ref
    const projectId = this.deps.adoptedProjectOf?.(ref.appId)
    const e = projectId ? this.scopes.get(projectId)?.apps.get(ref.appId) : undefined
    return e?.found.root ? e.ref : ref
  }

  private require(ref: MiniappRef): MiniappEntry {
    const e = this.find(ref)
    if (!e) throw new MiniappUnavailableError(noSuchAppText(ref))
    return e
  }

  private find(ref: MiniappRef): MiniappEntry | undefined {
    return ref.projectId === null ? undefined : this.scopes.get(ref.projectId)?.apps.get(ref.appId)
  }

  private info(e: MiniappEntry): MiniappInfo {
    const m = e.manifest
    const lastErrorAt = this.errorLog.lastAt(appKeyOf(e.ref))
    return {
      appId: e.ref.appId,
      projectId: e.ref.projectId,
      dir: e.dir,
      name: m?.name ?? null,
      version: m?.version ?? null,
      description: m?.description ?? null,
      home: m?.home ?? null,
      trusted: e.scope.trusted,
      status: this.status(e),
      error: e.error ?? e.life.lastError,
      warnings: [...e.warnings, ...e.life.toolWarnings],
      ...(e.life.loaded ? { codeStamp: e.life.loaded.slice(0, 16) } : {}),
      ...(lastErrorAt !== undefined ? { lastErrorAt } : {}),
      ...(m?.view?.span ? { span: m.view.span } : {}),
      ...(m && e.found.icon ? { icon: e.found.icon } : {}),
      ...this.startEnv.secretSlots(e),
      ...(e.found.root ? { root: true } : {}),
      ...(this.isOff(e) ? { off: true } : {}),
      ...(this.deps.usedIn ? { usedIn: this.deps.usedIn.projectsOf(miniappOf(e)) } : {}),
      ...(m ? { uses: m.uses } : {}),
      ...(this.lifecycle.busyReason(e) !== null ? { busy: this.lifecycle.busyReason(e)! } : {}),
    }
  }

  private blocker(e: MiniappEntry, opts: { fresh?: boolean } = {}): Blocker | null {
    if (!e.manifest) return { kind: 'invalid', reason: invalidReason(e) }
    if (!e.scope.trusted) {
      return { kind: 'untrusted', reason: "This mini app's project is not trusted, so the mini app does not start — trust the project and it will" }
    }
    if (this.isOff(e)) return { kind: 'off', reason: offRefusal(e.ref.appId), forPerson: offForPerson(e.manifest.name) }
    if (e.life.gaveUp && !opts.fresh) {
      return {
        kind: 'failed',
        reason: `The mini app stopped after failing ${this.timing.maxFailures} times in a row — fix it, then restart it.\n${e.life.lastError ?? ''}`,
      }
    }
    return null
  }

  refusal(ref: MiniappRef): string | null {
    const e = this.find(this.resolve(ref))
    return (e && this.blocker(e)?.reason) ?? null
  }

  private isOff(e: MiniappEntry): boolean {
    return this.deps.usedIn?.isOff(miniappOf(e)) === true
  }

  private status(e: MiniappEntry): MiniappInfo['status'] {
    const blocked = this.blocker(e)
    if (blocked && blocked.kind !== 'off') return blocked.kind
    if (blocked?.kind === 'off') return 'stopped'
    const L = e.life
    if (L.gaveUp) return 'failed'
    if (L.proc?.alive) return 'running'
    if (L.starting) return 'starting'
    if (L.lastError) return 'crashed'
    return 'stopped'
  }

  private rescan(key: string, changedDirs?: readonly string[]): void {
    const held = this.scopes.get(key)
    if (!held || this.disposed) return
    const { scope } = held
    const result = scanProject(scope.root)
    const seen = new Set<string>()
    let changed = false
    for (const found of result.apps) {
      seen.add(found.folder)
      const prev = held.apps.get(found.folder)
      if (prev && prev.dir === found.dir && prev.found.hash === found.hash && prev.found.error === found.error) {
        const lostTrust = prev.scope.trusted && !scope.trusted
        if (prev.scope.trusted !== scope.trusted) changed = true
        prev.scope = scope
        if (lostTrust) void this.lifecycle.halt(prev, 'project is no longer trusted')
        else if (changedDirs?.some((dir) => reachesMiniapp(prev, dir)) ?? true) this.reflector.folderChanged(prev)
        continue
      }
      if (prev) {
        void this.lifecycle.haltWhenDrained(prev, 'manifest changed')
      }
      held.apps.set(found.folder, newEntry(scope, found, this.deps.reservedIds))
      changed = true
    }
    for (const [id, e] of [...held.apps]) {
      if (seen.has(id)) continue
      held.apps.delete(id)
      void this.lifecycle.halt(e, 'mini app folder removed')
      this.forgetErrors(e.ref)
      changed = true
    }
    this.watchers.setWatched(key, scope.root, result.watch)
    if (changed) this.appsChanged()
  }

  private dropScope(key: string): void {
    const held = this.scopes.get(key)
    if (!held) return
    this.watchers.setWatched(key, held.scope.root, [])
    this.scopes.delete(key)
    for (const e of held.apps.values()) {
      void this.lifecycle.halt(e, 'project removed')
      this.forgetErrors(e.ref)
    }
    if (held.apps.size) this.appsChanged()
  }
}
