import { APP_VERSION, applyOffer, installedUpdate } from '@cc/protocol/client'
import type { ReactNode, Ref } from 'react'
import { useStore } from '../../store/store.js'
import { Tooltip } from '../../components/primitives.jsx'
import { Pill } from '../../components/Pill.jsx'
import { useRelaunchCheck } from './apply-update.js'

type Words = { ref: Ref<HTMLSpanElement>; away: boolean }

export function UpdateLine({ waiting, words }: { waiting: string | null; words: Words }) {
  const reportedUpdate = useStore((s) => s.update)
  const applyUpdate = useStore((s) => s.applyUpdate)
  const applyUpdateNow = useStore((s) => s.applyUpdateNow)
  const relaunch = useRelaunchCheck()
  const update = installedUpdate(reportedUpdate, APP_VERSION, relaunch)
  if (!update) return null

  if (update.phase === 'updating') {
    return (
      <Tooltip content={`Installing ${update.latest ?? 'the new version'}. Nothing restarts until you apply it.${update.error ? ` ${update.error}` : ''}`} align="right">
        <Pill edge="quiet" data-testid="update-line" role="status">
          <UpdateIcon working={words.away} />
          <PillWords {...words}>Updating…{update.error && ` ${update.error}`}</PillWords>
        </Pill>
      </Tooltip>
    )
  }

  if (update.phase === 'waiting_for_npm') {
    return (
      <Tooltip content={update.error ?? 'The new version is published, and npm is not serving it yet. It installs once npm does.'} align="right">
        <Pill edge="quiet" data-testid="update-line" role="status">
          <UpdateIcon />
          <PillWords {...words}>Update</PillWords>
        </Pill>
      </Tooltip>
    )
  }

  if (update.phase === 'restart_required') {
    const offer = applyOffer(update, APP_VERSION, relaunch)
    if (offer.kind === 'current') return null
    if (offer.kind === 'apply') {
      return (
        <Tooltip
          align="right"
          content={
            <span className="flex flex-col gap-1">
              <span>{update.latest ? `${update.latest} is installed` : 'An update is installed'} (this is {APP_VERSION}).</span>
              <span>Press to relaunch into it; running turns go on once it is back, and open terminals and commands start again.</span>
              {waiting && <span data-testid="update-waiting">It applies by itself once idle: waiting because {waiting}.</span>}
              {update.error && <span>{update.error}</span>}
            </span>
          }
        >
          <span className="flex" data-testid="update-line" role="status">
            <Pill edge="live" data-testid="update-apply-now" onClick={() => void applyUpdateNow()}>
              <UpdateIcon />
              <PillWords {...words}>Update</PillWords>
            </Pill>
          </span>
        </Tooltip>
      )
    }
    return (
      <Tooltip content={`${offer.reason ?? ''} Restart Centralu to finish updating${update.latest ? ` to ${update.latest}` : ''}.${update.error ? ` ${update.error}` : ''}`} align="right">
        <Pill edge="quiet" data-testid="update-line" role="status">
          <UpdateIcon />
          <PillWords {...words}>Restart to update</PillWords>
        </Pill>
      </Tooltip>
    )
  }

  if (update.phase === 'failed') {
    return (
      <Tooltip content={update.error ?? 'Something went wrong'} testId="update-error" align="right">
        <Pill edge="dashed" data-testid="update-line">
          <UpdateIcon />
          <PillWords {...words}>Update failed</PillWords>
        </Pill>
      </Tooltip>
    )
  }

  if (!update.newer || !update.latest) return null

  return (
    <Tooltip content={`${update.latest} is out (this is ${APP_VERSION}). Press to install it; nothing restarts until you apply it.`} align="right">
      <Pill edge="live" data-testid="update-line" onClick={() => void applyUpdate()}>
        <UpdateIcon />
        <PillWords {...words}>Update</PillWords>
      </Pill>
    </Tooltip>
  )
}

function PillWords({ ref, away, children }: Words & { children: ReactNode }) {
  return (
    <span ref={ref} className={away ? 'pointer-events-none absolute right-0 opacity-0' : 'transition-opacity duration-150'}>
      {children}
    </span>
  )
}

function UpdateIcon({ working = false }: { working?: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden className={`shrink-0 ${working ? 'breathe' : ''}`}>
      <path d="M6 8.5V2M3.2 4.8 6 2l2.8 2.8M2 10.5h8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
