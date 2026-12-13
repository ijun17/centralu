import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { NO_GIT_MAINTENANCE } from './git-fixture.test-helpers.js'
import { realRunners } from '../scripts/pre-pr.mjs'
import { canonical } from '../scripts/pre-pr-worktrees.mjs'

export const yieldBetweenTests = () => afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)))

export const tempDir = (prefix: string): string => canonical(mkdtempSync(join(tmpdir(), prefix)))

export const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', LC_ALL: 'C', ...NO_GIT_MAINTENANCE }
export const gitIn = (env: NodeJS.ProcessEnv, cwd: string, args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env }).trim()
export const git = (cwd: string, ...args: string[]) => gitIn(GIT_ENV, cwd, args)

export type QualityInput = { paths: string[]; read: (path: string) => string | null; readBase: (path: string) => string | null; changed: { status: string; path: string }[]; diff: string }
export type QualityResult = { findings: string[]; notes: string[]; ftaDelta: Record<string, number>; likeness: Record<string, Record<string, number>>; fans: { source: string; fanOut: number; fanIn: number }[] }

export type Report = { testResults: { name: string; status?: string; message?: string; assertionResults: { ancestorTitles: string[]; title: string; status: string }[] }[] }
export type Pass = { report: Report | null; timedOut: boolean; out?: string }

export const recordedReport = (name: string, root: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/pre-pr/${name}`, import.meta.url)), 'utf8').replaceAll('<root>', root.split('\\').join('/')))

export function fakeRunners(opts: { orphans?: string[]; cycle?: boolean; lintFails?: boolean; linkTo?: string; quality?: QualityResult } = {}) {
  const calls = { quality: [] as QualityInput[], prepare: [] as string[], tsc: [] as string[], lint: [] as string[][], vitest: [] as string[][], names: [] as string[][], timeouts: [] as (number | undefined)[], known: [] as (string[] | undefined)[] }
  return {
    calls,
    runners: {
      tier: realRunners.tier,
      prepare: (dir: string) => {
        const sha = git(dir, 'rev-parse', 'HEAD')
        calls.prepare.push(sha)
        if (opts.linkTo) symlinkSync(opts.linkTo, join(dir, 'src', 'node_modules'), 'junction')
      },
      tsc: (dir: string, o?: { timeoutMs?: number }) => {
        calls.timeouts.push(o?.timeoutMs)
        calls.tsc.push(git(dir, 'rev-parse', 'HEAD'))
        return existsSync(join(dir, 'BROKEN')) ? { ok: false, out: 'src/a.ts(1,1): error TS2322: broken' } : { ok: true, out: '' }
      },
      depcruise: () => ({
        summary: {
          violations: [
            ...(opts.orphans ?? []).map((from) => ({ rule: { name: 'no-orphans', severity: 'warn' }, from })),
            ...(opts.cycle ? [{ rule: { name: 'no-circular', severity: 'error' }, from: 'src/a.mjs', to: 'src/b.mjs', cycle: [{ name: 'src/b.mjs' }, { name: 'src/a.mjs' }] }] : []),
            { rule: { name: 'not-to-unresolvable', severity: 'warn' }, from: 'src/x.ts' },
          ],
        },
      }),
      quality: (_dir: string, input: QualityInput): QualityResult => {
        calls.quality.push(input)
        return opts.quality ?? { findings: [], notes: [], ftaDelta: {}, likeness: { similarFunctions: {}, sameNameHelpers: {}, prosePairs: {}, classListPairs: {} }, fans: [] }
      },
      lint: (_dir: string, files: string[]) => {
        calls.lint.push(files)
        return opts.lintFails ? { ok: false, out: 'src/b.mjs\n  1:1  error  Unsafe type assertion  @typescript-eslint/no-unsafe-type-assertion' } : { ok: true, out: '' }
      },
      guards: (dir: string, from: string, to: string) => {
        const file = join(dir, 'tooling', 'guards.ts')
        if (!existsSync(file)) return { guards: null, changed: [] }
        const declared = JSON.parse(readFileSync(file, 'utf8')) as { test: string; tests?: string; reads?: string[] }[]
        const paths = git(dir, 'diff', '--name-only', from, to).split('\n')
        return { guards: declared.map(({ test, tests }) => ({ test, tests })), changed: declared.filter((g) => [g.test, ...(g.reads ?? [])].some((f) => paths.includes(f))).map((g) => g.test) }
      },
      vitest: (dir: string, files: string[], o?: { timeoutMs?: number; namesOnly?: boolean; known?: { file: string; name: string }[] }): Pass => {
        calls.timeouts.push(o?.timeoutMs)
        ;(o?.namesOnly ? calls.names : calls.vitest).push(files)
        if (!o?.namesOnly) calls.known.push(o?.known?.map((t) => `${t.file} > ${t.name}`))
        let ended = false
        const unloaded = (file: string) => /^does not load :: (.*)$/m.exec(readFileSync(join(dir, file), 'utf8'))?.[1]
        return {
          timedOut: false,
          report: {
            testResults: files.map((file) => ({
              name: join(dir, file),
              ...(unloaded(file) ? { status: 'failed', message: unloaded(file) } : {}),
              assertionResults: unloaded(file) ? [] : readFileSync(join(dir, file), 'utf8')
                .split('\n')
                .filter((l) => l.includes(' :: '))
                .map((l) => {
                  const [title, target, text, skip] = l.split(' :: ').map((s) => s.trim()) as [string, string, string, string | undefined]
                  const ok = existsSync(join(dir, target)) && readFileSync(join(dir, target), 'utf8').includes(text)
                  const status = ended ? 'pending' : o?.namesOnly || skip ? 'skipped' : ok ? 'passed' : 'failed'
                  if (status === 'passed' && o?.known && !o.known.some((t) => t.file === file && t.name === title)) ended = true
                  return { ancestorTitles: [], title, status }
                }),
            })),
          },
        }
      },
    },
  }
}
