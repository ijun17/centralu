import { useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react'
import type { LayoutElement, LayoutNode } from '@cc/protocol/client'
import { Popover } from '../../../components/Popover.jsx'
import { Tooltip } from '../../../components/primitives.jsx'
import { useDropLine, dropLine } from '../dragDrop.js'
import { ProjectDetail } from '../project/ProjectDetail.jsx'
import { foldKeys } from '../rows/groupFold.js'
import { DrawnNodes, drawTag, factAttributes } from './DrawnNodes.jsx'
import { endRenaming, hold, RowContext, startRenaming, useHeldUi, useRenamingHere } from './held.js'
import { usePlace, type DrawnProject, type DrawnThing } from './things.jsx'
import { HeldNameInput } from './RowParts.jsx'

const holdsPart = (nodes: readonly LayoutNode[], name: LayoutElement['name']): boolean =>
  nodes.some((node) => node.kind === 'element' && (node.name === name || holdsPart(node.inside, name)))

export function DrawnRow({ node }: { node: LayoutElement }) {
  const { thing } = usePlace()
  return thing && <RowOf node={node} thing={thing} />
}

function RowOf({ node, thing }: { node: LayoutElement; thing: DrawnThing }) {
  const presser = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLElement | null>(null)
  const foldsBothWays = node.pressFolds && holdsPart(node.inside, 'arrow')
  const press = node.pressFolds ? () => thing.setFolded(!thing.folded) : thing.open
  const sessionId = thing.kind === 'session' ? thing.session.id : null
  const { row, renaming } = useRenamingHere(sessionId)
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
      draggable: !renaming,
      onClick: (e) => {
        if (!nested(e)) press()
      },
      onDoubleClick: (e) => {
        if (sessionId && !nested(e)) startRenaming(sessionId, row)
      },
      onContextMenu: (e) => {
        if (thing.kind === 'miniapp' || !e.currentTarget.contains(e.target instanceof Node ? e.target : null)) return
        e.preventDefault()
        hold({ menu: { of: thing.kind, id: thing.kind === 'session' ? thing.session.id : thing.key.slice('project:'.length), row, anchor: { x: e.clientX, y: e.clientY } } })
      },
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
        aria-label={thing.name}
        aria-current={thing.selected ? 'page' : undefined}
        aria-expanded={thing.holds > 0 ? !thing.folded : undefined}
        onKeyDown={foldKeys(thing.holds > 0, thing.folded, thing.setFolded)}
        onFocus={() => hold({ focused: thing.key })}
        onBlur={(e) => {
          if (e.currentTarget.isConnected) hold({ focused: null })
        }}
      />
    ),
    <RowContext value={row}>
      <DrawnNodes nodes={node.inside} />
    </RowContext>,
    renaming && sessionId && !holdsPart(node.inside, 'name') && (
      <Popover open anchor={box} onClose={endRenaming} testId="rename-popover">
        <NameOnItsOwn id={sessionId} name={thing.name} />
      </Popover>
    ),
  )
}

function NameOnItsOwn(named: { id: string; name: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.querySelector('input')?.focus(), [])
  return (
    <div ref={box}>
      <HeldNameInput {...named} />
    </div>
  )
}

export function ProjectName({ thing }: { thing: DrawnProject }) {
  return (
    <Tooltip content={<ProjectDetail project={thing.project} />} testId={`project-tip-${thing.name}`} className="block min-w-0">
      <button type="button" className="block max-w-full cursor-pointer truncate text-left decoration-ink-muted underline-offset-2 hover:underline" onClick={thing.open} aria-current={thing.selected ? 'page' : undefined}>
        {thing.name}
      </button>
    </Tooltip>
  )
}
