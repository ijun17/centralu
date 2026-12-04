import { ASSISTANT_CHANGE, errorMessage, sameApp, type ExternalAppInfo, type RpcResult } from '@cc/protocol'
import type { AppUpkeepRequest } from '../adapters/contract.js'
import type { HostCards } from './host-cards.js'
import { appLabel, findApp, onMachine, readProjects, shown, type Projects } from './app-lookup.js'
import { callWindow, type WindowRpc } from './window-rpc.js'

export type { AppUpkeepRequest }

export type AppUpkeepAnswer = { ok: true; text: string } | { ok: false; error: string }

/** A kept version of a user-folder app, as `apps.versions` lists it */
type Snapshot = Extract<RpcResult<'apps.versions'>, { kind: 'snapshots' }>['snapshots'][number]

/**
 * The words of the app upkeep commands' answers, which the MCP module writes (design §10: the apps area of tools/centralu); the flow
 * passes the facts. The person's card is worded here
 */
export type AppUpkeepTexts = {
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
  goneWhileCard(label: string): string
  removed(label: string, machine: string | null): string
}

/** What the app upkeep commands reach of the session manager: its cards, and the words of their answers */
export type AppUpkeepFlowHost = { readonly hostCards: Pick<HostCards, 'askHost'>; readonly appUpkeepTexts: AppUpkeepTexts }

/** An app as the window's calls name it: its id, its project (null for a user-folder app), and its machine when it is a linked one's */
type Ref = { appId: string; projectId: string | null; machine?: string }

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
  private rpc: WindowRpc | null = null

  constructor(private readonly host: AppUpkeepFlowHost) {}

  private get texts(): AppUpkeepTexts {
    return this.host.appUpkeepTexts
  }

  useRpc(rpc: WindowRpc): void {
    this.rpc = rpc
  }

  async run(sessionId: string, req: AppUpkeepRequest, signal?: AbortSignal): Promise<AppUpkeepAnswer> {
    const rpc = this.rpc
    if (!rpc) return { ok: false, error: this.texts.noWindow }
    try {
      const [apps, all] = await Promise.all([callWindow(rpc, 'apps.list', {}), readProjects(rpc)])
      const found = findApp(apps, all, req.app, req.project, this.texts.findHint)
      if ('error' in found) return { ok: false, error: found.error }
      const app = found.app
      const label = appLabel(app, all)
      const ref = { appId: app.appId, projectId: app.projectId, ...onMachine(app) }
      switch (req.action) {
        case 'versions':
          return await this.versions(rpc, label, ref)
        case 'restore_version':
          return await this.restoreVersion(rpc, app, label, ref, req.id)
        case 'restart': {
          const busy = await this.callsInProgress(rpc, sessionId, label, ref)
          if (busy) return { ok: false, error: busy }
          await callWindow(rpc, 'apps.restart', ref)
          return { ok: true, text: this.texts.restarted(label) }
        }
        case 'check': {
          const busy = app.machine ? null : await this.callsInProgress(rpc, sessionId, label, ref)
          if (busy) return { ok: false, error: busy }
          return await this.check(rpc, app, label)
        }
        case 'runs':
          return await this.runs(rpc, label, ref, req.limit, all)
        case 'errors':
          return await this.errors(rpc, label, ref)
        case 'usage':
          return await this.usage(rpc, label, ref)
        case 'remove':
          return await this.remove(rpc, sessionId, app, label, all, signal)
      }
    } catch (e) {
      return { ok: false, error: errorMessage(e) }
    }
  }

  /**
   * Why the app cannot be restarted now, or null: another session, screen or app has a call in progress in it, and a restart (a
   * check restarts the app too) would end that call. The window's Restart does end it, but its person is looking at the
   * app; an Assistant restarting the project board while it drives the merge queue is not that. Read from the run history
   * (`apps.runs`), where a call in progress is a run that is still `running`
   */
  private async callsInProgress(rpc: WindowRpc, caller: string, label: string, ref: Ref): Promise<string | null> {
    const runs = await callWindow(rpc, 'apps.runs', { ...ref, limit: 50 })
    const open = runs.filter((r) => r.status === 'running' && r.kind === 'tool' && r.callerSessionId !== caller)
    if (!open.length) return null
    return this.texts.busy(label, open.length, [...new Set(open.map((r) => r.tool))].slice(0, 5))
  }

  private async versions(rpc: WindowRpc, label: string, ref: Ref): Promise<AppUpkeepAnswer> {
    return { ok: true, text: this.texts.versions(label, await callWindow(rpc, 'apps.versions', ref)) }
  }

  private async restoreVersion(rpc: WindowRpc, app: ExternalAppInfo, label: string, ref: Ref, id: string): Promise<AppUpkeepAnswer> {
    if (app.projectId) return { ok: false, error: this.texts.restoreProject(label) }
    const v = await callWindow(rpc, 'apps.versions', ref)
    if (v.kind !== 'snapshots') return { ok: false, error: this.texts.noSnapshots(label) }
    const target = v.snapshots.find((s) => s.id === id.trim())
    if (!target) return { ok: false, error: this.texts.noVersion(label, id.trim()) }
    if (target.current) return { ok: true, text: this.texts.alreadyVersion(label) }
    await callWindow(rpc, 'apps.restoreVersion', { ...ref, id: target.id })
    return { ok: true, text: this.texts.restored(label, target) }
  }

  private async check(rpc: WindowRpc, app: ExternalAppInfo, label: string): Promise<AppUpkeepAnswer> {
    if (app.machine) return { ok: false, error: this.texts.checkRemote(label) }
    return { ok: true, text: this.texts.checked(label, await callWindow(rpc, 'apps.check', { appId: app.appId, projectId: app.projectId })) }
  }

  private async runs(rpc: WindowRpc, label: string, ref: Ref, limit: number | undefined, all: Projects): Promise<AppUpkeepAnswer> {
    const n = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100)
    return { ok: true, text: this.texts.runs(label, await callWindow(rpc, 'apps.runs', { ...ref, limit: n }), all) }
  }

  private async errors(rpc: WindowRpc, label: string, ref: Ref): Promise<AppUpkeepAnswer> {
    return { ok: true, text: this.texts.errors(label, await callWindow(rpc, 'apps.errors', ref)) }
  }

  private async usage(rpc: WindowRpc, label: string, ref: Ref): Promise<AppUpkeepAnswer> {
    return { ok: true, text: this.texts.usage(label, await callWindow(rpc, 'apps.usage', ref)) }
  }

  private async remove(rpc: WindowRpc, caller: string, app: ExternalAppInfo, label: string, all: Projects, signal?: AbortSignal): Promise<AppUpkeepAnswer> {
    if (app.projectId) return { ok: false, error: this.texts.removeProject(label) }
    const where = app.machine ? `on ${shown(all.machines.get(app.machine) ?? app.machine)}` : "in Centralu's data folder here"
    const question = [
      `Remove the app ${label}?`,
      `Its folder moves to app-trash/ ${where}, kept and not deleted, and the app is detached from every session it was attached to, so its tools vanish from them.`,
      'Anything that calls it stops working until it is put back. Moving the folder back from app-trash/ by hand restores it as an ordinary user-folder app: if it was imported and had not been reviewed, that waiting review is forgotten.',
    ].join('\n')
    const decision = await this.host.hostCards.askHost(caller, { kind: 'other', about: ASSISTANT_CHANGE, raw: question }, signal, { alwaysAsk: true })
    if (decision === 'deny') return { ok: false, error: this.texts.removeDenied }
    if (decision === null) return { ok: false, error: this.texts.removeWithdrawn }
    // Still the app the card named, and still a user-folder app
    const now = (await callWindow(rpc, 'apps.list', {})).find((x) => sameApp(x, { ...app, projectId: null }))
    if (!now) return { ok: true, text: this.texts.goneWhileCard(label) }
    await callWindow(rpc, 'apps.remove', { appId: app.appId, projectId: null, ...onMachine(app) })
    return { ok: true, text: this.texts.removed(label, app.machine ? (all.machines.get(app.machine) ?? app.machine) : null) }
  }
}
