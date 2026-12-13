import { readdir, rm } from 'node:fs/promises'

export const REMOVE_WITHIN_MS = process.platform === 'win32' ? 20_000 : 5_000

export async function removeWithin(dir: string, ms: number): Promise<void> {
  const until = Date.now() + ms
  for (let wait = 50; ; wait = Math.min(wait * 2, 500)) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (e) {
      if (Date.now() + wait >= until) {
        const left = await readdir(dir).catch(() => [])
        const why = e instanceof Error ? e.message : String(e)
        throw Object.assign(new Error(`${dir} could not be removed within ${ms} ms (${why}); left in it: ${left.join(', ') || 'nothing seen'}`), { code: e instanceof Error && 'code' in e ? e.code : undefined, cause: e })
      }
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

export function removeTree(dir: string): Promise<void> {
  return removeWithin(dir, REMOVE_WITHIN_MS)
}
