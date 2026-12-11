import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionProjects } from '../port.js'
import { project, projectInfo } from '../../links/routes.js'

/** The RPC methods of projects/workspace (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** What the handlers reach: the project's git panel and files, and its git status as the registry reads it */
type WorkspaceContext = { readonly projects: Pick<SessionProjects, 'files'> & { readonly registry: Pick<SessionProjects['registry'], 'projectGitStatus'> } }

export const DECLARATIONS: readonly Declaration<WorkspaceContext>[] = [
  declare('git.status', {
    // Git and files in a project: what the OS user does with git and a shell anyway
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => projects.files.gitStatusFiles(p.projectId),
  }),
  declare('git.diff', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, path, staged }, { projects }) => {
      return projects.files.gitDiff(projectId, path, staged)
    },
  }),
  declare('git.log', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, limit }, { projects }) => {
      return projects.files.gitLog(projectId, limit)
    },
  }),
  declare('git.commitDetail', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, sha }, { projects }) => {
      return projects.files.gitCommitDetail(projectId, sha)
    },
  }),
  declare('git.branches', {
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => projects.files.gitBranches(p.projectId),
  }),
  declare('git.ignoredEntries', {
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => projects.files.gitIgnoredEntries(p.projectId),
  }),
  declare('git.checkout', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, branch, dryRun }, { projects }) => {
      return projects.files.gitCheckout(projectId, branch, dryRun)
    },
  }),
  declare('git.stage', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, paths, unstage }, { projects }) => ack(await projects.files.gitStage(projectId, paths, unstage)),
  }),
  declare('git.commit', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, message }, { projects }) => {
      return projects.files.gitCommit(projectId, message)
    },
  }),
  declare('git.push', {
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => projects.files.gitPush(p.projectId),
  }),
  declare('git.cancel', {
    rights: 'everyday',
    route: project(),
    handler: async (p, { projects }) => projects.files.gitCancel(p.projectId),
  }),
  declare('fs.listDir', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, path }, { projects }) => {
      return projects.files.listDir(projectId, path)
    },
  }),
  declare('fs.watch', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, paths }, { projects }, ctx) => {
      // Each window's set is its own, and the watchers are the union (#842 item 6)
      return { watched: projects.files.watchDirs(projectId, paths, ctx?.client) }
    },
  }),
  declare('fs.readFile', {
    rights: 'everyday',
    // The session whose folder the file is in (#1209) is that machine's too
    route: project(undefined, (p, q) => ({ ...p, sessionId: q.stripMaybe(p.sessionId, 'The session the file belongs to') })),
    handler: async ({ projectId, path, sessionId }, { projects }) => {
      return projects.files.readTextFile(projectId, path, sessionId)
    },
  }),
  declare('fs.exists', {
    rights: 'everyday',
    // As `fs.readFile`'s: the session's folder is on that machine too (#1209)
    route: project(undefined, (p, q) => ({ ...p, sessionId: q.stripMaybe(p.sessionId, 'The session the files belong to') })),
    handler: async ({ projectId, paths, sessionId }, { projects }) => projects.files.filesExist(projectId, paths, sessionId),
  }),
  declare('fs.move', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, from, toDir }, { projects }) => {
      return projects.files.moveEntry(projectId, from, toDir)
    },
  }),
  declare('fs.importFile', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, toDir, name, dataBase64 }, { projects }) => {
      return projects.files.importFile(projectId, toDir, name, dataBase64)
    },
  }),
  declare('fs.resolve', {
    rights: 'everyday',
    route: { kind: 'noRemote', key: 'projectId' },
    handler: async ({ projectId, path, purpose, sessionId }, { projects }) => {
      return { path: await projects.files.resolveFile(projectId, path, purpose, sessionId) }
    },
  }),
  declare('files.search', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, query, limit }, { projects }) => {
      return projects.files.workspace(projectId).search(query, limit)
    },
  }),
  declare('projects.gitStatus', {
    rights: 'everyday',
    route: project(projectInfo),
    handler: async ({ projectId }, { projects }) => {
      return projects.registry.projectGitStatus(projectId)
    },
  }),
]
