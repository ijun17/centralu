import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ListResourcesResult, ReadResourceResult, Tool } from '@modelcontextprotocol/client'
import { HeldKeys, createListeners } from '@cc/common'
import { USER_APP_SCOPE, appKeyOf, appLabel, noSuchAppText, secretValueProblem, type ExternalAppInfo } from '@cc/protocol'
import { DirWatchers } from '../../dev-services/watch.js'
import type { AppProcess } from './app-process.js'
import { BrokerDesk, type BrokerHost, type CapabilityDecisionListed } from './desk.js'
import { memoryCapabilityBook } from './capabilities.js'
import type { AppCheckReport } from './check.js'
import { AppCalls, type AppCallOptions, type ApproveCall } from './app-calls.js'
import { checkApp } from './app-check.js'
import { appTrashEntry, installRootApp, moveToAppTrash, removeUserApp, type FoldersHost, type MakeProject, type ServerAppSpec } from './app-folders.js'
import { AppLifecycle } from './app-lifecycle.js'
import { ChangeReflector } from './change-reflector.js'
import { ErrorLog } from './error-log.js'
import { AppUnavailableError } from './unavailable.js'
import type { HeldErrorBundle } from './errors.js'
import { folderFingerprint } from './fingerprint.js'
import { USER_APPS_REL, scanApps, scanProject } from './discovery.js'
import { RUN_RETENTION_MS, announcingLedger, type AgentUse, type AppRunListed } from './runs.js'
import { SecretStore } from './secrets.js'
import { AppStartEnv } from './app-start-env.js'
import { AppResources } from './app-resources.js'
import { BusyBook } from './busy-book.js'
import { NoticeAddresses } from './notices.js'
import type { AppRef } from './ref.js'
import { AppHandover } from './handover.js'
import { carryAppFiles, returnAppFiles, sweepCarryLeftovers } from './carry.js'
import type { Snapshot } from './versions.js'
import type { Audience } from './visibility.js'

export type { AppRef } from './ref.js'
export { MANIFEST_FILE } from './manifest.js'

export type { AppCheckReport } from './check.js'
export type { AgentRunRequest, AgentRunResult, BrokerHost } from './desk.js'
export type { CapabilityBook } from './capabilities.js'
export type { HostCapability } from './capabilities.js'

export type { RunLedger, AppRunRow } from './runs.js'
export { appPlaces, type AppPlaces } from './discovery.js'
export { resourceUriOf } from './visibility.js'

export type { AppCaller, AppCallOutcome, ExternalAppsDeps, RuntimeTiming } from './runtime-types.js'
import { invalidReason, keepsVersions, newEntry, resetLife, type AppEntry, type Blocker, type Scope } from './app-entry.js'
import { DEFAULT_TIMING, type AppCaller, type AppCallOutcome, type ExternalAppsDeps, type RuntimeTiming } from './runtime-types.js'
import { offRefusal } from './unusable.js'
import { DAY_MS } from '../../kernel/time-constants.js'

export { resultText } from './app-calls.js'
export { insideProjectRefusal, offRefusal, unusableAs } from './unusable.js'

export class ExternalApps {
  private scopes = new Map<string, { scope: Scope; apps: Map<string, AppEntry> }>()
  private watchers: DirWatchers
  private disposed = false
  private timing: RuntimeTiming
  private secrets: SecretStore
  private startEnv: AppStartEnv
  private resources: AppResources
  private appsListeners = createListeners((err) => console.error('[apps] apps-changed listener failed:', err))
  private appsNotePending = false
  private errorLog = new ErrorLog(() => this.appsChanged())
  private removing = new Set<string>()
  private desk: BrokerDesk
  private handover: AppHandover

  private busyBook: BusyBook
  private resumeTimer: NodeJS.Timeout | null = null
  private resumeScheduled = false
  private notices: NoticeAddresses

  private lifecycle: AppLifecycle
  private reflector: ChangeReflector
  private calls: AppCalls
  private approver: ApproveCall | null = null

  constructor(private deps: ExternalAppsDeps) {
    this.timing = { ...DEFAULT_TIMING, ...deps.timing }
    this.busyBook = new BusyBook(join(deps.dataRoot, 'app-busy.json'))
    this.notices = new NoticeAddresses(join(deps.dataRoot, 'app-notice.key'))
    this.lifecycle = new AppLifecycle({
      timing: this.timing,
      disposed: () => this.disposed,
      appsChanged: () => this.appsChanged(),
      recordError: (e, b, proc) => this.recordError(e, b, proc),
      blocker: (e) => this.blocker(e),
      spawnSpec: (e, pipeId) => this.startEnv.spawnSpec(e, pipeId),
      snapshot: (e, stamp) => {
        if (keepsVersions(e)) this.handover.snapshot(appKeyOf(e.ref), e.dir, 'started', stamp)
      },
      find: (ref) => this.find(ref),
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
      emitChanged: (ref) => this.deps.emitChanged?.(ref),
    })
    const notify = deps.emitRunsChanged
    if (deps.runs && notify) this.deps = { ...deps, runs: announcingLedger(deps.runs, notify) }
    this.calls = new AppCalls({
      timing: this.timing,
      lifecycle: this.lifecycle,
      runs: this.deps.runs ?? null,
      blocker: (e) => this.blocker(e),
      masker: (ref) => this.startEnv.masker(ref),
      recordError: (e, b, proc) => this.recordError(e, b, proc),
      emitChanged: (ref, caller) => this.deps.emitChanged?.(ref, caller),
      noticeAddress: (e, sessionId) => (e.manifest?.uses.notices ? this.notices.mint(this.startEnv.appKey(e.ref), sessionId) : null),
      approveCall: (...a) => this.approver?.(...a) ?? null,
    })
    this.desk = new BrokerDesk(
      {
        has: (ref) => this.find(ref) !== undefined,
        roots: (id) => [...this.scopes.values()].flatMap(({ apps }) => [...apps.values()]).filter((e) => e.found.root === true && e.scope.trusted && e.ref.appId === id).map((e) => e.ref),
        name: (ref) => this.find(ref)?.manifest?.name ?? ref.appId,
        redactor: (ref) => this.startEnv.masker(ref),
        agentCallers: (ref) => this.calls.agentCallers(ref),
        chain: (runId) => this.calls.chainOf(runId),
        denied: (runId, d) => this.calls.denied(runId, d),
        call: (ref, tool, args, caller, opts) => this.call(ref, tool, args, caller, opts),
        noticeSession: (ref, address) => this.notices.open(this.startEnv.appKey(ref), address),
      },
      deps.permissions ?? memoryCapabilityBook(),
      this.deps.runs ?? null,
    )
    this.secrets = new SecretStore(deps.dataRoot)
    this.startEnv = new AppStartEnv(this.deps, this.timing, this.secrets, this.calls, this.desk, this.lifecycle)
    this.resources = new AppResources(this.timing, this.lifecycle, (ref) => this.require(ref))
    this.watchers = new DirWatchers((key) => this.rescan(key), deps.watchFlushMs)
    const settled = deps.runs?.settleUnfinished('the host stopped before this call finished') ?? 0
    const pruned = deps.runs?.prune(Date.now() - RUN_RETENTION_MS) ?? 0
    if (settled || pruned) console.error(`[apps] run records: ${settled} unfinished closed, ${pruned} past retention removed`)
    this.handover = new AppHandover(deps.dataRoot, deps.handover)
  }

  errors(ref: AppRef): { latest: HeldErrorBundle | null; recent: HeldErrorBundle[] } {
    ref = this.resolve(ref)
    return this.errorLog.errors(appKeyOf(ref))
  }

  private recordError(e: AppEntry, b: Omit<HeldErrorBundle, 'text' | 'denied'> & { denied?: HeldErrorBundle['denied'] }, proc: AppProcess | null = null): void {
    this.errorLog.record(appKeyOf(e.ref), `${e.manifest?.name ?? e.ref.appId} (${this.label(e.ref)})`, b, proc)
  }

  attachBrokerHost(host: BrokerHost | null): void {
    this.desk.attach(host)
  }

  permissions(ref: AppRef): CapabilityDecisionListed[] {
    return this.desk.permissions(this.resolve(ref))
  }

  forgetPermission(ref: AppRef, capability: string): void {
    ref = this.resolve(ref)
    this.desk.forgetPermission(ref, capability)
  }

  agentUse(ref: AppRef): { day: AgentUse; month: AgentUse } {
    ref = this.resolve(ref)
    const now = Date.now()
    const none = { runs: 0, durationMs: 0, tokens: null }
    const ledger = this.deps.runs
    return {
      day: ledger?.agentUse(ref.projectId, ref.appId, now - DAY_MS) ?? none,
      month: ledger?.agentUse(ref.projectId, ref.appId, now - RUN_RETENTION_MS) ?? none,
    }
  }

  runs(ref: AppRef, limit = 100): AppRunListed[] {
    ref = this.resolve(ref)
    return this.deps.runs?.list(ref.projectId, ref.appId, limit) ?? []
  }

  private readonly released = new HeldKeys()

  async releaseProject<T>(projectId: string, during: () => Promise<T>): Promise<T> {
    this.released.hold(projectId)
    try {
      if (this.scopes.has(projectId)) this.dropScope(projectId)
      await this.projectStopped(projectId)
      return await during()
    } finally {
      const last = this.released.letGo(projectId)
      this.refresh()
      if (last) this.resumeBusy('when its folder was let go of for a while', projectId)
    }
  }

  refresh(): void {
    if (this.disposed) return
    const want = new Map<string, Scope>()
    want.set(USER_APP_SCOPE, { key: USER_APP_SCOPE, projectId: null, root: this.deps.dataRoot, trusted: true })
    for (const p of this.deps.projects()) {
      if (this.released.has(p.id)) continue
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
      this.resumeTimer = setTimeout(() => this.resumeBusy('when Centralu last stopped'), this.timing.resumeBusyMs)
      this.resumeTimer.unref()
    }
  }

  private resumeBusy(when: string, projectId?: string): void {
    if (projectId === undefined) this.resumeTimer = null
    if (this.disposed) return
    for (const rec of this.busyBook.list()) {
      if ((projectId !== undefined && rec.projectId !== projectId) || (rec.projectId !== null && this.released.has(rec.projectId))) continue
      const ref = { projectId: rec.projectId, appId: rec.appId }
      this.busyBook.set(appKeyOf(ref), null)
      const e = this.find(ref)
      if (!e || this.blocker(e) || !e.manifest?.uses.background) continue
      console.error(`[apps] ${this.label(ref)} was busy (${rec.reason}) ${when} — starting it again`)
      this.lifecycle.use(e, async () => undefined).catch((err: Error) => console.error(`[apps] ${this.label(ref)} could not start again: ${err.message}`))
    }
  }

  list(): ExternalAppInfo[] {
    const out: ExternalAppInfo[] = []
    for (const { apps } of this.scopes.values()) {
      for (const e of apps.values()) out.push(this.info(e))
    }
    return out
  }

  async tools(ref: AppRef, audience?: Audience): Promise<Tool[]> {
    ref = this.resolve(ref)
    const e = this.require(ref)
    const all = await this.lifecycle.use(e, async () => e.life.tools ?? [])
    return all.filter((t) => !audience || t.visibility.includes(audience)).map((t) => t.tool)
  }

  approveCallsWith(fn: ApproveCall): void {
    this.approver = fn
  }

  knownTools(ref: AppRef, audience?: Audience): Tool[] | null {
    ref = this.resolve(ref)
    const known = this.require(ref).life.known
    if (!known) return null
    return known.filter((t) => !audience || t.visibility.includes(audience)).map((t) => t.tool)
  }

  onAppsChanged(listener: () => void): () => void {
    return this.appsListeners.add(listener)
  }

  appSettingsChanged(ref?: AppRef): void {
    const e = ref && this.find(ref)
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

  async call(ref: AppRef, name: string, args: Record<string, unknown>, caller: AppCaller, opts: AppCallOptions = {}): Promise<AppCallOutcome> {
    ref = this.resolve(ref)
    return this.calls.call(this.require(ref), name, args, caller, opts)
  }

  readResource(ref: AppRef, uri: string): Promise<ReadResourceResult> {
    ref = this.resolve(ref)
    return this.resources.readResource(ref, uri)
  }

  listResources(ref: AppRef, maxPages?: number): Promise<ListResourcesResult['resources']> {
    ref = this.resolve(ref)
    return this.resources.listResources(ref, maxPages)
  }

  retainView(ref: AppRef): () => void {
    ref = this.resolve(ref)
    return this.lifecycle.retainView(this.require(ref), ref)
  }

  homeView(ref: AppRef): Promise<{ tool: string; resourceUri: string }> {
    ref = this.resolve(ref)
    return this.resources.homeView(ref)
  }

  viewOrigin(ref: AppRef): 'opaque' | 'app' {
    ref = this.resolve(ref)
    return this.find(ref)?.manifest?.view?.origin ?? 'opaque'
  }

  exists(ref: AppRef): boolean {
    ref = this.resolve(ref)
    return this.find(ref) !== undefined
  }

  async restart(ref: AppRef): Promise<void> {
    ref = this.resolve(ref)
    const e = this.require(ref)
    await this.lifecycle.halt(e, 'restart requested')
    this.busyBook.set(appKeyOf(e.ref), null)
    resetLife(e.life)
    this.appsChanged()
  }

  installRootApp(spec: ServerAppSpec, makeProject: MakeProject): Promise<ExternalAppInfo> {
    return installRootApp(this.folderHost, spec, makeProject)
  }

  async check(ref: AppRef): Promise<AppCheckReport> {
    ref = this.resolve(ref)
    return checkApp(
      {
        timing: this.timing,
        lifecycle: this.lifecycle,
        rescanNow: (r) => {
          const key = r.projectId ?? USER_APP_SCOPE
          if (this.scopes.has(key)) this.rescan(key)
          else this.refresh()
        },
        find: (r) => this.find(r),
        blocker: (e, opts) => this.blocker(e, opts),
        appsChanged: () => this.appsChanged(),
      },
      ref,
    )
  }

  async removeUserApp(ref: AppRef): Promise<void> {
    ref = this.resolve(ref)
    return removeUserApp(this.folderHost, ref)
  }

  private get folderHost(): FoldersHost {
    return {
      disposed: () => this.disposed,
      deps: this.deps,
      rescanUser: () => this.rescanUser(),
      refresh: () => this.refresh(),
      rootEntry: (appId) => [...this.scopes.values()].flatMap(({ apps }) => [...apps.values()]).find((e) => e.found.root === true && e.ref.appId === appId),
      find: (ref) => this.find(ref),
      require: (ref) => this.require(ref),
      info: (e) => this.info(e),
      dataDirOf: (ref) => this.startEnv.dataDirOf(ref),
      removing: this.removing,
      lifecycle: this.lifecycle,
    }
  }

  private rescanUser(): void {
    this.rescanScopeOf({ projectId: null, appId: '' })
  }

  private rescanScopeOf(ref: AppRef): void {
    const key = ref.projectId ?? USER_APP_SCOPE
    if (this.scopes.has(key)) this.rescan(key)
    else this.refresh()
  }

  forgetProject(projectId: string): void {
    try {
      this.secrets.forgetScope(projectId)
    } catch (e) {
      console.error(`[apps] could not forget the secrets of deleted project ${projectId}: ${(e as Error).message}`)
    }
  }

  async carryAppState(from: AppRef, to: AppRef): Promise<void> {
    await carryAppFiles(this.deps.dataRoot, this.startEnv.appKey(from), this.startEnv.appKey(to))
    this.secrets.carry(this.startEnv.appKey(from), this.startEnv.appKey(to))
  }

  userAppDir(appId: string): string {
    return join(this.deps.dataRoot, USER_APPS_REL, appId)
  }

  async projectStopped(projectId: string): Promise<void> {
    const stopping = this.stopping.get(projectId)
    if (!stopping) return
    await stopping
    if (this.stopping.get(projectId) === stopping) this.stopping.delete(projectId)
  }

  returnAdoptedApp(projectId: string, appId: string): string | null {
    if (this.scopes.has(projectId)) throw new Error(`project ${projectId} is still registered`)
    const from = this.startEnv.appKey({ projectId, appId })
    const to = this.startEnv.appKey({ projectId: null, appId })
    const dir = this.userAppDir(appId)
    const at = Date.now()
    const trashed = existsSync(dir) ? moveToAppTrash(this.deps.dataRoot, dir, appId, at) : null
    returnAppFiles(this.deps.dataRoot, from, to, `${appTrashEntry(this.deps.dataRoot, appId, at)}-user-data`)
    return trashed
  }

  sweepCarryLeftovers(): void {
    sweepCarryLeftovers(this.deps.dataRoot)
  }

  setSecret(ref: AppRef, name: string, value: string | null): void {
    ref = this.resolve(ref)
    this.secrets.set(this.startEnv.appKey(ref), name, value)
  }

  updateSecret(ref: AppRef, name: string, value: string | null): void {
    ref = this.resolve(ref)
    const e = this.require(ref)
    if (value !== null) {
      if (!e.manifest) throw new AppUnavailableError(invalidReason(e))
      if (!(e.manifest.secrets ?? []).includes(name)) throw new AppUnavailableError(`This app does not declare a secret named ${name}`)
      const problem = secretValueProblem(value)
      if (problem) throw new AppUnavailableError(problem)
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

  keepsVersions(ref: AppRef): boolean {
    ref = this.resolve(ref)
    const e = this.find(ref)
    return e ? keepsVersions(e) : ref.projectId === null
  }

  snapshots(ref: AppRef): (Snapshot & { current: boolean })[] {
    ref = this.resolve(ref)
    this.rescanScopeOf(ref)
    if (!this.keepsVersions(ref)) throw new AppUnavailableError('Project apps are versioned by git')
    return this.handover.versionsOf(appKeyOf(ref), this.require(ref).dir)
  }

  restoreVersion(ref: AppRef, id: string): ExternalAppInfo {
    ref = this.resolve(ref)
    this.rescanScopeOf(ref)
    if (!this.keepsVersions(ref)) throw new AppUnavailableError("A project app's versions are its git history; restore it with git")
    const before = this.require(ref)
    this.handover.restore(appKeyOf(ref), id, before.dir, { root: before.found.root === true })
    this.rescanScopeOf(ref)
    const e = this.require(ref)
    resetLife(e.life)
    void this.reflector.reloadIfChanged(ref, { startIfStopped: true, why: 'a previous version was restored' })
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

  private forgetErrors(ref: AppRef): void {
    this.errorLog.forget(appKeyOf(ref))
  }

  private label(ref: AppRef): string {
    return appLabel(ref)
  }

  resolve(ref: AppRef): AppRef {
    if (ref.projectId !== null || this.scopes.get(USER_APP_SCOPE)?.apps.has(ref.appId)) return ref
    const projectId = this.deps.adoptedProjectOf?.(ref.appId)
    const e = projectId ? this.scopes.get(projectId)?.apps.get(ref.appId) : undefined
    return e?.found.root ? e.ref : ref
  }

  private require(ref: AppRef): AppEntry {
    const e = this.find(ref)
    if (!e) throw new AppUnavailableError(noSuchAppText(ref))
    return e
  }

  private find(ref: AppRef): AppEntry | undefined {
    return this.scopes.get(ref.projectId ?? USER_APP_SCOPE)?.apps.get(ref.appId)
  }

  private info(e: AppEntry): ExternalAppInfo {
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
      ...this.startEnv.secretSlots(e),
      ...(e.found.root ? { root: true } : {}),
      ...(this.isOff(e) ? { off: true } : {}),
      ...(m ? { uses: m.uses } : {}),
      ...(this.lifecycle.busyReason(e) !== null ? { busy: this.lifecycle.busyReason(e)! } : {}),
    }
  }

  private blocker(e: AppEntry, opts: { fresh?: boolean } = {}): Blocker | null {
    if (!e.manifest) return { kind: 'invalid', reason: invalidReason(e) }
    if (!e.scope.trusted) {
      return { kind: 'untrusted', reason: "This app's project is not trusted, so the app does not start — trust the project and it will" }
    }
    if (this.isOff(e)) return { kind: 'off', reason: offRefusal(e.ref.appId) }
    if (this.removing.has(appKeyOf(e.ref))) return { kind: 'removing', reason: 'This app is being removed' }
    if (e.life.gaveUp && !opts.fresh) {
      return {
        kind: 'failed',
        reason: `The app stopped after failing ${this.timing.maxFailures} times in a row — fix it, then restart it.\n${e.life.lastError ?? ''}`,
      }
    }
    return null
  }

  private isOff(e: AppEntry): boolean {
    return e.ref.projectId !== null && this.deps.off?.(e.ref) === true
  }

  private status(e: AppEntry): ExternalAppInfo['status'] {
    const blocked = this.blocker(e)
    if (blocked && blocked.kind !== 'removing' && blocked.kind !== 'off') return blocked.kind
    if (blocked?.kind === 'off') return 'stopped'
    const L = e.life
    if (L.gaveUp) return 'failed'
    if (L.proc?.alive) return 'running'
    if (L.starting) return 'starting'
    if (L.lastError) return 'crashed'
    return 'stopped'
  }

  private rescan(key: string): void {
    const held = this.scopes.get(key)
    if (!held || this.disposed) return
    const { scope } = held
    const result = scope.projectId === null ? this.scanUserFolder(scope.root) : scanProject(scope.root)
    const seen = new Set<string>()
    let changed = false
    for (const found of result.apps) {
      seen.add(found.folder)
      const prev = held.apps.get(found.folder)
      if (prev && prev.found.hash === found.hash && prev.found.error === found.error) {
        const lostTrust = prev.scope.trusted && !scope.trusted
        if (prev.scope.trusted !== scope.trusted) changed = true
        prev.scope = scope
        if (lostTrust) void this.lifecycle.halt(prev, 'project is no longer trusted')
        else if (prev.life.stamp !== null && folderFingerprint(prev.dir) !== prev.life.stamp) this.reflector.folderChanged(prev)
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
      void this.lifecycle.halt(e, 'app folder removed')
      this.forgetErrors(e.ref)
      changed = true
    }
    this.watchers.setWatched(key, scope.root, result.watch)
    if (changed) this.appsChanged()
  }

  private scanUserFolder(root: string): ReturnType<typeof scanApps> {
    const found = scanApps(root, USER_APPS_REL, [])
    const adopted = this.deps.adoptedUserApp
    return adopted ? { ...found, apps: found.apps.filter((a) => !adopted(a.folder, a.dir)) } : found
  }

  private readonly stopping = new Map<string, Promise<unknown>>()

  private dropScope(key: string): void {
    const held = this.scopes.get(key)
    this.watchers.setWatched(key, held?.scope.root ?? join(this.deps.dataRoot, USER_APPS_REL), [])
    this.scopes.delete(key)
    const halts: Promise<unknown>[] = []
    for (const e of held?.apps.values() ?? []) {
      halts.push(this.lifecycle.halt(e, 'project removed', { awaitTree: true }).catch(() => {}))
      this.forgetErrors(e.ref)
    }
    if (halts.length) this.stopping.set(key, Promise.all(halts))
    if (held?.apps.size) this.appsChanged()
  }
}
