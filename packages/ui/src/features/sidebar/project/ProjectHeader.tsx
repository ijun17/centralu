import { useState } from 'react'
import { appKeyOf } from '@cc/core'
import type { ProjectInfo } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useIsProjectSelected } from '../../../store/selectors.js'
import { Tooltip } from '../../../components/primitives.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { DotsIcon } from '../../../components/icons.jsx'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { MachineBadge } from '../../machines/MachineTag.jsx'
import { APP_MIME, PROJECT_MIME, projectItemMime } from '../../../app/reorder.js'
import { usePresence } from '../../../components/presence.js'
import { foldSummary } from '../fold.js'
import { COUNTS_AND_ACTIONS, PROJECT_NAME, projectRow } from '../layout.js'
import { appBlocked, opensRootApp } from '../apps/appBlocked.js'
import { ProjectDetail } from './ProjectDetail.jsx'
import { ProjectFold } from './ProjectFold.jsx'
import { ProjectMenu } from '../menus/ProjectMenu.jsx'
import { contextMenu } from '../../../components/contextMenu.js'
import type { RowMenuAnchor } from '../../../components/RowMenu.jsx'
import { MiniappMark } from '../marks/MiniappMark.jsx'
import { ProjectMarks } from '../marks/ProjectMarks.jsx'
import { FoldSummary } from '../marks/FoldSummary.jsx'

export function ProjectHeader({
  project,
  projectId,
  folded,
  away,
  onScreen,
  onToggleFold,
  sessions,
  rootApp,
  appCount,
  setDeleting,
}: {
  project: ProjectInfo
  projectId: string
  folded: boolean
  away: boolean
  onScreen: boolean
  onToggleFold: () => void
  sessions: SessionSummary[]
  rootApp?: ExternalCatalogApp
  appCount: number
  setDeleting: (deleting: boolean) => void
}) {
  const focusProject = useStore((s) => s.focusProject)
  const projectShown = useIsProjectSelected(projectId)
  const proposalHere = useStore((s) => s.worktreeProposals.some((p) => p.projectId === projectId))
  const [menuAt, setMenuAt] = useState<RowMenuAnchor>(null)
  const openApp = useStore((s) => s.openApp)
  const appShown = useStore(
    (s) =>
      !!rootApp && s.view === 'app' && !!s.focusedApp && appKeyOf(s.focusedApp.projectId, s.focusedApp.appId) === rootApp.key,
  )
  const selected = rootApp ? appShown : projectShown
  const summary = foldSummary(sessions)
  const foldShown = usePresence(summary.length > 0).shown

  return (
    <>
      <project-row
        project={project.name}
        folded={folded}
        selected={onScreen}
        away={away}
        className={projectRow(onScreen)}
        {...contextMenu(setMenuAt)}
        draggable
        onClick={(e) => {
          if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return
          if (e.target instanceof Element && e.target.closest('button, a, input, [role="button"], [role="menu"]')) return
          onToggleFold()
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData(PROJECT_MIME, projectId)
          if (rootApp) {
            e.dataTransfer.setData(APP_MIME, rootApp.key)
            e.dataTransfer.setData(projectItemMime(projectId), projectId)
          }
          e.dataTransfer.effectAllowed = 'move'
        }}
      >
        <ProjectFold name={project.name} folded={folded} onToggle={onToggleFold} />
        <project-name className={PROJECT_NAME}>
          <Tooltip content={<ProjectDetail project={project} appBlocked={rootApp && appBlocked(rootApp)} />} testId={`project-tip-${project.name}`}>
            <button
              type="button"
              className={`cursor-pointer text-left font-medium tracking-tight text-ink decoration-ink-muted underline-offset-2 transition-colors hover:underline ${rootApp ? 'group/name flex min-w-0 items-center gap-1.5' : 'truncate'}`}
              onClick={() => (rootApp ? openApp(projectId, rootApp.appId) : focusProject(projectId))}
              aria-current={selected ? 'page' : undefined}
              aria-label={rootApp ? opensRootApp(project.name, rootApp) : undefined}
              data-testid={`project-header-${project.name}`}
            >
              {rootApp ? <span className="truncate">{project.name}</span> : project.name}
              {rootApp && (
                <span
                  className={`flex shrink-0 self-center transition-colors ${appShown ? 'text-ink' : 'text-ink-faint group-hover/name:text-ink'} ${rootApp.status.runnable ? '' : 'opacity-50'}`}
                  data-testid={`project-app-mark-${project.name}`}
                  data-status={rootApp.info.status}
                >
                  <MiniappMark miniapp={rootApp.info} />
                </span>
              )}
            </button>
          </Tooltip>
          {project.machine && (
            <MachineBadge machine={project.machine} testId={`project-machine-${project.name}`} className="-translate-y-px" />
          )}
        </project-name>

        <ProjectMarks project={project} />
        <span className={COUNTS_AND_ACTIONS}>
          {foldShown && <FoldSummary name={project.name} counts={summary} />}
          <IconButton
            label={`Actions for ${project.name}`}
            onClick={(e) => {
              const el = e.currentTarget
              setMenuAt((at) => (at ? null : el))
            }}
            testId={`project-menu-${project.name}`}
            anchor={{
              as: 'project-actions',
              className: `shrink-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${
                menuAt || proposalHere ? 'opacity-100' : 'opacity-0'
              } ${proposalHere ? 'breathe rounded-md text-ink' : ''}`,
              'data-testid': `project-actions-${project.name}`,
              'data-worktree-proposal': proposalHere ? 'true' : undefined,
            }}
          >
            <DotsIcon size={14} />
          </IconButton>
        </span>
      </project-row>
      <ProjectMenu
        open={!!menuAt}
        project={project}
        anchorEl={menuAt}
        onClose={() => setMenuAt(null)}
        appCount={appCount}
        onDelete={() => setDeleting(true)}
      />
    </>
  )
}
