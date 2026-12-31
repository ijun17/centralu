import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SLOW } from './test-timing.js'
import { isTestFile, isVitestFile, nodeBin, parseArgs, prePr, realRunners, removedSentences, stackHeads } from '../scripts/pre-pr.mjs'
import { GUARD_REFS, removeRun, runDir, sweepStale } from '../scripts/pre-pr-worktrees.mjs'
import { interruptsSoFar, runTool } from '../scripts/interrupts.mjs'
import { fakeRunners, git, GIT_ENV, gitIn, type Pass, recordedReport, tempDir, yieldBetweenTests } from './pre-pr.test-helpers.js'

yieldBetweenTests()

const endedBySigint = (start: typeof execFileSync) => start(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 1000, killSignal: 'SIGINT', stdio: 'ignore' })

function interruptedTool() {
  try {
    endedBySigint(runTool)
  } catch {}
  return { ok: false, out: 'terminated', timedOut: false }
}

describe('what pre-pr reads', () => {
  it.each([
    ['tooling/pre-pr.test.ts', true, true],
    ['packages/ui/src/x.test.tsx', true, true],
    ['tooling/fake-gh.test-helpers.ts', true, false],
    ['e2e/grid.spec.ts', true, false],
    ['e2e/ux/klm.test.ts', true, false],
    ['e2e/ux/core.task.ts', true, false],
    ['e2e/fixtures/usage-donut-gap.ts', true, false],
    ['e2e/flaky-report.ts', false, false],
    ['e2e/playwright.config.ts', false, false],
    ['tooling/fixtures/a.json', true, false],
    ['packages/ui/src/x.tsx', false, false],
    ['scripts/pre-pr.mjs', false, false],
  ])('%s: a test file %s, run by vitest %s', (path, test, vitest) => {
    expect(isTestFile(path)).toBe(test)
    expect(isVitestFile(path)).toBe(vitest)
  })

  it('finds the heads of a stack oldest first, one per commit, the head last', () => {
    const heads = stackHeads({
      commits: ['c1', 'c2', 'c3'],
      refs: [
        { sha: 'c2', name: 'origin/part-2' },
        { sha: 'c1', name: 'part-1' },
        { sha: 'c2', name: 'part-2' },
        { sha: 'old', name: 'merged-long-ago' },
      ],
      head: { sha: 'c3', name: 'HEAD' },
    })
    expect(heads).toEqual([
      { sha: 'c1', names: ['part-1'] },
      { sha: 'c2', names: ['origin/part-2', 'part-2'] },
      { sha: 'c3', names: ['HEAD'] },
    ])
  })

  it('reads its arguments, and refuses one it does not know', () => {
    expect(parseArgs(['--head', 'origin/x', '--base', 'origin/y', '--stack', 'a', '--stack', 'b', '--exempt', 'revert=a=b', '--run-id', '12-3', '--no-fetch', '--json', '--only', 'lint', '--only', 'tsc'])).toEqual({
      fetch: false, json: true, head: 'origin/x', base: 'origin/y', stack: ['a', 'b'], exempt: { revert: 'a=b' }, runId: '12-3', only: ['lint', 'tsc'],
    })
    expect(parseArgs(['--limit', '90', '--guards-limit', '30'])).toMatchObject({ limitMs: 90_000, guardsLimitMs: 30_000 })
    expect(() => parseArgs(['--skip'])).toThrow(/Unknown argument --skip/)
    expect(() => parseArgs(['--exempt', 'revert'])).toThrow(/Unknown argument --exempt/)
    expect(() => parseArgs(['--cleanup', '../x'])).toThrow(/--cleanup takes a run id/)
  })
})

describe('the repositories this file builds', () => {
  it('start no background git maintenance when they commit', () => {
    const dir = tempDir('cc-prepr-maintenance-')
    try {
      const repo = join(dir, 'repo')
      mkdirSync(repo)
      git(repo, 'init', '-q', '-b', 'main')
      writeFileSync(join(repo, 'a.txt'), 'a\n')
      git(repo, 'add', '-A')
      const trace = join(dir, 'trace.json')
      gitIn({ ...GIT_ENV, GIT_TRACE2_EVENT: trace }, repo, ['commit', '-q', '-m', 'main'])
      const started = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; argv?: string[] })
        .filter((e) => e.event === 'child_start').map((e) => (e.argv ?? []).join(' '))
      expect(started.filter((a) => a.includes('maintenance'))).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

const DECLARED = `${JSON.stringify([{ test: 'tooling/doc-refs.test.ts', tests: 'holds|finds no reference' }, { test: 'tooling/os-layer.test.ts', tests: 'the allowlist' }])}\n`

describe('pre-pr on a stack of two pull requests', () => {
  let repo = ''
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const commit = (message: string) => {
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', `test: ${message}`)
  }
  const run = (over: Record<string, unknown> = {}, orphans?: string[], more: { cycle?: boolean; lintFails?: boolean } = {}) => {
    const fake = fakeRunners({ orphans, ...more })
    const result = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: fake.runners, ...over })
    return { ...result, calls: fake.calls }
  }

  let template = ''
  beforeAll(() => {
    repo = tempDir('cc-prepr-test-template-')
    git(repo, 'init', '-q', '-b', 'main')
    write('src/a.mjs', 'export const value = 1\n')
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\n')
    commit('main')
    git(repo, 'checkout', '-q', '-b', 'lower')
    write('src/a.mjs', 'export const value = 2\n')
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nknows two :: src/a.mjs :: value = 2\nstill exports :: src/a.mjs :: export\n')
    commit('lower')
    git(repo, 'checkout', '-q', '-b', 'top')
    write('src/b.mjs', 'export const b = 1\n')
    write('src/b.test.mjs', 'has b :: src/b.mjs :: b = 1\nhas a :: src/a.mjs :: value\n')
    write('docs/b.md', 'b\n')
    commit('top')
    template = repo
  })

  afterAll(() => {
    rmSync(template, { recursive: true, force: true })
  })

  beforeEach(() => {
    repo = tempDir('cc-prepr-test-')
    cpSync(template, repo, { recursive: true })
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('runs the quality check on the source files a change touches, with their text at both ends, and the baseline\'s rules', () => {
    git(repo, 'checkout', '-q', '-b', 'tidy', 'main')
    write('packages/x/src/a.ts', 'export const a = 1\n')
    write('quality-baseline.json', `${JSON.stringify({ packages: { 'packages/x': { files: 1, ftaOver60: 0, similarFunctions: 0, sameNameHelpers: 2, prosePairs: 0 } }, hubs: { fanOut: {} } })}\n`)
    commit('tidy: the base')
    git(repo, 'checkout', '-q', '-b', 'tidier')
    write('packages/x/src/a.ts', 'export const a = 2\n')
    commit('tidier')
    const quality = { findings: ['packages/x/src/a.ts: fta 61.0, over 60.'], notes: ['a note'], ftaDelta: { 'packages/x': 0 }, likeness: { similarFunctions: {}, sameNameHelpers: { 'packages/x': 1 }, prosePairs: {}, classListPairs: {} }, reached: [], fans: [] }
    const fake = fakeRunners({ quality })
    let texts: (string | null)[] = []
    const real = fake.runners.quality
    fake.runners.quality = (dir, input) => {
      texts = [input.read('packages/x/src/a.ts'), input.readBase('packages/x/src/a.ts'), input.readBase('packages/x/src/none.ts')]
      return real(dir, input)
    }
    const r = prePr({ cwd: repo, head: 'tidier', base: 'tidy', main: 'main', fetch: false, runners: fake.runners, only: ['quality', 'quality-baseline'] })
    const [input] = fake.calls.quality
    expect(input!.changed).toEqual([{ status: 'M', path: 'packages/x/src/a.ts' }])
    expect(texts).toEqual(['export const a = 2\n', 'export const a = 1\n', null])
    expect(input!.diff).toContain('+export const a = 2')
    expect(r.findings).toEqual([
      { check: 'quality', message: 'packages/x/src/a.ts: fta 61.0, over 60.' },
      { check: 'quality-baseline', message: 'Change quality-baseline.json in this pull request: packages/x\'s sameNameHelpers is down to 1.' },
    ])
    expect(r.notes).toContain('a note')
    expect(prePr({ cwd: repo, head: 'tidier', base: 'tidy', main: 'main', fetch: false, runners: fakeRunners({ quality }).runners, exempt: { 'quality-baseline': 'a raise, for its reason' } }).findings.filter((f: { check: string }) => f.check.startsWith('quality'))).toEqual([
      { check: 'quality', message: 'packages/x/src/a.ts: fta 61.0, over 60.' },
    ])
    const offline = fakeRunners()
    offline.runners.quality = () => {
      throw new Error('npx fta-cli@3.1.0 failed: offline')
    }
    expect(prePr({ cwd: repo, head: 'tidier', base: 'tidy', main: 'main', fetch: false, runners: offline.runners, only: ['quality'] }).findings).toEqual([
      { check: 'quality', message: 'The quality check: not run: npx fta-cli@3.1.0 failed: offline. Run it again, or exempt quality with the reason it cannot run.' },
    ])
    write('quality-baseline.json', '<<<<<<< HEAD\n')
    commit('tidier: a broken baseline')
    const broken = prePr({ cwd: repo, head: 'tidier', base: 'tidy', main: 'main', fetch: false, runners: fakeRunners().runners, only: ['quality', 'quality-baseline'] }).findings
    expect(broken).toEqual([{ check: 'quality-baseline', message: expect.stringMatching(/^The quality baseline: not run: quality-baseline\.json at [0-9a-f]{10} does not parse \(.*\): pnpm quality --baseline writes it\. Run it again, or exempt quality-baseline/s) }])
  })

  it('asks the base which tests a changed file had before the run, and only of a file that is not new', () => {
    git(repo, 'checkout', '-q', '-b', 'solo', 'main')
    write('src/a.test.mjs', 'knows two :: src/a.mjs :: value = 2\n')
    write('src/c.test.mjs', 'has c :: src/c.mjs :: c\n')
    commit('solo')
    const solo = run({ head: 'solo' })
    expect(solo.calls.names).toEqual([['src/a.test.mjs']])
    expect(solo.calls.vitest).toEqual([['src/a.test.mjs', 'src/c.test.mjs']])
    expect(solo.findings).toEqual([])
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nstill exports :: src/a.mjs :: export\n')
    commit('solo: a test that guards nothing')
    expect(run({ head: 'solo' }).findings.map((f: { message: string }) => f.message.split(' passes')[0])).toEqual(['src/a.test.mjs: "still exports"'])
  })

  it('stops at the first check that finds something, names the ones it did not run, and prints each step\'s time', () => {
    const logged: string[] = []
    const r = run({ log: (m: string) => logged.push(m) }, undefined, { lintFails: true })
    expect(r.findings.map((f: { check: string }) => f.check)).toEqual(['lint'])
    expect(r.calls.tsc).toEqual([])
    expect(r.calls.vitest).toEqual([])
    expect(r.notes).toContain('Not run, since lint found something: tsc, orphans, deps, repo-guards, store-step, readers, quality, quality-baseline, revert, guards. Fix it, then run the one that failed with pnpm pre-pr --only <check>, and the whole run once more before the pull request.')
    expect(logged.filter((m) => /^lint: \d+ s$/.test(m))).toHaveLength(1)
    const ok = run({ log: (m: string) => logged.push(m), exempt: { revert: 'x' } })
    expect(ok.ok).toBe(true)
    expect(ok.passed).toEqual(['the commit messages against docs/commit-conventions.md', 'lint on the changed files and their importers', 'tsc at 2 head(s)', 'no orphans', 'no dependency errors', 'the repository-wide guards', 'no unchanged test quoting a removed sentence fails', 'the quality ratchet on the touched files', 'quality-baseline.json held'])
    expect(logged.filter((m) => /^[\w-]+: \d+ s$/.test(m)).map((m) => m.split(':')[0])).toEqual(['commits', 'lint', 'commits', 'lint', 'tsc', 'dependency-cruiser', 'repo-guards', 'store-step', 'readers', 'quality', 'guards'])
  })

  it('refuses a commit message docs/commit-conventions.md refuses, as commit_check does, before any other check (#2906)', () => {
    const long = `fix(ui): ${'keep the grid focus '.repeat(4).trim()}`
    write('src/c.mjs', 'export const c = 1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', long)
    write('src/d.mjs', 'export const d = 1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'Feat: Add d.')
    write('src/e.mjs', 'export const e = 1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', `feat: add e\n\n${'a body line past the wrap '.repeat(4)}`)
    git(repo, 'checkout', '-q', '-b', 'side', 'main')
    write('docs/side.md', 'side\n')
    commit('a merge carries no subject of its own')
    git(repo, 'checkout', '-q', 'top')
    git(repo, 'merge', '-q', '--no-edit', 'side')
    const sha = (rev: string) => git(repo, 'rev-parse', rev).slice(0, 10)
    const r = run({}, undefined, { lintFails: true })
    expect(r.calls.lint).toEqual([])
    expect(r.findings).toEqual([
      { check: 'commits', message: `${sha('top~3')} "${long}": The subject is ${long.length} characters; keep it at 72 or fewer. Reword it to follow docs/commit-conventions.md.` },
      { check: 'commits', message: `${sha('top~2')} "Feat: Add d.": "Feat" is not a commit type here. Use one of: feat, fix, refactor, perf, test, docs, style, build, ci, chore, revert. The description starts with a capital ("Add"); it is lowercase. The description ends with a period; it has none. Reword it to follow docs/commit-conventions.md.` },
    ])
    expect(r.warnings.filter((w: { check: string }) => w.check === 'commits').map((w: { message: string }) => w.message)).toEqual([`${sha('top~1')} "feat: add e": Body line 3 is longer than 72 characters; wrap prose at 72.`])
  })

  it('warns, and still runs, when the board app\'s rules are not beside it, as an older board writes scripts/ alone out (#2906)', () => {
    const copy = tempDir('cc-prepr-scripts-alone-')
    try {
      cpSync(fileURLToPath(new URL('../scripts', import.meta.url)), join(copy, 'scripts'), { recursive: true })
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'Not a conventional subject.')
      const out = execFileSync(process.execPath, [join(copy, 'scripts', 'pre-pr.mjs'), '--only', 'commits', '--no-fetch', '--json', '--head', 'top', '--main', 'main'], { cwd: repo, encoding: 'utf8', env: GIT_ENV })
      const r = JSON.parse(out.trim().split('\n').at(-1)!) as { ok: boolean; findings: unknown[]; passed: string[]; warnings: { check: string; message: string }[] }
      expect(r.ok).toBe(true)
      expect(r.passed).toEqual([])
      expect(r.warnings.filter((w) => w.check === 'commits').map((w) => w.message.replace(/\(.*\)/, '(…)'))).toEqual([
        'The commit messages were not checked: ../.centralu/apps/project-board/rules.mjs did not load beside this script (…). A project board app older than #2906 writes only scripts/ out to run it; update its checkout and restart the app.',
      ])
      mkdirSync(join(copy, '.centralu', 'apps', 'project-board'), { recursive: true })
      writeFileSync(join(copy, '.centralu', 'apps', 'project-board', 'rules.mjs'), "throw new Error('the rules are broken')\n")
      expect(() => execFileSync(process.execPath, [join(copy, 'scripts', 'pre-pr.mjs'), '--only', 'commits', '--no-fetch', '--head', 'top', '--main', 'main'], { cwd: repo, encoding: 'utf8', env: GIT_ENV, stdio: 'pipe' })).toThrow('the rules are broken')
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }
  })

  it('reads the commit types and the subject length from docs/commit-conventions.md on main (#2906)', () => {
    git(repo, 'checkout', '-q', 'main')
    write('docs/commit-conventions.md', '| `test` | tests |\n| `wip` | work |\n\nKeep the subject at 20 characters or fewer.\n')
    commit('conventions')
    git(repo, 'checkout', '-q', 'top')
    write('src/c.mjs', 'export const c = 1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'wip: c')
    expect(run({ only: ['commits'] }).findings).toEqual([])
    write('src/d.mjs', 'export const d = 1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'feat: a subject over twenty')
    expect(run({ only: ['commits'] }).findings.map((f: { message: string }) => f.message)).toEqual([
      `${git(repo, 'rev-parse', 'top').slice(0, 10)} "feat: a subject over twenty": "feat" is not a commit type here. Use one of: test, wip. The subject is 27 characters; keep it at 20 or fewer. Reword it to follow docs/commit-conventions.md.`,
    ])
  })

  it('takes the sentences out of removed quoted strings of files that are not tests', () => {
    const diff = [
      'diff --git a/src/defs.ts b/src/defs.ts',
      'index 1111111..2222222 100644',
      '--- a/src/defs.ts',
      '+++ b/src/defs.ts',
      '@@ -1,6 +1,1 @@',
      '-    description: `Work and messages; cite=${cite} only when asked. Ask the person with kind: "question". In a report, say what it rests on.`,',
      "+    description: 'Work and messages. Ask the person with kind: \"question\" (or a choice).',",
      "-  short: 'a key',",
      "-import { box } from '../dev-services/store/mailbox-and-more.js'",
      "-  escaped: 'It\\'s a sentence a test spells its own way, whole',",
      '--- drop the table, then the rows of the old rules',
      "-  after: 'A sentence after the SQL comment still counts'",
      'diff --git a/docs/rules.md b/docs/rules.md',
      '--- a/docs/rules.md',
      '+++ b/docs/rules.md',
      '@@ -1 +0,0 @@',
      '-The window calls "the old names when the host does not know the new ones".',
      'diff --git a/src/defs.test.ts b/src/defs.test.ts',
      '--- a/src/defs.test.ts',
      '+++ b/src/defs.test.ts',
      '@@ -1 +0,0 @@',
      "-  expect(x).toBe('A test of its own is the one the revert check judges')",
    ].join('\n')
    const sentences = removedSentences(diff)
    expect(sentences).toContain('Ask the person with kind: "question".')
    expect(sentences).toContain('In a report, say what it rests on.')
    expect(sentences).toContain('A sentence after the SQL comment still counts')
    expect(sentences.filter((x: string) => /a key|mailbox|spells|old names|revert check/.test(x))).toEqual([])
  })

  it('runs the unchanged tests that quote a sentence the branch took out, at the head, and names the ones that fail', () => {
    git(repo, 'checkout', '-q', 'main')
    write('src/defs.mjs', "export const ask = 'Ask the person before you delete anything'\n")
    write('src/far.test.mjs', 'quotes the sentence :: src/defs.mjs :: Ask the person before you delete anything\n')
    commit('main: a definition and a test far from it')
    git(repo, 'checkout', '-q', '-b', 'reword')
    write('src/defs.mjs', "export const ask = 'Ask the person only before an act you cannot undo'\n")
    commit('reword')
    const r = run({ head: 'reword', main: 'main' })
    expect(r.calls.vitest).toEqual([['src/far.test.mjs']])
    expect(r.findings.map((f: { check: string; message: string }) => [f.check, f.message.split(' fails at the head')[0]])).toEqual([['readers', 'src/far.test.mjs: "quotes the sentence"']])
    write('src/far.test.mjs', 'quotes the sentence :: src/defs.mjs :: before an act you cannot undo\n')
    commit('reword: the test too')
    expect(run({ head: 'reword', main: 'main', exempt: { revert: 'x' } }).findings).toEqual([])
  })

  it('leaves out a sentence the head still holds in another file, and reads its patterns from a file, not the command line', () => {
    git(repo, 'checkout', '-q', 'main')
    const many = Array.from({ length: 1500 }, (_, i) => `  '${String(i).padStart(4, '0')} is a sentence a tool once described',`)
    write('src/defs.mjs', `export const all = [\n${many.join('\n')}\n  'Ask the person before you delete anything',\n]\n`)
    write('src/far.test.mjs', 'quotes the sentence :: src/defs.mjs :: 0007 is a sentence a tool once described\n')
    commit('main: many definitions and a test far from them')
    git(repo, 'checkout', '-q', '-b', 'move')
    write('src/defs.mjs', "export const all = ['Ask the person before you delete anything']\n")
    commit('move: the sentences go')
    expect(run({ head: 'move', main: 'main' }).calls.vitest).toEqual([['src/far.test.mjs']])
    write('src/recordings/old.jsonl', '{"description":"0007 is a sentence a tool once described"}\n')
    commit('move: a recording keeps the old words')
    expect(run({ head: 'move', main: 'main' }).calls.vitest).toEqual([['src/far.test.mjs']])
    write('src/moved.mjs', "export const one = '0007 is a sentence a tool once described'\n")
    commit('move: one lands elsewhere')
    expect(run({ head: 'move', main: 'main' }).calls.vitest ?? []).toEqual([])
  })

  it('runs only the checks --only names, and none the run would stop on before them', () => {
    const r = run({ only: ['revert'] }, ['src/lonely.mjs'], { lintFails: true })
    expect(r.calls.lint).toEqual([])
    expect(r.calls.tsc).toEqual([])
    expect(r.findings.map((f: { check: string }) => f.check)).toEqual(['revert', 'revert'])
    const orphans = run({ only: ['orphans'] }, ['src/lonely.mjs'], { cycle: true })
    expect(orphans.findings.map((f: { check: string }) => f.check)).toEqual(['orphans'])
    const tsc = run({ only: ['tsc'] })
    expect(tsc.calls.tsc).toHaveLength(2)
    expect(tsc.calls.lint).toEqual([])
    expect(tsc.ok).toBe(true)
    expect(() => run({ only: ['all'] })).toThrow('No check is called all; the checks are commits, lint, tsc, orphans, deps, repo-guards, store-step, readers, quality, quality-baseline, revert, guards.')
    expect(() => run({ only: ['lint'], exempt: { lint: 'x' } })).toThrow('lint is both run alone (--only) and exempted: one or the other.')
  })

  it('runs the repository-wide guards of every branch at the head, against main, and refuses what they fail', () => {
    const fake = fakeRunners()
    const calls: { files: string[]; o?: { testNamePattern?: string; env?: Record<string, string> } }[] = []
    let state: 'passing' | 'skipped here' | 'failing' = 'passing'
    const failure = 'Error: a section that does not exist'
    let recorded = false
    const vitest = (dir: string, files: string[], o?: { testNamePattern?: string; env?: Record<string, string>; namesOnly?: boolean }) => {
      if (!files[0]?.startsWith('tooling/')) return fake.runners.vitest(dir, files, o)
      calls.push({ files, o })
      const docs = files[0] === 'tooling/doc-refs.test.ts'
      if (recorded && docs) return { timedOut: false, report: recordedReport('doc-refs-failing.json', dir) }
      const status = state === 'failing' && docs ? 'failed' : state !== 'passing' && !docs ? 'skipped' : 'passed'
      const ancestorTitles = docs ? ['refs'] : [state === 'failing' ? 'the list of files' : 'the allowlist']
      return { timedOut: false, report: { testResults: [{ name: join(dir, files[0]), status, assertionResults: [{ ancestorTitles, title: 'holds', status, failureMessages: [failure] }] }] } }
    }
    const guarded = (over: Record<string, unknown> = {}) => prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, vitest }, exempt: { revert: 'x' }, ...over })
    expect(guarded().ok).toBe(true)
    expect(calls).toEqual([])
    write('tooling/doc-refs.test.ts', 'x\n')
    write('tooling/os-layer.test.ts', 'x\n')
    write('tooling/guards.ts', DECLARED)
    commit('the guards')
    expect(guarded().ok).toBe(true)
    const main = git(repo, 'rev-parse', 'main')
    expect(calls).toEqual([
      { files: ['tooling/doc-refs.test.ts'], o: expect.objectContaining({ testNamePattern: 'holds|finds no reference', env: { CC_LINT_BASE: main } }) },
      { files: ['tooling/os-layer.test.ts'], o: expect.objectContaining({ testNamePattern: 'the allowlist', env: { CC_LINT_BASE: main } }) },
    ])
    state = 'skipped here'
    expect(guarded().ok).toBe(true)
    state = 'failing'
    expect(guarded().findings.map((f: { check: string; message: string }) => [f.check, f.message])).toEqual([
      ['repo-guards', 'tooling/doc-refs.test.ts > refs > holds fails: Error: a section that does not exist'],
      ['repo-guards', 'tooling/os-layer.test.ts has no test named like "the allowlist": tooling/guards.ts declares a guard that is not there.'],
    ])
    expect(guarded({ exempt: { revert: 'x', 'repo-guards': 'a doc reference the next PR adds' } }).ok).toBe(true)
    recorded = true
    const [docs] = guarded().findings.map((f: { message: string }) => f.message)
    expect(docs).toBe(
      [
        'tooling/doc-refs.test.ts > guard/doc-refs > finds no reference to a section that is not there fails: ',
        'AssertionError: references to a section that is not there:',
        'docs/README.md:72: docs/architecture.md has no section 99',
        'docs/README.md:72: docs/releasing.md has no heading "No such heading"',
        ': expected [ …(2) ] to deeply equal []',
      ].join('\n'),
    )
  })

  it('says so when the branch removes a guard tooling/guards.ts declares, or the declaration main has', () => {
    const fake = fakeRunners()
    const vitest = (dir: string, files: string[], o?: { namesOnly?: boolean }) =>
      files[0]?.startsWith('tooling/')
        ? { timedOut: false, report: { testResults: [{ name: join(dir, files[0]), status: 'passed', assertionResults: [{ ancestorTitles: ['the allowlist'], title: 'holds', status: 'passed', failureMessages: [] }] }] } }
        : fake.runners.vitest(dir, files, o)
    const guarded = () => prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, vitest }, exempt: { revert: 'x' } })
    git(repo, 'checkout', '-q', 'main')
    write('tooling/doc-refs.test.ts', 'x\n')
    write('tooling/os-layer.test.ts', 'x\n')
    write('tooling/guards.ts', DECLARED)
    commit('main: the guards')
    git(repo, 'checkout', '-q', 'top')
    git(repo, 'merge', '-q', '--no-edit', 'main')
    expect(guarded().ok).toBe(true)
    git(repo, 'rm', '-q', 'tooling/os-layer.test.ts')
    commit('top: no os guard')
    expect(guarded().findings.map((f: { check: string; message: string }) => [f.check, f.message])).toEqual([
      ['repo-guards', 'tooling/os-layer.test.ts is not at this head, though tooling/guards.ts declares it: keep it, or change the declaration with it.'],
    ])
    git(repo, 'rm', '-q', 'tooling/guards.ts')
    commit('top: no declaration')
    expect(guarded().findings.map((f: { check: string; message: string }) => [f.check, f.message])).toEqual([
      ['repo-guards', 'tooling/guards.ts is not at this head, though it was where the branch left main: keep it, with the guards it declares.'],
    ])
  })

  it('counts a test that the base had skipped as already there, so un-skipping one is no news', () => {
    git(repo, 'checkout', '-q', '-b', 'unskip', 'main')
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nonce skipped :: src/a.mjs :: export :: skip\n')
    commit('unskip: a skipped test on main')
    git(repo, 'checkout', '-q', '-b', 'unskipped')
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nonce skipped :: src/a.mjs :: export\n')
    commit('unskipped: it runs now')
    const r = run({ head: 'unskipped', base: 'unskip' })
    expect(r.calls.names).toEqual([['src/a.test.mjs']])
    expect(r.findings.filter((f: { check: string }) => f.check === 'revert')).toEqual([])
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nonce skipped :: src/a.mjs :: export\nbrand new :: src/a.mjs :: export\n')
    commit('unskipped: and a new one')
    expect(run({ head: 'unskipped', base: 'unskip' }).findings.map((f: { message: string }) => f.message.split(' passes')[0])).toEqual(['src/a.test.mjs: "brand new"'])
  })

  it('refuses what it could not start for want of time, as it refuses a failure, and runs nothing then', () => {
    const r = run({ limitMs: 59_000 })
    expect(r.calls.tsc).toEqual([])
    expect(r.calls.vitest).toEqual([])
    expect(r.findings.map((f: { check: string; message: string }) => [f.check, /: not run: out of time/.test(f.message)])).toEqual([['lint', true]])
    expect(r.ok).toBe(false)
    expect(run({ limitMs: 59_000, exempt: { tsc: 'x', lint: 'x', revert: 'x' } }).ok).toBe(true)
  })

  it('gives each phase what is left of the total', () => {
    const t = { now: 0 }
    const fake = fakeRunners()
    const slow = { ...fake.runners, tsc: (dir: string, o?: { timeoutMs?: number }) => { t.now += 100_000; return fake.runners.tsc(dir, o) } }
    const r = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: slow, limitMs: 300_000, now: () => t.now })
    expect(r.ok).toBe(false)
    expect(fake.calls.timeouts).toEqual([300_000, 200_000, 100_000, 100_000])
  })

  it('gives the changed tests at least a second when an install before them used the time up: a limit of 0 or less would mean none', () => {
    git(repo, 'checkout', '-q', '-b', 'deps', 'top')
    write('package.json', '{}\n')
    commit('deps')
    const clock = { now: 0 }
    const fake = fakeRunners()
    const limits: (number | undefined)[] = []
    const prepared = new Set<string>()
    const runners = {
      ...fake.runners,
      prepare: (dir: string) => {
        fake.runners.prepare(dir)
        if (prepared.has(dir)) clock.now = 400_000
        prepared.add(dir)
      },
      vitest: (dir: string, files: string[], o?: { timeoutMs?: number; namesOnly?: boolean }) => (limits.push(o?.timeoutMs), fake.runners.vitest(dir, files, o)),
    }
    prePr({ cwd: repo, head: 'deps', main: 'main', fetch: false, runners, limitMs: 300_000, now: () => clock.now })
    expect(limits[0]).toBe(1000)
  })

  it('does not judge a test when a vitest pass gave no report or a tool was stopped, and says so', () => {
    const fake = fakeRunners()
    const stopped = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, tsc: () => ({ ok: false, out: '', timedOut: true }) } })
    expect(stopped.findings.filter((f: { check: string }) => f.check === 'tsc').map((f: { message: string }) => f.message.split(': not run')[0]).length).toBe(2)
    expect(stopped.findings.filter((f: { message: string }) => /tsc fails/.test(f.message))).toEqual([])
    const named = (vitest: () => Pass) => ({ ...fake.runners, vitest: (dir: string, files: string[], o?: { namesOnly?: boolean }) => (o?.namesOnly ? fake.runners.vitest(dir, files, o) : vitest()) })
    const first = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: named(() => ({ report: null, timedOut: false })) })
    expect(first.findings.map((f: { check: string }) => f.check)).toEqual(['revert'])
    expect(first.findings[0].message).toMatch(/not run: vitest gave no report/)
    const clock = { now: 0 }
    const limited = (timedOut: boolean) => named(() => ((clock.now = 300_000), { report: null, timedOut }))
    const outOfTime = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, limitMs: 300_000, now: () => clock.now, runners: limited(true) })
    expect(outOfTime.findings.map((f: { message: string }) => f.message)).toEqual([expect.stringMatching(/^The changed tests \(src\/a\.test\.mjs, src\/b\.test\.mjs\): not run: vitest was stopped after 300 s, the most it was given, before it had finished/)])
    clock.now = 0
    const crashed = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, limitMs: 300_000, now: () => clock.now, runners: limited(false) })
    expect(crashed.findings.map((f: { message: string }) => f.message)).toEqual([expect.stringMatching(/not run: vitest gave no report \(it did not start, or crashed\)/)])
    const printed = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: named(() => ({ report: null, timedOut: false, out: 'RUN v3\n\u001b[31mError: Cannot find module ./gone.js\u001b[39m\n' })) })
    expect(printed.findings[0].message).toMatch(/gave no report \(it did not start, or crashed\); its last lines:\nRUN v3\nError: Cannot find module \.\/gone\.js/)
    const second = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, vitest: (dir: string, files: string[], o?: { namesOnly?: boolean }) => (o?.namesOnly ? { report: null, timedOut: false } : fake.runners.vitest(dir, files, o)) } })
    expect(second.findings.map((f: { check: string; message: string }) => [f.check, /not run: no test was judged, since vitest gave no report/.test(f.message)])).toEqual([['revert', true]])
  })

  it('reverts the e2e/ files a changed vitest test reaches through imports, as the code it checks, and keeps the e2e fixtures it does not', () => {
    git(repo, 'checkout', '-q', '-b', 'e2e', 'main')
    write('e2e/fixtures/gap.ts', "import { deep } from './deep.js'\nexport const gap = 2\n")
    write('e2e/fixtures/deep.ts', 'export const deep = 3\n')
    write('e2e/fixtures/other.ts', 'export const other = 2\n')
    write('src/gap.test.ts', "import { gap } from '../e2e/fixtures/gap.js'\nknows the gap :: e2e/fixtures/gap.ts :: gap = 2\nknows the deep :: e2e/fixtures/deep.ts :: deep = 3\nknows the other :: e2e/fixtures/other.ts :: other = 2\n")
    commit('e2e')
    expect(run({ head: 'e2e' }).findings.map((f: { message: string }) => f.message.split(' passes')[0])).toEqual(['src/gap.test.ts: "knows the other"'])
  })

  it('leaves out a changed file whose base version does not load, saying so: every test of it would count as new', () => {
    git(repo, 'checkout', '-q', '-b', 'base', 'main')
    write('src/a.test.mjs', 'does not load :: Error: Cannot find module ./helper.js\n')
    commit('base: a test of a helper this pull request renames')
    git(repo, 'checkout', '-q', '-b', 'renamed')
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nguards nothing :: src/a.mjs :: export\n')
    write('src/c.test.mjs', 'has c :: src/c.mjs :: c\n')
    write('src/c.mjs', 'export const c = 1\n')
    commit('renamed')
    const r = run({ head: 'renamed', base: 'base', main: 'base' })
    expect(r.calls.vitest).toEqual([['src/c.test.mjs']])
    expect(r.findings).toEqual([])
    expect(r.warnings.filter((w: { check: string }) => w.check === 'revert').map((w: { message: string }) => w.message)).toEqual([
      "src/a.test.mjs: its version at base does not load with this pull request's other changes reverted (Error: Cannot find module ./helper.js), so which of its tests are new is not known: they were not judged.",
    ])
    expect(r.passed).toContain('no new test passes without the change, in the test files judged (1 left out: see the warnings)')
  })

  it('reports the new tests that pass with the other changes reverted, and none that fails or was there', () => {
    const r = run()
    expect(r.findings.filter((f: { check: string }) => f.check === 'revert').map((f: { message: string }) => f.message)).toEqual([
      'src/a.test.mjs: "still exports" passes with this pull request\'s other changes reverted to main, so it protects nothing. Make it fail without the change, or exempt the revert check with the reason it cannot.',
      'src/b.test.mjs: "has a" passes with this pull request\'s other changes reverted to main, so it protects nothing. Make it fail without the change, or exempt the revert check with the reason it cannot.',
    ])
    expect(r.calls.vitest).toEqual([['src/a.test.mjs', 'src/b.test.mjs']])
    expect(r.calls.names).toEqual([['src/a.test.mjs']])
    expect(r.ok).toBe(false)
  })

  it('names every new test that passes without the change in one real vitest run, in every changed file (#2822)', () => {
    git(repo, 'checkout', '-q', '-b', 'loose', 'main')
    const names = ['one', 'two', 'three', 'four', 'five']
    const files = ['src/x.test.mjs', 'src/y.test.mjs']
    const loose = names.map((n) => `it('${n}', async () => { await new Promise((r) => setTimeout(r, 200)) })`)
    for (const file of files) write(file, ["import { expect, it } from 'vitest'", ...loose, "it('needs the change', () => expect(1).toBe(2))", ''].join('\n'))
    commit('loose')
    const modules = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules')
    const runners = { ...fakeRunners().runners, vitest: realRunners.vitest, prepare: (dir: string) => symlinkSync(modules, join(dir, 'node_modules'), 'junction') }
    const r = run({ head: 'loose', only: ['revert'], runners })
    expect(r.findings.map((f: { message: string }) => f.message.split(' passes')[0]).sort()).toEqual(files.flatMap((file) => names.map((n) => `${file}: "${n}"`)).sort())
  }, 90_000 * SLOW)

  it('counts a failed test and a file that did not load as failing without the change, a skipped test as neither (#1806)', () => {
    const fake = fakeRunners()
    const vitest = (dir: string, files: string[], o?: { namesOnly?: boolean }) => o?.namesOnly ? fake.runners.vitest(dir, files, o) : ({
      timedOut: false,
      report: { testResults: files.map((file) => ({
        name: join(dir, file),
        status: file === 'src/a.test.mjs' ? 'failed' : 'passed',
        message: 'beforeAll threw',
        assertionResults: file === 'src/a.test.mjs' ? [{ title: 'one', status: 'skipped' }, { title: 'two', status: 'skipped' }] : [{ title: 'x', status: 'failed', failureMessages: ['no'] }, { title: 'y', status: 'skipped' }, { title: 'z', status: 'todo' }],
      })) },
    })
    const r = prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, vitest } })
    expect(r.notes).toContain('2 test(s) of 2 changed file(s) fail without the change; no new test passes without it.')
  })

  it('answers the pull request\'s risk tier by the paths it changes over its base (#1259)', () => {
    expect(run().tier).toMatchObject({ name: 'deep', because: [], line: expect.stringMatching(/^Tier: deep \(no \.centralu\/tiers\.json at /) })
    const rule = (id: string, tier: string, paths: string[]) => ({ id, tier, paths, why: id })
    write('.centralu/tiers.json', JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules: [rule('docs', 'auto', ['docs/**']), rule('a', 'deep', ['src/a.mjs'])] }))
    commit('rules')
    expect(run().tier).toMatchObject({ name: 'deep', because: ['src/a.mjs', 'src/a.test.mjs'], line: expect.stringMatching(/^Tier: deep, from `src\/a\.mjs` \(a\)/) })
    expect(run({ base: 'lower' }).tier).toMatchObject({ name: 'light', because: ['.centralu/tiers.json', 'src/b.mjs', 'src/b.test.mjs'] })
  })

  it('answers deep, with a warning, when the rules cannot be read (#1259)', () => {
    write('.centralu/tiers.json', '{ not json')
    commit('broken rules')
    const r = run()
    expect(r.tier).toMatchObject({ name: 'deep', line: expect.stringMatching(/^Tier: deep \(the tier could not be read: \.centralu\/tiers\.json at .* is not JSON/) })
    expect(r.warnings.map((w: { check: string }) => w.check)).toContain('tier')
  })

  it('reverts only what the pull request changes over its base, in a stack', () => {
    const r = run({ base: 'lower' })
    expect(r.findings.map((f: { message: string }) => f.message.split(' passes')[0])).toEqual(['src/b.test.mjs: "has a"'])
    expect(r.calls.vitest).toEqual([['src/b.test.mjs']])
  })

  it('reverts to where the branch left its base, not to what the base has gained since', () => {
    git(repo, 'checkout', '-q', 'main')
    write('src/a.mjs', 'export const value = 2\n')
    commit('main fixes it too')
    git(repo, 'checkout', '-q', 'top')
    const r = run()
    expect(r.findings.filter((f: { check: string }) => f.check === 'revert').map((f: { message: string }) => f.message.split(' passes')[0])).toEqual(['src/a.test.mjs: "still exports"', 'src/b.test.mjs: "has a"'])
    expect(r.warnings.some((f: { check: string }) => f.check === 'main')).toBe(true)
  })

  it('runs tsc at every head of the stack, and names the lower one that does not build alone', () => {
    git(repo, 'checkout', '-q', 'lower')
    write('BROKEN', 'x\n')
    commit('lower breaks')
    git(repo, 'checkout', '-q', 'top')
    git(repo, 'rebase', '-q', 'lower')
    git(repo, 'rm', '-q', 'BROKEN')
    commit('top repairs it')
    const r = run()
    const lower = git(repo, 'rev-parse', 'lower')
    const top = git(repo, 'rev-parse', 'top')
    expect(r.heads.map((h: { names: string[] }) => h.names[0])).toEqual(['lower', 'top'])
    expect(r.calls.tsc).toEqual([lower, top])
    expect(r.calls.prepare).toEqual([top, lower])
    const tsc = r.findings.filter((f: { check: string }) => f.check === 'tsc')
    expect(tsc).toHaveLength(1)
    expect(tsc[0].message).toContain(`tsc fails at lower (${lower.slice(0, 10)})`)
    expect(tsc[0].message).toContain('error TS2322: broken')
  })

  it('takes a head of the stack it is named, when no branch points there', () => {
    const lower = git(repo, 'rev-parse', 'lower')
    git(repo, 'update-ref', 'refs/centralu-pre-pr/lower', lower)
    git(repo, 'branch', '-q', '-D', 'lower')
    expect(run().calls.tsc).toEqual([git(repo, 'rev-parse', 'top')])
    const r = run({ stack: ['refs/centralu-pre-pr/lower'] })
    expect(r.calls.tsc).toEqual([lower, git(repo, 'rev-parse', 'top')])
    expect(r.heads[0].names).toEqual(['refs/centralu-pre-pr/lower'])
  })

  it('reports orphans as errors', () => {
    const r = run({}, ['src/lonely.mjs'])
    expect(r.findings.filter((f: { check: string }) => f.check === 'orphans').map((f: { message: string }) => f.message)).toEqual([
      'src/lonely.mjs is imported by nothing (no-orphans): delete it, import it, or list it in tooling/dependency-cruiser.cjs with why.',
    ])
  })

  it('refuses a dependency error that is not an orphan (a cycle), naming its path', () => {
    const r = run({}, undefined, { cycle: true })
    expect(r.findings.filter((f: { check: string }) => f.check === 'deps').map((f: { message: string }) => f.message)).toEqual([
      'src/a.mjs -> src/b.mjs -> src/a.mjs breaks no-circular (tooling/dependency-cruiser.cjs)',
    ])
    expect(run({ exempt: { deps: 'a cycle the next PR removes' } }, undefined, { cycle: true }).findings.some((f: { check: string }) => f.check === 'deps')).toBe(false)
  })

  it('lints the files the branch changed, none it deleted or that are not code, and refuses what lint refuses', () => {
    write('docs/c.md', 'c\n')
    rmSync(join(repo, 'src', 'a.test.mjs'))
    commit('a doc, and a test that goes')
    const ok = run()
    expect(ok.calls.lint).toEqual([['src/a.mjs', 'src/b.mjs', 'src/b.test.mjs']])
    const r = run({}, undefined, { lintFails: true })
    expect(r.findings.filter((f: { check: string }) => f.check === 'lint').map((f: { message: string }) => f.message)).toEqual([
      'pnpm lint fails on the changed files or the ones that import them, directly or through others:\nsrc/b.mjs\n  1:1  error  Unsafe type assertion  @typescript-eslint/no-unsafe-type-assertion',
    ])
    const t = run({ exempt: { lint: 'lints in the next PR' } }, undefined, { lintFails: true })
    expect(t.calls.lint).toEqual([])
    expect(t.findings.some((f: { check: string }) => f.check === 'lint')).toBe(false)
  })

  it('refuses a changed method that an unchanged file, which knows it only through a port and an index, may no longer use as it does (#2917)', () => {
    git(repo, 'checkout', '-q', '-b', 'sync', 'main')
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext', target: 'es2022', types: [] }, include: ['packages', 'apps'] }))
    write('eslint.config.mjs', "import { parser, plugin } from 'typescript-eslint'\nexport default [{ files: ['**/*.ts'], languageOptions: { parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } }, plugins: { '@typescript-eslint': plugin }, rules: { '@typescript-eslint/no-misused-promises': 'error' } }]\n")
    write('tooling/dependency-cruiser.cjs', "module.exports = { options: { tsPreCompilationDeps: true, exclude: { path: '[.]test[.]ts$' } } }\n")
    write('package.json', '{ "type": "module" }\n')
    write('apps/main.ts', "import { wire } from '../packages/host/src/wire.js'\nwire({ migrate() {} }, (done) => done())\n")
    write('packages/host/src/assistant/proposals.ts', 'export class Proposals {\n  migrate = (): void => {}\n}\n')
    write('packages/host/src/assistant/port.ts', "import type { Proposals } from './proposals.js'\nexport type AssistantPort = Pick<Proposals, 'migrate'>\n")
    write('packages/host/src/assistant/index.ts', "export type { AssistantPort } from './port.js'\n")
    write('packages/host/src/wire.ts', "import type { AssistantPort } from './assistant/index.js'\nexport function wire(assistant: AssistantPort, onReady: (done: () => void) => void): void {\n  onReady(assistant.migrate)\n}\n")
    write('packages/host/src/index.ts', "export { wire } from './wire.js'\n")
    for (const [test, from] of [['packages/host/src/wire.test.ts', './wire.js'], ['packages/ui/src/app.test.ts', '@cc/host']]) write(test!, `import { wire } from '${from}'\nwire({ migrate() {} }, (done) => done())\n`)
    write('packages/host/src/apart.ts', 'export const apart = 1\n')
    commit('a method another file hands to a void slot')
    git(repo, 'checkout', '-q', '-b', 'async')
    write('packages/host/src/assistant/proposals.ts', 'export class Proposals {\n  migrate = async (): Promise<void> => {}\n}\n')
    commit('the method is async')
    const linted: string[][] = []
    const prepare = (dir: string) => symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(dir, 'node_modules'), 'junction')
    const lint = (dir: string, files: string[]) => {
      linted.push(files)
      return nodeBin(dir, 'eslint/bin/eslint.js', files)
    }
    const runners = { ...fakeRunners().runners, prepare, lint, depcruise: realRunners.depcruise }
    const r = prePr({ cwd: repo, head: 'async', base: 'sync', main: 'main', fetch: false, runners, only: ['lint'] })
    expect(linted).toEqual([['packages/host/src/assistant/proposals.ts', 'apps/main.ts', 'packages/host/src/assistant/index.ts', 'packages/host/src/assistant/port.ts', 'packages/host/src/index.ts', 'packages/host/src/wire.test.ts', 'packages/host/src/wire.ts', 'packages/ui/src/app.test.ts']])
    expect(r.findings).toEqual([{ check: 'lint', message: expect.stringMatching(/wire\.ts\n\s+3:11\s+error\s+Promise returned in function argument where a void return was expected\s+@typescript-eslint\/no-misused-promises/) }])
  }, 60_000 * SLOW)

  it('lints everything when the changed files and their importers are more than one command holds', () => {
    const fake = fakeRunners()
    const importing = (n: number) => () => ({ modules: [{ source: 'src/b.mjs', dependents: Array.from({ length: n }, (_, i) => `packages/host/src/importer-${i}.ts`) }], summary: { violations: [] } })
    for (const n of [2, 600]) prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, depcruise: importing(n) }, only: ['lint'] })
    expect(fake.calls.lint.map((files) => files.slice(-2))).toEqual([['packages/host/src/importer-0.ts', 'packages/host/src/importer-1.ts'], []])
  })

  it('warns, without refusing, when the head does not contain main, naming the files a merge would conflict on', () => {
    expect(run().warnings).toEqual([])
    git(repo, 'checkout', '-q', 'main')
    write('src/a.mjs', 'export const value = 3\n')
    commit('main moves on')
    git(repo, 'checkout', '-q', 'top')
    const r = run({ exempt: { revert: 'checked by hand' } })
    expect(r.warnings.map((f: { message: string }) => f.message)).toEqual(['top does not contain main: 1 commit(s) behind. The merge queue merges it in; checked without it. A merge conflicts in: src/a.mjs: rebase or merge before it lands.'])
    expect(r.findings).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('leaves out an exempted check, saying why, and runs the others', () => {
    const r = run({ exempt: { revert: 'The new test guards a Windows path this branch only documents.' } }, ['src/lonely.mjs'])
    expect(r.calls.vitest).toEqual([])
    expect(r.exempted).toEqual([{ check: 'revert', reason: 'The new test guards a Windows path this branch only documents.' }])
    expect(r.findings.map((f: { check: string }) => f.check)).toEqual(['orphans'])
    const t = run({ exempt: { tsc: 'a generated file is missing here', orphans: 'moved in the next PR' } })
    expect(t.calls.tsc).toEqual([])
    expect(t.findings.map((f: { check: string }) => f.check)).toEqual(['revert', 'revert'])
    expect(() => run({ exempt: { revert: '  ' } })).toThrow('An exemption from revert needs its reason.')
    expect(() => run({ exempt: { main: 'x' } })).toThrow('No check is called main; the checks are commits, lint, tsc, orphans, deps, repo-guards, store-step, readers, quality, quality-baseline, revert, guards.')
  })

  it('knows an interrupt by how the tool it ended ended, and says that, not the failure the tool then gave', () => {
    const fake = fakeRunners()
    expect(() => prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, lint: interruptedTool } })).toThrow('interrupted')
    expect(fake.calls.tsc).toEqual([])
    const failed = () => {
      try {
        runTool(process.execPath, ['-e', 'process.exit(1)'], { stdio: 'ignore' })
      } catch {}
      return { ok: false, out: 'src/b.mjs: an error' }
    }
    expect(prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, lint: failed } }).findings.map((f: { check: string }) => f.check)).toEqual(['lint'])
  }, 60_000 * SLOW)

  it('knows an interrupt of the git the tier starts itself, not through runTool, by how it ended', () => {
    const fake = fakeRunners()
    expect(() => prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: { ...fake.runners, tier: () => endedBySigint(execFileSync) } })).toThrow('interrupted')
    expect(fake.calls.lint).toEqual([])
  }, 60_000 * SLOW)

  it('stops when interrupted, and takes its worktrees and their links away without reaching through them', () => {
    const deps = tempDir('cc-prepr-checkout-deps-')
    try {
      writeFileSync(join(deps, 'keep.js'), 'keep')
      let tscs = 0
      const fake = fakeRunners({ linkTo: deps })
      const runners = { ...fake.runners, tsc: (dir: string) => (tscs++ === 0 ? interruptedTool() : fake.runners.tsc(dir)) }
      expect(() => prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners, runId: 'interrupted-test' })).toThrow('interrupted')
      expect(tscs).toBe(1)
      expect(existsSync(runDir('interrupted-test'))).toBe(false)
      expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
      expect(readFileSync(join(deps, 'keep.js'), 'utf8')).toBe('keep')
    } finally {
      rmSync(deps, { recursive: true, force: true })
    }
  }, 60_000 * SLOW)

  it.each<[string, number, boolean]>([
    ['exits 130, as a tool that caught SIGINT does', 130, true],
    ['exits 1', 1, false],
    ['exits 124, as run-limited.mjs does at its limit', 124, false],
    ...(process.platform === 'win32' ? [["exits with Windows' status for Ctrl-C", 0xc000013a, true] as [string, number, boolean]] : []),
  ])('counts a real tool that %s as interrupted: %s', (_what, code, interrupted) => {
    const before = interruptsSoFar()
    expect(() => runTool(process.execPath, ['-e', `process.exit(${code})`], { stdio: 'ignore' })).toThrow()
    expect(interruptsSoFar() - before).toBe(interrupted ? 1 : 0)
  })

  it('does not count a tool its time limit killed as interrupted', () => {
    const before = interruptsSoFar()
    expect(() => runTool(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 1000, killSignal: 'SIGKILL', stdio: 'ignore' })).toThrow()
    expect(interruptsSoFar()).toBe(before)
  }, 60_000 * SLOW)

  it('cleans up after a run that was killed: by --cleanup, or by the next run once its process is gone', () => {
    const deps = tempDir('cc-prepr-checkout-deps-')
    const root = git(repo, 'rev-parse', '--show-toplevel')
    const guardRefs = () => git(repo, 'for-each-ref', '--format=%(refname)', `${GUARD_REFS}/`)
    const leave = (id: string, pid: number) => {
      const dir = runDir(id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'owner.json'), JSON.stringify({ pid, root }))
      git(repo, 'worktree', 'add', '--detach', '-q', join(dir, 'wt-1'), 'top')
      symlinkSync(deps, join(dir, 'wt-1', 'src', 'node_modules'), 'junction')
      git(repo, 'update-ref', `${GUARD_REFS}/${id}/21`, 'top')
      return dir
    }
    try {
      writeFileSync(join(deps, 'keep.js'), 'keep')
      const killed = leave(`killed-${process.pid}`, 999_999)
      const dead = leave(`dead-${process.pid}`, 999_998)
      const living = leave(`living-${process.pid}`, process.pid)
      const orphans = { dead: ['999997-1', 'board-999996-3'], kept: [`${process.pid}-1`, `gone-${process.pid}`] }
      for (const id of [...orphans.dead, ...orphans.kept]) git(repo, 'update-ref', `${GUARD_REFS}/${id}/22`, 'top')
      execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/pre-pr.mjs', import.meta.url)), '--cleanup', `killed-${process.pid}`], { cwd: repo, env: GIT_ENV })
      expect(existsSync(killed)).toBe(false)
      const keptRefs = orphans.kept.map((id) => `${GUARD_REFS}/${id}/22`)
      expect(guardRefs().split('\n').sort()).toEqual([`${GUARD_REFS}/dead-${process.pid}/21`, `${GUARD_REFS}/living-${process.pid}/21`, ...keptRefs].sort())
      for (const ref of keptRefs) git(repo, 'update-ref', '-d', ref)
      expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(3)
      expect(readFileSync(join(deps, 'keep.js'), 'utf8')).toBe('keep')

      const swept = sweepStale(root, { isAlive: (pid: number) => pid === process.pid })
      expect(swept).toEqual([dead])
      expect(existsSync(living)).toBe(true)
      expect(guardRefs()).toBe(`${GUARD_REFS}/living-${process.pid}/21`)
      expect(readFileSync(join(deps, 'keep.js'), 'utf8')).toBe('keep')
      expect(removeRun(living, root)).toEqual([])
      expect(guardRefs()).toBe('')
      expect(readdirSync(deps)).toEqual(['keep.js'])
    } finally {
      rmSync(deps, { recursive: true, force: true })
    }
  })

  it('leaves the checkout as it was, and no worktree, run folder or link target touched', () => {
    const deps = tempDir('cc-prepr-checkout-deps-')
    writeFileSync(join(deps, 'keep.js'), 'keep')
    write('uncommitted.txt', 'mine\n')
    const before = git(repo, 'status', '--porcelain')
    const fake = fakeRunners({ linkTo: deps })
    prePr({ cwd: repo, head: 'top', main: 'main', fetch: false, runners: fake.runners, runId: 'clean-test' })
    expect(existsSync(runDir('clean-test'))).toBe(false)
    expect(readFileSync(join(deps, 'keep.js'), 'utf8')).toBe('keep')
    rmSync(deps, { recursive: true, force: true })
    expect(git(repo, 'status', '--porcelain')).toBe(before)
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('top')
    expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
  })

  it('passes a stack whose new tests all fail without their change', () => {
    git(repo, 'checkout', '-q', 'lower')
    write('src/a.test.mjs', 'keeps a value :: src/a.mjs :: value\nknows two :: src/a.mjs :: value = 2\n')
    commit('lower: only the guarding test')
    git(repo, 'checkout', '-q', 'top')
    git(repo, 'rebase', '-q', 'lower')
    write('src/b.test.mjs', 'has b :: src/b.mjs :: b = 1\n')
    commit('top: only the guarding test')
    const r = run()
    expect(r.findings).toEqual([])
    expect(r.ok).toBe(true)
  })
})

describe('a tool that runs out of time is stopped with everything it started (#1816)', () => {
  it('ends the grandchild a timed-out entry point left behind, and says it ran out of time', async () => {
    const dir = tempDir('cc-prepr-limit-')
    mkdirSync(join(dir, 'node_modules'))
    const pidFile = join(dir, 'pid')
    writeFileSync(join(dir, 'node_modules', 'worker.js'), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`)
    writeFileSync(join(dir, 'node_modules', 'main.js'), `require('child_process').spawn(process.execPath, [require('path').join(__dirname, 'worker.js')], { stdio: 'ignore' }); setInterval(() => {}, 1000)`)
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    try {
      const r = nodeBin(dir, 'main.js', [], {}, 3000)
      expect(r.timedOut).toBe(true)
      const pid = Number(readFileSync(pidFile, 'utf8'))
      for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r2) => setTimeout(r2, 100))
      expect(alive(pid)).toBe(false)
      writeFileSync(join(dir, 'node_modules', 'bad.js'), 'process.exit(3)')
      expect(nodeBin(dir, 'bad.js', [], {}, 60_000)).toMatchObject({ ok: false, timedOut: false })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('is ended with its tool when the group it runs in is killed (the board cancelling pre-pr)', async () => {
    const dir = tempDir('cc-prepr-group-')
    const pidFile = join(dir, 'pid')
    writeFileSync(join(dir, 'worker.js'), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`)
    writeFileSync(join(dir, 'main.js'), `require('child_process').spawn(process.execPath, [require('path').join(__dirname, 'worker.js')], { stdio: 'ignore' }); setInterval(() => {}, 1000)`)
    const { spawn } = await import('node:child_process')
    const lead = spawn(process.execPath, [fileURLToPath(new URL('../scripts/run-limited.mjs', import.meta.url)), '600000', process.execPath, join(dir, 'main.js')], { detached: true, stdio: 'ignore' })
    try {
      for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 100))
      const pid = Number(readFileSync(pidFile, 'utf8'))
      process.kill(-lead.pid!, 'SIGKILL')
      const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
      for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100))
      expect(alive()).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
