import { declare, ack, type Declaration } from '../rpc/declare.js'
import { notSwitchedOn } from '../transport/method-rights.js'
import { session, project, view, app, HUB, MERGE, each, appInfo } from '../links/routes.js'
import { RpcMethods, noSuchAppText, sameApp, type LinkedAppNoticeParams } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import { gitLogFolder } from '../dev-services/git.js'
import { resultText } from './external/runtime.js'
import { openHomeView } from './app-home-view.js'
import type { CallContext } from '../transport/server.js'
import type { ExternalApps } from './external/runtime.js'
import type { ViewHost } from './view-host.js'
import type { InlineViews } from './inline-views.js'
import type { LinkedAppCalls } from './linked-app-calls.js'
import type { AppSessions } from './app-sessions.js'
import type { SessionAppWiring, TurnInputs } from '../sessions/port.js'
import type { SessionProjects } from '../projects/port.js'

/** The RPC methods of apps (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/**
 * What the handlers reach: the sessions' app wiring and inputs, the app sessions, the projects' list, the external app runtime,
 * the views, and the hub that offered apps on a connection (the services of rpc/whole-host.ts `RpcServices` it names; that file
 * takes the assembly, which builds this module)
 */
type AppsContext = {
  mgr: {
    readonly apps: Pick<SessionAppWiring, 'appReach' | 'setAppOff' | 'linkedApproveIn'>
    readonly appsModule: { readonly sessions: Pick<AppSessions, 'checkApp'> }
    readonly inputs: Pick<TurnInputs, 'sendFromApp'>
    readonly projects: { readonly registry: Pick<SessionProjects['registry'], 'listProjects'> }
  }
  externalApps?: ExternalApps
  views?: ViewHost
  inlineViews?: InlineViews
  hubs?: { appsOn?(client: number): { id: string; name: string } | undefined }
  appsAcross?: { calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>; notice(hub: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void> }
}

const requireExternalApps = (externalApps: AppsContext['externalApps']): ExternalApps => {
  if (!externalApps) throw rpcError('External apps are unavailable')
  return externalApps
}

const requireViews = (views: AppsContext['views']): ViewHost => {
  if (!views) throw rpcError('App views are unavailable')
  return views
}

/** The hub that offered apps on the connection a call came in on, and what answers it there (#1938) */
const appsHub = ({ hubs, appsAcross }: AppsContext, ctx: CallContext | undefined) => {
  const hub = ctx ? hubs?.appsOn?.(ctx.client) : undefined
  if (!appsAcross || !hub) throw rpcError("Only a hub that offered apps on this connection uses this computer's apps")
  return { hub, calls: appsAcross.calls, notice: (p: LinkedAppNoticeParams) => appsAcross.notice(hub, p) }
}

export const DECLARATIONS: readonly Declaration<AppsContext>[] = [
  declare('apps.viewFrame', {
    // App views: drawing and clicking an app's screen means a window
    rights: 'window',
    /*
     * App views of another machine (plan §11): the instance stays open there and holds its app, and its id reaches the
     * window qualified. The hub serves every view's address itself (`apps.viewFrame`, views/view-host.ts), asking the
     * machine for the document (`apps.viewDocument`); what the view then calls goes to the machine it is open on.
     */
    route: HUB,
    handler: async ({ appId, projectId, instanceId, hostOrigin }, { views }) => requireViews(views).frame({ app: { appId, projectId }, instanceId, hostOrigin }),
  }),
  declare('apps.viewDocument', {
    rights: 'window',
    route: view(['instanceId'], (r, q) => q.viewDocument(r)),
    // A hub asks this of the machine a view is open on, and serves the view in its own window (remote-hub.md §11)
    handler: async ({ instanceId }, { views }) => {
      const d = await requireViews(views).document(instanceId)
      return { appId: d.app.appId, projectId: d.app.projectId, uri: d.uri, origin: d.origin, resource: d.resource }
    },
  }),
  declare('apps.openView', {
    rights: 'window',
    // A linked machine's user-folder app has no project to name its machine: `machine` does (plan §11)
    /*
     * A lease (#392) ties a view to the window's connection on the host it is open on. A linked machine sees the hub's
     * link, not the window, so its views are opened without one and live until closed, as before
     */
    route: { kind: 'project', orMachine: true, result: (r, q) => q.openedView(r), params: ({ lease: _lease, ...p }) => p },
    handler: async ({ appId, projectId, lease, openKey }, { externalApps, views }, ctx) => {
      // A window that asks for a lease holds the view through its connection (#392); an older window's view lives until closed
      return openHomeView(requireExternalApps(externalApps), requireViews(views), { appId, projectId }, lease && ctx ? ctx.client : undefined, openKey)
    },
  }),
  declare('apps.closeView', {
    rights: 'window',
    route: view(['instanceId']),
    // If it is a view inside a conversation, that side closes it (along with its own record). Otherwise it is the fixed view
    handler: async ({ instanceId }, { inlineViews, views }) => ack(inlineViews?.close(instanceId) || requireViews(views).close(instanceId)),
  }),
  declare('apps.recoverView', {
    rights: 'window',
    route: { kind: 'project', orMachine: true, result: (r, q) => q.openedView(r), params: ({ lease: _lease, ...p }) => p },
    handler: async ({ appId, projectId, openKey, lease }, { views }, ctx) => {
      const prior = requireViews(views).homeOpen({ appId, projectId }, openKey, lease && ctx ? ctx.client : undefined)
      if (prior) return prior
      // No reservation survived (a crash, an eviction, or an older host). Repeating a home tool is unsafe.
      throw new Error('The original app open could not be recovered — the home tool may or may not have run; check before opening again')
    },
  }),
  declare('apps.holdViews', {
    rights: 'window',
    // The hub's own leases; another machine's ids are passed over (views/view-host.ts `hold`)
    route: HUB,
    handler: async ({ instanceIds }, { views }, ctx) => {
      if (!ctx) throw rpcError('App views are held through a window connection')
      return { missing: requireViews(views).hold(instanceIds, ctx.client) }
    },
  }),
  declare('apps.inlineReopen', {
    rights: 'window',
    route: session((r, q) => q.inlineView(r)),
    handler: async ({ sessionId, callId }, { inlineViews }) => {
      if (!inlineViews) throw rpcError('App views are unavailable')
      return inlineViews.reopen(sessionId, callId)
    },
  }),
  declare('apps.inlineViews', {
    rights: 'everyday',
    route: session(each((r, q) => q.inlineView(r))),
    raw: true,
    handler: async (p: unknown, { inlineViews }) => inlineViews?.list(RpcMethods['apps.inlineViews'].params.parse(p).sessionId) ?? [],
  }),
  declare('apps.viewMessage', {
    rights: 'window',
    route: view(['sessionId', 'instanceId']),
    // A host with no app runtime holds no views either — a reopened UI shows nothing but "open app"
    handler: async ({ sessionId, instanceId, text }, { inlineViews, views, externalApps, mgr }) => {
      /*
       * The app is decided by **the instance** — whatever the caller claims is only checked against
       * it (#93, #94).
       *   A view inside a conversation  the destination is also decided by the instance (the
       *     conversation that view belongs to). Claiming a different conversation is rejected
       *   A fixed view                  does not belong to any conversation — the destination is
       *     whichever conversation the person picked (the UI asks, and only calls this after they pick)
       * Either way it goes through the same path (sendFromApp) into the same frame (an app's
       * message) — so a fixed view's message never leaks in as if it were the person's own.
       */
      const owner = inlineViews?.owner(instanceId) ?? null
      if (owner && owner.sessionId !== sessionId) {
        throw rpcError('This app view is not open in that conversation')
      }
      const ref = owner?.ref ?? views?.describe(instanceId)?.app ?? null
      if (!ref) throw rpcError('This app view is not open')
      const name = externalApps?.list().find((a) => sameApp(a, ref))?.name
      await mgr.inputs.sendFromApp(sessionId, text, { appId: ref.appId, projectId: ref.projectId, name: name ?? ref.appId }, owner ? 'inline' : 'pinned')
      return { ok: true as const }
    },
  }),
  declare('apps.readResource', {
    rights: 'window',
    route: view(['projectId', 'instanceId']),
    handler: async ({ appId, projectId, uri, instanceId }, { views }) => {
      // The shape of the answer is known between the view and the app. Here, only enough is checked to keep the envelope from breaking
      return RpcMethods['apps.readResource'].result.parse(await requireViews(views).readResource({ appId, projectId }, uri, instanceId))
    },
  }),
  declare('apps.invoke', {
    rights: 'window',
    route: view(['projectId', 'instanceId']),
    handler: async ({ appId, name, args, projectId, instanceId }, { inlineViews, externalApps }) => {
      // The instance is the cause of "changed", so that view does not hear the change it caused itself (B-5). An inline
      // view's call is also rooted at its conversation: an agent its app starts runs no higher than that session (owner decision 2026-11-05)
      const inSession = instanceId ? (inlineViews?.owner(instanceId)?.sessionId ?? null) : null
      const caller = { kind: 'view' as const, ...(instanceId ? { instanceId } : {}), ...(inSession ? { sessionId: inSession } : {}) }
      const out = await requireExternalApps(externalApps).call({ appId, projectId: projectId ?? null }, name, args, caller)
      return {
        text: out.result ? resultText(out.result) : (out.error ?? ''),
        isError: out.status !== 'ok',
        status: out.status,
        runId: out.runId,
        result: out.result ?? undefined,
      }
    },
  }),
  declare('apps.list', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { externalApps }) => externalApps?.list() ?? [],
  }),
  declare('apps.runs', {
    rights: 'everyday',
    route: app(each((r, q) => q.appRun(r))),
    handler: async ({ appId, projectId, limit }, { externalApps }) => requireExternalApps(externalApps).runs({ appId, projectId }, limit),
  }),
  declare('apps.restart', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => ack(await requireExternalApps(externalApps).restart({ appId, projectId })),
  }),
  declare('apps.remove', {
    rights: 'asks',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => ack(await requireExternalApps(externalApps).removeUserApp({ appId, projectId })),
  }),
  declare('apps.errors', {
    rights: 'everyday',
    route: app((r, q) => q.errorBundles(r)),
    handler: async ({ appId, projectId }, { externalApps }) => requireExternalApps(externalApps).errors({ appId, projectId }),
  }),
  declare('apps.reach', {
    rights: 'everyday',
    route: session(undefined, (p, q) => ({ ...p, projectId: q.stripMaybe(p.projectId, 'The app') })),
    handler: async ({ sessionId, appId, projectId }, { mgr }) => mgr.apps.appReach(sessionId, { appId, projectId }),
  }),
  declare('apps.permissions', {
    rights: 'everyday',
    route: app(),
    // A capability question (M4 D-4) — one from a chain started by a view. One started by a session
    // comes through `agents.respondApproval` as that session's own approval card
    handler: async ({ appId, projectId }, { externalApps }) => requireExternalApps(externalApps).permissions({ appId, projectId }),
  }),
  declare('apps.forgetPermission', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId, capability }, { externalApps }) => ack(requireExternalApps(externalApps).forgetPermission({ appId, projectId }, capability)),
  }),
  declare('apps.usage', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => requireExternalApps(externalApps).agentUse({ appId, projectId }),
  }),
  declare('apps.check', {
    rights: 'everyday',
    // It may name the view it came from, whose instance is qualified like any view's (plan §11)
    route: project(),
    handler: async ({ appId, projectId }, { mgr }) => {
      const r = await mgr.appsModule.sessions.checkApp({ appId, projectId })
      return { ok: r.ok, text: r.text, findings: r.findings }
    },
  }),
  declare('apps.setOff', {
    // Off only narrows (the copy stops, and this computer's sessions lose it); on gives it back to them unasked (#1938)
    rights: { asks: notSwitchedOn('off'), when: 'it turns the app back on' },
    route: project(),
    // The copy of an app another computer runs, off on this one (#1938) — the manager stores it and the runtime stops it
    handler: async ({ appId, projectId, off }, { mgr }) => ack(mgr.apps.setAppOff({ projectId, appId }, off)),
  }),
  declare('apps.setSecret', {
    rights: 'window',
    route: app(),
    // The value goes straight to the runtime here — this layer never records it and never returns it
    handler: async ({ appId, projectId, name, value }, { externalApps }) => ack(requireExternalApps(externalApps).updateSecret({ appId, projectId }, name, value)),
  }),
  declare('apps.versions', {
    rights: 'everyday',
    route: app(),
    /*
     * App versions (M4 E-1). For a user-folder app, versions are snapshots the runtime took; for a
     * project app, they are git — the recent commits that touched that app's folder are read here
     * (the core). The runtime does not know git (`host-app-runtime-physics-only`): deciding what
     * counts as a version, based on where the app lives, is the core's call.
     */
    handler: async ({ appId, projectId }, { externalApps, mgr }) => {
      const apps = requireExternalApps(externalApps)
      // A user-folder app, or a root app outside git (#1141): the copies Centralu keeps. Otherwise git's history
      if (apps.keepsVersions({ appId, projectId })) return { kind: 'snapshots' as const, snapshots: apps.snapshots({ appId, projectId }).map(({ stamp: _stamp, depth: _depth, ...s }) => s) }
      const project = (await mgr.projects.registry.listProjects()).find((x) => x.id === projectId)
      const app = apps.list().find((a) => sameApp(a, { appId, projectId }))
      if (!project || !app) throw rpcError(noSuchAppText({ projectId, appId }))
      const { repo, commits } = await gitLogFolder(project.path, app.dir, 20)
      return { kind: 'git' as const, repo, commits }
    },
  }),
  declare('apps.restoreVersion', {
    /** A snapshot comes back, and the one it replaces is kept */
    rights: 'everyday',
    route: app(appInfo),
    handler: async ({ appId, projectId, id }, { externalApps }) => requireExternalApps(externalApps).restoreVersion({ appId, projectId }, id),
  }),
  declare('host.apps', {
    // From a hub that offered apps on the same connection only (`appsHub`), as `host.mail` (#1938)
    rights: 'link',
    // A project's app here used by the hub's sessions (#1938): answered here, never passed on
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, calls } = appsHub(host, ctx)
      return { apps: await calls.list(hub, p.session, p.start) }
    },
  }),
  declare('host.appCall', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, calls } = appsHub(host, ctx)
      return calls.call(hub, p)
    },
  }),
  declare('host.appCancel', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, calls } = appsHub(host, ctx)
      return ack(calls.cancel(hub, p.call))
    },
  }),
  declare('host.approveAppCall', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => host.mgr.apps.linkedApproveIn(appsHub(host, ctx).hub, p, ctx?.signal ?? new AbortController().signal),
  }),
  declare('host.appNotice', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => ack(await appsHub(host, ctx).notice(p)),
  }),
]
