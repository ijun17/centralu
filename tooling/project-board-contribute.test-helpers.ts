/**
 * The board app's contribution tools under the real external-app runtime, against a fake `gh` that records every write and
 * never reaches GitHub (`useBoardApp`), and the git repositories rebase_stack and open_pr's pre-pr run on, a bare one
 * standing for GitHub's: what tooling/project-board-contribute.test.ts, project-board-rebase-stack.test.ts and
 * project-board-pre-pr.test.ts share.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeEach } from 'vitest'
import { gitWrapper, removeFakeDir } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { ExternalApps, resultText, type AppCaller, type AppRef } from '../packages/agent-host/src/apps/external/runtime.js'
import {
  parseConventions,
  // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
} from '../.centralu/apps/project-board/rules.mjs'
import { endLeftoverFakes, fakeGh, type FakeGh } from './fake-gh.test-helpers.js'
import { SLOW } from './test-timing.js'
import { g, githubStandIn } from './git-fixture.test-helpers.js'
import { useWarmProcessTable } from '../packages/agent-host/src/os/process-table.test-helpers.js'

export const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
export const TEMPLATE = readFileSync(join(REPO_ROOT, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8')
export const CONVENTIONS_DOC = readFileSync(join(REPO_ROOT, 'docs/commit-conventions.md'), 'utf8')
export const CONVENTIONS = parseConventions(CONVENTIONS_DOC)

export const FAKE_GH = String.raw`
const fail = (stderr, code = 1, stdout = '') => { process.stdout.write(stdout); process.stderr.write(stderr); process.exit(code) }
const json = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0) }
if (st.mode === 'offline') fail('error connecting to api.github.com\n')
const REPO = 'ijun17/centralu'
if (args[0] === 'pr' && args[1] === 'view') {
  const pr = st.prs[args[2]]
  if (!pr) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + args[2] + '.\n')
  json(pr)
}
if (args[0] === 'issue' && args[1] === 'view') {
  const issue = (st.issues ?? {})[args[2]]
  if (!issue) fail('GraphQL: Could not resolve to an issue or pull request with the number of ' + args[2] + '. (repository.issue)\n')
  json({ title: 'An issue', body: '', state: 'OPEN', url: 'https://github.com/' + REPO + '/issues/' + args[2], ...issue })
}
if (args[0] === 'pr' && args[1] === 'list') {
  if (args.includes('--base')) json(Object.values(st.prs).filter((p) => p.baseRefName === args[args.indexOf('--base') + 1] && p.state === 'OPEN'))
  const head = args[args.indexOf('--head') + 1]
  json(Object.values(st.prs).filter((p) => p.headRefName === head))
}
if (args[0] === 'pr' && args[1] === 'ready') {
  const p = st.prs[args[2]]
  if (!p) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + args[2] + '.\n')
  p.isDraft = args.includes('--undo')
  save()
  process.exit(0)
}
if (args[0] === 'api' && args[1] === '-X') {
  const [method, path] = [args[2], args[3]]
  const body = JSON.parse(stdin)
  if (method === 'POST' && path === 'repos/' + REPO + '/pulls') {
    if (st.prExists) fail('gh: Validation Failed (HTTP 422)\n', 1, JSON.stringify({ message: 'Validation Failed', errors: [{ message: 'A pull request already exists for ijun17:' + body.head + '.' }] }))
    json({ number: 900, html_url: 'https://github.com/' + REPO + '/pull/900', head: { sha: 'e'.repeat(40) } })
  }
  if (method === 'POST' && path === 'repos/' + REPO + '/issues') json({ number: 901, html_url: 'https://github.com/' + REPO + '/issues/901' })
  const comment = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(path)
  if (method === 'POST' && comment) json({ id: 1, node_id: 'IC_1', html_url: 'https://github.com/' + REPO + '/issues/' + comment[1] + '#issuecomment-1', body: body.body, created_at: '2026-10-12T10:00:00Z', user: { login: 'owner' } })
  const labels = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels$/.exec(path)
  if (method === 'POST' && labels) {
    if (st.labelsRefused) fail('gh: Resource not accessible by integration (HTTP 403)\n', 1, '{"message":"Resource not accessible by integration"}')
    json(body.labels.map((name) => ({ name })))
  }
  const status = /^repos\/[^/]+\/[^/]+\/statuses\/(\w+)$/.exec(path)
  if (method === 'POST' && status) {
    if (st.statusRefused) fail('gh: Resource not accessible by integration (HTTP 403)\n', 1, '{"message":"Resource not accessible by integration"}')
    st.statuses = { ...st.statuses, [status[1]]: [{ state: body.state, context: body.context, description: body.description }, ...((st.statuses ?? {})[status[1]] ?? [])] }
    save()
    json({ id: 1, state: body.state })
  }
  const closing = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(path)
  if (method === 'PATCH' && closing) {
    st.issues[closing[1]].state = 'CLOSED'
    save()
    json({ number: Number(closing[1]), state: body.state })
  }
  const pull = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(path)
  if (method === 'PATCH' && pull) {
    st.prs[pull[1]].baseRefName = body.base
    save()
    json({ number: Number(pull[1]) })
  }
}
if (args[0] === 'api' && args[1] === '-H') {
  const m = /^repos\/[^/]+\/[^/]+\/contents\/([^?]+)(?:\?ref=(.*))?$/.exec(args[3])
  const text = m && st.files[decodeURIComponent(m[1])]
  if (text === undefined || text === null) fail('gh: Not Found (HTTP 404)\n', 1, '{"message":"Not Found"}')
  process.stdout.write(text)
  process.exit(0)
}
if (args[0] === 'api' && /\/commits\/\w+\/status\?/.test(args[1])) json({ statuses: (st.statuses ?? {})[args[1].split('/')[4]] ?? [] })
if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+$/.test(args[1])) json({ default_branch: 'main', permissions: { admin: true, maintain: true, push: true } })
fail('fake gh: unexpected call ' + JSON.stringify(args) + '\n')
`

export const ref: AppRef = { projectId: 'p1', appId: 'project-board' }
export const agent: AppCaller = { kind: 'session', sessionId: 's1' }
export let root = ''
/** Where git is, when the PATH has to be told (gitWrapper) */
export let gitDirs: string[] = []
export let rt: ExternalApps | null = null
export let gh: FakeGh

export type Pr = { number: number; state: string; headRefName: string; baseRefName: string; headRefOid: string; mergeCommit: { oid: string } | null; isCrossRepository: boolean; title: string; body: string; isDraft: boolean; mergeable: string; url: string; labels?: { name: string }[]; closingIssuesReferences?: { number: number; repository: { name: string; owner: { login: string } } }[] }
export type Status = { state: string; context: string; description: string }
export type Issue = { title?: string; body?: string; state?: string; url?: string }
export type State = { mode: string; files: Record<string, string | null>; prs: Record<string, Pr>; issues?: Record<string, Issue>; prExists?: boolean; labelsRefused?: boolean; statusRefused?: boolean; statuses?: Record<string, Status[]> }

export const pr = (number: number, extra: Partial<Pr>): Pr => ({
  number,
  state: 'OPEN',
  headRefName: `b${number}`,
  baseRefName: 'main',
  headRefOid: '0'.repeat(40),
  mergeCommit: null,
  isCrossRepository: false,
  title: `PR ${number}`,
  body: '',
  isDraft: false,
  mergeable: 'MERGEABLE',
  url: `https://github.com/ijun17/centralu/pull/${number}`,
  ...extra,
})

/**
 * git as the app finds it on its PATH: the real binary, called through a wrapper, so the folder git
 * lives in (Homebrew's often holds the real gh too) is never on the app's PATH.
 */
export function useBoardApp(): void {
  // The stops read the process table: one warm reader for the file, not a PowerShell per read on Windows
  useWarmProcessTable()
  beforeEach(() => {
    // The long form of the folder, which is what git answers: a runner's temp folder is named with 8.3 (RUNNER~1)
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-project-board-contribute-')))
    mkdirSync(join(root, 'data'))
    gh = fakeGh(root, FAKE_GH, { inProcess: true })
    gitDirs = gitWrapper(gh.bin)
    const state: State = {
      mode: 'ok',
      files: { '.github/PULL_REQUEST_TEMPLATE.md': TEMPLATE, 'docs/commit-conventions.md': CONVENTIONS_DOC },
      prs: {},
    }
    gh.setState(state)
  })

  // Waiting for the app trees can take a while on a loaded Windows machine: grace, kill, the process listing and
  // a taskkill per leftover, past the default 10 s hook limit (#1312)
  afterEach(async () => {
    // Until the app and what it left running have ended: they run Node from this folder and write in it
    await rt?.dispose({ awaitTree: true })
    rt = null
    await removeFakeDir(root)
  }, 30_000 * SLOW)

  // A gh that the app was starting when the test ended its tree stays suspended on Windows, for ever (fake-gh.test-helpers.ts)
  afterAll(() => {
    endLeftoverFakes()
  }, 60_000 * SLOW)
}


export function runtime() {
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: REPO_ROOT, trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    env: gh.env({ GIT_CONFIG_NOSYSTEM: '1' }, gitDirs),
    timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, probeTimeoutMs: 5_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

export async function call(name: string, args: Record<string, unknown> = {}, caller: AppCaller = agent) {
  const out = await rt!.call(ref, name, args, caller)
  if (!out.result) throw new Error(`${name} did not answer: ${out.status} ${out.error}`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool's structured answer, read freely as in the test files
  return { text: resultText(out.result), isError: out.result.isError === true, data: out.result.structuredContent as any }
}
export const ghCalls = () => gh.calls()
export const writes = () => ghCalls().filter((c) => c.args[0] === 'api' && c.args[1] === '-X')
export const patchState = (fn: (s: State) => void) => gh.patchState<State>(fn)
export function filesNamed(dir: string, name: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesNamed(join(dir, e.name), name) : e.name === name ? [join(dir, e.name)] : []))
}


// --- rebase_stack, on real repositories ------------------------------------------------------------

export const commit = (cwd: string, file: string, text: string, message: string) => {
  writeFileSync(join(cwd, file), text)
  g(cwd, 'add', file)
  g(cwd, 'commit', '-q', '-m', message)
  return g(cwd, 'rev-parse', 'HEAD')
}

export type Stack = { work: string; origin: string; c0: string; l1: string; l2: string; u1: string; u2: string; squash: string; mainTip: string }

/**
 * A stack as GitHub leaves it after the lower pull request (#1, branch `low`) was squash-merged:
 * `up` (#2) has `low`'s commits under its own, and main has one squash commit with `low`'s change.
 * `origin.git` stands for GitHub; the checkout's remote is GitHub's address, which git rewrites to it,
 * so the app's check that the remote is ijun17/centralu sees what it sees on a real checkout.
 *
 * - `mainMoves`: main gained a commit before the merge: on another file, on `up`'s own file, or two
 *   lines above a line `up` changes (`near`: replays cleanly, but every diff's context differs)
 * - `stale`: `up` was cut from `low`'s first commit, and `low` got its second one after
 */
export function stack({ mainMoves = 'none', stale = false }: { mainMoves?: 'none' | 'other' | 'conflict' | 'near'; stale?: boolean } = {}): Stack {
  const { origin, work } = githubStandIn(root)
  const lines = (changed: Record<number, string> = {}) => Array.from({ length: 10 }, (_, i) => changed[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
  writeFileSync(join(work, 'e.txt'), lines())
  g(work, 'add', 'e.txt')
  const c0 = commit(work, 'a.txt', 'a\n', 'base')
  g(work, 'checkout', '-q', '-b', 'low')
  const l1 = commit(work, 'b.txt', '1\n', 'low 1')
  let l2 = ''
  if (!stale) l2 = commit(work, 'b.txt', '1\n2\n', 'low 2')
  g(work, 'checkout', '-q', '-b', 'up')
  const u1 = commit(work, 'c.txt', 'u\n', 'up 1')
  if (mainMoves === 'near') writeFileSync(join(work, 'e.txt'), lines({ 4: 'up changed line 4' }))
  g(work, 'add', 'e.txt')
  const u2 = commit(work, 'c.txt', 'u\nu2\n', 'up 2')
  if (stale) {
    g(work, 'checkout', '-q', 'low')
    l2 = commit(work, 'b.txt', '1\n2\n', 'low 2')
  }
  g(work, 'checkout', '-q', 'main')
  if (mainMoves === 'other') commit(work, 'd.txt', 'd\n', 'main moves')
  if (mainMoves === 'conflict') commit(work, 'c.txt', 'main\n', 'main moves')
  if (mainMoves === 'near') commit(work, 'e.txt', lines({ 2: 'main changed line 2' }), 'main moves')
  g(work, 'merge', '-q', '--squash', 'low')
  g(work, 'commit', '-q', '-m', 'low (#1)')
  const squash = g(work, 'rev-parse', 'HEAD')
  g(work, 'push', '-q', 'origin', 'main', 'low', 'up', `${l2}:refs/pull/1/head`)
  // The person's own work in progress, which nothing here may touch
  g(work, 'checkout', '-q', '-b', 'mine', c0)
  writeFileSync(join(work, 'a.txt'), 'edited, not committed\n')
  writeFileSync(join(work, 'notes.txt'), 'untracked\n')
  patchState((s) => {
    s.prs['1'] = pr(1, { state: 'MERGED', headRefName: 'low', baseRefName: 'main', headRefOid: l2, mergeCommit: { oid: squash } })
    s.prs['2'] = pr(2, { headRefName: 'up', baseRefName: 'low', headRefOid: u2 })
  })
  return { work, origin, c0, l1, l2, u1, u2, squash, mainTip: squash }
}

/** What the person's checkout looks like: its branch, its head, its changes. Must not move. */
export const checkout = (work: string) => ({ branch: g(work, 'branch', '--show-current'), head: g(work, 'rev-parse', 'HEAD'), status: g(work, 'status', '--porcelain') })
export const leftovers = (work: string) => ({ worktrees: g(work, 'worktree', 'list').split('\n').length, refs: g(work, 'for-each-ref', 'refs/centralu-restack') })
