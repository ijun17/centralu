import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { layoutTag, type LayoutElement } from '@cc/protocol/sidebar-layout'
import { Popover } from '../../../components/Popover.jsx'
import { Tooltip } from '../../../components/primitives.jsx'
import { useDropLine, dropLine } from '../dragDrop.js'
import { appBlocked } from '../apps/appBlocked.js'
import { ProjectDetail } from '../project/ProjectDetail.jsx'
import { menuAtPointer } from '../menus/RowMenu.jsx'
import { foldKeys } from '../rows/groupFold.js'
import { drawTag, factAttributes } from './drawTag.js'
import { endRenaming, hold, RowContext, startRenaming, useHeldUi, useRenamingHere, useRow } from './held.js'
import { foldWords, usePlace, type DrawnProject, type DrawnThing } from './things.jsx'
import { HeldNameInput } from './HeldNameInput.jsx'

function useNameIsSeen(row: RefObject<HTMLElement | null>, renaming: boolean): boolean {
  const [seen, setSeen] = useState(true)
  useLayoutEffect(() => {
    if (!renaming) return
    const name = row.current?.querySelector<HTMLElement>(layoutTag('name'))
    const look = () => setSeen(!!name && name.offsetWidth > 0 && name.offsetHeight > 0)
    look()
    if (!name) return
    const watch = new ResizeObserver(look)
    watch.observe(name)
    return () => watch.disconnect()
  }, [row, renaming])
  return seen
}

type RowProps = { node: LayoutElement; children: ReactNode }

export function DrawnRow(props: RowProps) {
  const { thing } = usePlace()
  return thing && <RowOf {...props} thing={thing} />
}

function RowOf({ node, children, thing }: RowProps & { thing: DrawnThing }) {
  const presser = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLElement | null>(null)
  const press = node.pressFolds ? () => thing.setFolded(!thing.folded) : thing.open
  const sessionId = thing.kind === 'session' ? thing.session.id : null
  const isPlaces = thing.kind === 'project' && thing.isPlaces
  const { row, renaming } = useRenamingHere(sessionId)
  const nameIsSeen = useNameIsSeen(box, renaming)
  const inRow = useMemo(() => ({ id: row, pressFolds: node.pressFolds, renamesInName: renaming && nameIsSeen }), [row, node.pressFolds, renaming, nameIsSeen])
  const drop = useDropLine(thing.kind === 'session' ? (thing.drop?.mime ?? null) : null, (dragged, before) => thing.drop?.take(dragged, before))
  useLayoutEffect(() => {
    if (useHeldUi.getState().focused === thing.key && document.activeElement === document.body) presser.current?.focus({ preventScroll: true })
  }, [thing.key])

  const nested = (e: MouseEvent) => {
    const inside = e.target instanceof Element ? e.target.closest('button, a, input, [role="menu"]') : null
    return !(e.target instanceof Node && e.currentTarget.contains(e.target)) || (inside !== null && inside !== presser.current)
  }
  return drawTag(
    node,
    {
      ...factAttributes(thing),
      ...drop.handlers,
      ref: box,
      className: dropLine(drop.edge),
      draggable: !renaming && !isPlaces,
      onClick: (e) => {
        if (!nested(e)) press()
      },
      onDoubleClick: (e) => {
        if (sessionId && !nested(e)) startRenaming(sessionId, row)
      },
      onContextMenu: thing.kind === 'miniapp' || isPlaces ? undefined : menuAtPointer((anchor) => hold({ menu: { of: thing.kind === 'session' ? 'session' : 'project', id: sessionId ?? thing.key.slice('project:'.length), row, anchor } })),
      onDragStart: (e) => {
        thing.drag(e.dataTransfer)
        e.dataTransfer.effectAllowed = 'move'
      },
      'data-testid': `drawn-${thing.key}`,
    },
    !renaming && (
      <button
        ref={presser}
        type="button"
        className="pointer-events-none absolute inset-0 rounded-md focus-visible:-outline-offset-1"
        aria-label={node.pressFolds ? foldWords(thing) : thing.spoken}
        aria-current={thing.onScreen && !node.pressFolds ? 'page' : undefined}
        aria-expanded={thing.holds > 0 ? !thing.folded : undefined}
        onKeyDown={foldKeys(thing.holds > 0, thing.folded, thing.setFolded)}
        onFocus={() => hold({ focused: thing.key })}
        onBlur={() => hold({ focused: null })}
      />
    ),
    <RowContext value={inRow}>{children}</RowContext>,
    renaming && sessionId && !nameIsSeen && (
      <Popover open anchor={box} onClose={endRenaming} testId="rename-popover">
        <NameOnItsOwn id={sessionId} name={thing.name} />
      </Popover>
    ),
  )
}

function NameOnItsOwn(named: { id: string; name: string }) {
  const [placed, setPlaced] = useState(false)
  useEffect(() => setPlaced(true), [])
  return placed && <HeldNameInput {...named} />
}

export function ProjectName({ thing }: { thing: DrawnProject }) {
  const { pressFolds } = useRow()
  return (
    <Tooltip content={<ProjectDetail project={thing.project} appBlocked={thing.rootApp && appBlocked(thing.rootApp)} />} testId={`project-tip-${thing.name}`} className="block min-w-0">
      {pressFolds ? (
        <button type="button" className="block max-w-full cursor-pointer truncate text-left decoration-ink-muted underline-offset-2 hover:underline" onClick={thing.open} aria-current={thing.onScreen ? 'page' : undefined} aria-label={thing.spoken}>
          {thing.name}
        </button>
      ) : (
        <span className="block truncate" aria-hidden>
          {thing.name}
        </span>
      )}
    </Tooltip>
  )
}
