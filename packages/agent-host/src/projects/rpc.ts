import { DECLARATIONS as workspace } from './workspace/index.js'
import { declare, ack, type Declaration } from '../rpc/declare.js'
import type { CommandRunner, TerminalService } from '../terminal/index.js'
import type { ExternalApps } from '../apps/port.js'
import type { DeleteOutlook, SessionProjects } from './port.js'
import { project, MERGE, fields, projectInfo } from '../links/routes.js'
import { rpcError } from '../kernel/rpc-error.js'
import { isObj } from '../kernel/json-value.js'
import { RpcMethods } from '@cc/protocol'

type ProjectsContext = {
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
  readonly projects: Pick<SessionProjects, 'registry' | 'creation' | 'deletion' | 'files'>
  externalApps?: Pick<ExternalApps, 'refresh'>
  terminals?: Pick<TerminalService, 'closeCwd'>
  commands?: Pick<CommandRunner, 'stopCwd' | 'stopDropped'>
  settleDeletedProjects?: () => Promise<void>
  deleteOutlook?: DeleteOutlook
}

const OWN: readonly Declaration<ProjectsContext>[] = [
  declare('projects.add', {
    rights: 'asks',
    route: { kind: 'machine', result: projectInfo },
    handler: async (p, { externalApps, projects }) => {
      const info = await projects.creation.addProject(p.path)
      externalApps?.refresh()
      return info
    },
  }),
  declare('projects.inspect', {
    rights: 'everyday',
    route: { kind: 'machine', result: fields({ project: (p, q) => (isObj(p) ? { ...p, id: q.maybeId(p.id) } : p) }) },
    handler: async (p, { projects }) => projects.creation.inspectFolder(p.path),
  }),
  declare('projects.create', {
    rights: 'asks',
    route: { kind: 'machine', result: projectInfo },
    handler: async ({ name, parent, source }, { externalApps, projects }) => {
      const info = await projects.creation.createProject(name, parent, source)
      externalApps?.refresh()
      return info
    },
  }),
  declare('places.make', {
    rights: 'link',
    route: { kind: 'machine', result: projectInfo },
    handler: async ({ project, git, branch }, { externalApps, hubs, projects }, ctx) => {
      const hub = ctx ? hubs?.on?.(ctx.client) : undefined
      if (!hub) throw rpcError('Only a linked computer makes a place here, once it has offered itself on this connection.')
      const info = await projects.creation.makePlace(hub, { project, git, branch })
      externalApps?.refresh()
      return info
    },
  }),
  declare('projects.createPreview', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async ({ name, parent, source }, { projects }) => {
      return projects.creation.projectCreatePreview(name, parent, source)
    },
  }),
  declare('projects.delete', {
    rights: 'asks',
    route: project(),
    handler: async ({ projectId }, { terminals, commands, externalApps, settleDeletedProjects, projects }) => {
      let cwd: string | null = null
      try {
        cwd = projects.registry.cwdOf(projectId)
      } catch {}
      await projects.deletion.deleteProject(projectId)
      if (cwd !== null) {
        terminals?.closeCwd(cwd)
        commands?.stopCwd(cwd)
      }
      externalApps?.refresh()
      void settleDeletedProjects?.()
      return { ok: true as const }
    },
  }),
  declare('projects.deleteOutlook', {
    rights: 'everyday',
    route: project(),
    raw: true,
    handler: async (p: unknown, { deleteOutlook }) => ({ folder: (await deleteOutlook?.(RpcMethods['projects.deleteOutlook'].params.parse(p).projectId)) ?? 'stays' }),
  }),
  declare('projects.setTrusted', {
    rights: 'asks',
    route: project(),
    handler: async ({ projectId, trusted }, { externalApps, projects }) => {
      void projects.registry.setProjectTrusted(projectId, trusted).catch((err) => console.error('[sessions] restarting for a trust change failed:', err))
      externalApps?.refresh()
      return { ok: true as const }
    },
  }),
  declare('projects.reorder', {
    rights: 'everyday',
    route: MERGE,
    handler: async (p, { projects }) => projects.registry.reorderProjects(p.orderedIds),
  }),
  declare('projects.setCommands', {
    rights: 'asks',
    route: project(),
    handler: async ({ projectId, commands: saved }, { commands, projects }) => {
      await commands?.stopDropped(projects.registry.cwdOf(projectId), new Set(saved.map((c) => c.command.trim())))
      return projects.registry.setProjectCommands(projectId, saved)
    },
  }),
  declare('projects.setWorktreeSetup', {
    rights: 'asks',
    route: project(),
    handler: async ({ projectId, setup }, { projects }) => ack(projects.registry.setWorktreeSetup(projectId, setup)),
  }),
  declare('projects.list', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { projects }) => projects.registry.listProjects(),
  }),
  declare('projects.origin', {
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => ({ origin: await projects.files.projectOrigin(p.projectId) }),
  }),
]

export const DECLARATIONS: readonly Declaration<ProjectsContext>[] = [...OWN, ...workspace]
