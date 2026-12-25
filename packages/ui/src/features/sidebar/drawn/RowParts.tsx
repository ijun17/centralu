import { useCallback, useLayoutEffect, useRef } from 'react'
import type { LayoutElement } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useProjectMachine } from '../../../store/selectors.js'
import { DotsIcon, ChevronIcon, StopIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { MiniappIcon } from '../../../components/MiniappIcon.jsx'
import { Tooltip } from '../../../components/primitives.jsx'
import { MachineBadge } from '../../machines/MachineTag.jsx'
import { DISCLOSURE_BUTTON, DISCLOSURE_ICON, GUTTER_WIDTH } from '../layout.js'
import { foldSummary } from '../fold.js'
import { FoldSummary } from '../marks/FoldSummary.jsx'
import { ProjectMarks } from '../marks/ProjectMarks.jsx'
import { SessionBadges } from '../marks/SessionBadges.jsx'
import { ProjectDetail } from '../project/ProjectDetail.jsx'
import { AppHint } from '../apps/AppHint.jsx'
import { SessionMark } from '../rows/SessionChildRow.jsx'
import { SessionNameInput } from '../rows/SessionNameInput.jsx'
import { drawTag } from './DrawnNodes.jsx'
import { endRenaming, hold, menuIsOf, toggleMenu, useHeldUi, useRow, type HeldMenu } from './held.js'
import { useLists } from './lists.js'
import { usePlace, type DrawnMiniapp, type DrawnProject, type DrawnSession } from './things.jsx'

type Part = { node: LayoutElement }

export function HeldNameInput({ id, name }: { id: string; name: string }) {
  return (
    <SessionNameInput
      id={id}
      initial={name}
      className="w-full min-w-0 bg-transparent text-ink outline-none"
      draft={useHeldUi.getState().draft}
      onDraft={(draft) => hold({ draft })}
      onDone={(next) => {
        endRenaming()
        if (next && next !== name) void useStore.getState().rename(id, next)
      }}
    />
  )
}

export function Name({ node }: Part) {
  const { thing } = usePlace()
  const row = useRow()
  const renaming = useHeldUi((h) => thing?.kind === 'session' && h.renaming?.id === thing.session.id && h.renaming.row === row)
  if (!thing) return null
  if (thing.kind === 'project') return drawTag(node, {}, <ProjectName thing={thing} />)
  if (thing.kind === 'session' && renaming) return drawTag(node, {}, <HeldNameInput id={thing.session.id} name={thing.name} />)
  return drawTag(node, { 'data-sl-text': '', 'aria-hidden': true }, thing.name)
}

function ProjectName({ thing }: { thing: DrawnProject }) {
  return (
    <Tooltip content={<ProjectDetail project={thing.project} />} testId={`project-tip-${thing.name}`} className="block min-w-0">
      <button type="button" className="block max-w-full cursor-pointer truncate text-left decoration-ink-muted underline-offset-2 hover:underline" onClick={thing.open} aria-current={thing.selected ? 'page' : undefined}>
        {thing.name}
      </button>
    </Tooltip>
  )
}

export function Mark({ node }: Part) {
  const { thing } = usePlace()
  if (thing?.kind === 'session') return drawTag(node, {}, <SessionMark s={thing.session} background={{ tasks: thing.session.backgroundTasks, testId: `background-mark-${thing.session.id}` }} />)
  if (thing?.kind === 'miniapp')
    return drawTag(
      node,
      {},
      <span className={`flex size-[17px] items-center justify-center ${thing.app.status.runnable ? '' : 'opacity-50'}`} title={thing.name}>
        <MiniappIcon miniapp={thing.app.info} />
      </span>,
    )
  return null
}

export function Arrow({ node }: Part) {
  const { thing } = usePlace()
  if (!thing || (thing.kind !== 'project' && thing.holds === 0)) return drawTag(node, {})
  const label = `${thing.folded ? 'Expand' : 'Collapse'} ${thing.name}`
  return drawTag(
    node,
    {},
    <span className={`flex ${GUTTER_WIDTH} justify-center`}>
      <IconButton label={label} onClick={() => thing.setFolded(!thing.folded)} testId={`drawn-fold-${thing.key}`} className={DISCLOSURE_BUTTON}>
        <ChevronIcon open={!thing.folded} size={DISCLOSURE_ICON} />
      </IconButton>
    </span>,
  )
}

export function Badges({ node }: Part) {
  const { thing } = usePlace()
  if (!thing) return null
  return drawTag(node, {}, thing.kind === 'project' ? <ProjectBadges thing={thing} /> : thing.kind === 'session' ? <BadgesOfSession thing={thing} /> : <BadgesOfApp thing={thing} />)
}

function ProjectBadges({ thing }: { thing: DrawnProject }) {
  return (
    <>
      {thing.rootApp && <MiniappIcon miniapp={thing.rootApp} />}
      {thing.project.machine && <MachineBadge machine={thing.project.machine} testId={`project-machine-${thing.name}`} />}
      <ProjectMarks project={thing.project} />
    </>
  )
}

function BadgesOfSession({ thing: { session } }: { thing: DrawnSession }) {
  const blockMachine = useProjectMachine(usePlace().projectId)
  return (
    <>
      {session.machine && session.machine !== blockMachine && <MachineBadge machine={session.machine} testId={`session-machine-${session.id}`} />}
      <SessionBadges s={session} />
    </>
  )
}

function BadgesOfApp({ thing: { app } }: { thing: DrawnMiniapp }) {
  const sessions = useLists((l) => l.ofApp.get(app.key))
  return <AppHint app={app} sessions={sessions ?? NO_SESSIONS} />
}

const NO_SESSIONS: SessionSummary[] = []
export function Counts({ node }: Part) {
  const { projectId, thing } = usePlace()
  const sessions = useLists((l) => l.ofProject.get(projectId ?? ''))
  const counts = foldSummary(sessions ?? NO_SESSIONS)
  return drawTag(node, {}, counts.length > 0 && <FoldSummary name={thing?.name ?? ''} counts={counts} />)
}

export function Actions({ node }: Part) {
  const { thing } = usePlace()
  if (thing?.kind === 'miniapp') return <StopApp node={node} app={thing.app} />
  if (thing?.kind === 'project') return <MenuButton node={node} of="project" id={thing.key.slice('project:'.length)} name={thing.name} />
  return thing && <MenuButton node={node} of="session" id={thing.session.id} name={thing.name} />
}

function MenuButton({ node, of, id, name }: Part & { of: HeldMenu['of']; id: string; name: string }) {
  const row = useRow()
  const open = useHeldUi((h) => menuIsOf(h.menu, of, id))
  const spot = useRef<HTMLButtonElement | null>(null)
  const place = useCallback((el: HTMLSpanElement | null) => void (spot.current = el?.querySelector('button') ?? null), [])
  useLayoutEffect(() => {
    const { menu } = useHeldUi.getState()
    if (spot.current && menuIsOf(menu, of, id) && menu?.anchor instanceof HTMLElement && !menu.anchor.isConnected) hold({ menu: { of, id, row, anchor: spot.current } })
  }, [of, id, row])
  return drawTag(
    node,
    { 'data-sl-open': open ? '' : undefined },
    <span ref={place} className="flex">
      <IconButton label={`Actions for ${name}`} onClick={(e) => toggleMenu(of, id, row, e.currentTarget)} testId={`drawn-menu-${of}-${id}`}>
        <DotsIcon size={14} />
      </IconButton>
    </span>,
  )
}

function StopApp({ node, app }: Part & { app: DrawnMiniapp['app'] }) {
  if (app.info.status !== 'running' || !app.info.busy) return drawTag(node, {})
  return drawTag(
    node,
    { 'data-sl-open': '' },
    <IconButton
      label={`Stop ${app.title}: running ${app.info.busy}. It starts again the next time something needs it`}
      onClick={() => void useStore.getState().stopApp({ key: app.key, appId: app.appId, projectId: app.projectId })}
      testId={`app-stop-${app.key}`}
      align="right"
    >
      <StopIcon />
    </IconButton>,
  )
}
