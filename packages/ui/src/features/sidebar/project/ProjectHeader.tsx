import { useRef, useState } from 'react'
import { appKeyOf } from '@cc/core'
import type { ProjectInfo } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useIsProjectSelected } from '../../../store/selectors.js'
import { Tooltip } from '../../../components/primitives.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { AppIcon, ChevronIcon, DotsIcon } from '../../../components/icons.jsx'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { MachineBadge } from '../../machines/MachineTag.jsx'
import { APP_MIME, PROJECT_MIME, projectItemMime } from '../reorder.js'
import { usePresence } from '../../../components/presence.js'
import { foldSummary } from '../fold.js'
import { GUTTER_WIDTH, DISCLOSURE_BUTTON, DISCLOSURE_ICON } from '../layout.js'
import { ProjectDetail } from './ProjectDetail.jsx'
import { ProjectMenu } from '../menus/ProjectMenu.jsx'
import { ProjectMarks } from '../marks/ProjectMarks.jsx'
import { FoldSummary } from '../marks/FoldSummary.jsx'

export function ProjectHeader({
  project,
  projectId,
  folded,
  onToggleFold,
  sessions,
  rootApp,
  appCount,
  setDeleting,
}: {
  project: ProjectInfo
  projectId: string
  folded: boolean
  onToggleFold: () => void
  sessions: SessionSummary[]
  rootApp?: ExternalCatalogApp
  appCount: number
  setDeleting: (deleting: boolean) => void
}) {
  const focusProject = useStore((s) => s.focusProject)
  const openNewSession = useStore((s) => s.openNewSession)
  const startSessionNow = useStore((s) => s.startSessionNow)
  const projectShown = useIsProjectSelected(projectId)
  const proposalHere = useStore((s) => s.worktreeProposals.some((p) => p.projectId === projectId))
  const [menuOpen, setMenuOpen] = useState(false)
  const setProjectTrusted = useStore((s) => s.setProjectTrusted)
  const menuAnchor = useRef<HTMLSpanElement>(null)
  const openApp = useStore((s) => s.openApp)
  const askTrust = useStore((s) => s.askTrust)
  const appShown = useStore(
    (s) =>
      !!rootApp && s.view === 'app' && !!s.focusedApp && appKeyOf(s.focusedApp.projectId, s.focusedApp.appId, s.focusedApp.machine) === rootApp.key,
  )
  const selected = rootApp ? appShown : projectShown
  const appBlocked = rootApp && !rootApp.status.runnable && rootApp.status.reason ? `${rootApp.status.label}: ${rootApp.status.reason}` : undefined
  const summary = foldSummary(sessions)
  const foldShown = usePresence(summary.length > 0).shown

  return (
    <>
      <header
        className={`group -my-1.5 flex cursor-pointer items-center gap-2 py-1.5 pl-1 pr-3 transition-colors ${
          selected
            ? 'bg-surface-hover/40 [&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))]:bg-surface-hover/50'
            : '[&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))]:bg-surface-hover/25'
        } [&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))_[data-fold-trigger]_button]:text-ink`}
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
        <span data-fold-trigger className={`-my-1 -mr-2 flex ${GUTTER_WIDTH} shrink-0 justify-center self-center`}>
          <IconButton
            label={folded ? `Expand ${project.name}` : `Collapse ${project.name}`}
            onClick={onToggleFold}
            testId={`project-fold-${project.name}`}
            className={DISCLOSURE_BUTTON}
          >
            <ChevronIcon open={!folded} size={DISCLOSURE_ICON} />
          </IconButton>
        </span>
        <span className="flex min-w-0 items-baseline gap-1">
          <Tooltip content={<ProjectDetail project={project} appBlocked={appBlocked} />} testId={`project-tip-${project.name}`}>
            <button
              type="button"
              className={`cursor-pointer text-left text-md font-medium tracking-tight text-ink decoration-ink-muted underline-offset-2 transition-colors hover:underline ${rootApp ? 'group/name flex min-w-0 items-center gap-1' : 'truncate'}`}
              onClick={() => (rootApp ? openApp(projectId, rootApp.appId) : focusProject(projectId))}
              aria-current={selected ? 'page' : undefined}
              aria-label={rootApp ? `${project.name} — open the app${appBlocked ? ` — ${appBlocked.charAt(0).toLowerCase()}${appBlocked.slice(1)}` : ''}` : undefined}
              data-testid={`project-header-${project.name}`}
            >
              {rootApp ? <span className="truncate">{project.name}</span> : project.name}
              {rootApp && (
                <span
                  className={`flex shrink-0 self-center transition-colors ${appShown ? 'text-ink' : 'text-ink-faint group-hover/name:text-ink'} ${rootApp.status.runnable ? '' : 'opacity-50'}`}
                  data-testid={`project-app-mark-${project.name}`}
                  data-status={rootApp.info.status}
                >
                  <AppIcon />
                </span>
              )}
            </button>
          </Tooltip>
          {project.machine && (
            <MachineBadge machine={project.machine} testId={`project-machine-${project.name}`} className="-translate-y-px" />
          )}
        </span>

        <ProjectMarks project={project} />
        {foldShown && <FoldSummary name={project.name} counts={summary} />}
        <span
          ref={menuAnchor}
          className={`-my-1 shrink-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${
            foldShown ? '' : 'ml-auto'
          } ${
            menuOpen || proposalHere ? 'opacity-100' : 'opacity-0'
          } ${proposalHere ? 'breathe rounded-md text-ink' : ''}`}
          data-testid={`project-actions-${project.name}`}
          data-worktree-proposal={proposalHere || undefined}
        >
          <button
            type="button"
            aria-label={`Actions for ${project.name}`}
            onClick={() => setMenuOpen((v) => !v)}
            data-testid={`project-menu-${project.name}`}
            className="flex items-center justify-center rounded-md p-1 text-ink-faint transition-colors hover:bg-surface-hover/60 hover:text-ink"
          >
            <DotsIcon size={14} />
          </button>
        </span>
      </header>
      <ProjectMenu
        open={menuOpen}
        project={project}
        anchorEl={menuAnchor.current}
        onClose={() => setMenuOpen(false)}
        onNewSession={() => (proposalHere ? openNewSession(projectId) : void startSessionNow(projectId))}
        onToggleTrust={() => (!project.trusted && appCount > 0 ? askTrust(projectId) : void setProjectTrusted(projectId, !project.trusted))}
        trustListsApps={!project.trusted && appCount > 0}
        onDelete={() => setDeleting(true)}
      />
    </>
  )
}
