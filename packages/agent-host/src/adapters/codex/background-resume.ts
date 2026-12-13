import { durationText } from '../../timing.js'
import type { EventSink } from '../contract.js'

const BACKGROUND_RESUME_CAP_MS = 150_000

export type ResumeWatchHost = {
  readonly sessionId: string
  emit: EventSink
  closed(): boolean
  ready: Promise<void>
  unsentNote(): string
  dispose(): Promise<void>
}

export function watchBackgroundResume(host: ResumeWatchHost): void {
  const timer = setTimeout(() => {
    if (host.closed()) return
    host.emit({
      type: 'error',
      sessionId: host.sessionId,
      error: {
        code: 'adapter_crashed',
        message: `Resuming codex did not finish within ${durationText(BACKGROUND_RESUME_CAP_MS)}${host.unsentNote()}`,
        retryable: true,
      },
    })
    void host.dispose().catch(() => {})
  }, BACKGROUND_RESUME_CAP_MS)
  host.ready.then(
    () => clearTimeout(timer),
    (e: Error & { code?: string }) => {
      clearTimeout(timer)
      if (host.closed()) return
      const note = host.unsentNote()
      const locked = e.code === 'conversation_locked'
      host.emit({
        type: 'error',
        sessionId: host.sessionId,
        error: { code: locked ? 'conversation_locked' : 'adapter_crashed', message: e.message + note, retryable: true },
      })
      void host.dispose().catch(() => {})
    },
  )
}
