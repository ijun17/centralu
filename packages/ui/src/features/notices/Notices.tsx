import { useEffect, useState } from 'react'
import { gridSessionIds } from '@cc/core'
import { projectScreenSessions, useStore } from '../../store/store.js'
import { isOnScreen } from '../../app/onscreen.js'
import { PEEK_MS } from '../inbox/InboxPill.jsx'

export function Notices() {
  const notices = useStore((s) => s.notices)
  const dismiss = useStore((s) => s.dismissNotices)
  const view = useStore((s) => s.view)
  const appFocused = useStore((s) => s.appFocused)
  const focusedSessionId = useStore((s) => s.focusedSessionId)
  const assistantId = useStore((s) => s.assistantId)
  const gridSessions = useStore((s) => gridSessionIds(s.gridPanels).join(' '))
  const projectScreen = useStore((s) => projectScreenSessions(s).join(' '))

  const sessions = useStore((s) => s.sessions)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const now = Date.now()
    const due = notices.filter((n) => n.kind === 'done' && now - n.at < PEEK_MS).map((n) => n.at + PEEK_MS - now)
    if (due.length === 0) return
    const t = setTimeout(() => setTick((x) => x + 1), Math.min(...due) + 20)
    return () => clearTimeout(t)
  }, [notices, tick])
  useEffect(() => {
    const now = Date.now()
    const onScreen = (id: string) =>
      appFocused &&
      isOnScreen(view, id, {
        focusedSessionId,
        assistantId,
        gridSessions: gridSessions ? gridSessions.split(' ') : [],
        projectScreen: projectScreen ? projectScreen.split(' ') : [],
      })
    dismiss(
      notices
        .filter((n) => {
          const s = sessions[n.sessionId]
          if (!s) return true
          switch (n.kind) {
            case 'done':
              return now - n.at >= PEEK_MS && onScreen(n.sessionId)
            case 'approval':
            case 'agent_start':
              return s.state !== 'waiting_approval'
            case 'question':
              return s.pendingQuestions.length === 0
            case 'error':
              return s.state !== 'error'
          }
        })
        .map((n) => n.sessionId),
    )
  }, [notices, sessions, tick, appFocused, view, focusedSessionId, assistantId, gridSessions, projectScreen, dismiss])

  return null
}
