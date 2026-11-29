// A push to main whose exact tree a full run already passed runs no job (#2625, .github/scripts/ci-changes.mjs): which runs
// count, read from GitHub's answers as the Actions API gives them, and how the workflow lets `changes` ask.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — a plain .mjs script the workflow runs with the runner's own Node
import { classify, fullTierPassed, outputs, passedOnTree, sameTreeRuns, tierOf } from '../.github/scripts/ci-changes.mjs'

const REPO = 'ijun17/centralu'
const TREE = 'a'.repeat(40)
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

/** GitHub's answers: the runs listed, and each run's jobs */
function api(runs: unknown[], jobs: Record<number, unknown[]>) {
  const asked: string[] = []
  const answer = (path: string) => {
    asked.push(path)
    const m = /\/actions\/runs\/(\d+)\/jobs\?/.exec(path)
    if (m) return { jobs: jobs[Number(m[1])] ?? [] }
    if (/\/actions\/workflows\/build\.yml\/runs\?/.test(path)) return { workflow_runs: runs }
    throw new Error(`unexpected ${path}`)
  }
  return { answer, asked }
}

describe('a push to main skips what a full run already passed on its exact tree (#2625)', () => {
  it('takes a manual run that succeeded with its full tier passed on the same tree', () => {
    const gh = api([run(7)], { 7: fullJobs })
    expect(passedOnTree({ repo: REPO, tree: TREE, api: gh.answer })).toEqual({ run: { id: 7, branch: 'queue/batch-7', url: `https://github.com/${REPO}/actions/runs/7` } })
    // Only successful manual runs are listed, and only the latest attempt's jobs are read
    expect(gh.asked[0]).toBe(`repos/${REPO}/actions/workflows/build.yml/runs?event=workflow_dispatch&status=success&per_page=100`)
    expect(gh.asked[1]).toContain('filter=latest')
  })

  it('runs in full after a batch that passed the quick tier only, and looks on to an older full run on the tree', () => {
    expect(passedOnTree({ repo: REPO, tree: TREE, api: api([run(8)], { 8: quickJobs }).answer })).toEqual({ run: null })
    // A full-tier job missing from the run is no full tier either
    expect(passedOnTree({ repo: REPO, tree: TREE, api: api([run(8)], { 8: [{ name: 'verify', conclusion: 'success' }] }).answer })).toEqual({ run: null })
    expect(passedOnTree({ repo: REPO, tree: TREE, api: api([run(8), run(6)], { 8: quickJobs, 6: fullJobs }).answer }).run?.id).toBe(6)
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
    expect(sameTreeRuns(others, { repo: REPO, tree: TREE })).toEqual([])
    const all = Object.fromEntries(others.map((r) => [r.id, fullJobs]))
    expect(passedOnTree({ repo: REPO, tree: TREE, api: api(others, all).answer })).toEqual({ run: null })
    expect(fullTierPassed(quickJobs)).toBe(false)
    expect(fullTierPassed([{ name: 'full tier', conclusion: 'failure' }])).toBe(false)
  })

  it('runs in full when GitHub does not answer, and says why', () => {
    const down = () => {
      throw new Error('gh: HTTP 502\nmore')
    }
    expect(passedOnTree({ repo: REPO, tree: TREE, api: down })).toEqual({ run: null, error: 'gh: HTTP 502' })
  })

  it('runs no job but changes on a push to main that has such a run; a manual run on main and any other commit as before', () => {
    const passed = { id: 7, branch: 'queue/batch-7', url: 'u' }
    const skip = tierOf({ files: null, onMain: true, passed })
    expect(skip.tier).toBe('none')
    expect(skip.why).toContain('run 7 on queue/batch-7')
    expect(outputs(skip.tier, classify(null))).toEqual({ quick: 'off', full: 'off', bundle: 'off', host: 'off', host_tests: 'off', code: 'off' })
    expect(tierOf({ files: null, onMain: true, passed: null }).tier).toBe('full')
    // The main guard's bisect dispatches on a commit of main: it runs the full tier it asked for
    expect(tierOf({ files: null, onMain: true, dispatch: true, passed }).tier).toBe('full')
    expect(tierOf({ files: ['packages/ui/src/a.ts'], passed }).tier).toBe('quick')
  })

  it('lets `changes` alone read the runs, with the repository it asks about', () => {
    const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
    const changes = workflow.split(/^ {2}changes:\n/m)[1].split(/^ {2}\S/m)[0]
    expect(changes).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: read\n/m)
    expect(changes).toContain('PASSED_RUNS_REPO: ${{ github.repository }}')
    expect(changes).toContain('GH_TOKEN: ${{ github.token }}')
  })
})
