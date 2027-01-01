import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { removeFakeDir } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { endLeftoverFakes, fakeGh } from './fake-gh.test-helpers.js'
import { SLOW } from './test-timing.js'
import { SAME_TREE_NOTE, standsForTree as boardStands } from '../.centralu/apps/project-board/ci.mjs'
import { classify, FULL_TIER_CHECK, fullTierPassed, jsonOf, outputs, passedOnTree, sameTreeNote, standsForTree, tierOf } from '../.github/scripts/ci-changes.mjs'

const REPO = 'ijun17/centralu'
const TREE = 'a'.repeat(40)
const BASE = 'c'.repeat(40)
const BUILT = 'e'.repeat(40)
const run = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
  path: '.github/workflows/build.yml',
  head_branch: `queue/batch-${id}`,
  head_repository: { full_name: REPO },
  head_commit: { tree_id: TREE },
  head_sha: BUILT,
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  ...over,
})
const fullJobs = [{ name: 'changes', conclusion: 'success' }, { name: 'full tier', conclusion: 'success' }, { name: 'verify', conclusion: 'success' }]
const quickJobs = [{ name: 'changes', conclusion: 'success' }, { name: 'full tier', conclusion: 'skipped' }, { name: 'verify', conclusion: 'success' }]
const baseGreen = [{ id: 1, event: 'push', status: 'completed', conclusion: 'success' }]

function api(runs: unknown[], jobs: Record<number, unknown[]>, base: unknown[] = baseGreen, changed: string[] = ['packages/ui/src/a.ts']) {
  const asked: string[] = []
  const answer = (path: string) => {
    asked.push(path)
    const m = /\/actions\/runs\/(\d+)\/jobs\?/.exec(path)
    if (m) return { jobs: jobs[Number(m[1])] ?? [] }
    if (path.includes('runs?event=push&')) return { workflow_runs: base }
    if (path.includes('/compare/')) return { merge_base_commit: { sha: BASE }, files: changed.map((filename) => ({ filename })) }
    if (path.includes('runs?event=workflow_dispatch&')) return { workflow_runs: runs }
    throw new Error(`unexpected ${path}`)
  }
  return { answer, asked }
}
const ask = (gh: ReturnType<typeof api>) => passedOnTree({ repo: REPO, tree: TREE, api: gh.answer })

describe('a push to main skips what a full run already passed on its exact tree (#2625)', () => {
  it('takes a manual run that succeeded with its full tier passed on the same tree, over a green main', () => {
    const gh = api([run(7)], { 7: fullJobs })
    expect(ask(gh)).toEqual({ run: { id: 7, branch: 'queue/batch-7', url: `https://github.com/${REPO}/actions/runs/7` } })
    expect(gh.asked).toEqual([
      `repos/${REPO}/actions/workflows/build.yml/runs?event=workflow_dispatch&status=success&per_page=100`,
      `repos/${REPO}/actions/runs/7/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/compare/main...${BUILT}`,
      `repos/${REPO}/actions/workflows/build.yml/runs?event=push&branch=main&head_sha=${BASE}&per_page=10`,
    ])
  })

  it('runs in full when the commit of main the run was built on is red, still running, or has no run of its own', () => {
    for (const base of [[{ status: 'completed', conclusion: 'failure' }], [{ status: 'in_progress', conclusion: null }], []]) {
      const found = ask(api([run(7)], { 7: fullJobs }, base))
      expect(found.run).toBeNull()
      expect(found.why).toContain(`the commit of main under it, ${BASE.slice(0, 12)}, has no successful run of its own`)
    }
  })

  it.each(['package.json', 'pnpm-lock.yaml', 'tsconfig.base.json', '.github/workflows/build.yml', '.github/actions/setup/action.yml', 'apps/desktop/src-tauri/Cargo.lock', 'apps/desktop/src-tauri/keeper/Cargo.toml', 'packaging/remote-runtime.json'])(
    'runs in full when the run changed %s, as only main writes the caches every branch reads',
    (file) => {
      expect(ask(api([run(7)], { 7: fullJobs }, baseGreen, ['packages/ui/src/a.ts'])).run?.id).toBe(7)
      expect(ask(api([run(7)], { 7: fullJobs }, baseGreen, ['packages/ui/src/a.ts', file])).run).toBeNull()
    },
  )

  it('runs in full when the run changed more files than GitHub lists', () => {
    const files = (n: number) => Array.from({ length: n }, (_, i) => `packages/ui/src/${i}.ts`)
    expect(ask(api([run(7)], { 7: fullJobs }, baseGreen, files(299))).run?.id).toBe(7)
    expect(ask(api([run(7)], { 7: fullJobs }, baseGreen, files(300))).run).toBeNull()
  })

  it('looks on to another full run on the tree when the first was built on a main that is not green', () => {
    const gh = api([run(8, { head_sha: 'f'.repeat(40) }), run(7)], { 8: fullJobs, 7: fullJobs })
    const other = (path: string) => (path.endsWith('f'.repeat(40)) ? { merge_base_commit: { sha: 'd'.repeat(40) }, files: [] } : path.includes(`head_sha=${'d'.repeat(40)}`) ? { workflow_runs: [] } : gh.answer(path))
    expect(passedOnTree({ repo: REPO, tree: TREE, api: other }).run?.id).toBe(7)
  })

  it('runs in full after a batch that passed the quick tier only, and looks on to an older full run on the tree', () => {
    expect(ask(api([run(8)], { 8: quickJobs })).run).toBeNull()
    expect(ask(api([run(8)], { 8: [{ name: 'verify', conclusion: 'success' }] })).run).toBeNull()
    expect(ask(api([run(8), run(6)], { 8: quickJobs, 6: fullJobs })).run?.id).toBe(6)
  })

  it('runs in full when the tree is one file apart, or the run is not one that can stand for main', () => {
    const others = [
      run(1, { head_commit: { tree_id: 'b'.repeat(40) } }),
      run(2, { conclusion: 'failure' }),
      run(3, { status: 'in_progress', conclusion: null }),
      run(4, { event: 'push' }),
      run(5, { event: 'pull_request' }),
      run(9, { head_repository: { full_name: 'someone/fork' } }),
      run(10, { path: '.github/workflows/release.yml' }),
      run(11, { head_commit: null }),
    ]
    expect(others.filter((r) => standsForTree(r, { repo: REPO, tree: TREE }))).toEqual([])
    const found = ask(api(others, Object.fromEntries(others.map((r) => [r.id, fullJobs]))))
    expect(found).toEqual({ run: null, why: 'no manual run passed the full tier on this tree' })
    expect(fullTierPassed(quickJobs)).toBe(false)
    expect(fullTierPassed([{ name: 'full tier', conclusion: 'failure' }])).toBe(false)
  })

  it('reads an answer larger than a megabyte, as a page of 100 runs is', () => {
    const big = jsonOf(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({ workflow_runs: [], pad: "x".repeat(3 * 1024 * 1024) }))'])
    expect(big.pad).toHaveLength(3 * 1024 * 1024)
  })

  it('runs in full when GitHub does not answer, and says why', () => {
    const down = () => {
      throw new Error('gh: HTTP 502\nmore')
    }
    expect(passedOnTree({ repo: REPO, tree: TREE, api: down })).toEqual({ run: null, why: "GitHub's runs could not be read: gh: HTTP 502" })
  })

  it('runs no job but changes on a push to main that has such a run; a manual run on main and any other commit as before', () => {
    const passed = { id: 7, branch: 'queue/batch-7', url: 'u' }
    const skip = tierOf({ files: null, onMain: true, passed })
    expect(skip.tier).toBe('none')
    expect(skip.why).toContain('run 7 on queue/batch-7')
    expect(outputs(skip.tier, classify(null))).toEqual({ quick: 'off', full: 'off', batch: 'off', bundle: 'off', host: 'off', host_tests: 'off', remote_node: 'off', code: 'off', changed: '', e2e_affected: 'off' })
    expect(tierOf({ files: null, onMain: true, passed: null }).tier).toBe('full')
    expect(tierOf({ files: null, onMain: true, dispatch: true, passed }).tier).toBe('full')
    expect(tierOf({ files: ['packages/ui/src/a.ts'], passed }).tier).toBe('quick')
    const manual = { files: ['packages/ui/src/a.ts'], dispatch: true, passed }
    expect(tierOf({ ...manual, dispatchTier: 'quick', skipPassed: true }).tier).toBe('none')
    expect(tierOf({ ...manual, dispatchTier: 'quick' }).tier).toBe('batch')
    expect(tierOf({ ...manual, dispatchTier: 'full' }).tier).toBe('full')
    expect(tierOf({ files: null, onMain: true, dispatch: true, skipPassed: true, passed }).tier).toBe('full')
  })
})

const SCRIPT = fileURLToPath(new URL('../.github/scripts/ci-changes.mjs', import.meta.url))
const GITHUB = String.raw`
const path = args[1]
if (st.down) { process.stderr.write('gh: HTTP 502\n'); process.exit(1) }
const out = (v) => process.stdout.write(JSON.stringify(v))
if (/runs\/7\/jobs\?/.test(path)) out({ jobs: st.jobs })
else if (path.includes('/compare/main...' + st.built)) out({ merge_base_commit: { sha: st.base }, files: [] })
else if (path.includes('event=push')) out({ workflow_runs: path.includes('head_sha=' + st.greenMain) ? [{ status: 'completed', conclusion: 'success' }] : [] })
else out({ workflow_runs: st.runs })
`

async function withBatchOfTwo(check: (at: { git: (...args: string[]) => string; commit: (file: string) => void; base: string; tree: string; ask: (state?: Record<string, unknown>, env?: Record<string, string>) => { out: Record<string, string>; log: string; asked: string[] } }) => void) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-ci-batch-')))
  try {
    const dir = join(root, 'repo')
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
    const commit = (file: string, text = file) => (writeFileSync(join(dir, file), text), git('add', '-A'), git('commit', '-qm', file))
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    commit('root.txt')
    for (const pr of ['one', 'two']) {
      git('checkout', '-q', '-b', pr, 'main')
      commit(`${pr}.txt`)
    }
    git('checkout', '-q', 'main')
    commit('moved.txt')
    const base = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/main', base)
    git('checkout', '-q', '-b', 'queue/batch-1')
    for (const pr of ['one', 'two']) git('merge', '-q', '--no-ff', '-m', `merge ${pr}`, pr)
    const tree = git('rev-parse', 'HEAD^{tree}')
    const gh = fakeGh(root, GITHUB)
    const ask = (state: Record<string, unknown> = {}, env: Record<string, string> = {}) => {
      gh.setState({ greenMain: base, base, built: BUILT, runs: [run(7, { head_commit: { tree_id: tree } })], jobs: fullJobs, ...state })
      gh.clearCalls()
      const output = join(root, 'output.txt')
      writeFileSync(output, '')
      const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'))
      const log = execFileSync(process.execPath, [SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...own, PATH: [gh.bin, process.env.PATH].join(delimiter), FAKE_GH_STATE: gh.statePath, FAKE_GH_LOG: gh.logPath, GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: '', EVERYTHING: 'true', DISPATCH_TIER: 'quick', SKIP_PASSED: 'true', PASSED_RUNS_REPO: REPO, ...env },
      })
      return { log, asked: gh.calls().map((c) => c.args[1]!), out: Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('='))) }
    }
    check({ git, commit, base, tree, ask })
  } finally {
    await removeFakeDir(root)
  }
}

describe('a batch that asks for it skips what a full run already passed on its exact tree (#3034)', { timeout: 60_000 * SLOW }, () => {
  afterAll(() => endLeftoverFakes())
  it('asks about the commit of main under the whole batch, not the pull request before the last, and leaves the note the queue reads', async () => {
    await withBatchOfTwo(({ git, base, ask }) => {
      expect(git('rev-parse', 'HEAD^')).not.toBe(base)
      const skipped = ask()
      expect(skipped.asked.filter((p) => p.includes('event=push'))).toEqual([expect.stringContaining(`head_sha=${base}&`)])
      expect(skipped.asked.some((p) => p.includes('/compare/'))).toBe(false)
      expect(skipped.out).toMatchObject({ quick: 'off', full: 'off', batch: 'off', bundle: 'off', code: 'off' })
      const note = skipped.log.split('\n').find((l) => l.startsWith('::notice title=Same tree::'))
      expect(SAME_TREE_NOTE.exec(note!.slice('::notice title=Same tree::'.length))?.[1]).toBe('7')
    })
  })

  it('runs as a batch whenever a run does not stand for it, and says why', async () => {
    await withBatchOfTwo(({ git, tree, ask }) => {
      const cases: [string, Record<string, unknown>, string][] = [
        ['another tree', { runs: [run(7)] }, 'no manual run passed the full tier on this tree'],
        ['a quick run', { jobs: quickJobs }, 'no manual run passed the full tier on this tree'],
        ['a failed run', { runs: [run(7, { head_commit: { tree_id: tree }, conclusion: 'failure' })] }, 'no manual run passed the full tier on this tree'],
        ['a main that is not green', { greenMain: git('rev-parse', 'HEAD^') }, 'has no successful run of its own'],
        ['no answer from GitHub', { down: true }, "GitHub's runs could not be read"],
      ]
      for (const [name, state, why] of cases) {
        const ran = ask(state)
        expect(ran.out, name).toMatchObject({ quick: 'true', full: 'off', batch: 'true' })
        expect(ran.log, name).toContain(why)
        expect(ran.log, name).not.toContain('::notice')
      }
    })
  })

  it('skips only for the asking: never a manual run that does not ask for it, nor one on main', async () => {
    await withBatchOfTwo(({ git, ask }) => {
      expect(ask().out).toMatchObject({ quick: 'off', full: 'off' })
      for (const asks of ['', 'false']) {
        const full = ask({}, { DISPATCH_TIER: 'full', SKIP_PASSED: asks })
        expect(full.out).toMatchObject({ quick: 'true', full: 'true' })
        expect(full.asked).toEqual([])
        expect(ask({}, { SKIP_PASSED: asks }).out).toMatchObject({ quick: 'true', batch: 'true' })
      }
      git('update-ref', 'refs/remotes/origin/main', 'HEAD')
      expect(ask().out).toMatchObject({ quick: 'true', full: 'true' })
    })
  })
})

describe('main runs no job again on the tree its batch passed in full (#2729)', { timeout: 60_000 * SLOW }, () => {
  afterAll(() => endLeftoverFakes())
  const PUSH = { EVERYTHING: '', DISPATCH_TIER: '', SKIP_PASSED: '' }

  async function afterLandings(check: (at: { land: (pr: string) => void; commit: (file: string) => void; tree: () => string; ask: (state?: Record<string, unknown>) => { out: Record<string, string>; log: string; asked: string[] } }) => void) {
    await withBatchOfTwo(({ git, commit, ask }) => {
      git('checkout', '-q', 'main')
      const moved = (act: () => void) => (act(), void git('update-ref', 'refs/remotes/origin/main', 'HEAD'))
      check({
        tree: () => git('rev-parse', 'HEAD^{tree}'),
        commit: (file) => moved(() => commit(file)),
        land: (pr) => moved(() => (git('merge', '-q', '--squash', pr), git('commit', '-qm', pr))),
        ask: (state) => ask(state, PUSH),
      })
    })
  }
  const inFull = { quick: 'true', full: 'true' }

  it('runs in full on the first landing, whose tree nothing tested, and nothing on the last, though the one before it has no green run', async () => {
    await afterLandings(({ land, ask }) => {
      land('one')
      expect(ask().out).toMatchObject(inFull)
      land('two')
      const last = ask()
      expect(last.out).toMatchObject({ quick: 'off', full: 'off', batch: 'off', code: 'off' })
      expect(last.log).toContain('::notice title=Same tree::Ran no job: run 7 on queue/batch-7')
    })
  })

  it('runs in full when something else landed in between', async () => {
    await afterLandings(({ land, commit, tree, ask }) => {
      land('one')
      commit('between.txt')
      land('two')
      expect(ask({ runs: [run(7, { head_commit: { tree_id: tree() } })] }).out).toMatchObject({ full: 'off' })
      expect(ask().out).toMatchObject(inFull)
    })
  })

  it('runs in full when main was not green where the batch was built, or the batch did not run every job', async () => {
    await afterLandings(({ land, ask }) => {
      land('one')
      land('two')
      expect(ask().out).toMatchObject({ full: 'off' })
      expect(ask({ greenMain: 'none' }).out).toMatchObject(inFull)
      expect(ask({ jobs: quickJobs }).out).toMatchObject(inFull)
    })
  })
})

describe("the board's release reads the run a skipped push run names, as CI chose it (#2625)", () => {
  it('reads the note CI leaves, and the run it names', () => {
    expect(SAME_TREE_NOTE.exec(sameTreeNote({ id: 46222193402, branch: 'queue/batch-746' }))?.[1]).toBe('46222193402')
    expect(SAME_TREE_NOTE.exec('The full tier runs on this commit of main: no manual run passed the full tier on this tree.')).toBeNull()
  })

  it('takes a run to stand for a tree exactly when CI does', () => {
    const cases = [run(1), run(2, { head_commit: { tree_id: 'b'.repeat(40) } }), run(3, { conclusion: 'failure' }), run(4, { status: 'in_progress' }), run(5, { event: 'push' }), run(6, { head_repository: { full_name: 'someone/fork' } }), run(7, { path: '.github/workflows/release.yml' }), run(8, { head_commit: null })]
    const project = JSON.parse(readFileSync(new URL('../.centralu/apps/project-board/project.json', import.meta.url), 'utf8'))
    for (const r of cases) expect(boardStands(r, { repo: REPO, tree: TREE, workflows: project.ci.workflows }), String(r.id)).toBe(standsForTree(r, { repo: REPO, tree: TREE }))
    expect(cases.filter((r) => standsForTree(r, { repo: REPO, tree: TREE })).map((r) => r.id)).toEqual([1])
    expect(FULL_TIER_CHECK).toBe(project.ci.fullTier)
  })

  it('lets `changes` alone read the runs, with the repository it asks about', () => {
    const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
    const changes = workflow.split(/^ {2}changes:\n/m)[1]!.split(/^ {2}\S/m)[0]
    expect(changes).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: read\n/m)
    expect(changes).toContain('PASSED_RUNS_REPO: ${{ github.repository }}')
    expect(changes).toContain('GH_TOKEN: ${{ github.token }}')
    expect(changes).toContain('SKIP_PASSED: ${{ inputs.skip_passed }}')
    expect(workflow).toMatch(/^ {6}skip_passed:\n {8}description: .+\n {8}type: boolean\n {8}default: false\n/m)
  })
})
