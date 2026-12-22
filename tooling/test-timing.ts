import { inspect } from 'node:util'

export const SLOW = process.platform === 'win32' ? 3 : 1

export const defaultLimit = (ms: number, platform: NodeJS.Platform, ci: string | undefined): number =>
  ms * (platform === 'win32' || (ci !== undefined && !['', '0', 'false'].includes(ci)) ? 3 : 1)

export const quietFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function eventually<T>(check: () => T | Promise<T>, ms = 5_000): Promise<T> {
  const limit = ms * SLOW
  const end = Date.now() + limit
  for (;;) {
    let last: { value: T } | { error: unknown }
    try {
      const value = await check()
      if (value) return value
      last = { value }
    } catch (error) {
      last = { error }
    }
    if (Date.now() > end) {
      if ('error' in last) {
        const message = last.error instanceof Error ? last.error.message : inspect(last.error)
        throw new Error(`still failing after ${limit} ms: ${message}`, { cause: last.error })
      }
      throw new Error(`not true within ${limit} ms; the last value was ${inspect(last.value, { depth: 3 })}`)
    }
    await new Promise((r) => setTimeout(r, 10))
  }
}
