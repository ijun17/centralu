import { DECLARATIONS as workspace } from './workspace/index.js'
import { declare, ack, type Declaration } from '../rpc/declare.js'
import type { CommandRunner, TerminalService } from '../terminal/index.js'
import type { SessionProjects } from './port.js'
import { project, MERGE, fields, projectInfo } from '../links/routes.js'
import { rpcError } from '../kernel/rpc-error.js'
import { isObj } from '../kernel/json-value.js'

type ProjectsContext = {
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
  readonly projects: Pick<SessionProjects, 'registry' | 'creation' | 'deletion' | 'files'>
  terminals?: Pick<TerminalService, 'closeCwd' | 'moveCwd'>
  commands?: Pick<CommandRunner, 'moveCwd' | 'stopCwd' | 'stopDropped'>
}

const OWN: readonly Declaration<ProjectsContext>[] = [
  declare('projects.add', {
    rights: 'asks',
    route: { kind: 'machine', result: projectInfo },
    handler: async (p, { projects }) => {
      return projects.creation.addProject(p.path)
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
    handler: async ({ name, parent, source }, { projects }) => {
      return projects.creation.createProject(name, parent, source)
    },
  }),
  declare('places.make', {
    rights: 'link',
    route: { kind: 'machine', result: projectInfo },
    handler: async ({ project, git, branch }, { hubs, projects }, ctx) => {
      const hub = ctx ? hubs?.on?.(ctx.client) : undefined
      if (!hub) throw rpcError('Only a linked computer makes a place here, once it has offered itself on this connection.')
      return projects.creation.makePlace(hub, { project, git, branch })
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
    handler: async ({ projectId, deleteFiles }, { terminals, commands, projects }) => {
      let cwd: string | null = null
      try {
        cwd = projects.registry.cwdOf(projectId)
      } catch {}
      await projects.deletion.deleteProject(projectId)
      if (cwd !== null) {
        terminals?.closeCwd(cwd)
        commands?.stopCwd(cwd)
      }
      if (!deleteFiles) return { ok: true as const }
      if (cwd === null) return { ok: true as const, folder: 'stayed' as const, reason: 'its folder could not be found' }
      return { ok: true as const, ...(await projects.deletion.trashFolder(cwd)) }
    },
  }),
  declare('projects.deleteOutlook', {
    rights: 'everyday',
    route: project(),
    handler: async () => ({ folder: 'stays' as const }),
  }),
  declare('projects.setFolder', {
    rights: 'window',
    route: project(projectInfo),
    handler: async ({ projectId, path }, { terminals, commands, projects }) => {
      const { from, to } = projects.creation.moveToFolder(projectId, path)
      terminals?.moveCwd(from, to)
      commands?.moveCwd(from, to)
      return projects.registry.settleInFolder(projectId, from)
    },
  }),
  declare('projects.setTrusted', {
    rights: 'asks',
    route: project(),
    handler: async ({ projectId, trusted }, { projects }) => {
      void projects.registry.setProjectTrusted(projectId, trusted).catch((err) => console.error('[sessions] restarting for a trust change failed:', err))
      await projects.registry.joinWorktrees(projectId)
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
    handler: async (p: unknown, { projects }) => (isObj(p) && p.withoutGit === true ? projects.registry.projectsWithoutGit() : projects.registry.listProjects()),
  }),
  declare('projects.origin', {
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => ({ origin: await projects.files.projectOrigin(p.projectId) }),
  }),
]

export const DECLARATIONS: readonly Declaration<ProjectsContext>[] = [...OWN, ...workspace]
