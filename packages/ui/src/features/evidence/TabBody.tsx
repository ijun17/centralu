import type { PanelTab } from '../../store/store.js'
import { FileTree } from '../files/FileTree.jsx'
import { lazyComponent } from '../../components/lazy.jsx'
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
  project: { git?: { denied?: boolean } | null }
}) {
  const isRepo = !!project.git

  if (tab === 'terminal') return <TerminalPane projectId={projectId} />

  if (tab === 'files' || !isRepo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {tab !== 'files' && !isRepo && (
          <p className="px-3 py-2 text-xs text-ink-faint" data-testid="evidence-not-repo">
            Not a git repository
          </p>
        )}
        <FileTree projectId={projectId} />
      </div>
    )
  }

  if (tab === 'history') return <CommitHistory projectId={projectId} />

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <GitChanges projectId={projectId} denied={project.git?.denied} />
    </div>
  )
}
