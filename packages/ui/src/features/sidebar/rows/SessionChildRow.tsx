import type { ReactNode } from 'react'
import { isMirrored, sessionLook, type SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { SESSION_MIME } from '../reorder.js'
import { INDENT, ROW_MENU_PAD, rowButton } from '../layout.js'
import { ToolMark } from '../marks/ToolMark.jsx'

export function SessionChildRow({
  s,
  testId,
  actions,
}: {
  s: SessionSummary
  testId: string
  actions?: ReactNode
}) {
  const selected = useSelectedSessionId()
  const focused = selected === s.id
  return (
    <li
      data-level={1}
      className={`group/row relative ${INDENT[1]}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, s.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <button
        type="button"
        onClick={() => useStore.getState().focusSession(s.id)}
        data-testid={testId}
        aria-current={focused ? 'page' : undefined}
        className={rowButton(focused, actions ? ROW_MENU_PAD : 'pr-3')}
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

export function SessionMarkName({ s, background }: Marked) {
  return (
    <>
      <SessionMark s={s} background={background} />
      <span className="truncate">{s.name}</span>
    </>
  )
}
