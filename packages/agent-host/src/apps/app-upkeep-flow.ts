import { ASSISTANT_CHANGE, type ExternalAppInfo, type RpcResult } from '@cc/protocol'
import type { AskChange } from '../sessions/port.js'
import { onMachine, type FindApp, type LookupTexts } from './app-lookup.js'
import type { Projects, SessionProjects } from '../projects/port.js'
import { appPlaceLabel, shown } from '../kernel/place-labels.js'
import { type WindowCalls, type WindowPort, withWindow } from '../sessions/window-rpc.js'

export type AppUpkeepAnswer = { ok: true; text: string } | { ok: false; error: string }

/** A kept version of a user-folder app, as `apps.versions` lists it */
type Snapshot = Extract<RpcResult<'apps.versions'>, { kind: 'snapshots' }>['snapshots'][number]

/**
 * The words of the app upkeep commands' answers, which the MCP module writes (design §10: the apps area of tools/centralu); the flow
 * passes the facts. The person's card is worded here
 */
export type AppUpkeepTexts = LookupTexts & {
  noWindow: string
  /** The calls that list the apps, for an app no name matches */
  findHint: string
  busy(label: string, calls: number, tools: readonly string[]): string
  restarted(label: string): string
  checkRemote(label: string): string
  checked(label: string, r: RpcResult<'apps.check'>): string
  versions(label: string, v: RpcResult<'apps.versions'>): string
  restoreProject(label: string): string
  noSnapshots(label: string): string
  noVersion(label: string, id: string): string
  alreadyVersion(label: string): string
  restored(label: string, target: Snapshot): string
  runs(label: string, runs: RpcResult<'apps.runs'>, all: Projects): string
  errors(label: string, e: RpcResult<'apps.errors'>): string
  usage(label: string, u: RpcResult<'apps.usage'>): string
  removeProject(label: string): string
  removeDenied: string
  removeWithdrawn: string
  removed(label: string, machine: string | null): string
}

/** The window's calls the app upkeep commands make, and no others */
export type AppUpkeepMethod =
  | 'projects.list'
  | 'machines.list'
  | 'apps.list'
  | 'apps.versions'
  | 'apps.restoreVersion'
  | 'apps.restart'
  | 'apps.check'
  | 'apps.runs'
  | 'apps.errors'
  | 'apps.usage'
  | 'apps.remove'
type Calls = WindowCalls<AppUpkeepMethod>

/** What the app upkeep commands reach of the sessions: the window, its cards, and the words of their answers */
/** What the app upkeep reaches of the projects (the projects module's port): the window's lists, and a project by the model's words */
export type AppsProjects = Pick<SessionProjects, 'readProjects' | 'findProject' | 'files'>

export type AppUpkeepFlowHost = { readonly window: WindowPort<AppUpkeepMethod>; readonly askChange: AskChange; readonly appUpkeepTexts: AppUpkeepTexts }

/** An app as the window's calls name it: its id, its project (null for a user-folder app), and its machine when it is a linked one's */
type Ref = { appId: string; projectId: string | null; machine?: string }

/** The app a command names, with the projects it was found among, its label and its reference */
type Found = { app: ExternalAppInfo; all: Projects; label: string; ref: Ref }

/**
 * The Assistant's app upkeep commands (#1219, fourth slice): the calls the window's app screens make to look after an
 * app, each through the router (`apps.versions`, `apps.runs`, `apps.check`, ...), so the host checks them as it checks the
 * window and a linked machine's app is reached the way the window reaches it.
 *
 * Reading (versions, runs, errors, usage) and what is undone by itself acts at once: `restart_app` takes an app down (a call in
 * progress ends with it, as the window's Restart does) and starts nothing (whatever calls it next starts it), `check_app` restarts it on its files as the building session's check
 * does, and `restore_app_version` keeps the code it replaces as a version (`before restore`), so it can be restored back.
 * **Removing an app waits for the person's card** (`remove_app`): its folder moves to `app-trash/` and it is detached from
 * every session, so its tools vanish from the sessions using it. Only a user-folder app can be removed, as the window's call
 * refuses a project app (git withdraws that one).
 */
export class AppUpkeepFlow {
  constructor(
    private readonly host: AppUpkeepFlowHost,
    /** The projects module's port: the window's lists of projects */
    private readonly projects: AppsProjects,
    /** An app by the model's words, its project found through the projects module (`HostApps.findApp`) */
    private readonly findApp: FindApp,
  ) {}

  private get texts(): AppUpkeepTexts {
    return this.host.appUpkeepTexts
  }

  /** A command on the app `named` (in `project`) names: refused without the window, or when no app or several match */
  private onApp(named: string, project: string | undefined, run: (call: Calls, f: Found) => Promise<AppUpkeepAnswer>): Promise<AppUpkeepAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, async (call) => {
      const [apps, all] = await Promise.all([call('apps.list', {}), this.projects.readProjects(call)])
      const found = this.findApp(apps, all, named, project, this.texts, this.texts.findHint)
      if ('error' in found) return { ok: false, error: found.error }
      const app = found.app
      return run(call, { app, all, label: appPlaceLabel(app, all), ref: { appId: app.appId, projectId: app.projectId, ...onMachine(app) } })
    })
  }

  /**
   * Why the app cannot be restarted now, or null: another session, screen or app has a call in progress in it, and a restart (a
   * check restarts the app too) would end that call. The window's Restart does end it, but its person is looking at the
   * app; an Assistant restarting the project board while it drives the merge queue is not that. Read from the run history
   * (`apps.runs`), where a call in progress is a run that is still `running`
   */
  private async callsInProgress(call: Calls, caller: string, label: string, ref: Ref): Promise<string | null> {
    const runs = await call('apps.runs', { ...ref, limit: 50 })
    const open = runs.filter((r) => r.status === 'running' && r.kind === 'tool' && r.callerSessionId !== caller)
    if (!open.length) return null
    return this.texts.busy(label, open.length, [...new Set(open.map((r) => r.tool))].slice(0, 5))
  }

  versions(named: string, project?: string): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => ({ ok: true, text: this.texts.versions(label, await call('apps.versions', ref)) }))
  }

  restoreVersion(named: string, project: string | undefined, id: string): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { app, label, ref }) => {
      if (app.projectId) return { ok: false, error: this.texts.restoreProject(label) }
      const v = await call('apps.versions', ref)
      if (v.kind !== 'snapshots') return { ok: false, error: this.texts.noSnapshots(label) }
      const target = v.snapshots.find((s) => s.id === id.trim())
      if (!target) return { ok: false, error: this.texts.noVersion(label, id.trim()) }
      if (target.current) return { ok: true, text: this.texts.alreadyVersion(label) }
      await call('apps.restoreVersion', { ...ref, id: target.id })
      return { ok: true, text: this.texts.restored(label, target) }
    })
  }

  restart(caller: string, named: string, project?: string): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => {
      const busy = await this.callsInProgress(call, caller, label, ref)
      if (busy) return { ok: false, error: busy }
      await call('apps.restart', ref)
      return { ok: true, text: this.texts.restarted(label) }
    })
  }

  check(caller: string, named: string, project?: string): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { app, label, ref }) => {
      if (app.machine) return { ok: false, error: this.texts.checkRemote(label) }
      const busy = await this.callsInProgress(call, caller, label, ref)
      if (busy) return { ok: false, error: busy }
      return { ok: true, text: this.texts.checked(label, await call('apps.check', { appId: app.appId, projectId: app.projectId })) }
    })
  }

  runs(named: string, project?: string, limit?: number): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { all, label, ref }) => {
      const n = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100)
      return { ok: true, text: this.texts.runs(label, await call('apps.runs', { ...ref, limit: n }), all) }
    })
  }

  errors(named: string, project?: string): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => ({ ok: true, text: this.texts.errors(label, await call('apps.errors', ref)) }))
  }

  usage(named: string, project?: string): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => ({ ok: true, text: this.texts.usage(label, await call('apps.usage', ref)) }))
  }

  remove(caller: string, named: string, project?: string, signal?: AbortSignal): Promise<AppUpkeepAnswer> {
    return this.onApp(named, project, async (call, { app, all, label }) => {
      if (app.projectId) return { ok: false, error: this.texts.removeProject(label) }
      const where = app.machine ? `on ${shown(all.machines.get(app.machine) ?? app.machine)}` : "in Centralu's data folder here"
      const question = [
        `Remove the app ${appPlaceLabel(app, all)}?`,
        `Its folder moves to app-trash/ ${where}, kept and not deleted, and the app is detached from every session it was attached to, so its tools vanish from them.`,
        'Anything that calls it stops working until it is put back. Moving the folder back from app-trash/ by hand restores it as an ordinary user-folder app: if it was imported and had not been reviewed, that waiting review is forgotten.',
      ].join('\n')
      const refused = await this.host.askChange({ sessionId: caller, about: ASSISTANT_CHANGE, question, signal, refusals: { denied: this.texts.removeDenied, withdrawn: this.texts.removeWithdrawn } })
      if (refused) return { ok: false, error: refused }
      await call('apps.remove', { appId: app.appId, projectId: null, ...onMachine(app) })
      return { ok: true, text: this.texts.removed(label, app.machine ? (all.machines.get(app.machine) ?? app.machine) : null) }
    })
  }
}
