import { DECLARATIONS as workspace } from './workspace/index.js'
import { declare, ack, type Declaration } from '../rpc/declare.js'
import type { CommandRunner, TerminalService } from '../terminal/index.js'
import type { ExternalApps } from '../apps/port.js'
import type { DeleteOutlook, SessionProjects } from './port.js'
import { project, MERGE, fields, projectInfo } from '../links/routes.js'
import { rpcError } from '../kernel/rpc-error.js'
import { isObj } from '../kernel/json-value.js'
import { RpcMethods } from '@cc/protocol'

/** The RPC methods of projects (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/**
 * What the handlers reach: the projects, and what a project's add, delete or trust change tells besides (the services of
 * rpc/whole-host.ts `RpcServices` it names; that file takes the assembly, which builds this module)
 */
type ProjectsContext = {
  /** The hub that offered itself on a connection (`RpcServices.hubs`): the one a place is made for (#2677) */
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
    // The Assistant's add_project registers through the same `addProject` and apps refresh (#1220, `registerFolder`)
    handler: async (p, { externalApps, projects }) => {
      const info = await projects.creation.addProject(p.path)
      externalApps?.refresh()
      return info
    },
  }),
  declare('projects.inspect', {
    rights: 'everyday',
    // What a folder there is (#1220), read by that machine's host; a project already kept for it named in the hub's terms
    route: { kind: 'machine', result: fields({ project: (p, q) => (isObj(p) ? { ...p, id: q.maybeId(p.id) } : p) }) },
    handler: async (p, { projects }) => projects.creation.inspectFolder(p.path),
  }),
  declare('projects.create', {
    rights: 'asks',
    // Made by the host of the machine the project lives on, in its own home and path terms (#515)
    route: { kind: 'machine', result: projectInfo },
    handler: async ({ name, parent, source }, { externalApps, projects }) => {
      const info = await projects.creation.createProject(name, parent, source)
      externalApps?.refresh()
      return info
    },
  }),
  declare('places.make', {
    // Not 'asks': the hub's trust rule for a place is checked only where a start makes it (`RemoteAgents.startOn`)
    rights: 'link',
    // A hub sends it on to the machine named; there the hub is the one that offered itself on the connection it came in on (#2677)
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
      /*
       * That project's terminals and Run-menu executions are also ended here (#177): both use the path as their key and the
       * sessions module does not know them. The path is read before the row is deleted, as cwdOfProject throws once it is gone and
       * nothing could reach that process (else a port stays held until the app quit). If deletion fails the project remains, so its
       * terminal stays
       */
      let cwd: string | null = null
      try {
        cwd = projects.registry.cwdOf(projectId)
      } catch {
        // No such project — nothing to clean up
      }
      await projects.deletion.deleteProject(projectId)
      if (cwd !== null) {
        terminals?.closeCwd(cwd)
        commands?.stopCwd(cwd)
      }
      externalApps?.refresh()
      // After the refresh, which stops its apps: a folder an app works in does not move on Windows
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
    /** Both ways, as `set_project_trust`: taking trust away drops the project's own deny rules and hooks */
    rights: 'asks',
    route: project(),
    handler: async ({ projectId, trusted }, { externalApps, projects }) => {
      // The toggle answers at once; the project's idle sessions restart behind it (#663)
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
      // A run whose command leaves the list loses the only Stop on screen: it ends first, or the list stays (#2472).
      // Trimmed, as the registry stores a command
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
    // A remote address, nothing of this machine's ids in it
    route: project(),
    handler: async (p, { projects }) => ({ origin: await projects.files.projectOrigin(p.projectId) }),
  }),
]

/** The projects' methods and their workspace's, which reaches the window through the projects' door */
export const DECLARATIONS: readonly Declaration<ProjectsContext>[] = [...OWN, ...workspace]
