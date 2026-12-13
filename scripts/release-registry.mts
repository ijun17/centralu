import { execFileSync } from 'node:child_process'

export const VISIBLE_TRIES = 21
export const VISIBLE_DELAY_MS = 30_000

export type Published = { state: 'absent' } | { state: 'present'; gitHead: string | null }

export function parseView(stdout: string, ok: boolean, id: string): Published {
  let parsed: unknown
  try {
    parsed = stdout.trim() ? JSON.parse(stdout) : null
  } catch {
    throw new Error(`npm view ${id} answered something that is not JSON: ${stdout.slice(0, 200)}`)
  }
  const error = (parsed as { error?: { code?: string; summary?: string } } | null)?.error
  if (!ok || error) {
    if (error?.code === 'E404') return { state: 'absent' }
    throw new Error(`npm view ${id} failed: ${error?.summary ?? error?.code ?? 'no answer'}`)
  }
  if (!parsed) return { state: 'absent' }
  const gitHead = (parsed as { gitHead?: unknown }).gitHead
  return { state: 'present', gitHead: typeof gitHead === 'string' ? gitHead : null }
}

export function viewPublished(name: string, version: string, viaShell: boolean): Published {
  const id = `${name}@${version}`
  try {
    const out = execFileSync('npm', ['view', id, 'version', 'gitHead', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: viaShell })
    return parseView(out, true, id)
  } catch (e) {
    const out = (e as { stdout?: string }).stdout
    if (typeof out !== 'string') throw e
    return parseView(out, false, id)
  }
}

export function publishStep(p: Published, head: string, id: string): { do: 'publish' } | { do: 'skip' } | { do: 'stop'; why: string } {
  if (p.state === 'absent') return { do: 'publish' }
  if (p.gitHead === head) return { do: 'skip' }
  return {
    do: 'stop',
    why:
      `${id} is already on the registry, published from ${p.gitHead ? `commit ${p.gitHead.slice(0, 12)}` : 'an unknown commit'}, not from this one (${head.slice(0, 12)}).\n` +
      '  A published version cannot be replaced. Bump to the next prerelease and release that.',
  }
}

export async function stillMissing(
  names: string[],
  isPublished: (name: string) => boolean,
  o: { tries: number; delayMs: number; sleep?: (ms: number) => Promise<void>; onWait?: (missing: string[]) => void },
): Promise<string[]> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let missing = names.filter((n) => !isPublished(n))
  for (let i = 1; i < o.tries && missing.length; i++) {
    o.onWait?.(missing)
    await sleep(o.delayMs)
    missing = missing.filter((n) => !isPublished(n))
  }
  return missing
}
