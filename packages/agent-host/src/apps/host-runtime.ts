import { RESERVED_APP_IDS, type NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { Mailbox } from '../mail/port.js'
import type { ProjectRegistry } from '../projects/port.js'
import type { SessionAppWiring } from '../sessions/port.js'
import type { LinkedHubs } from '../links/linked-hubs.js'
import type { ReverseCallTable } from '../links/reverse-calls.js'
import type { RpcHandler } from '../links/router.js'
import { readAppOff } from './app-access.js'
import { broadcastAppChanges, broadcastAppRuns } from './app-change-events.js'
import { onExternalAppListChanged } from './app-list-events.js'
import { storePermissionBook } from './app-permission-book.js'
import { storeRunLedger } from './app-run-ledger.js'
import { runtimeViewSource } from './app-view-source.js'
import { appsBackNotice, appsBackOn, appsPeers, appsReverse, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from './apps-across.js'
import { ExternalApps } from './external/runtime.js'
import { attachInlineViews, type InlineViews } from './inline-views.js'
import { LinkedApps } from './linked-apps.js'
import { linkedViews } from './linked-views.js'
import { OriginPorts, parsePortBook, type PortBook } from './origin-ports.js'
import { adoptedProjectOf, adoptedUserApp, UserAppAdoption } from './user-app-adoption.js'
import { recordViewHandover, restoreViewHandover } from './view-handover.js'
import { ViewHost } from './view-host.js'

/** What the host's app runtime is made with */
export type AppsRuntimeDeps = {
  store: Store
  /** The data folder, which main.ts pinned (`CC_DATA_DIR`): dev and the packaged app diverge here */
  dataRoot: string
  /** Where what the runtime says to the screens goes */
  push: (e: NormalizedEvent) => void
  /** The sessions' side of the apps: the runtime is attached to it, and a linked machine's notices and asks reach it */
  sessions: Pick<SessionAppWiring, 'attachRuntime' | 'linkedNotices' | 'linkedApprovals' | 'linkedNoticeIn' | 'linkedApproveIn' | 'sessionAppsHub' | 'recordAppView'>
  projects: Pick<ProjectRegistry, 'sessionsMovedToProject'>
  /** How an app view is served: the HTTP door's secret, the origins allowed, this host's port for a view, and the router for a linked machine's view */
  views: { secret: string; allowedOrigins: readonly string[]; hostPort: () => number | null; call: RpcHandler }
}

/** The linked machines and hubs, once the links exist, that a project's app is used across (#1938, docs/plans/remote-hub.md §13) */
export type AppsAcrossDeps = {
  machines: LinkedMachines
  hubs: LinkedHubs
  reverse: Pick<ReverseCallTable, 'onReverse'>
  mailbox: Pick<Mailbox, 'notice'>
  hostId: string
  /** This computer's name as a linked machine shows it */
  selfName: () => string
  /** The project a session started on a machine works for: its parent's, from this hub's own record of it */
  parentProject: (qualifiedSessionId: string) => string | null
}
type LinkedMachines = NonNullable<Parameters<typeof appsPeers>[0]['machines']>

/** What a failure to hand the views over, or to take them back, says in the log: its stack where it has one */
const stackOf = (err: unknown): string => (err instanceof Error ? (err.stack ?? String(err)) : String(err))

/** The host's app runtime (M4 A, B): the apps, their views, the user-folder apps' adoption, and a project's app used from another machine */
export type AppsRuntime = ReturnType<typeof appsRuntime>

/**
 * The external app runtime (M4 A). Startup **only scans** — an app process starts only the first time it is needed
 * (performance budget: zero app processes at idle, even with 5 apps installed).
 */
export function appsRuntime(deps: AppsRuntimeDeps) {
  const { store, push } = deps
  // An app's "changed" broadcast is collected per app — even if an open view's re-read becomes a loop, it never exceeds 4 per second per app (app-change-events.ts)
  const appChanges = broadcastAppChanges(push)
  // The run panel's signal is collected separately — a chain started by a read-only tool is reported too, but never wakes a view (app-change-events.ts)
  const appRunChanges = broadcastAppRuns(push)
  const externalApps = new ExternalApps({
    projects: () => store.projects.projectRoots(),
    dataRoot: deps.dataRoot,
    reservedIds: RESERVED_APP_IDS,
    // The run record (A-6) — the store fills in the shape the runtime declared. The runtime does not know Store
    runs: storeRunLedger(store),
    // The answer to a capability approval (D-4) — the same flip. An answer given once remains even after the host restarts
    permissions: storePermissionBook(store),
    // Every time a non-read-only call that reached the app ends — the signal for an open view to re-read (the UI store carries this to AppFrame's changeSignal)
    emitChanged: (ref, cause) => appChanges.emit(ref, cause),
    // Every time an entry visible in the run panel starts or ends — the signal for the run panel to re-read (the UI store carries this to RunsPanel)
    emitRunsChanged: (ref) => appRunChanges.emit(ref),
    // A project app the person turned off on this computer (#1938) — read fresh, like trust
    off: (ref) => readAppOff(store.settings, ref),
    // A user-folder app registered as a project in place is that project's root app now (#1141)
    adoptedUserApp: (appId, dir) => adoptedUserApp(store, appId, dir),
    adoptedProjectOf: (appId) => adoptedProjectOf(store, appId),
  })
  externalApps.refresh()
  // An app's place or status changed (A-8) — the sidebar and the fixed view re-read apps.list
  onExternalAppListChanged(externalApps, () => push({ type: 'external_apps_changed' }))
  /*
   * A project's app used from another machine (#1938, docs/plans/remote-hub.md §13): the apps of the hosts this one links,
   * and of the hub that started a session here, reached by the session's own app path. Their hosts are wired by `across`
   */
  const linkedApps = new LinkedApps()
  // Attaches apps to a session (A-5) — the sessions and the runtime know nothing about each other; this is where they are wired together
  deps.sessions.attachRuntime(externalApps, { linked: linkedApps })
  /** A project's name here, as a linked host's session reads it beside its app (#1938) */
  const projectNameHere = (id: string): string => store.projects.listProjects().find((p) => p.id === id)?.name ?? id
  /*
   * User-folder apps become projects in place (#1141): each one, once, with what was kept under its old key carried to its
   * new one, and the sessions already loaded moved with it. It runs once this host is ready (the start's order).
   */
  const adoption = new UserAppAdoption({
    rt: externalApps,
    store,
    sessionsMoved: (ids, projectId) => deps.projects.sessionsMovedToProject(ids, projectId),
    changed: () => push({ type: 'projects_changed' }),
  })
  /*
   * App view hosting (M4 B-3). The document is read from the app by the external app runtime, the
   * origin method is decided by the manifest's `view.origin`, and an open view holds its app from
   * being shut down as idle (app-view-source.ts). The per-app origin port assignment table lives in
   * app_settings. The table never shrinks (origin-ports.ts). Giving a port that was once assigned to
   * a different app would let that app read someone else's browser storage.
   */
  const VIEW_PORTS_KEY = 'apps.viewPorts'
  /** The unreadable row last said (#384): every serve reads the book, and the row is said once until it changes */
  let portBookSaid: string | null = null
  const parseStoredPortBook = (raw: string | null): PortBook | null =>
    parsePortBook(raw, (line) => {
      if (portBookSaid === raw) return
      portBookSaid = raw
      console.error(`[agent-host] app_settings.${VIEW_PORTS_KEY} ${line}`)
    })
  const views = new ViewHost({
    secret: deps.views.secret,
    allowedOrigins: deps.views.allowedOrigins,
    source: runtimeViewSource(externalApps),
    ports: new OriginPorts({
      load: () => parseStoredPortBook(store.settings.appSetting(VIEW_PORTS_KEY)),
      save: (book) => store.settings.setAppSetting(VIEW_PORTS_KEY, JSON.stringify(book)),
      update: (fn) => store.settings.updateAppSetting(VIEW_PORTS_KEY, (raw) => JSON.stringify(fn(parseStoredPortBook(raw)))),
    }),
    // Under the keeper, the front door's port: the address outlives this host (keeper-control.ts)
    hostPort: deps.views.hostPort,
    // A linked machine's views are served here too, their documents asked of that machine through the router (#82)
    remote: linkedViews(deps.views.call),
  })
  /*
   * An app view inside a conversation (M4 B-1). When a session's agent calls an app tool with a view,
   * the view opens under that card. Calls are heard through the sessions' own attachment, and events
   * go out through their record and broadcast path (inline-views.ts).
   */
  const inlineViews: InlineViews = attachInlineViews(deps.sessions, externalApps, views)
  /*
   * The views the previous host had open, if its stop was an update's (view-handover.ts). Before listen(), so the first
   * client to reconnect already finds them. Whoever started this host: the record is the data folder's, and one too old
   * is dropped here either way.
   */
  try {
    const { restored, skipped } = restoreViewHandover(store.settings, views, inlineViews)
    if (restored + skipped > 0) console.error(`[agent-host] app views handed over: ${restored} restored, ${skipped} not`)
  } catch (err) {
    console.error(`[agent-host] could not restore the app views handed over: ${stackOf(err)}`)
  }
  return {
    externalApps,
    linkedApps,
    views,
    inlineViews,
    appChanges,
    adoption,
    /** This machine's project apps used by its hub's sessions (#1938), for the hub that offered apps on a connection */
    machineCalls: {
      calls: machineAppCalls(externalApps, { projectName: projectNameHere }),
      notice: (hub: { id: string; name: string }, p: Parameters<SessionAppWiring['linkedNoticeIn']>[1]) => deps.sessions.linkedNoticeIn(hub.id, p),
    },
    /** A machine that took this hub's mail at a connect, back: a session whose app call a host refused while away hears it is back */
    backOn: (o: { hubs: LinkedHubs; answered: (machineId: string) => void }) => appsBackOn(linkedApps, o),
    /** The linked machines and hubs, once they exist: the hosts whose apps a session here uses, and what they may call on this hub */
    across(o: AppsAcrossDeps): void {
      appsReverse(o.reverse, {
        calls: hubAppCalls(externalApps, { selfName: o.selfName, parentProject: o.parentProject, projectName: projectNameHere }),
        notice: (machine, p) => deps.sessions.linkedNoticeIn(machine.id, p),
        approve: (machine, p, signal) => deps.sessions.linkedApproveIn(machine, p, signal),
      })
      // The hosts whose apps a session here uses (#1938): this hub's machines, and the hub that started a session here
      linkedApps.peers.set(appsPeers({ machines: o.machines, hubs: o.hubs, settings: store.settings }))
      linkedApps.tell.set(appsBackNotice(o.mailbox, o.hostId))
      deps.sessions.linkedNotices.set(linkedNotices({ machines: o.machines, hubs: o.hubs }))
      deps.sessions.linkedApprovals.set(linkedApprovals({ machines: o.machines, hubs: o.hubs }))
    },
    /** Only an update's stop: the next host starts at once, with the same app views. Any other stop closes them */
    handOverViews(): void {
      try {
        const n = recordViewHandover(store.settings, views, inlineViews)
        if (n > 0) console.error(`[agent-host] ${n} open app views handed over to the next host`)
      } catch (err) {
        console.error(`[agent-host] could not hand the open app views over: ${stackOf(err)}`)
      }
    },
  }
}
