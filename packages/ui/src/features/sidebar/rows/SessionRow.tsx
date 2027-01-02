import { useRef, type ReactNode } from 'react'
import { SESSION_MIME, projectItemMime, siblingsMime } from '../../../app/reorder.js'
import { groupRow, pressBeside, type RowLevel } from '../layout.js'
import { contextMenu, type MenuPoint } from '../../../components/contextMenu.js'
import type { SessionFacts } from '../../../page/facts.js'
import { useOurs } from '../../../page/templates.js'
import { useDropLine, dropLine } from '../dragDrop.js'

export function SessionRow({
  id,
  projectId,
  parentId,
  onPress,
  onMenu,
  onReorder,
  draggable,
  nested,
  level,
  onScreen,
  facts,
  children,
}: {
  id: string
  projectId: string
  parentId: string | null
  onPress: () => void
  onMenu: (at: MenuPoint) => void
  onReorder: (draggedId: string, before: boolean) => void
  draggable: boolean
  nested?: boolean | number
  level: RowLevel
  onScreen: boolean
  facts: SessionFacts & { starred: boolean; folded: boolean }
  children: ReactNode
}) {
  const drop = useDropLine(siblingsMime(parentId), onReorder)
  const ref = useRef<HTMLElement>(null)
  const ours = useOurs(ref)
  return (
    <session-row
      ref={ref}
      role="listitem"
      {...facts}
      level={level}
      selected={onScreen}
      data-nested={nested === true ? 'true' : typeof nested === 'number' && nested > 0 ? nested : undefined}
      className={`group/row ${groupRow(level, onScreen)} ${dropLine(drop.edge, 'after:left-1.5')}`}
      draggable={draggable}
      onClick={pressBeside(onPress)}
      {...contextMenu(onMenu)}
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, id)
        e.dataTransfer.setData(projectItemMime(projectId), projectId)
        e.dataTransfer.setData(siblingsMime(parentId), id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      {...drop.handlers}
    >
      {ours && children}
    </session-row>
  )
}
