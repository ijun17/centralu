export const RETRY_MS = [1_000, 5_000, 30_000] as const

export type RetrySteps = { at: number }

type RetryOptions = { steps?: RetrySteps; afterFailure?: boolean; forever?: boolean; pause?: (ms: number) => Promise<void> }

export async function retryLadder<T>(
  read: () => Promise<T>,
  keepGoing: () => boolean,
  failed?: (e: unknown) => void,
  gaveUp?: () => void,
  { steps = { at: 0 }, afterFailure = false, forever = false, pause = (ms) => new Promise<void>((r) => setTimeout(r, ms)) }: RetryOptions = {},
): Promise<T | null> {
  for (let skip = afterFailure; ; skip = false) {
    if (!skip) {
      try {
        return await read()
      } catch (e) {
        failed?.(e)
      }
    }
    if (!keepGoing()) return null
    const wait = RETRY_MS[steps.at] ?? (forever ? RETRY_MS.at(-1) : undefined)
    if (wait === undefined) {
      gaveUp?.()
      return null
    }
    steps.at++
    await pause(wait)
    if (!keepGoing()) return null
  }
}

const unstopped = new Set<() => void>()

export function askAgain(): void {
  for (const askNow of [...unstopped]) askNow()
}

export function retryUntilStopped<T>(
  read: () => Promise<T>,
  keepGoing: (failuresInARow: number) => boolean,
  line: { asks: () => void; failed: (e: unknown, inARow: number) => void },
): { done: Promise<T | null>; askNow: () => void } {
  const steps = { at: 0 }
  let inARow = 0
  let now = false
  let endPause = () => {}
  const askNow = () => {
    now = true
    inARow = 0
    line.asks()
    endPause()
  }
  const asks = () => {
    now = false
    return read()
  }
  const pause = async (ms: number) => {
    if (!now) await untilAsked(ms)
    if (now) steps.at = 0
  }
  const untilAsked = (ms: number) =>
    new Promise<void>((end) => {
      const timer = setTimeout(end, ms)
      endPause = () => {
        clearTimeout(timer)
        end()
      }
    })
  unstopped.add(askNow)
  line.asks()
  const done = retryLadder(asks, () => keepGoing(inARow), (e) => line.failed(e, ++inARow), undefined, { steps, forever: true, pause })
  return { done: done.finally(() => unstopped.delete(askNow)), askNow }
}
