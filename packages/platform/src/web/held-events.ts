import type { NormalizedEvent } from '@cc/protocol/client'

/** Runs `deliver` when held events go out, answering its cancel */
export type NextFrame = (deliver: () => void) => () => void

/** The longest received events wait for a frame that does not come (no DOM, a stalled page) */
const HELD_EVENTS_MAX_MS = 100

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

/**
 * The next animation frame. A hidden window draws nothing, so there is no frame to wait for, and its timers run up to a
 * second late: an approval's notification would wait that long. It hands events on at once, and a window that turns
 * hidden while they wait hands them on then.
 */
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

/**
 * Received events, waiting for the next frame to go out together (protocol.md §1, #2792). Each socket message is a task
 * of its own and React draws once per task: with 9 sessions streaming, a frame's worth at once takes a third off the main
 * thread's work (e2e/perf-socket.spec.ts). The socket client calls `deliver` before anything else it hands on, so
 * nothing overtakes an event the host sent before it: an answer read before its events would take a history page, then
 * append its deltas again.
 */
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

  /** Everything held, in the order received; a call during it holds nothing back */
  deliver(): void {
    this.cancel?.()
    this.cancel = null
    const batch = this.held
    if (!batch.length) return
    this.held = []
    for (const { event, id } of batch) this.hand(event, id)
  }
}
