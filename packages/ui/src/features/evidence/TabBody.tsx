import type { ProjectInfo } from '@cc/protocol/client'
import type { PanelTab } from '../../store/store.js'
import { TrustProjectButton } from '../project/TrustCard.jsx'
import { FileTree } from '../files/FileTree.jsx'
import { lazyComponent } from '../../components/lazy.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { GitChanges } from './GitChanges.jsx'
import { CommitHistory } from './CommitHistory.jsx'

const TerminalPane = lazyComponent(() => import('./Terminal.jsx').then((m) => m.TerminalPane))


export function TabBody({
  tab,
  projectId,
  project,
}: {
  tab: PanelTab
  projectId: string
  project: Pick<ProjectInfo, 'path' | 'git' | 'gitUnread' | 'folderMissing' | 'trusted'>
}) {
  const isRepo = !!project.git

  if (tab === 'terminal') return <TerminalPane projectId={projectId} />

  if (tab !== 'files' && project.gitUnread) return <SkeletonLines className="px-3 py-2" label="Loading the git state" testId="evidence-git-loading" />

  if (tab === 'files' || !isRepo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {tab !== 'files' && (project.trusted || project.folderMissing ? (
          <p className="px-3 py-2 text-xs text-ink-faint" data-testid="evidence-not-repo">
            {project.folderMissing ? 'Folder not found' : 'Not a git repository'}
          </p>
        ) : (
          <div className="px-3 py-2 text-xs text-ink-muted" data-testid="evidence-untrusted">
            <p>Trust this project to see its {tab === 'history' ? 'history' : 'changes'}</p>
            <TrustProjectButton projectId={projectId} testId="evidence-trust" className="mt-1.5" />
          </div>
        ))}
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
