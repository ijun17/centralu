import { readFileSync, writeFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const REMOTE_NODE_TESTS = ['packages/agent-host', 'packages/protocol', 'packages/common', 'tooling/launcher-', 'tooling/key-pairing-vector'] as const

export const remoteNodeTests = (all: readonly string[]): string[] => all.filter((t) => REMOTE_NODE_TESTS.some((p) => t.startsWith(p)))

export async function vitestFiles(listed?: string): Promise<string[]> {
  const { createVitest } = await import('vitest/node')
  const env = process.env.CC_TEST_FILES
  if (listed === undefined) delete process.env.CC_TEST_FILES
  else process.env.CC_TEST_FILES = listed
  let vitest: Awaited<ReturnType<typeof createVitest>> | undefined
  try {
    vitest = await createVitest('test', { watch: false, run: true, config: `${ROOT}vitest.config.ts` }, {}, {})
    const specs = await vitest.globTestSpecifications()
    const files = [...new Set(specs.map((s) => posix.relative(ROOT.replace(/\\/g, '/'), s.moduleId.replace(/\\/g, '/'))))]
    return files.sort()
  } finally {
    await vitest?.close()
    if (env === undefined) delete process.env.CC_TEST_FILES
    else process.env.CC_TEST_FILES = env
  }
}

export const DURATIONS = 'tooling/test-durations.json'

export const TIMED_OS = ['windows', 'macos', 'linux'] as const
export type TimedOs = (typeof TIMED_OS)[number]

export type Durations = Record<string, number>
export type DurationsByOs = Record<TimedOs, Durations>

export const COLLECT_SECS: Record<TimedOs, number> = { windows: 0.9, macos: 0.45, linux: 0.5 }

export const perOs = <T>(of: (os: TimedOs) => T): Record<TimedOs, T> => ({ windows: of('windows'), macos: of('macos'), linux: of('linux') })

export function parseDurations(text: string): DurationsByOs {
  const parsed: unknown = JSON.parse(text)
  const sections = new Map(typeof parsed === 'object' && parsed !== null ? Object.entries(parsed) : [])
  return perOs((os) => {
    const files: unknown = sections.get(os)
    if (typeof files !== 'object' || files === null) throw new Error(`${DURATIONS}: no "${os}"`)
    const out: Durations = {}
    for (const [file, secs] of Object.entries(files)) if (typeof secs === 'number' && secs >= 0) out[file] = secs
    return out
  })
}

export const readDurations = (): DurationsByOs => parseDurations(readFileSync(`${ROOT}${DURATIONS}`, 'utf8'))

export function fallbackWeight(tests: readonly string[], durations: Durations): number {
  const known = tests.map((t) => durations[t]).filter((d): d is number => d !== undefined).sort((a, b) => a - b)
  return Math.max(1, known[Math.floor(known.length / 2)] ?? 1)
}

export function balance(tests: readonly string[], durations: Durations, shards: number, collectSecs: number): string[][] {
  const fallback = fallbackWeight(tests, durations)
  const weight = (t: string) => (durations[t] ?? fallback) + collectSecs
  const order = [...tests].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))
  const lists = Array.from({ length: shards }, () => ({ files: [] as string[], secs: 0 }))
  for (const t of order) {
    const lightest = lists.reduce((min, l) => (l.secs < min.secs ? l : min))
    lightest.files.push(t)
    lightest.secs += weight(t)
  }
  return lists.map((l) => l.files.sort())
}

export function shardOf(argv: readonly string[]): [number, number] | null {
  if (!argv.includes('--shard')) return null
  const arg = argv[argv.indexOf('--shard') + 1]
  const m = arg === undefined ? null : /^(\d+)\/(\d+)$/.exec(arg)
  if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) throw new Error(`--shard ${arg}: expected i/n with 1 <= i <= n`)
  return [Number(m[1]), Number(m[2])]
}

export function writeTests(out: string, picked: readonly string[], os: TimedOs, shard: [number, number] | null): void {
  if (!shard) {
    writeFileSync(out, picked.join('\n') + '\n')
    return
  }
  const [i, n] = shard
  const durations = readDurations()[os]
  const lists = balance(picked, durations, n, COLLECT_SECS[os])
  const mine = lists[i - 1] ?? []
  writeFileSync(out, mine.join('\n') + '\n')
  const secs = lists.map((l) => Math.round(l.reduce((sum, t) => sum + (durations[t] ?? 0) + COLLECT_SECS[os], 0)))
  console.error(`shard ${i}/${n}: ${mine.length} test files; ${os} seconds per shard, loading included: ${secs.join(', ')}`)
}

async function main(argv: string[]) {
  const out = argv[argv.indexOf('--out') + 1]
  if (!argv.includes('--remote-node') || !argv.includes('--out') || !out) throw new Error('usage: tsx tooling/test-shards.ts --remote-node [--shard i/n] --out <file>')
  const all = await vitestFiles()
  const picked = remoteNodeTests(all)
  writeTests(out, picked, 'windows', shardOf(argv))
  console.error(`tests picked: ${picked.length} of ${all.length}, written to ${out}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2))
}
