import { Pill } from '../../../components/Pill.jsx'
import { useHeld, usePresence } from '../../../components/presence.js'
import { useStore } from '../../../store/store.js'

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
