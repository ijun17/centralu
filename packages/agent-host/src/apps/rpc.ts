import { declare, ack, type Declaration } from '../rpc/declare.js'
import { session, project, view, app, HUB, MERGE, each, appInfo } from '../links/routes.js'
import type { AppsAcrossDoor } from './port.js'
import type { AddonIdent, UsedIn } from '../addons/used-in/port.js'
import { asObj } from '../kernel/json-value.js'
import { notSwitchedOn } from '../transport/method-rights.js'
import { RpcMethods, noSuchAppText, sameApp } from '@cc/protocol'
import { NO_EXTERNAL_APPS, rpcError, requireService } from '../kernel/rpc-error.js'
import { gitLogFolder } from '../dev-services/git.js'
import { openHomeView } from './app-home-view.js'
import { appsHub } from './apps-hub.js'
import { invokeFromView } from './view-invoke.js'
import type { ExternalApps } from './external/runtime.js'
import type { ViewHost } from './view-host.js'
import type { InlineViews } from './inline-views.js'
import type { AppSessions } from './app-sessions.js'
import type { Reports } from './reports/reports.js'
import type { SessionAppWiring, TurnInputs } from '../sessions/port.js'
import type { SessionProjects } from '../projects/port.js'

type AppsContext = {
  readonly apps: Pick<SessionAppWiring, 'appReach' | 'linkedApproveIn'>
  readonly appsModule: { readonly sessions: Pick<AppSessions, 'checkApp'> }
  readonly inputs: Pick<TurnInputs, 'sendFromApp'>
  readonly projects: { readonly registry: Pick<SessionProjects['registry'], 'listProjects'> }
  externalApps?: ExternalApps
  usedIn?: UsedIn
  views?: ViewHost
  inlineViews?: InlineViews
  hubs?: { appsOn?(client: number): { id: string; name: string } | undefined }
  appsAcross?: AppsAcrossDoor
  reports?: Reports
}

const NO_VIEWS = 'App views are unavailable'
const reportsOf = ({ reports }: AppsContext) => requireService(reports, 'Reports are unavailable')

function listOf(ref: { projectId: string | null; appId: string }, { externalApps, usedIn }: AppsContext): { addon: AddonIdent; list: UsedIn } {
  const addon = requireService(externalApps, NO_EXTERNAL_APPS).list().find((a) => sameApp(a, ref))
  if (!addon) throw rpcError(noSuchAppText(ref))
  return { addon, list: requireService(usedIn, NO_EXTERNAL_APPS) }
}

const turnsOn = (params: unknown): boolean => {
  const { projects } = asObj(params)
  return !Array.isArray(projects) || projects.length > 0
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
    handler: async (p, { inlineViews, externalApps }) => invokeFromView(p, inlineViews, externalApps),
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
  declare('reports.list', { rights: 'everyday', route: MERGE, handler: async (_p, c) => reportsOf(c).list() }),
  declare('reports.resolve', { rights: 'everyday', route: session((r, q) => q.report(r)), handler: async (p, c) => reportsOf(c).resolve(p.sessionId, p.path) }),
  declare('reports.frame', { rights: 'everyday', route: HUB, handler: async (p, c) => reportsOf(c).frameOn(p.machine, p.id, p.hostOrigin, p.capture) }),
  declare('reports.document', { rights: 'everyday', route: { kind: 'machine' }, handler: async (p, c) => reportsOf(c).documentHtml(p.id) }),
  declare('reports.preview', { rights: 'everyday', route: { kind: 'machine' }, handler: async (p, c) => reportsOf(c).preview(p.id) }),
  declare('reports.savePreview', { rights: 'everyday', route: { kind: 'machine' }, handler: async (p, c) => reportsOf(c).savePreview(p.id, p.modifiedAt, p.png) }),
  declare('reports.folder', { rights: 'everyday', route: HUB, handler: async (p, c) => reportsOf(c).folder(p.id) }),
  declare('addons.setUsedIn', {
    rights: { asks: turnsOn, when: 'the list names a project' },
    route: project(undefined, (p, q) => ({ ...p, projects: Array.isArray(p.projects) ? p.projects.map((id: unknown) => q.strip(id, 'The project')) : p.projects })),
    handler: async ({ addonId, projectId, projects }, ctx) => {
      const { addon, list } = listOf({ appId: addonId, projectId }, ctx)
      return ack(list.write(addon, projects))
    },
  }),
  declare('apps.setOff', {
    rights: { asks: notSwitchedOn('off'), when: 'it turns the app back on' },
    route: project(),
    handler: async ({ appId, projectId, off }, ctx) => {
      const { addon, list } = listOf({ appId, projectId }, ctx)
      return ack(list.setOff(addon, off))
    },
  }),
]
