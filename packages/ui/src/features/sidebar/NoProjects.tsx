import { useStore } from '../../store/store.js'
import { EmptyState } from '../../components/EmptyState.jsx'
import { GROUP_END, INDENT, ROW_PAD } from './layout.js'

export function NoProjects() {
  const listed = useStore((s) => s.workspaceReady)
  if (!listed) return <SidebarSkeleton />
  return (
    <EmptyState size="sm" className="cc-fade px-4 py-6">
      No projects yet.
      <br />
      Start with the buttons beside <span className="text-ink-muted">Projects</span> above: an existing folder or a
      new mini app.
    </EmptyState>
  )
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
        <div key={i} className={`${INDENT[1]} ${GROUP_END}`}>
          <div className="flex h-7.25 items-center pl-7.5">
            <div className="h-3 w-1/3 animate-pulse rounded-md bg-surface-hover/50" />
          </div>
          {[0, 1].map((r) => (
            <div key={r} className={`flex h-6.75 items-center gap-2 ${ROW_PAD}`}>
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
