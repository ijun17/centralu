import type { ReactNode } from 'react'
import { SESSION_MIME, projectItemMime, siblingsMime } from '../../../app/reorder.js'
import { groupRow, pressBeside, type RowLevel } from '../layout.js'
import { contextMenu, type MenuPoint } from '../../../components/contextMenu.js'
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
  children: ReactNode
}) {
  const drop = useDropLine(siblingsMime(parentId), onReorder)
  return (
    <li
      data-nested={nested === true ? true : typeof nested === 'number' && nested > 0 ? nested : undefined}
      data-level={level}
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
      {children}
    </li>
  )
}
