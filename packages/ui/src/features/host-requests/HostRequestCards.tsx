import { useEffect, useState } from 'react'
import { useStore } from '../../store/store.js'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'

const HOST_REQUEST_ARM_MS = 500

export function HostRequestCards() {
  const requests = useStore((s) => s.hostRequests)
  const first = requests[0]
  const id = first?.requestId ?? null
  const [armed, setArmed] = useState<string | null>(null)
  useEffect(() => {
    setArmed(null)
    if (id === null) return
    const t = setTimeout(() => setArmed(id), HOST_REQUEST_ARM_MS)
    return () => clearTimeout(t)
  }, [id])
  if (!first) return null
  const more = requests.length - 1
  const live = armed === first.requestId
  const answer = (decision: 'allow' | 'deny') => {
    if (!live) return
    setArmed(null)
    void useStore.getState().answerHostRequest(first.requestId, decision)
  }
  return (
    <div
      className="absolute left-1/2 top-3 z-30 w-[min(40rem,calc(100%-2rem))] -translate-x-1/2 shadow-(--shadow-popover)"
      role="alertdialog"
      aria-label="A program asks for your approval"
      data-testid="host-request-card"
      data-method={first.method}
      data-armed={live ? 'true' : 'false'}
    >
      <WaitingCard
        subtitleTestId="host-request-from"
        subtitle={
          <>
            A program on this computer{first.client ? ` (it calls itself ${first.client})` : ''}
            {first.session ? `, which says it runs under the session ${first.session},` : ''} asks, and waits
          </>
        }
      >
        <p
          className="mt-2 max-h-[50vh] overflow-y-auto whitespace-pre-wrap px-3 text-md leading-body text-ink [overflow-wrap:anywhere]"
          data-testid="host-request-detail"
        >
          {first.question}
        </p>
        <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
          It came from outside this window, so it runs only if you allow it. If you did not ask for this, deny it.
        </p>
        <WaitingFooter>
          <button className={BUTTON} onClick={() => answer('allow')} disabled={!live} data-testid="host-request-allow">
            Allow
          </button>
          <button className={BUTTON} onClick={() => answer('deny')} disabled={!live} data-testid="host-request-deny">
            Deny
          </button>
          {more > 0 && (
            <span className="ml-auto text-xs text-ink-faint" data-testid="host-request-more">
              {more === 1 ? '1 more waits' : `${more} more wait`}
            </span>
          )}
        </WaitingFooter>
      </WaitingCard>
    </div>
  )
}

const BUTTON = 'rounded-md px-2 py-1 text-sm text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50'
