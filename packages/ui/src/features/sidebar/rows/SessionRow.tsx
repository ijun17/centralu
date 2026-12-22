import type { ReactNode } from 'react'
import { SESSION_MIME, projectItemMime, siblingsMime } from '../reorder.js'
import { INDENT, GUIDE } from '../layout.js'
import { useDropLine, dropLine } from '../dragDrop.js'

export function SessionRow({
  id,
  projectId,
  parentId,
  onReorder,
  draggable,
  nested,
  level,
  children,
}: {
  id: string
  projectId: string
  parentId: string | null
  onReorder: (draggedId: string, before: boolean) => void
  draggable: boolean
  nested?: boolean | number
  level: keyof typeof INDENT
  children: ReactNode
}) {
  const drop = useDropLine(siblingsMime(parentId), onReorder)
  return (
    <li
      data-nested={nested === true ? true : typeof nested === 'number' && nested > 0 ? nested : undefined}
      data-level={level}
      className={`group/row relative ${INDENT[level]} ${level > 1 ? GUIDE : ''} ${dropLine(drop.edge)}`}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, id)
        e.dataTransfer.setData(projectItemMime(projectId), projectId)
        e.dataTransfer.setData(siblingsMime(parentId), id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      {...drop.handlers}
    >
      <div className="relative pr-1.5">{children}</div>
    </li>
  )
}
