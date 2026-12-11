import type { ReactNode } from 'react'
import { isMirrored, isUnread, type SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { useSelectedSessionId } from '../../../store/selectors.js'
import { SESSION_MIME } from '../reorder.js'
import { INDENT, GUIDE, ROW_MENU_PAD, rowButton } from '../layout.js'
import { ToolMark } from '../marks/ToolMark.jsx'

/**
 * A session row under something that is not a project (the Assistant's children, a user-folder app's sessions), in a
 * project session row's look (`SessionListRow`): dragged onto the grid like any session, lit while it is the open one.
 * `actions` stand at its right end, shown on hover (the Assistant child's ⋯ menu).
 */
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
  const unread = isUnread(s)
  return (
    <li
      data-level={2}
      className={`group/row relative ${INDENT[2]} pr-1.5 ${GUIDE}`}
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
        data-unread={(unread && !focused) || undefined}
        className={rowButton(focused, actions ? ROW_MENU_PAD : 'pr-3')}
      >
        <SessionMarkName s={s} focused={focused} />
      </button>
      {actions}
    </li>
  )
}

/** A session row's mark (the letter is the tool, the border the state) and its name, bright while unread and not open */
export function SessionMarkName({ s, focused, background }: { s: SessionSummary; focused: boolean; background?: { tasks: SessionSummary['backgroundTasks']; testId: string } }) {
  const machines = useStore((st) => st.machines)
  const unread = isUnread(s)
  return (
    <>
      <ToolMark
        tool={s.tool}
        state={s.state}
        asleep={!s.live && !isMirrored(s, machines)}
        interruption={s.interruption ?? null}
        openQuestions={s.pendingQuestions.length}
        unread={unread}
        background={background}
      />
      <span className={`truncate ${unread && !focused ? 'text-ink' : ''}`}>{s.name}</span>
    </>
  )
}
