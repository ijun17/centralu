import { declare, ack, type Declaration } from '../../rpc/declare.js'
import { session, project, view, app, HUB, MERGE, each, appInfo, type Route } from '../../links/routes.js'
import type { MiniappsAcrossDoor } from '../port.js'
import type { MiniappIdent, UsedIn } from '../used-in/port.js'
import { asObj } from '../../kernel/json-value.js'
import { notSwitchedOn } from '../../transport/method-rights.js'
import { RpcMethods, noSuchAppText, sameApp } from '@cc/protocol'
import { NO_EXTERNAL_APPS, rpcError, requireService } from '../../kernel/rpc-error.js'
import { gitLogFolder } from '../../dev-services/git.js'
import { openHomeView } from '../views/miniapp-home-view.js'
import { miniappsHub } from './miniapps-hub.js'
import { invokeFromView } from '../views/view-invoke.js'
import type { Miniapps } from '../runtime/runtime.js'
import type { ViewHost } from '../views/view-host.js'
import type { InlineViews } from '../views/inline-views.js'
import type { MiniappSessions } from '../reach/miniapp-sessions.js'
import type { SessionAppWiring, TurnInputs } from '../../sessions/port.js'
import type { SessionProjects } from '../../projects/port.js'

type MiniappsContext = {
  readonly apps: Pick<SessionAppWiring, 'appReach'>
  readonly appsModule: { readonly sessions: Pick<MiniappSessions, 'checkApp'> }
  readonly inputs: Pick<TurnInputs, 'sendFromApp'>
  readonly projects: { readonly registry: Pick<SessionProjects['registry'], 'listProjects'>; readonly files: Pick<SessionProjects['files'], 'workspace'> }
  externalApps?: Miniapps
  usedIn?: UsedIn
  views?: ViewHost
  inlineViews?: InlineViews
  hubs?: { appsOn?(client: number): { id: string; name: string } | undefined }
  appsAcross?: MiniappsAcrossDoor
}

const LEASED_VIEW: Route = { kind: 'project', orMachine: true, leasedHere: true, result: (r, q) => q.openedView(r), params: ({ lease: _lease, ...p }) => p }

const NO_VIEWS = 'Mini app views are unavailable'

function listOf(ref: { projectId: string | null; appId: string }, { externalApps, usedIn }: MiniappsContext): { miniapp: MiniappIdent; list: UsedIn } {
  const miniapp = requireService(externalApps, NO_EXTERNAL_APPS).list().find((a) => sameApp(a, ref))
  if (!miniapp) throw rpcError(noSuchAppText(ref))
  return { miniapp, list: requireService(usedIn, NO_EXTERNAL_APPS) }
}

const namesAProject = (params: unknown): boolean => {
  const { projects } = asObj(params)
  return !Array.isArray(projects) || projects.length > 0
}

export const DECLARATIONS: readonly Declaration<MiniappsContext>[] = [
  declare('miniapps.viewFrame', {
    rights: 'window',
    route: HUB,
    handler: async ({ appId, projectId, instanceId, hostOrigin }, { views }) => requireService(views, NO_VIEWS).frame({ app: { appId, projectId }, instanceId, hostOrigin }),
  }),
  declare('miniapps.viewDocument', {
    rights: 'window',
    route: view(['instanceId'], (r, q) => q.viewDocument(r)),
    handler: async ({ instanceId }, { views }) => {
      const d = await requireService(views, NO_VIEWS).document(instanceId)
      return { appId: d.app.appId, projectId: d.app.projectId, uri: d.uri, origin: d.origin, resource: d.resource }
    },
  }),
  declare('miniapps.openView', {
    rights: 'window',
    route: LEASED_VIEW,
    handler: async ({ appId, projectId, lease, openKey }, { externalApps, views }, ctx) => {
      return openHomeView(requireService(externalApps, NO_EXTERNAL_APPS), requireService(views, NO_VIEWS), { appId, projectId }, lease && ctx ? ctx.client : undefined, openKey)
    },
  }),
  declare('miniapps.closeView', {
    rights: 'window',
    route: { kind: 'view', keys: ['instanceId'], thenHere: true },
    handler: async ({ instanceId }, { inlineViews, views }) => ack(inlineViews?.close(instanceId) || requireService(views, NO_VIEWS).close(instanceId)),
  }),
  declare('miniapps.recoverView', {
    rights: 'window',
    route: LEASED_VIEW,
    handler: async ({ appId, projectId, openKey, lease }, { views }, ctx) => {
      const prior = requireService(views, NO_VIEWS).homeOpen({ appId, projectId }, openKey, lease && ctx ? ctx.client : undefined)
      if (prior) return prior
      throw new Error('The original mini app open could not be recovered — the home tool may or may not have run; check before opening again')
    },
  }),
  declare('miniapps.holdViews', {
    rights: 'window',
    route: HUB,
    handler: async ({ instanceIds }, { views }, ctx) => {
      if (!ctx) throw rpcError('Mini app views are held through a window connection')
      return { missing: requireService(views, NO_VIEWS).hold(instanceIds, ctx.client) }
    },
  }),
  declare('miniapps.inlineReopen', {
    rights: 'window',
    route: session((r, q) => q.inlineView(r)),
    handler: async ({ sessionId, callId }, { inlineViews }) => {
      if (!inlineViews) throw rpcError('Mini app views are unavailable')
      return inlineViews.reopen(sessionId, callId)
    },
  }),
  declare('miniapps.inlineViews', {
    rights: 'everyday',
    route: session(each((r, q) => q.inlineView(r))),
    raw: true,
    handler: async (p: unknown, { inlineViews }) => inlineViews?.list(RpcMethods['miniapps.inlineViews'].params.parse(p).sessionId) ?? [],
  }),
  declare('miniapps.viewMessage', {
    rights: 'window',
    route: view(['sessionId', 'instanceId']),
    handler: async ({ sessionId, instanceId, text }, { inlineViews, views, externalApps, inputs }) => {
      const owner = inlineViews?.owner(instanceId) ?? null
      if (owner && owner.sessionId !== sessionId) {
        throw rpcError('This mini app view is not open in that conversation')
      }
      const ref = owner?.ref ?? views?.describe(instanceId)?.app ?? null
      if (!ref) throw rpcError('This mini app view is not open')
      const name = externalApps?.list().find((a) => sameApp(a, ref))?.name
      await inputs.sendFromApp(sessionId, text, { appId: ref.appId, projectId: ref.projectId, name: name ?? ref.appId }, owner ? 'inline' : 'pinned')
      return { ok: true as const }
    },
  }),
  declare('miniapps.readResource', {
    rights: 'window',
    route: view(['projectId', 'instanceId']),
    handler: async ({ appId, projectId, uri, instanceId }, { views }) => {
      return RpcMethods['miniapps.readResource'].result.parse(await requireService(views, NO_VIEWS).readResource({ appId, projectId }, uri, instanceId))
    },
  }),
  declare('miniapps.invoke', {
    rights: 'window',
    route: view(['projectId', 'instanceId']),
    handler: async (p, { inlineViews, externalApps }) => invokeFromView(p, inlineViews, externalApps),
  }),
  declare('miniapps.list', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { externalApps }) => externalApps?.list() ?? [],
  }),
  declare('miniapps.runs', {
    rights: 'everyday',
    route: app(each((r, q) => q.appRun(r))),
    handler: async ({ appId, projectId, limit }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).runs({ appId, projectId }, limit),
  }),
  declare('miniapps.restart', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => ack(await requireService(externalApps, NO_EXTERNAL_APPS).restart({ appId, projectId })),
  }),
  declare('miniapps.remove', {
    rights: 'asks',
    route: app(),
    handler: async () => {
      throw rpcError("A mini app goes with its project: delete the project, or remove the mini app's folder from the project's repository")
    },
  }),
  declare('miniapps.errors', {
    rights: 'everyday',
    route: app((r, q) => q.errorBundles(r)),
    handler: async ({ appId, projectId }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).errors({ appId, projectId }),
  }),
  declare('miniapps.reach', {
    rights: 'everyday',
    route: session(undefined, (p, q) => ({ ...p, projectId: q.stripMaybe(p.projectId, 'The mini app') })),
    handler: async ({ sessionId, appId, projectId }, { apps }) => apps.appReach(sessionId, { appId, projectId }),
  }),
  declare('miniapps.permissions', {
    rights: 'everyday',
    route: app(),
    handler: async () => [],
  }),
  declare('miniapps.forgetPermission', {
    rights: 'everyday',
    route: app(),
    handler: async () => ack(undefined),
  }),
  declare('miniapps.usage', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).agentUse({ appId, projectId }),
  }),
  declare('miniapps.check', {
    rights: 'everyday',
    route: project(),
    handler: async ({ appId, projectId }, { appsModule }) => {
      const r = await appsModule.sessions.checkApp({ appId, projectId })
      return { ok: r.ok, text: r.text, findings: r.findings }
    },
  }),
  declare('miniapps.setSecret', {
    rights: 'window',
    route: app(),
    handler: async ({ appId, projectId, name, value }, { externalApps }) => ack(requireService(externalApps, NO_EXTERNAL_APPS).updateSecret({ appId, projectId }, name, value)),
  }),
  declare('miniapps.versions', {
    rights: 'everyday',
    route: app(),
    handler: async ({ appId, projectId }, { externalApps, projects }) => {
      const apps = requireService(externalApps, NO_EXTERNAL_APPS)
      if (apps.keepsVersions({ appId, projectId })) return { kind: 'snapshots' as const, snapshots: apps.snapshots({ appId, projectId }).map(({ stamp: _stamp, depth: _depth, ...s }) => s) }
      const project = (await projects.registry.listProjects()).find((x) => x.id === projectId)
      const app = apps.list().find((a) => sameApp(a, { appId, projectId }))
      if (!project || !app) throw rpcError(noSuchAppText({ projectId, appId }))
      const { repo, commits } = await gitLogFolder(projects.files.workspace(project.id, project.path).git, app.dir, 20)
      return { kind: 'git' as const, repo, commits }
    },
  }),
  declare('miniapps.restoreVersion', {
    rights: 'everyday',
    route: app(appInfo),
    handler: async ({ appId, projectId, id }, { externalApps }) => requireService(externalApps, NO_EXTERNAL_APPS).restoreVersion({ appId, projectId }, id),
  }),
  declare('host.apps', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, calls } = miniappsHub(host, ctx)
      return { apps: await calls.list(hub, p.session, p.start) }
    },
  }),
  declare('host.appCall', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, calls } = miniappsHub(host, ctx)
      return calls.call(hub, p)
    },
  }),
  declare('host.appCancel', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => {
      const { hub, calls } = miniappsHub(host, ctx)
      return ack(calls.cancel(hub, p.call))
    },
  }),
  declare('host.approveAppCall', {
    rights: 'link',
    route: HUB,
    handler: () => Promise.resolve({ refused: null }),
  }),
  declare('host.appNotice', {
    rights: 'link',
    route: HUB,
    handler: async (p, host, ctx) => ack(await miniappsHub(host, ctx).notice(p)),
  }),
  declare('miniapps.setUsedIn', {
    rights: { asks: namesAProject, when: 'the list names a project' },
    route: project(undefined, (p, q) => ({ ...p, projects: Array.isArray(p.projects) ? p.projects.map((id: unknown) => q.strip(id, 'The project')) : p.projects })),
    handler: async ({ miniappId, projectId, projects }, ctx) => {
      const { miniapp, list } = listOf({ appId: miniappId, projectId }, ctx)
      return ack(list.write(miniapp, projects))
    },
  }),
  declare('miniapps.setOff', {
    rights: { asks: notSwitchedOn('off'), when: 'it turns the mini app back on' },
    route: project(),
    handler: async ({ appId, projectId, off }, ctx) => {
      const { miniapp, list } = listOf({ appId, projectId }, ctx)
      return ack(list.setOff(miniapp, off))
    },
  }),
]
