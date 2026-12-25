import { askAgain } from '../../store/retry.js'
import { useStore } from '../../store/store.js'
import { EmptyState } from '../../components/EmptyState.jsx'
import { Fold } from '../../components/Fold.jsx'
import { LoadFailedFold } from '../../components/LoadFailed.jsx'
import { GROUP_END, ROW_PAD, rowStart } from './layout.js'

export function NoProjects() {
  const listed = useStore((s) => s.workspaceReady)
  const failed = useStore((s) => s.firstReadFailed !== null)
  if (!listed)
    return (
      <Fold open={!failed}>
        <SidebarSkeleton />
      </Fold>
    )
  return (
    <EmptyState size="sm" className="cc-fade whitespace-normal px-4 py-6">
      No projects yet.
      <br />
      Add a folder, or ask the Assistant for a new mini app.
    </EmptyState>
  )
}

export function FirstReadFailed({ here = true }: { here?: boolean }) {
  const failed = useStore((s) => s.firstReadFailed)
  return <LoadFailedFold what="the projects and sessions" error={here ? failed : null} onRetry={askAgain} className="whitespace-normal break-words px-4 py-2" testId="first-read-failed" />
}

function SidebarSkeleton() {
  return (
    <div
      className="cc-skeleton px-2 pt-px"
      role="status"
      aria-label="Loading projects"
      data-testid="sidebar-skeleton"
    >
      {[0, 1].map((i) => (
        <div key={i} className={GROUP_END}>
          <div className="flex h-7.25 items-center pl-7.5">
            <div className="h-3 w-1/3 animate-pulse rounded-md bg-surface-hover/50" />
          </div>
          {[0, 1].map((r) => (
            <div key={r} className={`flex h-6.75 items-center gap-2 ${rowStart(1)} ${ROW_PAD}`}>
              <div className="size-[17px] shrink-0 animate-pulse rounded-md bg-surface-hover/50" />
              <div
                className="h-2.5 animate-pulse rounded-md bg-surface-hover/50"
                style={{ width: r === 0 ? '58%' : '44%' }}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
