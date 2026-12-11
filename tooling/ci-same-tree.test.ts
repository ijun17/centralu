// A push to main whose exact tree a full run already passed runs no job (#2625, .github/scripts/ci-changes.mjs): which runs
// count, read from GitHub's answers as the Actions API gives them; that the board's release reads the same runs the same way;
// and how the workflow lets `changes` ask.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
import { SAME_TREE_NOTE, standsForTree as boardStands } from '../.centralu/apps/project-board/ci.mjs'
// @ts-expect-error — a plain .mjs script the workflow runs with the runner's own Node
import { classify, FULL_TIER_CHECK, fullTierPassed, jsonOf, outputs, passedOnTree, sameTreeNote, standsForTree, tierOf } from '../.github/scripts/ci-changes.mjs'

const REPO = 'ijun17/centralu'
const TREE = 'a'.repeat(40)
const PARENT = 'c'.repeat(40)
/** A run as GET /actions/workflows/build.yml/runs lists it: by default a batch's that passed on TREE */
const run = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
  path: '.github/workflows/build.yml',
  head_branch: `queue/batch-${id}`,
  head_repository: { full_name: REPO },
  head_commit: { tree_id: TREE },
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  ...over,
})
const fullJobs = [{ name: 'changes', conclusion: 'success' }, { name: 'full tier', conclusion: 'success' }, { name: 'verify', conclusion: 'success' }]
const quickJobs = [{ name: 'changes', conclusion: 'success' }, { name: 'full tier', conclusion: 'skipped' }, { name: 'verify', conclusion: 'success' }]
const parentGreen = [{ id: 1, event: 'push', status: 'completed', conclusion: 'success' }]

/** GitHub's answers: main's previous commit's push runs, the manual runs listed, and each run's jobs */
function api(runs: unknown[], jobs: Record<number, unknown[]>, parent: unknown[] = parentGreen) {
  const asked: string[] = []
  const answer = (path: string) => {
    asked.push(path)
    const m = /\/actions\/runs\/(\d+)\/jobs\?/.exec(path)
    if (m) return { jobs: jobs[Number(m[1])] ?? [] }
    if (path.includes('runs?event=push&')) return { workflow_runs: parent }
    if (path.includes('runs?event=workflow_dispatch&')) return { workflow_runs: runs }
    throw new Error(`unexpected ${path}`)
  }
  return { answer, asked }
}
const ask = (gh: ReturnType<typeof api>) => passedOnTree({ repo: REPO, tree: TREE, parent: PARENT, api: gh.answer })

describe('a push to main skips what a full run already passed on its exact tree (#2625)', () => {
  it('takes a manual run that succeeded with its full tier passed on the same tree, over a green main', () => {
    const gh = api([run(7)], { 7: fullJobs })
    expect(ask(gh)).toEqual({ run: { id: 7, branch: 'queue/batch-7', url: `https://github.com/${REPO}/actions/runs/7` } })
    // main's previous commit's own run first; then only successful manual runs, and only the latest attempt's jobs
    expect(gh.asked[0]).toBe(`repos/${REPO}/actions/workflows/build.yml/runs?event=push&branch=main&head_sha=${PARENT}&per_page=10`)
    expect(gh.asked[1]).toBe(`repos/${REPO}/actions/workflows/build.yml/runs?event=workflow_dispatch&status=success&per_page=100`)
    expect(gh.asked[2]).toContain('filter=latest')
  })

  // A batch judged by its files leaves out the jobs they cannot affect: one red on main would come back green here
  it('runs in full when main\'s previous commit is red, still running, or has no run of its own', () => {
    for (const parent of [[{ status: 'completed', conclusion: 'failure' }], [{ status: 'in_progress', conclusion: null }], []]) {
      const found = ask(api([run(7)], { 7: fullJobs }, parent))
      expect(found.run).toBeNull()
      expect(found.why).toContain(`main's previous commit ${PARENT.slice(0, 12)} has no successful run of its own`)
    }
  })

  it('runs in full after a batch that passed the quick tier only, and looks on to an older full run on the tree', () => {
    expect(ask(api([run(8)], { 8: quickJobs })).run).toBeNull()
    // A full-tier job missing from the run is no full tier either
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

  // Review of #2625: the real page of 100 manual runs was 1.18 MB, and every lookup failed with ENOBUFS
  it('reads an answer larger than a megabyte, as a page of 100 runs is', () => {
    const big = jsonOf(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({ workflow_runs: [], pad: "x".repeat(3 * 1024 * 1024) }))'])
    expect(big.pad).toHaveLength(3 * 1024 * 1024)
  })

  it('runs in full when GitHub does not answer, and says why', () => {
    const down = () => {
      throw new Error('gh: HTTP 502\nmore')
    }
    expect(passedOnTree({ repo: REPO, tree: TREE, parent: PARENT, api: down })).toEqual({ run: null, why: "GitHub's runs could not be read: gh: HTTP 502" })
  })

  it('runs no job but changes on a push to main that has such a run; a manual run on main and any other commit as before', () => {
    const passed = { id: 7, branch: 'queue/batch-7', url: 'u' }
    const skip = tierOf({ files: null, onMain: true, passed })
    expect(skip.tier).toBe('none')
    expect(skip.why).toContain('run 7 on queue/batch-7')
    expect(outputs(skip.tier, classify(null))).toEqual({ quick: 'off', full: 'off', batch: 'off', bundle: 'off', host: 'off', host_tests: 'off', remote_node: 'off', code: 'off', changed: '', e2e_affected: 'off' })
    expect(tierOf({ files: null, onMain: true, passed: null }).tier).toBe('full')
    // The main guard's bisect dispatches on a commit of main: it runs the full tier it asked for
    expect(tierOf({ files: null, onMain: true, dispatch: true, passed }).tier).toBe('full')
    expect(tierOf({ files: ['packages/ui/src/a.ts'], passed }).tier).toBe('quick')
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
    // The check CI looks for is the one the board calls the full tier
    expect(FULL_TIER_CHECK).toBe(project.ci.fullTier)
  })

  it('lets `changes` alone read the runs, with the repository it asks about', () => {
    const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
    const changes = workflow.split(/^ {2}changes:\n/m)[1]!.split(/^ {2}\S/m)[0]
    expect(changes).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: read\n/m)
    expect(changes).toContain('PASSED_RUNS_REPO: ${{ github.repository }}')
    expect(changes).toContain('GH_TOKEN: ${{ github.token }}')
  })
})
