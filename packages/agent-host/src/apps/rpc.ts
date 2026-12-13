import { declare, ack, type Declaration } from '../rpc/declare.js'
import { notSwitchedOn } from '../transport/method-rights.js'
import { session, project, view, app, HUB, MERGE, each, appInfo } from '../links/routes.js'
import type { AppsAcrossDoor } from './port.js'
import { RpcMethods, noSuchAppText, sameApp, type LinkedAppNoticeParams } from '@cc/protocol'
import { NO_EXTERNAL_APPS, rpcError, requireService } from '../kernel/rpc-error.js'
import { gitLogFolder } from '../dev-services/git.js'
import { resultText } from './external/runtime.js'
import { openHomeView } from './app-home-view.js'
import type { CallContext } from '../transport/server.js'
import type { ExternalApps } from './external/runtime.js'
import type { ViewHost } from './view-host.js'
import type { InlineViews } from './inline-views.js'
import type { AppSessions } from './app-sessions.js'
import type { SessionAppWiring, TurnInputs } from '../sessions/port.js'
import type { SessionProjects } from '../projects/port.js'

type AppsContext = {
  readonly apps: Pick<SessionAppWiring, 'appReach' | 'setAppOff' | 'linkedApproveIn'>
  readonly appsModule: { readonly sessions: Pick<AppSessions, 'checkApp'> }
  readonly inputs: Pick<TurnInputs, 'sendFromApp'>
  readonly projects: { readonly registry: Pick<SessionProjects['registry'], 'listProjects'> }
  externalApps?: ExternalApps
  views?: ViewHost
  inlineViews?: InlineViews
  hubs?: { appsOn?(client: number): { id: string; name: string } | undefined }
  appsAcross?: AppsAcrossDoor
}

const NO_VIEWS = 'App views are unavailable'

const appsHub = ({ hubs, appsAcross }: AppsContext, ctx: CallContext | undefined) => {
  const hub = ctx ? hubs?.appsOn?.(ctx.client) : undefined
  if (!appsAcross || !hub) throw rpcError("Only a hub that offered apps on this connection uses this computer's apps")
  return { hub, calls: appsAcross.calls, notice: (p: LinkedAppNoticeParams) => appsAcross.notice(hub, p) }
}

export const DECLARATIONS: readonly Declaration<AppsContext>[] = [
  declare('apps.viewFrame', {
    rights: 'window',
    route: HUB,
    handler: async ({ appId, projectId, instanceId, hostOrigin }, { views }) => requireService(views, NO_VIEWS).frame({ app: { appId, projectId }, instanceId, hostOrigin }),
  }),
  declare('apps.viewDocument', {
    rights: 'window',
    route: view(['instanceId'], (r, q) => q.viewDocument(r)),
    handler: async ({ instanceId }, { views }) => {
      const d = await requireService(views, NO_VIEWS).document(instanceId)
      return { appId: d.app.appId, projectId: d.app.projectId, uri: d.uri, origin: d.origin, resource: d.resource }
    },
  }),
  declare('apps.openView', {
    rights: 'window',
    route: { kind: 'project', orMachine: true, result: (r, q) => q.openedView(r), params: ({ lease: _lease, ...p }) => p },
    handler: async ({ appId, projectId, lease, openKey }, { externalApps, views }, ctx) => {
      return openHomeView(requireService(externalApps, NO_EXTERNAL_APPS), requireService(views, NO_VIEWS), { appId, projectId }, lease && ctx ? ctx.client : undefined, openKey)
    },
  }),
  declare('apps.closeView', {
    rights: 'window',
    route: view(['instanceId']),
    handler: async ({ instanceId }, { inlineViews, views }) => ack(inlineViews?.close(instanceId) || requireService(views, NO_VIEWS).close(instanceId)),
  }),
  declare('apps.recoverView', {
    rights: 'window',
    route: { kind: 'project', orMachine: true, result: (r, q) => q.openedView(r), params: ({ lease: _lease, ...p }) => p },
    handler: async ({ appId, projectId, openKey, lease }, { views }, ctx) => {
      const prior = requireService(views, NO_VIEWS).homeOpen({ appId, projectId }, openKey, lease && ctx ? ctx.client : undefined)
      if (prior) return prior
      throw new Error('The original app open could not be recovered — the home tool may or may not have run; check before opening again')
    },
  }),
  declare('apps.holdViews', {
    rights: 'window',
    route: HUB,
    handler: async ({ instanceIds }, { views }, ctx) => {
      if (!ctx) throw rpcError('App views are held through a window connection')
      return { missing: requireService(views, NO_VIEWS).hold(instanceIds, ctx.client) }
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
    handler: async ({ sessionId, instanceId, text }, { inlineViews, views, externalApps, inputs }) => {
      const owner = inlineViews?.owner(instanceId) ?? null
      if (owner && owner.sessionId !== sessionId) {
        throw rpcError('This app view is not open in that conversation')
      }
      const ref = owner?.ref ?? views?.describe(instanceId)?.app ?? null
      if (!ref) throw rpcError('This app view is not open')
      const name = externalApps?.list().find((a) => sameApp(a, ref))?.name
      await inputs.sendFromApp(sessionId, text, { appId: ref.appId, projectId: ref.projectId, name: name ?? ref.appId }, owner ? 'inline' : 'pinned')
      return { ok: true as const }
    },
  }),
  declare('apps.readResource', {
    rights: 'window',
    route: view(['projectId', 'instanceId']),
    handler: async ({ appId, projectId, uri, instanceId }, { views }) => {
      return RpcMethods['apps.readResource'].result.parse(await requireService(views, NO_VIEWS).readResource({ appId, projectId }, uri, instanceId))
    },
  }),
  declare('apps.invoke', {
    rights: 'window',
    route: view(['projectId', 'instanceId']),
    handler: async ({ appId, name, args, projectId, instanceId }, { inlineViews, externalApps }) => {
      const inSession = instanceId ? (inlineViews?.owner(instanceId)?.sessionId ?? null) : null
      const caller = { kind: 'view' as const, ...(instanceId ? { instanceId } : {}), ...(inSession ? { sessionId: inSession } : {}) }
      const out = await requireService(externalApps, NO_EXTERNAL_APPS).call({ appId, projectId: projectId ?? null }, name, args, caller)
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
    handler: async ({ appId, projectId, limit }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).runs({ appId, projectId }, limit),
  }),
  declare('apps.restart', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => ack(await requireService(externalApps, NO_EXTERNAL_APPS).restart({ appId, projectId })),
  }),
  declare('apps.remove', {
    rights: 'asks',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => ack(await requireService(externalApps, NO_EXTERNAL_APPS).removeUserApp({ appId, projectId })),
  }),
  declare('apps.errors', {
    rights: 'everyday',
    route: app((r, q) => q.errorBundles(r)),
    handler: async ({ appId, projectId }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).errors({ appId, projectId }),
  }),
  declare('apps.reach', {
    rights: 'everyday',
    route: session(undefined, (p, q) => ({ ...p, projectId: q.stripMaybe(p.projectId, 'The app') })),
    handler: async ({ sessionId, appId, projectId }, { apps }) => apps.appReach(sessionId, { appId, projectId }),
  }),
  declare('apps.permissions', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).permissions({ appId, projectId }),
  }),
  declare('apps.forgetPermission', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId, capability }, { externalApps }) => ack(requireService(externalApps, NO_EXTERNAL_APPS).forgetPermission({ appId, projectId }, capability)),
  }),
  declare('apps.usage', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).agentUse({ appId, projectId }),
  }),
  declare('apps.check', {
    rights: 'everyday',
    route: project(),
    handler: async ({ appId, projectId }, { appsModule }) => {
      const r = await appsModule.sessions.checkApp({ appId, projectId })
      return { ok: r.ok, text: r.text, findings: r.findings }
    },
  }),
  declare('apps.setOff', {
    rights: { asks: notSwitchedOn('off'), when: 'it turns the app back on' },
    route: project(),
    handler: async ({ appId, projectId, off }, { apps }) => ack(apps.setAppOff({ projectId, appId }, off)),
  }),
  declare('apps.setSecret', {
    rights: 'window',
    route: app(),
    handler: async ({ appId, projectId, name, value }, { externalApps }) => ack(requireService(externalApps, NO_EXTERNAL_APPS).updateSecret({ appId, projectId }, name, value)),
  }),
  declare('apps.versions', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps, projects }) => {
      const apps = requireService(externalApps, NO_EXTERNAL_APPS)
      if (apps.keepsVersions({ appId, projectId })) return { kind: 'snapshots' as const, snapshots: apps.snapshots({ appId, projectId }).map(({ stamp: _stamp, depth: _depth, ...s }) => s) }
      const project = (await projects.registry.listProjects()).find((x) => x.id === projectId)
      const app = apps.list().find((a) => sameApp(a, { appId, projectId }))
      if (!project || !app) throw rpcError(noSuchAppText({ projectId, appId }))
      const { repo, commits } = await gitLogFolder(project.path, app.dir, 20)
      return { kind: 'git' as const, repo, commits }
    },
  }),
  declare('apps.restoreVersion', {
    rights: 'everyday',
    route: app(appInfo),
    handler: async ({ appId, projectId, id }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).restoreVersion({ appId, projectId }, id),
  }),
  declare('host.apps', {
    rights: 'link',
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
    handler: async (p, host, ctx) => host.apps.linkedApproveIn(appsHub(host, ctx).hub, p, ctx?.signal ?? new AbortController().signal),
  }),
  declare('host.appNotice', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => ack(await appsHub(host, ctx).notice(p)),
  }),
]
