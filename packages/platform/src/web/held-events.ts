import type { NormalizedEvent } from '@cc/protocol/client'

export type NextFrame = (deliver: () => void) => () => void

const HELD_EVENTS_MAX_MS = 100

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

export function nextFrame(run: () => void): () => void {
  if (hidden()) {
    run()
    return () => {}
  }
  const timer = setTimeout(run, HELD_EVENTS_MAX_MS)
  const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : null
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', run)
  return () => {
    clearTimeout(timer)
    if (frame !== null) cancelAnimationFrame(frame)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', run)
  }
}

export class HeldEvents {
  private held: { event: NormalizedEvent; id: string | undefined }[] = []
  private cancel: (() => void) | null = null

  constructor(
    private readonly hand: (event: NormalizedEvent, id: string | undefined) => void,
    private readonly frame: NextFrame = nextFrame,
  ) {}

  hold(event: NormalizedEvent, id: string | undefined): void {
    if (this.held.push({ event, id }) === 1) this.cancel = this.frame(() => this.deliver())
  }

  deliver(): void {
    this.cancel?.()
    this.cancel = null
    const batch = this.held
    if (!batch.length) return
    this.held = []
    for (const { event, id } of batch) this.hand(event, id)
  }
}
