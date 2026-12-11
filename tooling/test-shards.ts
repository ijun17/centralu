/**
 * Which tests a shard runs, split by each file's measured time (`balance`), and the remote Node's tests: what the job
 * `host tests, remote Node` (build.yml) runs to pick its shard. This module imports only what that needs (vitest and
 * the times file), so that the job's step reads no lint rule or guard list: .github/scripts/ci-changes.mjs
 * `REMOTE_NODE_READ` names what the job reads, and tooling/build-workflow.test.ts walks it from here.
 *
 *   tsx tooling/test-shards.ts --remote-node [--shard i/n] --out <file>
 *                                     every test the host's tests on the remote's Node run (`REMOTE_NODE_TESTS`), one
 *                                     path per line (vitest.config.ts `CC_TEST_FILES` reads it); with --shard, shard i
 *                                     of n by Windows' times (the Windows job runs two shards)
 *
 * tooling/os-tests.ts picks the other jobs' tests and writes their shards with `writeTests`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * The tests of the job `host tests, remote Node` (build.yml): the host, its protocol and shared helpers, and the npm
 * launcher's tests and the key-pairing vector's. A path prefix each, as the Linux job passes them to vitest, which
 * tooling/build-workflow.test.ts holds equal to this list. The Windows job runs them in shards (`--remote-node --shard` here).
 */
export const REMOTE_NODE_TESTS = ['packages/agent-host', 'packages/protocol', 'packages/common', 'tooling/launcher-', 'tooling/key-pairing-vector'] as const

/** The tests of `all` that the remote Node's job runs: a path starting with one of `REMOTE_NODE_TESTS`, as vitest's filter reads it */
export const remoteNodeTests = (all: readonly string[]): string[] => all.filter((t) => REMOTE_NODE_TESTS.some((p) => t.startsWith(p)))

/**
 * The test files vitest runs (vitest.config.ts's projects), with `/`: all of them, or those `listed` names (a file
 * as `CC_TEST_FILES` takes it)
 */
export async function vitestFiles(listed?: string): Promise<string[]> {
  const { createVitest } = await import('vitest/node')
  const env = process.env.CC_TEST_FILES
  if (listed === undefined) delete process.env.CC_TEST_FILES
  else process.env.CC_TEST_FILES = listed
  let vitest: Awaited<ReturnType<typeof createVitest>> | undefined
  try {
    // Inside the try: a config that refuses the list throws here, and the variable is still put back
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

/**
 * Each test file's time in seconds, by repository path, on each OS whose shards split by time: Windows (the unit shards
 * and the remote Node's), macOS and Linux (`verify`'s). Read by `balance`; rewritten by `--refresh-durations` from the
 * shards' vitest JSON reports, which build.yml keeps as the `<os>-test-times-*` artifacts of every run (docs/plans/os-layer.md §6.4).
 */
export const DURATIONS = 'tooling/test-durations.json'

/** The OSes the file times: one OS's times do not stand for another's (a Mac starts processes faster; a test may skip on one) */
export const TIMED_OS = ['windows', 'macos', 'linux'] as const
export type TimedOs = (typeof TIMED_OS)[number]

export type Durations = Record<string, number>
export type DurationsByOs = Record<TimedOs, Durations>

/**
 * What loading a test file costs on top of its tests' time, which a vitest JSON report does not count: a file timed at
 * 0 s still takes this. Measured on run 48224388439, (collect + prepare + setup) / files of each OS's shards: Windows
 * 0.77 to 1.04 s, macOS 0.43, Linux 0.45 to 0.55.
 */
export const COLLECT_SECS: Record<TimedOs, number> = { windows: 0.9, macos: 0.45, linux: 0.5 }

/** One value per timed OS, each `of` that OS */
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

/** What a test with no measured time weighs: the median of those of `tests` that have one, and at least a second */
export function fallbackWeight(tests: readonly string[], durations: Durations): number {
  const known = tests.map((t) => durations[t]).filter((d): d is number => d !== undefined).sort((a, b) => a - b)
  return Math.max(1, known[Math.floor(known.length / 2)] ?? 1)
}

/**
 * Splits tests into `shards` lists of about equal time: longest first, each to the lightest list so far, ties by path,
 * so that every shard computes the same split. A file weighs its measured time plus `collectSecs`, what loading it
 * costs (`COLLECT_SECS`: without it the files timed at 0 s all fell in one shard, and the remote Node's Windows shards
 * ran 379 and 204 files, run 48224388439). A file with no measured time weighs the median of those that have one, and
 * at least a second: a new test is usually an ordinary one.
 */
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

/** `--shard i/n` of `argv` as [i, n]; null when there is none */
export function shardOf(argv: readonly string[]): [number, number] | null {
  if (!argv.includes('--shard')) return null
  const arg = argv[argv.indexOf('--shard') + 1]
  const m = arg === undefined ? null : /^(\d+)\/(\d+)$/.exec(arg)
  if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) throw new Error(`--shard ${arg}: expected i/n with 1 <= i <= n`)
  return [Number(m[1]), Number(m[2])]
}

/** Writes to `out` the `picked` tests, one path per line: all of them, or shard i of n by `os`'s times */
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
