import type { ProjectInfo } from '@cc/protocol/client'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { TrustProjectButton } from '../project/TrustCard.jsx'

export function NoGit({ project, of }: { project: Pick<ProjectInfo, 'id' | 'gitUnread' | 'folderMissing' | 'trusted'>; of: 'changes' | 'history' | 'branches' }) {
  if (project.gitUnread) return <SkeletonLines className="px-3 py-2" label="Loading the git state" testId="evidence-git-loading" />
  if (project.trusted || project.folderMissing) {
    return (
      <p className="px-3 py-2 text-xs text-ink-faint" data-testid="evidence-not-repo">
        {project.folderMissing ? 'Folder not found' : 'Not a git repository'}
      </p>
    )
  }
  return (
    <div className="px-3 py-2 text-xs text-ink-muted" data-testid="evidence-untrusted">
      <p>Trust this project to see its {of}</p>
      <TrustProjectButton projectId={project.id} testId="evidence-trust" className="mt-1.5" />
    </div>
  )
}
