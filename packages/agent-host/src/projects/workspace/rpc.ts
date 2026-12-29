import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionProjects } from '../port.js'
import { project, projectInfo } from '../../links/routes.js'

type WorkspaceContext = { readonly projects: Pick<SessionProjects, 'files'> & { readonly registry: Pick<SessionProjects['registry'], 'projectGitStatus'> } }

export const DECLARATIONS: readonly Declaration<WorkspaceContext>[] = [
  declare('git.status', {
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
      return { watched: projects.files.watchDirs(projectId, paths, ctx?.client) }
    },
  }),
  declare('fs.readFile', {
    rights: 'everyday',
    route: project(undefined, (p, q) => ({ ...p, sessionId: q.stripMaybe(p.sessionId, 'The session the file belongs to') })),
    handler: async ({ projectId, path, sessionId }, { projects }) => {
      return projects.files.readTextFile(projectId, path, sessionId)
    },
  }),
  declare('fs.exists', {
    rights: 'everyday',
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
    route: project(undefined, (p, q) => ({ ...p, sessionId: q.stripMaybe(p.sessionId, 'The session the files belong to') })),
    handler: async ({ projectId, query, limit, sessionId }, { projects }) => projects.files.workspace(projectId, await projects.files.folderOf(projectId, sessionId)).search(query, limit),
  }),
  declare('projects.gitStatus', {
    rights: 'everyday',
    route: project(projectInfo),
    handler: async ({ projectId }, { projects }) => {
      return projects.registry.projectGitStatus(projectId)
    },
  }),
]
