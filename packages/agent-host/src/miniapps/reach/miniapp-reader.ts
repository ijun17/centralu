import type { SessionInfo } from '@cc/protocol'
import { gitStatusFiles, gitSummary, type GitFileStatus, type GitSummary } from '../../dev-services/git.js'
import type { Store } from '../../dev-services/store.js'
import { splitQualified } from '../../links/machine-ids.js'
import type { ProjectFiles } from '../../projects/workspace/port.js'
import { ResourceReader } from '../resources/port.js'

export type MiniappReaderDeps = {
  readonly host: {
    listSessions(): SessionInfo[]
    readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
    readonly store: Pick<Store, 'projects' | 'messages' | 'trash'>
  }
  readonly asksPerson: () => ReadonlySet<string>
  readonly gitFor: ProjectFiles['gitFor']
}

export function miniappReader({ host, asksPerson, gitFor }: MiniappReaderDeps): ResourceReader {
  return new ResourceReader({
    sessions: () => host.listSessions(),
    projects: () => host.store.projects.listProjects(),
    projectOf: (sessionId) => {
      if (splitQualified(sessionId)) return null
      const live = host.meta.get(sessionId)
      return live ? live.projectId : (host.store.trash.trashedSession(sessionId)?.record.projectId ?? null)
    },
    messages: (sessionId) => host.store.messages.loadMessages(sessionId, -1),
    asksPerson,
    git: async (projectId) => {
      const project = host.store.projects.listProjects().find((p) => p.id === projectId)
      if (!project) throw new Error('the project of this mini app is gone')
      const git = gitFor(project.id, 'reading its git state', { folder: project.path })
      return gitStatusForMiniapp(await gitSummary(git), () => gitStatusFiles(git))
    },
  })
}

export async function gitStatusForMiniapp(
  summary: GitSummary,
  files: () => Promise<GitFileStatus[]>,
): Promise<{ isRepo: boolean; branch: string | null; changedFiles: number; more?: true; files: GitFileStatus[] }> {
  if (summary.denied) throw new Error("Centralu cannot read this project's folder (the system denied access)")
  if (summary.unknown) throw new Error('git did not answer for this project in time — try again')
  if (!summary.isRepo) return { isRepo: false, branch: null, changedFiles: 0, files: [] }
  return {
    isRepo: true,
    branch: summary.branch,
    changedFiles: summary.changedFiles,
    ...(summary.more ? { more: true as const } : {}),
    files: await files(),
  }
}
