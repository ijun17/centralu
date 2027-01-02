import { useEffect, useRef, useState } from 'react'
import { inFlightKey, useStore } from '../../store/store.js'
import { Button } from '../../components/Button.jsx'
import { useFocusReturn } from '../../components/focusReturn.js'
import { BoundedText } from '../../components/BoundedText.jsx'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'
import { factText } from '../../page/facts.js'

const HOST_REQUEST_ARM_MS = 500

export function HostRequestCards() {
  const requests = useStore((s) => s.hostRequests)
  const first = requests[0]
  const id = first?.requestId ?? null
  const busy = useStore((s) => id !== null && !!s.approvalsInFlight[inFlightKey('request', id)])
  const cardRef = useRef<HTMLDivElement>(null)
  useFocusReturn(id !== null, cardRef)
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
  const answer = (decision: 'allow' | 'deny') => void useStore.getState().answerHostRequest(first.requestId, decision)
  return (
    <program-cards
      ref={cardRef}
      className="absolute left-1/2 top-3 z-50 w-[min(40rem,calc(100%-2rem))] -translate-x-1/2 shadow-(--shadow-popover)"
      role="alertdialog"
      aria-label="A program asks for your approval"
      data-testid="host-request-card"
      data-method={first.method}
      data-armed={live ? 'true' : 'false'}
    >
      <WaitingCard
        as="request-card"
        facts={{ kind: first.method, text: factText(first.question), from: first.client ?? first.session ?? undefined }}
        subtitleTestId="host-request-from"
        subtitle={
          <>
            A program on this computer{first.client ? ` (it calls itself ${first.client})` : ''}
            {first.session ? `, which says it runs under the session ${first.session},` : ''} asks, and waits
          </>
        }
      >
        <card-body className="block">
          <BoundedText key={first.requestId} text={first.question} className="mt-2 max-h-[50vh] px-3 font-sans text-md leading-body text-ink" testId="host-request-detail" />
          <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
            It came from outside this window, so it runs only if you allow it. If you did not ask for this, deny it.
          </p>
        </card-body>
        <WaitingFooter>
          <span className="contents" onMouseDown={(e) => e.preventDefault()}>
            <allow-button className="flex">
              <Button shape="answer" onClick={() => answer('allow')} disabled={!live} aria-disabled={busy || undefined} className="aria-disabled:opacity-50" data-testid="host-request-allow">
                Allow
              </Button>
            </allow-button>
            <deny-button className="flex">
              <Button shape="answer" onClick={() => answer('deny')} disabled={!live} aria-disabled={busy || undefined} className="aria-disabled:opacity-50" data-testid="host-request-deny">
                Deny
              </Button>
            </deny-button>
          </span>
          {more > 0 && (
            <span className="ml-auto text-xs text-ink-faint" data-testid="host-request-more">
              {more === 1 ? '1 more waits' : `${more} more wait`}
            </span>
          )}
        </WaitingFooter>
      </WaitingCard>
    </program-cards>
  )
}
