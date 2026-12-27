import type { Ref } from 'react'
import { SkeletonLines } from '../../../components/Skeleton.jsx'
import { fillKey } from '../../../store/keepFilled.js'
import type { LoadFailure, MissingPlace } from '../../../store/state/conversation.js'
import { useMachineName, useSessionAway } from '../../../store/selectors.js'
import { useStore } from '../../../store/store.js'

const TEST_ID = { top: 'load-older', gap: 'load-between', newest: 'load-newest' }

export function LoadLine({ ref, sessionId, place }: { ref?: Ref<HTMLDivElement>; sessionId: string; place: MissingPlace | 'newest' }) {
  const failure = useStore((s) => s.filling[fillKey(sessionId, place)])
  const away = useSessionAway(sessionId)
  const computer = useMachineName(useStore((s) => s.sessions[sessionId]?.machine))
  return (
    <div ref={ref} role="status" className="flex h-[calc(1lh+1rem)] items-center justify-center text-2xs text-ink-faint" data-testid={TEST_ID[place]}>
      {failure !== undefined && <LoadWords failure={failure} waitsFor={away ? computer : null} />}
    </div>
  )
}

export function LoadWords({ failure, waitsFor }: { failure: LoadFailure | null; waitsFor: string | null }) {
  const words = waitsFor
    ? `Waiting for ${waitsFor}`
    : failure && `Could not load messages${failure.reason ? `: ${failure.reason}` : ''}. Trying again…`
  if (!words) return <SkeletonLines lines={2} className="w-full px-4" label="Loading messages" />
  return (
    <span key={words} className="cc-fade min-w-0 truncate" title={failure?.raw}>
      {words}
    </span>
  )
}
