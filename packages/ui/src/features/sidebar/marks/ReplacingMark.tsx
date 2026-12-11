import { Pill } from '../../../components/Pill.jsx'
import { useHeld, usePresence } from '../../../components/presence.js'
import { useStore } from '../../../store/store.js'

/**
 * "Handing off…" or "Resetting…" from the person's confirm until the call ends (#2786): the host answers after the archive,
 * which may take seconds, and a row with no mark meanwhile read as a click that did nothing. It fades in and out (§9)
 */
export function ReplacingMark({ sessionId }: { sessionId: string }) {
  const doing = useHeld(useStore((s) => s.replacing[sessionId]))
  const { shown, leaving } = usePresence(useStore((s) => sessionId in s.replacing))
  if (!shown || !doing) return null
  return (
    <Pill edge="quiet" size="label" role="status" className={leaving ? 'cc-fade-out' : 'cc-fade'} data-testid={`replacing-${sessionId}`}>
      {doing === 'reset' ? 'Resetting…' : 'Handing off…'}
    </Pill>
  )
}
