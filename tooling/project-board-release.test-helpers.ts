import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeEach } from 'vitest'
import { gitWrapper, removeFakeDir } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { Miniapps, resultText, type MiniappCaller, type MiniappRef } from '../packages/agent-host/src/miniapps/runtime/runtime.js'
import {
  nextVersion,
} from '../.centralu/apps/project-board/versions.mjs'
import { endLeftoverFakes, fakeGh, type FakeGh } from './fake-gh.test-helpers.js'
import { SLOW } from './test-timing.js'
import { githubStandIn } from './git-fixture.test-helpers.js'
import { useWarmProcessTable } from '../packages/agent-host/src/os/process-table.test-helpers.js'

export const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
export const APP = join(REPO_ROOT, '.centralu/apps/project-board')
export const RELEASE = JSON.parse(readFileSync(join(APP, 'project.json'), 'utf8')).release as {
  source: { path: string; pattern: string; marker: string; name: string }
}
export const TEMPLATE = readFileSync(join(REPO_ROOT, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8')
export const CONVENTIONS_DOC = readFileSync(join(REPO_ROOT, 'docs/commit-conventions.md'), 'utf8')

export const BRAND_VERSION = '0.1.0-beta.37'
export const NEXT = nextVersion(BRAND_VERSION) as string

export const FAKE_GH = String.raw`
const fail = (stderr, code = 1, stdout = '') => { process.stdout.write(stdout); process.stderr.write(stderr); process.exit(code) }
const json = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0) }
const R = 'repos/ijun17/centralu'
// A queue of answers per key (seq['ci:<sha>'], 'jobs:<run>', 'pending:<run>'): each request takes the
// next, the last one stays. What a waiting approve sees change between its reads.
const next = (key, fallback) => {
  const q = st.seq?.[key]
  if (!q || !q.length) return fallback
  const v = q.length > 1 ? q.shift() : q[0]
  save()
  return v
}
const association = (p) => ({ number: p.number, head: { sha: p.headRefOid, ref: p.headRefName }, base: { ref: p.baseRefName } })
if (args[0] === 'pr' && args[1] === 'list') {
  const head = args[args.indexOf('--head') + 1]
  json(st.prs.filter((p) => p.headRefName === head))
}
if (args[0] === 'api' && args[1] === '--paginate' && args[2] === '--slurp') {
  const [path, query] = args[3].split('?')
  const q = new URLSearchParams(query)
  if (path === R + '/actions/workflows/build.yml/runs') {
    const pr = st.prs.find((p) => p.headRefOid === q.get('head_sha'))
    const event = pr ? 'pull_request' : 'push'
    const branch = pr ? pr.headRefName : 'main'
    const current = { id: 1, check_suite_id: 11, head_sha: q.get('head_sha'), event, head_branch: branch, head_repository: { full_name: 'ijun17/centralu' }, status: 'completed', conclusion: 'success', run_attempt: 1, pull_requests: [], ...st.ciRunOverrides?.[q.get('head_sha')] }
    // Return mismatching metadata too, to exercise the client-side identity guard.
    json([{ workflow_runs: [current, ...(st.staleAttempt ? [{ ...current, run_attempt: 1, conclusion: 'cancelled' }] : [])] }])
  }
}
if (args[0] === 'api' && args[1] === '-X') {
  const [method, path] = [args[2], args[3]]
  const body = JSON.parse(stdin)
  if (method === 'POST' && path === R + '/pulls') json({ number: 900, html_url: 'https://github.com/ijun17/centralu/pull/900' })
  if (method === 'POST' && path === R + '/actions/workflows/release.yml/dispatches') {
    // release.yml's run-name: a rehearsal is named after the version input (#1501)
    st.runs.push({ id: 77, status: 'queued', conclusion: null, event: 'workflow_dispatch', head_branch: body.ref, head_sha: st.dispatchSha, html_url: 'https://github.com/ijun17/centralu/actions/runs/77', created_at: new Date().toISOString(), display_title: 'rehearse ' + (body.inputs?.version || 'next') })
    st.dispatched = [...(st.dispatched || []), body]
    save()
    process.exit(0)
  }
  if (method === 'POST' && /\/actions\/runs\/\d+\/cancel$/.test(path)) {
    st.cancelled = [...(st.cancelled || []), path]
    save()
    process.exit(0)
  }
  if (method === 'POST' && /\/actions\/runs\/\d+\/pending_deployments$/.test(path)) json([])
}
if (args[0] === 'api' && args[1] === '-H') {
  const m = /^repos\/[^/]+\/[^/]+\/contents\/([^?]+)(?:\?ref=(.*))?$/.exec(args[3])
  const text = m && (st.filesAt?.[decodeURIComponent(m[2] || '')]?.[decodeURIComponent(m[1])] ?? st.files[decodeURIComponent(m[1])])
  if (text === undefined || text === null) fail('gh: Not Found (HTTP 404)\n', 1, '{"message":"Not Found"}')
  process.stdout.write(text)
  process.exit(0)
}
if (args[0] === 'api') {
  const [path, query] = args[1].split('?')
  const q = new URLSearchParams(query || '')
  if (path === R + '/commits/main') json({ sha: st.dispatchSha })
  if (/\/commits\/[0-9a-f]+\/pulls$/.test(path)) json(st.commitPrOverrides || st.prs.map(association))
  if (path === R) json({ default_branch: 'main', permissions: st.permissions })
  if (path === R + '/branches/main/protection/required_status_checks') {
    if (st.noProtection) fail('gh: Branch not protected (HTTP 404)\n', 1, '{"message":"Branch not protected"}')
    json({ contexts: st.requiredContexts || ['build'], checks: [] })
  }
  if (path === R + '/rules/branches/main') json([])
  if (/\/commits\/[0-9a-f]+\/check-runs$/.test(path)) {
    const sha = path.split('/').at(-2)
    const verdict = next('ci:' + sha, st.ciBySha?.[sha] || (st.prs.some((p) => p.headRefOid === sha) ? st.prCi : st.ci))
    const collision = st.collidingReleaseChecks === true || st.collidingReleaseChecks === (st.prs.some((p) => p.headRefOid === sha) ? 'PR' : 'main')
    const releaseChecks = collision ? [{ id: 99, name: 'build', status: 'completed', conclusion: 'success', started_at: '2026-10-13T12:00:00Z', check_suite: { id: 99 }, app: { slug: 'github-actions' } }] : []
    if (verdict === 'none') json({ check_runs: releaseChecks })
    // A commit's checks as GitHub listed them, in place of the made-up ones (#2625)
    const listed = st.checksBySha?.[sha]
    if (listed) json({ check_runs: listed.map((k, i) => ({ id: k.name === 'changes' ? 3 : 100 + i, ...k, html_url: 'https://github.com/ijun17/centralu/actions/runs/1/job/' + i, started_at: '2026-10-13T10:00:00Z', check_suite: { id: 11 }, app: { slug: 'github-actions' } })) })
    const c = { green: ['completed', 'success'], failing: ['completed', 'failure'], pending: ['in_progress', null], cancelled: ['completed', 'cancelled'] }[verdict]
    // build.yml's full tier job, when a test names its conclusion on this commit (two tiers of CI)
    const changes = st.sameTreeNote?.sha === sha ? [{ id: 3, name: 'changes', status: 'completed', conclusion: 'success', html_url: 'https://github.com/ijun17/centralu/actions/runs/1/job/3', started_at: '2026-10-13T10:00:00Z', check_suite: { id: 11 }, app: { slug: 'github-actions' } }] : []
    const tier = st.fullTierBySha?.[sha] ? [{ id: 2, name: 'full tier', status: 'completed', conclusion: st.fullTierBySha[sha], html_url: 'https://github.com/ijun17/centralu/actions/runs/1/job/2', started_at: '2026-10-13T10:00:00Z', check_suite: { id: 11 }, app: { slug: 'github-actions' } }] : []
    json({ check_runs: [{ id: 1, name: 'build', status: c[0], conclusion: c[1], html_url: 'https://github.com/ijun17/centralu/actions/runs/1/job/1', started_at: '2026-10-13T10:00:00Z', check_suite: { id: 11 }, app: { slug: st.ciApp || 'github-actions' } }, ...tier, ...changes, ...releaseChecks] })
  }
  if (/\/commits\/[0-9a-f]+\/status$/.test(path)) json({ statuses: [] })
  if (path === R + '/actions/runs') json({ workflow_runs: (st.activeRuns || []).filter((r) => r.status === q.get('status')) })
  // The run a skipped push run's note names, and the note on its changes check (#2625)
  const one = /\/actions\/runs\/(\d+)$/.exec(path)
  const named = one && (st.sameTreeRuns || []).find((r) => r.id === Number(one[1]))
  if (named) json(named)
  if (one) fail('gh: Not Found (HTTP 404)\n', 1, '{"message":"Not Found"}')
  if (path === R + '/check-runs/3/annotations') json(st.sameTreeNote ? [{ message: st.sameTreeNote.message }] : [])
  if (path === R + '/actions/workflows/release.yml/runs' && q.get('event') === 'push' && st.seq?.tagRuns) json({ workflow_runs: next('tagRuns', []) })
  if (path === R + '/actions/workflows/release.yml/runs')
    json({ workflow_runs: st.runs.filter((r) => (!q.get('event') || r.event === q.get('event')) && (!q.get('head_sha') || r.head_sha === q.get('head_sha')) && (!q.get('branch') || r.head_branch === q.get('branch'))).reverse() })
  const jobs = /\/actions\/runs\/(\d+)\/jobs$/.exec(path)
  if (jobs) json({ jobs: next('jobs:' + jobs[1], st.jobs[jobs[1]] || []) })
  const pending = /\/actions\/runs\/(\d+)\/pending_deployments$/.exec(path)
  if (pending) json(next('pending:' + pending[1], st.pending[pending[1]] || []))
}
fail('fake gh: unexpected call ' + JSON.stringify(args) + '\n')
`

export type Run = { id: number; status: string; conclusion: string | null; event: string; head_branch: string; head_sha: string; html_url: string; created_at: string; display_title?: string }
export type State = {
  permissions: Record<string, boolean>
  ci: 'green' | 'failing' | 'pending' | 'none'
  prCi?: 'green' | 'failing' | 'pending' | 'none'
  collidingReleaseChecks?: boolean | 'main' | 'PR'
  ciApp?: string
  ciBySha?: Record<string, string>
  ciRunOverrides?: Record<string, Record<string, unknown>>
  commitPrOverrides?: unknown[]
  staleAttempt?: boolean
  files: Record<string, string>
  prs: { number: number; state: string; headRefName: string; baseRefName?: string; headRefOid?: string; mergeCommit?: { oid: string } }[]
  runs: Run[]
  jobs: Record<string, { name: string; status: string; conclusion: string | null }[]>
  pending: Record<string, unknown[]>
  dispatchSha?: string
  cancelled?: string[]
  seq?: Record<string, unknown[]>
  noProtection?: boolean
  requiredContexts?: string[]
  fullTierBySha?: Record<string, string>
  filesAt?: Record<string, Record<string, string>>
  activeRuns?: { id: number; status: string }[]
  registry?: Record<string, string | null>
  registryHidden?: Record<string, number>
  sameTreeRuns?: { id: number; [k: string]: unknown }[]
  checksBySha?: Record<string, { name: string; status: string; conclusion: string | null }[]>
  sameTreeNote?: { sha: string; message: string }
  dispatched?: { ref: string; inputs: Record<string, string> }[]
}

export const REGISTRY_NAMES = readdirSync(join(REPO_ROOT, 'packaging/npm'))
  .filter((d) => d !== 'centralu')
  .map((d) => JSON.parse(readFileSync(join(REPO_ROOT, 'packaging/npm', d, 'package.json'), 'utf8')).name as string)
export function registryServer() {
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    if (registryHold) {
      registryAsked?.()
      await registryHold
    }
    const st = gh.state<State>()
    const m = /^\/(.+)\/([^/]+)$/.exec(req.url ?? '')
    const name = m ? decodeURIComponent(m[1]!) : ''
    const hidden = st.registryHidden?.[name] ?? 0
    if (hidden > 0) {
      st.registryHidden![name] = hidden - 1
      gh.setState(st)
    }
    if (!m || hidden > 0 || !st.registry || !(name in st.registry)) return void res.writeHead(404).end('{}')
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name, version: m[2], ...(st.registry[name] ? { gitHead: st.registry[name] } : {}) }))
  }
  const server = createServer((req, res) => void answer(req, res))
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) })),
  )
}
export const published = (sha: string, names = REGISTRY_NAMES) => patchState((st) => (st.registry = Object.fromEntries(names.map((n) => [n, sha]))))

export const ref: MiniappRef = { projectId: 'p1', appId: 'project-board' }
export const agent: MiniappCaller = { kind: 'session', sessionId: 's1' }
export let root = ''
export let gitDirs: string[] = []
export let rt: Miniapps | null = null
export let gh: FakeGh
export let registry: { url: string; close: () => Promise<void> } | null = null
let registryHold: Promise<void> | null = null
let registryAsked: (() => void) | null = null
export function holdRegistry(hold: Promise<void> | null, asked: (() => void) | null = null): void {
  registryHold = hold
  registryAsked = asked
}


export function runtime() {
  const projectPath = join(root, 'project')
  cpSync(APP, join(projectPath, '.centralu/apps/project-board'), { recursive: true })
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projectPath, trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    env: gh.env({ GIT_CONFIG_NOSYSTEM: '1', PROJECT_BOARD_RUN_LOOK_MS: '10', PROJECT_BOARD_CI_POLL_MS: '10', PROJECT_BOARD_NPM_REGISTRY: registry!.url }, gitDirs),
    timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, probeTimeoutMs: 5_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

type Answer = any
export async function call(name: string, args: Record<string, unknown> = {}, caller: MiniappCaller = agent, signal?: AbortSignal) {
  const out = await rt!.call(ref, name, args, caller, signal ? { signal } : {})
  if (signal?.aborted) return { text: out.status, isError: true, data: { status: out.status } as Answer }
  if (!out.result) throw new Error(`${name} did not answer: ${out.status} ${out.error}`)
  return { text: resultText(out.result), isError: out.result.isError === true, data: out.result.structuredContent as Answer }
}
export const ghWrites = () => gh.calls().filter((c) => c.args[0] === 'api' && c.args[1] === '-X')
export const patchState = (fn: (s: State) => void) => gh.patchState<State>(fn)

export const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root } }).trim()
export function commitAll(cwd: string, message: string) {
  g(cwd, 'add', '-A')
  g(cwd, 'commit', '-q', '-m', message)
  return g(cwd, 'rev-parse', 'HEAD')
}
export const write = (base: string, path: string, text: string) => {
  mkdirSync(dirname(join(base, path)), { recursive: true })
  writeFileSync(join(base, path), text)
}

export type Repo = { work: string; origin: string; released: string; tip: string }

export const BRAND_PATH = 'packages/protocol/src/brand.ts'
export const BRAND_LITERAL = (version: string) => `export const APP_VERSION = '${version}'\n`
export const BRAND_IMPORT = "export { APP_VERSION } from './version.generated.js'\n"

export function repo({ version = BRAND_VERSION, switchAt = 'one' }: { version?: string; switchAt?: 'one' | 'two' | 'none' } = {}): Repo {
  const key = `${version} ${switchAt}`
  let made = madeRepos.get(key)
  if (!made) madeRepos.set(key, (made = makeRepo(version, switchAt)))
  const at = (dir: string) => ({ work: join(dir, 'work'), origin: join(dir, 'origin.git') })
  const from = at(made.dir)
  const { work, origin } = at(root)
  cpSync(from.origin, origin, { recursive: true })
  cpSync(from.work, work, { recursive: true })
  const config = join(work, '.git', 'config')
  const escaped = (path: string) => path.replaceAll('\\', '\\\\')
  writeFileSync(config, readFileSync(config, 'utf8').replaceAll(escaped(from.origin), escaped(origin)).replaceAll(from.origin, origin))
  const { released, tip } = made
  patchState((s) => (s.dispatchSha = tip))
  return { work, origin, released, tip }
}

export const madeRepos = new Map<string, { dir: string; released: string; tip: string }>()
export let madeRoot: string | null = null

export function makeRepo(version: string, switchAt: 'one' | 'two' | 'none') {
  madeRoot ??= realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-project-board-release-repos-')))
  const dir = join(madeRoot, String(madeRepos.size))
  mkdirSync(dir)
  const { origin, work } = githubStandIn(dir)
  g(work, 'config', 'remote.origin.pushurl', origin)
  write(work, BRAND_PATH, BRAND_LITERAL(version))
  for (const d of readdirSync(join(REPO_ROOT, 'packaging/npm'))) write(work, `packaging/npm/${d}/package.json`, readFileSync(join(REPO_ROOT, 'packaging/npm', d, 'package.json'), 'utf8'))
  write(work, 'docs/releasing.md', `Released ${version} on a Monday.\n`)
  const released = commitAll(work, `chore(release): ${version} (#541)`)
  g(work, 'tag', `v${version}`)
  write(work, '.github/workflows/build.yml', 'on:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test\n')
  write(work, 'a.txt', 'one\n')
  if (switchAt === 'one') write(work, BRAND_PATH, BRAND_IMPORT)
  commitAll(work, 'feat(ui): one (#10)')
  write(work, 'b.txt', 'two\n')
  if (switchAt === 'two') write(work, BRAND_PATH, BRAND_IMPORT)
  const tip = commitAll(work, 'fix: two (#11)')
  g(work, 'push', '-q', 'origin', 'main', `v${version}`)
  g(work, 'branch', '-q', '--set-upstream-to=origin/main')
  return { dir, released, tip }
}

export const releasedBefore = (s: Repo) => patchState((st) => (st.registry = { centralu: s.released }))

export const checkout = (work: string) => ({ branch: g(work, 'branch', '--show-current'), head: g(work, 'rev-parse', 'HEAD'), status: g(work, 'status', '--porcelain'), refs: g(work, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags', 'refs/centralu-release') })
export const remoteHas = (origin: string, refName: string) => {
  try {
    return g(origin, 'rev-parse', '--verify', '--quiet', refName)
  } catch {
    return null
  }
}
export const run = (extra: Partial<Run>): Run => ({
  id: 50,
  status: 'completed',
  conclusion: 'success',
  event: 'workflow_dispatch',
  head_branch: 'main',
  head_sha: '0'.repeat(40),
  html_url: `https://github.com/ijun17/centralu/actions/runs/${extra.id ?? 50}`,
  created_at: '2026-10-12T10:00:00Z',
  ...extra,
})


export function useReleaseApp(): void {
  useWarmProcessTable()
  beforeEach(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-project-board-release-')))
    mkdirSync(join(root, 'data'))
    gh = fakeGh(root, FAKE_GH, { inProcess: true })
    gitDirs = gitWrapper(gh.bin)
    const state: State = {
      permissions: { admin: true, maintain: true, push: true },
      ci: 'green',
      files: { '.github/PULL_REQUEST_TEMPLATE.md': TEMPLATE, 'docs/commit-conventions.md': CONVENTIONS_DOC },
      prs: [],
      runs: [],
      jobs: {},
      pending: {},
    }
    gh.setState(state)
    registry = await registryServer()
  })

  afterEach(async () => {
    await rt?.dispose({ awaitTree: true })
    rt = null
    registryHold = null
    registryAsked = null
    await registry?.close()
    registry = null
    await removeFakeDir(root)
  }, 30_000 * SLOW)

  afterAll(() => {
    endLeftoverFakes()
  }, 60_000 * SLOW)

  afterAll(async () => {
    if (madeRoot) await removeFakeDir(madeRoot)
  })
}
