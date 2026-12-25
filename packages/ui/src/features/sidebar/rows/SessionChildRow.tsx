import type { ReactNode } from 'react'
import { isMirrored, sessionLook, type SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { SESSION_MIME } from '../reorder.js'
import { groupRow, pressBeside, rowButton } from '../layout.js'
import { contextMenu, type MenuPoint } from '../../../components/contextMenu.js'
import { ToolMark } from '../marks/ToolMark.jsx'

export function SessionChildRow({
  s,
  testId,
  actions,
  onMenu,
}: {
  s: SessionSummary
  testId: string
  actions: ReactNode
  onMenu: (at: MenuPoint) => void
}) {
  const selected = useSelectedSessionId()
  const focused = selected === s.id
  const open = () => useStore.getState().focusSession(s.id)
  return (
    <li
      data-level={1}
      className={`group/row ${groupRow(1, focused)}`}
      draggable
      onClick={pressBeside(open)}
      {...contextMenu(onMenu)}
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, s.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <button
        type="button"
        onClick={open}
        data-testid={testId}
        aria-current={focused ? 'page' : undefined}
        className={rowButton}
      >
        <SessionMarkName s={s} />
      </button>
      {actions}
    </li>
  )
}

type Marked = { s: SessionSummary; background?: { tasks: SessionSummary['backgroundTasks']; testId: string } }

export function SessionMark({ s, background }: Marked) {
  const machines = useStore((st) => st.machines)
  return (
    <ToolMark
      tool={s.tool}
      state={s.state}
      look={sessionLook(s)}
      asleep={!s.live && !isMirrored(s, machines)}
      interruption={s.interruption ?? null}
      background={background}
    />
  )
}

export function SessionMarkName(marked: Marked) {
  return (
    <>
      <SessionMark {...marked} />
      <span className="truncate">{marked.s.name}</span>
    </>
  )
}
