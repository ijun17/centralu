import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { LayoutElement, LayoutNode } from '@cc/protocol/sidebar-layout'
import { Popover } from '../../../components/Popover.jsx'
import { Tooltip } from '../../../components/primitives.jsx'
import { useDropLine, dropLine } from '../dragDrop.js'
import { ProjectDetail } from '../project/ProjectDetail.jsx'
import { menuAtPointer } from '../menus/RowMenu.jsx'
import { foldKeys } from '../rows/groupFold.js'
import { drawTag, factAttributes } from './drawTag.js'
import { endRenaming, hold, RowContext, startRenaming, useHeldUi, useNameOpens, useRenamingHere } from './held.js'
import { foldWords, usePlace, type DrawnProject, type DrawnThing } from './things.jsx'
import { HeldNameInput } from './HeldNameInput.jsx'

const holdsPart = (nodes: readonly LayoutNode[], name: LayoutElement['name']): boolean =>
  nodes.some((node) => node.kind === 'element' && (node.name === name || holdsPart(node.inside, name)))

type RowProps = { node: LayoutElement; children: ReactNode }

export function DrawnRow(props: RowProps) {
  const { thing } = usePlace()
  return thing && <RowOf {...props} thing={thing} />
}

function RowOf({ node, children, thing }: RowProps & { thing: DrawnThing }) {
  const presser = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLElement | null>(null)
  const foldsBothWays = node.pressFolds && holdsPart(node.inside, 'arrow')
  const press = node.pressFolds ? () => thing.setFolded(!thing.folded) : thing.open
  const sessionId = thing.kind === 'session' ? thing.session.id : null
  const isPlaces = thing.kind === 'project' && thing.isPlaces
  const { row, renaming } = useRenamingHere(sessionId)
  const inRow = useMemo(() => ({ id: row, nameOpens: node.pressFolds }), [row, node.pressFolds])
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
    !foldsBothWays && !renaming && (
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
    renaming && sessionId && !holdsPart(node.inside, 'name') && (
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
  const opens = useNameOpens()
  return (
    <Tooltip content={<ProjectDetail project={thing.project} />} testId={`project-tip-${thing.name}`} className="block min-w-0">
      {opens ? (
        <button type="button" className="block max-w-full cursor-pointer truncate text-left decoration-ink-muted underline-offset-2 hover:underline" onClick={thing.open} aria-current={thing.onScreen ? 'page' : undefined}>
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
