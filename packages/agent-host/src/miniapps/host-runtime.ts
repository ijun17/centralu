import { RESERVED_APP_IDS, type NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { Mailbox } from '../mail/port.js'
import type { ProjectRegistry } from '../projects/port.js'
import type { SessionAppWiring } from '../sessions/port.js'
import type { LinkedHubs } from '../links/linked-hubs.js'
import type { ReverseCallTable } from '../links/reverse-calls.js'
import type { RpcHandler } from '../links/router.js'
import { wire as wireResources } from './resources/index.js'
import { wire as wireUsedIn } from './used-in/index.js'
import type { AppSessions } from './reach/miniapp-sessions.js'
import { broadcastAppChanges, broadcastAppRuns } from './rpc/miniapp-change-events.js'
import { onExternalAppListChanged } from './rpc/miniapp-list-events.js'
import { storeRunLedger } from './miniapp-run-ledger.js'
import { runtimeViewSource } from './views/miniapp-view-source.js'
import { appsBackNotice, appsBackOn, appsPeers, appsReverse, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from './linked/miniapps-across.js'
import { ExternalApps } from './runtime/runtime.js'
import { attachInlineViews, type InlineViews } from './views/inline-views.js'
import { LinkedApps } from './linked/linked-miniapps.js'
import { linkedViews } from './linked/linked-views.js'
import { OriginPorts, parsePortBook, type PortBook } from './views/origin-ports.js'
import { adoptedProjectOf, UserAppAdoption } from './user-miniapp-adoption.js'
import { recordViewHandover, restoreViewHandover } from './views/view-handover.js'
import { ViewHost } from './views/view-host.js'

export type AppsRuntimeDeps = {
  store: Store
  dataRoot: string
  push: (e: NormalizedEvent) => void
  sessions: Pick<SessionAppWiring, 'attachRuntime' | 'linkedNotices' | 'linkedApprovals' | 'linkedNoticeIn' | 'linkedApproveIn' | 'sessionAppsHub' | 'recordAppView'>
  projects: Pick<ProjectRegistry, 'sessionsMovedToProject' | 'appRoots'>
  data: Pick<AppSessions, 'reader'>
  views: { secret: string; allowedOrigins: readonly string[]; hostPort: () => number | null; call: RpcHandler }
}

export type AppsAcrossDeps = {
  machines: LinkedMachines
  hubs: LinkedHubs
  reverse: Pick<ReverseCallTable, 'onReverse'>
  mailbox: Pick<Mailbox, 'notice'>
  mailAcross: { readonly refusedAway: { set(record: LinkedApps['mailedAway']): void } }
  hostId: string
  selfName: () => string
  parentProject: (qualifiedSessionId: string) => string | null
}
type LinkedMachines = NonNullable<Parameters<typeof appsPeers>[0]['machines']>

const stackOf = (err: unknown): string => (err instanceof Error ? (err.stack ?? String(err)) : String(err))

export function appsRuntime(deps: AppsRuntimeDeps) {
  const { store, push } = deps
  const appChanges = broadcastAppChanges(push)
  const appRunChanges = broadcastAppRuns(push)
  const usedIn = wireUsedIn(store.settings)
  usedIn.forgetProjectsNotIn(store.projects.listProjects().map((p) => p.id))
  const resources = wireResources({ reader: deps.data.reader, usedIn })
  const externalApps = new ExternalApps({
    resources,
    projects: () => deps.projects.appRoots(),
    dataRoot: deps.dataRoot,
    reservedIds: RESERVED_APP_IDS,
    runs: storeRunLedger(store),
    emitChanged: (ref, cause) => appChanges.emit(ref, cause),
    emitRunsChanged: (ref) => appRunChanges.emit(ref),
    usedIn,
    adoptedProjectOf: (appId) => adoptedProjectOf(store, appId),
  })
  externalApps.refresh()
  store.projectRoots.onChanged(() => externalApps.refresh())
  onExternalAppListChanged(externalApps, () => push({ type: 'external_apps_changed' }))
  const linkedApps = new LinkedApps()
  deps.sessions.attachRuntime(externalApps, { linked: linkedApps })
  const projectNameHere = (id: string): string => store.projects.listProjects().find((p) => p.id === id)?.name ?? id
  const adoption = new UserAppAdoption({
    rt: externalApps,
    dataRoot: deps.dataRoot,
    store,
    sessionsMoved: (ids, projectId) => deps.projects.sessionsMovedToProject(ids, projectId),
    changed: () => push({ type: 'projects_changed' }),
  })
  const VIEW_PORTS_KEY = 'apps.viewPorts'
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
    hostPort: deps.views.hostPort,
    remote: linkedViews(deps.views.call),
  })
  const inlineViews: InlineViews = attachInlineViews(deps.sessions, externalApps, views)
  try {
    const { restored, skipped } = restoreViewHandover(store.settings, views, inlineViews)
    if (restored + skipped > 0) console.error(`[agent-host] mini app views handed over: ${restored} restored, ${skipped} not`)
  } catch (err) {
    console.error(`[agent-host] could not restore the mini app views handed over: ${stackOf(err)}`)
  }
  return {
    externalApps,
    usedIn,
    resources,
    linkedApps,
    views,
    inlineViews,
    appChanges,
    adoption,
    machineCalls: {
      calls: machineAppCalls(externalApps, { projectName: projectNameHere }),
      notice: (hub: { id: string; name: string }, p: Parameters<SessionAppWiring['linkedNoticeIn']>[1]) => deps.sessions.linkedNoticeIn(hub.id, p),
    },
    backOn: (o: { hubs: LinkedHubs; answered: (machineId: string) => void }) => appsBackOn(linkedApps, o),
    across(o: AppsAcrossDeps): void {
      appsReverse(o.reverse, {
        calls: hubAppCalls(externalApps, { selfName: o.selfName, parentProject: o.parentProject, projectName: projectNameHere }),
        notice: (machine, p) => deps.sessions.linkedNoticeIn(machine.id, p),
        approve: (machine, p, signal) => deps.sessions.linkedApproveIn(machine, p, signal),
      })
      linkedApps.peers.set(appsPeers({ machines: o.machines, hubs: o.hubs, settings: store.settings }))
      linkedApps.tell.set(appsBackNotice(o.mailbox, o.hostId))
      o.mailAcross.refusedAway.set((host, sessionId, to) => linkedApps.mailedAway(host, sessionId, to))
      deps.sessions.linkedNotices.set(linkedNotices({ machines: o.machines, hubs: o.hubs }))
      deps.sessions.linkedApprovals.set(linkedApprovals({ machines: o.machines, hubs: o.hubs }))
    },
    handOverViews(): void {
      try {
        const n = recordViewHandover(store.settings, views, inlineViews)
        if (n > 0) console.error(`[agent-host] ${n} open mini app views handed over to the next host`)
      } catch (err) {
        console.error(`[agent-host] could not hand the open mini app views over: ${stackOf(err)}`)
      }
    },
  }
}
