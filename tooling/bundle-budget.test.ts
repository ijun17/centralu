import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ARTIFACT, commitsUnder, findMainArtifact } from '../.github/scripts/bundle-base.mjs'
import { gitAsT as g } from './git-fixture.test-helpers.js'
import { BUNDLE_ALLOWANCE, BUNDLE_CEILING, GROWTH_DIR, jsBytesOf, judgeBundle, readBundleBase, readDeclarations, writeBundleRecord } from './bundle-budget.mjs'

type Declaration = { name: string; bytes: number; reason: string }
const MAIN = 1_790_000
const record = (declared: string[] = [], bytes = MAIN) => ({ record: { bytes, sha: 'c63b2867aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', declared } })
const decl = (name: string, bytes: number): Declaration => ({ name, bytes, reason: `${name} grows it` })
const judge = (bytes: number, base: unknown, declarations: Declaration[] = [], required = true) => judgeBundle({ bytes, base, declarations, required })

describe('the app\'s JS is judged against main\'s plus an allowance, and under a ceiling', () => {
  it.each([
    [-50_000, true],
    [0, true],
    [BUNDLE_ALLOWANCE - 1, true],
    [BUNDLE_ALLOWANCE, true],
    [BUNDLE_ALLOWANCE + 1, false],
    [BUNDLE_ALLOWANCE * 3, false],
  ])('growing by %i B passes: %s', (grew, ok) => {
    expect(judge(MAIN + grew, record()).ok).toBe(ok)
  })

  it('tells a change over the allowance what grew, against which commit, and how to declare it', () => {
    const v = judge(MAIN + BUNDLE_ALLOWANCE + 12_345, record())
    expect(v.problems).toHaveLength(1)
    expect(v.problems[0]).toContain(`+${BUNDLE_ALLOWANCE + 12_345} B against main's ${MAIN} B (c63b2867)`)
    expect(v.problems[0]).toContain(`add ${GROWTH_DIR}/<your-branch>.json in this pull request: { "bytes": 13000, "reason":`)
    expect(v.problems[0]).toContain(`does not raise the pull request's tier (.centralu/tiers.json "bundle-growth")`)
    const rules = JSON.parse(readFileSync(new URL('../.centralu/tiers.json', import.meta.url), 'utf8')) as { rules: { id: string; tier: string; paths: string[] }[] }
    expect(rules.rules.find((r) => r.id === 'bundle-growth')).toMatchObject({ tier: 'light', paths: expect.arrayContaining([`${GROWTH_DIR}/*.json`]) })
  })

  it('lets a new declaration add its bytes, and no more', () => {
    const at = MAIN + BUNDLE_ALLOWANCE + 13_000
    expect(judge(at, record(), [decl('viewer.json', 13_000)]).ok).toBe(true)
    expect(judge(at + 1, record(), [decl('viewer.json', 13_000)]).ok).toBe(false)
  })

  it('refuses new declarations that add more than the change grew, rounded up to whole KB with 1 KB each', () => {
    expect(judge(MAIN + 1_192, record(), [decl('ui.json', 2_000)]).ok).toBe(true)
    expect(judge(MAIN + 1_192, record(), [decl('ui.json', 3_000)]).ok).toBe(true)
    const over = judge(MAIN + 1_192, record(), [decl('ui.json', 3_001)])
    expect(over.problems).toEqual([expect.stringContaining('The new declaration(s) ui.json add 3001 B, more than this change grew (+1192 B against')])
    expect(over.problems[0]).toContain('{ "bytes": 2000 } at most here.')
    expect(judge(MAIN, record(), [decl('huge.json', 99_999_999)]).problems).toEqual([expect.stringContaining('did not grow it, so it needs none')])
    expect(judge(MAIN - 5_000, record(), [decl('ui.json', 1_001)]).ok).toBe(false)
    expect(judge(MAIN + 2_002, record(), [decl('a.json', 2_000), decl('b.json', 2_000)]).ok).toBe(true)
    expect(judge(MAIN, record(['old.json']), [decl('old.json', 50_000)]).ok).toBe(true)
  })

  it('counts a declaration once: main\'s record that lists it already holds its bytes', () => {
    const declared = [decl('viewer.json', 13_000)]
    expect(judge(MAIN + BUNDLE_ALLOWANCE + 1, record(['viewer.json']), declared).ok).toBe(false)
    expect(judge(MAIN + BUNDLE_ALLOWANCE, record(['viewer.json']), declared).ok).toBe(true)
  })

  it('passes a batch of two declaring pull requests on both declarations, each once', () => {
    const both = [decl('a.json', 40_000), decl('b.json', 50_000)]
    expect(judge(MAIN + BUNDLE_ALLOWANCE + 90_000, record(), both).ok).toBe(true)
    expect(judge(MAIN + BUNDLE_ALLOWANCE + 90_001, record(), both).ok).toBe(false)
  })

  it('does not grant a landed declaration again to the next batch, before or after main\'s record catches up', () => {
    const both = [decl('a.json', 40_000), decl('b.json', 50_000)]
    const after = MAIN + 40_000
    expect(judge(after + BUNDLE_ALLOWANCE + 50_000, record(['a.json'], after), both).ok).toBe(true)
    expect(judge(after + BUNDLE_ALLOWANCE + 50_001, record(['a.json'], after), both).ok).toBe(false)
    expect(judge(after + BUNDLE_ALLOWANCE + 50_000, record([], MAIN), both).ok).toBe(true)
    expect(judge(after + BUNDLE_ALLOWANCE + 50_001, record([], MAIN), both).ok).toBe(false)
  })

  it('holds the ceiling against many changes under the allowance, and lets only declarations raise it', () => {
    const v = judge(BUNDLE_CEILING + 1, record([], BUNDLE_CEILING - 10_000))
    expect(v.ok).toBe(false)
    expect(v.problems[0]).toContain(`over the ceiling of ${BUNDLE_CEILING} B`)
    expect(judge(BUNDLE_CEILING + 1, record(['old.json'], BUNDLE_CEILING - 10_000), [decl('old.json', 1_000)]).ok).toBe(true)
    expect(judge(BUNDLE_CEILING + 1, null, [], false).ok).toBe(false)
  })

  it('fails when the comparison is required and main\'s record is missing or unreadable, naming why', () => {
    const v = judge(MAIN, { missing: 'GitHub did not answer' })
    expect(v.ok).toBe(false)
    expect(v.problems[0]).toBe(`Centralu's JS (${MAIN} B) could not be compared with main's: GitHub did not answer. Merge main if this change stands on an old one; otherwise run the job again.`)
    expect(judge(MAIN, null).problems[0]).toContain("no record of main's bundle was fetched")
    const local = judge(MAIN, null, [], false)
    expect(local.ok).toBe(true)
    expect(local.notes[0]).toContain('not compared with main')
  })
})

describe('the record and the declarations on disk', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })
  const at = (...parts: string[]) => {
    dir ||= mkdtempSync(join(tmpdir(), 'cc-bundle-budget-'))
    return join(dir, ...parts)
  }

  it('writes a record the next run reads back', () => {
    writeBundleRecord(at('rec'), { bytes: 1_234_567, sha: 'abc', declared: ['a.json'] })
    expect(readBundleBase(at('rec'))).toEqual({ record: { bytes: 1_234_567, sha: 'abc', declared: ['a.json'] } })
    expect(readFileSync(at('rec', 'bundle-size.json'), 'utf8').endsWith('\n')).toBe(true)
  })

  it('says why there is no record: the fetch step\'s reason, an unreadable file, or nothing fetched at all', () => {
    mkdirSync(at('a'), { recursive: true })
    writeFileSync(at('a', 'missing.txt'), 'no run of main has one\n')
    expect(readBundleBase(at('a'))).toEqual({ missing: 'no run of main has one' })
    mkdirSync(at('b'))
    writeFileSync(at('b', 'bundle-size.json'), '{"bytes":"big"}')
    expect(readBundleBase(at('b')).missing).toMatch(/is not a bundle record/)
    writeFileSync(at('b', 'bundle-size.json'), '<html>')
    expect(readBundleBase(at('b')).missing).toMatch(/is not JSON/)
    expect(readBundleBase(at('none'))).toEqual({ missing: null })
  })

  it('reads every declaration in its folder, sorted, and refuses one that says nothing usable', () => {
    expect(readDeclarations(at())).toEqual([])
    mkdirSync(at(GROWTH_DIR), { recursive: true })
    writeFileSync(at(GROWTH_DIR, 'b.json'), '{"bytes":2000,"reason":"  b  "}')
    writeFileSync(at(GROWTH_DIR, 'a.json'), '{"bytes":1000,"reason":"a"}')
    writeFileSync(at(GROWTH_DIR, 'notes.md'), 'not a declaration')
    expect(readDeclarations(at())).toEqual([{ name: 'a.json', bytes: 1000, reason: 'a' }, { name: 'b.json', bytes: 2000, reason: 'b' }])
    for (const bad of ['{"bytes":5000}', '{"bytes":5000,"reason":" "}', '{"bytes":0,"reason":"x"}', '{"bytes":1.5,"reason":"x"}', '[]']) {
      writeFileSync(at(GROWTH_DIR, 'c.json'), bad)
      expect(() => readDeclarations(at())).toThrow(`${GROWTH_DIR}/c.json must be`)
    }
  })

  it('counts the JS files of a build, and nothing else', () => {
    mkdirSync(at('assets'), { recursive: true })
    writeFileSync(at('assets', 'a.js'), 'x'.repeat(10))
    writeFileSync(at('assets', 'b.js'), 'x'.repeat(5))
    writeFileSync(at('assets', 'c.css'), 'x'.repeat(100))
    expect(jsBytesOf(at('assets'))).toBe(15)
  })
})

describe('CI finds main\'s record by the tree that was measured', () => {
  const REPO = 'owner/app'
  const run = (id: number, tree: string, over: Record<string, unknown> = {}) => ({ id, event: 'workflow_dispatch', path: '.github/workflows/build.yml', head_repository: { full_name: REPO }, head_commit: { tree_id: tree }, ...over })
  const commits = [{ sha: 'newest', tree: 't3' }, { sha: 'middle', tree: 't2' }, { sha: 'oldest', tree: 't1' }]
  const kept = [{ name: ARTIFACT, expired: false }]
  const found = (dispatched: unknown[], pushed: unknown[], artifacts: Record<number, unknown[]>) =>
    findMainArtifact((path: string) => {
      const id = /actions\/runs\/(\d+)\/artifacts/.exec(path)?.[1]
      if (id) return { artifacts: artifacts[Number(id)] ?? [] }
      return { workflow_runs: path.includes('event=push') ? pushed : path.includes('page=2') ? dispatched : [] }
    }, { repo: REPO, commits })

  it('takes the run on a branch that tested the newest commit\'s tree, where main\'s own run of it ran no job (#3392)', () => {
    const own = [run(1, 't1', { event: 'push' }), run(3, 't3', { event: 'push' })]
    expect(found([run(2, 't3')], own, { 1: kept, 2: kept })).toMatchObject({ run: { id: 2 }, sha: 'newest' })
    expect(found([], own, { 1: kept })).toMatchObject({ run: { id: 1 }, sha: 'oldest' })
    expect(found([run(4, 'elsewhere')], own, { 4: kept })).toBeNull()
  })

  it.each([
    ['of a pull request, which tests the merge and not its head\'s tree', { event: 'pull_request' }, kept],
    ['of a fork', { head_repository: { full_name: 'other/app' } }, kept],
    ['of another workflow', { path: '.github/workflows/drift.yml' }, kept],
    ['with an expired record', {}, [{ name: ARTIFACT, expired: true }]],
    ['with another artifact', {}, [{ name: 'centralu-linux-x64', expired: false }]],
  ])('passes over a run %s', (_, over, artifacts) => {
    expect(found([run(9, 't3', over), run(1, 't2')], [], { 9: artifacts, 1: kept })).toMatchObject({ run: { id: 1 }, sha: 'middle' })
  })

  it('looks under the change: from the commit of main it stands on, and on main from the commit before', () => {
    const repo = mkdtempSync(join(tmpdir(), 'cc-bundle-commits-'))
    try {
      g(repo, 'init', '-q', '-b', 'main')
      const commit = (name: string) => (g(repo, 'commit', '-q', '--allow-empty', '-m', name), g(repo, 'rev-parse', 'HEAD').trim())
      const [first, second] = [commit('first'), commit('second')]
      g(repo, 'update-ref', 'refs/remotes/origin/main', second)
      const under = () => commitsUnder(repo).map((c: { sha: string }) => c.sha)
      expect(under()).toEqual([first])
      commit('mine')
      expect(under()).toEqual([second, first])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('wires verify: fetch main\'s record, compare in its own step, upload this run\'s even when verify failed', () => {
    const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
    const verify = workflow.split(/^ {2}verify:\n/m)[1]!.split(/^ {2}\S/m)[0]!
    const fetch = verify.indexOf('run: node .github/scripts/bundle-base.mjs "$RUNNER_TEMP/bundle-base"')
    const run = verify.indexOf('run: pnpm exec vitest run tooling/styles.test.ts\n')
    const upload = verify.indexOf(`name: ${ARTIFACT}\n`)
    expect(fetch).toBeGreaterThan(0)
    expect(run).toBeGreaterThan(fetch)
    expect(upload).toBeGreaterThan(run)
    expect(verify).toContain('CC_BUNDLE_BASE: ${{ runner.temp }}/bundle-base\n')
    expect(verify).toContain('CC_BUNDLE_RECORD: ${{ runner.temp }}/bundle-size\n')
    expect(verify.slice(run, upload + 200)).toContain("if: ${{ !cancelled() }}")
    expect(workflow.split(/^ {2}verify-tests:\n/m)[1]!.split(/^ {2}\S/m)[0]).toContain('CC_BUNDLE_COMPARED_BY: verify')
    expect(workflow.split(/^ {2}windows-tests-unit:\n/m)[1]!.split(/^ {2}\S/m)[0]).toContain('CC_BUNDLE_COMPARED_BY: verify')
  })

  it('the release job that runs styles.test.ts says build.yml compares (on every runner and the shim\'s; beta.30 rehearsal)', () => {
    const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
    const body = (job: string) => release.split(new RegExp(`^ {2}${job}:\\n`, 'm'))[1]!.split(/^ {2}\S/m)[0]!
    expect(body('verify')).toContain('run: pnpm exec vitest run tooling/styles.test.ts')
    expect(body('verify')).toContain('CC_BUNDLE_COMPARED_BY: build.yml verify')
    for (const job of ['platform', 'shim']) expect(body(job), job).toContain('args="$args --skip-verify"')
  })
})
