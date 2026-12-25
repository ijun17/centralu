import { useCallback, useLayoutEffect, useRef } from 'react'
import type { LayoutElement } from '@cc/protocol/sidebar-layout'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useProjectMachine } from '../../../store/selectors.js'
import { DotsIcon, ChevronIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { MachineBadge, NameBadge } from '../../machines/MachineTag.jsx'
import { DISCLOSURE_BUTTON, DISCLOSURE_ICON } from '../layout.js'
import { foldSummary } from '../fold.js'
import { FoldSummary } from '../marks/FoldSummary.jsx'
import { MiniappMark } from '../marks/MiniappMark.jsx'
import { ProjectMarks } from '../marks/ProjectMarks.jsx'
import { SessionBadges } from '../marks/SessionBadges.jsx'
import { AppHint } from '../apps/AppHint.jsx'
import { holdsBusy, StopApp } from '../apps/StopApp.jsx'
import { SessionMark } from '../rows/SessionChildRow.jsx'
import { drawTag } from './drawTag.js'
import { ProjectName } from './DrawnRow.jsx'
import { HeldNameInput } from './HeldNameInput.jsx'
import { hold, menuIsOf, toggleMenu, useHeldUi, useRow, type HeldMenu } from './held.js'
import { useLists } from './lists.js'
import { foldWords, usePlace, type DrawnMiniapp, type DrawnProject, type DrawnSession } from './things.jsx'

type Part = { node: LayoutElement }

export function Name({ node }: Part) {
  const { thing } = usePlace()
  const { renamesInName } = useRow()
  if (!thing) return null
  if (thing.kind === 'project') return drawTag(node, {}, <ProjectName thing={thing} />)
  if (thing.kind === 'session' && renamesInName) return drawTag(node, {}, <HeldNameInput id={thing.session.id} name={thing.name} />)
  return drawTag(node, { 'data-sl-text': '', 'aria-hidden': 'true' }, thing.name)
}

export function Mark({ node }: Part) {
  const { thing } = usePlace()
  if (thing?.kind === 'session') return drawTag(node, {}, <SessionMark s={thing.session} background={{ tasks: thing.session.backgroundTasks, testId: `background-mark-${thing.session.id}` }} />)
  if (thing?.kind === 'miniapp')
    return drawTag(
      node,
      {},
      <span className={thing.app.status.runnable ? '' : 'opacity-50'} title={thing.app.status.reason ?? thing.app.info.description ?? thing.name}>
        <MiniappMark miniapp={thing.app.info} size={17} />
      </span>,
    )
  return null
}

export function Arrow({ node }: Part) {
  const { thing } = usePlace()
  const { pressFolds } = useRow()
  if (!thing || (thing.kind !== 'project' && thing.holds === 0)) return drawTag(node, {})
  const chevron = <ChevronIcon open={!thing.folded} size={DISCLOSURE_ICON} />
  return drawTag(
    node,
    {},
    <span className="flex w-5.5 justify-center">
      {pressFolds ? (
        <span aria-hidden className={`-mx-px flex shrink-0 items-center justify-center text-ink-faint ${DISCLOSURE_BUTTON}`} data-testid={`drawn-fold-${thing.key}`}>
          {chevron}
        </span>
      ) : (
        <IconButton label={foldWords(thing)} onClick={() => thing.setFolded(!thing.folded)} testId={`drawn-fold-${thing.key}`} className={`-mx-px shrink-0 ${DISCLOSURE_BUTTON}`}>
          {chevron}
        </IconButton>
      )}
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
      {thing.rootApp && (
        <span className={thing.rootApp.status.runnable ? '' : 'opacity-50'}>
          <MiniappMark miniapp={thing.rootApp.info} size={16} />
        </span>
      )}
      {thing.project.machine ? (
        <MachineBadge machine={thing.project.machine} testId={`project-machine-${thing.name}`} />
      ) : (
        thing.isPlaces && thing.project.placeOf?.hubName && <NameBadge name={thing.project.placeOf.hubName} testId={`project-machine-${thing.name}`} />
      )}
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
  if (thing?.kind === 'miniapp') return drawTag(node, { 'data-sl-open': holdsBusy(thing.app) ? '' : undefined }, <StopApp app={thing.app} />)
  if (thing?.kind === 'project' && thing.isPlaces) return drawTag(node, {})
  if (thing?.kind === 'project') return <MenuButton node={node} of="project" id={thing.key.slice('project:'.length)} name={thing.name} />
  return thing && <MenuButton node={node} of="session" id={thing.session.id} name={thing.name} />
}

function MenuButton({ node, of, id, name }: Part & { of: HeldMenu['of']; id: string; name: string }) {
  const { id: row } = useRow()
  const proposalHere = useStore((s) => of === 'project' && s.worktreeProposals.some((p) => p.projectId === id))
  const open = useHeldUi((h) => menuIsOf(h.menu, of, id))
  const spot = useRef<HTMLButtonElement | null>(null)
  const place = useCallback((el: HTMLSpanElement | null) => void (spot.current = el?.querySelector('button') ?? null), [])
  useLayoutEffect(() => {
    const { menu } = useHeldUi.getState()
    if (spot.current && menuIsOf(menu, of, id) && menu?.anchor instanceof HTMLElement && !menu.anchor.isConnected) hold({ menu: { of, id, row, anchor: spot.current } })
  }, [of, id, row])
  return drawTag(
    node,
    { 'data-sl-open': open ? '' : undefined, 'data-worktree-proposal': proposalHere ? '' : undefined },
    <span ref={place} className={`flex ${proposalHere ? 'breathe rounded-md text-ink' : ''}`}>
      <IconButton label={`Actions for ${name}`} onClick={(e) => toggleMenu(of, id, row, e.currentTarget)} testId={`drawn-menu-${of}-${id}`}>
        <DotsIcon size={14} />
      </IconButton>
    </span>,
  )
}
