import type { ProjectInfo } from '@cc/protocol/client'
import { isAway } from '@cc/core'
import { useMachineName } from '../../../store/selectors.js'
import { useStore } from '../../../store/store.js'
import { formatChangedCount, pathText } from '../../../app/format.js'
import { BranchIcon, ChangesIcon } from '../../../components/icons.jsx'
import { SkeletonLines } from '../../../components/Skeleton.jsx'
import { UNTRUSTED_OFF } from '../../project/TrustCard.jsx'

export function ProjectDetail({ project, appBlocked }: { project: ProjectInfo; appBlocked?: string }) {
  const changed = project.git?.changedFiles ?? 0
  const away = useStore((s) => isAway(project, s.machines))
  const machineName = useMachineName(project.machine)
  return (
    <span className="flex min-w-48 flex-col gap-1.5" data-testid={`project-detail-${project.name}`}>
      {away && (
        <span className="text-ink" data-testid={`project-detail-away-${project.name}`}>
          Not connected to {machineName}, so this is what Centralu last heard and may be out of date.
        </span>
      )}
      <span className="font-mono block truncate text-ink-faint">{pathText(project.path)}</span>
      {project.git?.denied ? (
        <span className="text-ink" data-testid="git-denied">
          Folder access permission required — System Settings → Privacy & Security → Files and Folders
        </span>
      ) : project.git?.unknown ? (
        <span className="text-ink-muted">Could not read the branch and changes</span>
      ) : project.git ? (
        <span className={`flex flex-col gap-1 ${away ? 'opacity-60' : ''}`}>
          <span className="flex items-center gap-1.5 text-ink-muted">
            <BranchIcon />
            <span className="font-mono truncate text-ink">{project.git.branch}</span>
          </span>
          <span
            className={`flex items-center gap-1.5 ${changed > 0 ? 'text-ink' : 'text-ink-faint'}`}
            data-testid={`project-detail-changed-${project.name}`}
          >
            <ChangesIcon size={12} />
            {changed > 0 ? (
              <span>
                <span className="readout font-medium">{formatChangedCount(changed, project.git.more)}</span>{' '}
                uncommitted {changed === 1 && !project.git.more ? 'file' : 'files'}
                {away ? ' when last heard' : ''}
              </span>
            ) : (
              <span>No uncommitted changes{away ? ' when last heard' : ''}</span>
            )}
          </span>
        </span>
      ) : project.gitUnread ? (
        <SkeletonLines lines={2} label="Loading the branch and changes" testId="project-detail-git-loading" />
      ) : (
        <span className="text-ink-faint">{project.folderMissing ? 'Folder not found' : project.trusted ? 'Not a git repository' : 'Trust this project to see its branch and changes'}</span>
      )}
      <span className="border-t border-line pt-1.5 text-ink-muted" data-testid={`project-trust-${project.name}`}>
        {project.trusted ? 'Trusted — its mini apps can run' : `Not trusted — ${UNTRUSTED_OFF}`}
      </span>
      {appBlocked && (
        <span className="border-t border-line pt-1.5 text-ink" data-testid={`project-app-status-${project.name}`}>
          {appBlocked}
        </span>
      )}
    </span>
  )
}
