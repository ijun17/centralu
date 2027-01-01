import type { ProjectInfo } from '@cc/protocol/client'
import type { PanelTab } from '../../store/store.js'
import { FileTree } from '../files/FileTree.jsx'
import { lazyComponent } from '../../components/lazy.jsx'
import { GitChanges } from './GitChanges.jsx'
import { CommitHistory } from './CommitHistory.jsx'
import { NoGit } from './NoGit.jsx'

const TerminalPane = lazyComponent(() => import('./Terminal.jsx').then((m) => m.TerminalPane))


export function TabBody({
  tab,
  projectId,
  project,
}: {
  tab: PanelTab
  projectId: string
  project: Pick<ProjectInfo, 'id' | 'path' | 'git' | 'gitUnread' | 'folderMissing' | 'trusted'>
}) {
  if (tab === 'terminal') return <TerminalPane projectId={projectId} />

  const noGit = tab !== 'files' && !project.git && <NoGit project={project} of={tab === 'history' ? 'history' : 'changes'} />
  if (noGit && project.gitUnread) return noGit

  if (tab === 'files' || noGit) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {noGit}
        <FileTree key={project.path} projectId={projectId} />
      </div>
    )
  }

  if (tab === 'history') return <CommitHistory key={project.path} projectId={projectId} />

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <GitChanges key={project.path} projectId={projectId} denied={project.git?.denied} />
    </div>
  )
}
