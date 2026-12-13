export const RETRY_MS = [1_000, 5_000, 30_000] as const

export type RetrySteps = { at: number }

export async function retryLadder<T>(
  read: () => Promise<T>,
  keepGoing: () => boolean,
  failed?: () => void,
  gaveUp?: () => void,
  { steps = { at: 0 }, afterFailure = false }: { steps?: RetrySteps; afterFailure?: boolean } = {},
): Promise<T | null> {
  for (let skip = afterFailure; ; skip = false) {
    if (!skip) {
      try {
        return await read()
      } catch {
        failed?.()
      }
    }
    if (!keepGoing()) return null
    const wait = RETRY_MS[steps.at]
    if (wait === undefined) {
      gaveUp?.()
      return null
    }
    steps.at++
    await new Promise((r) => setTimeout(r, wait))
    if (!keepGoing()) return null
  }
}
