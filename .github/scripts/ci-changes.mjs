import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const DOCS = [/^docs\//, /^[^/]+\.md$/, /^\.github\/ISSUE_TEMPLATE\//, /^\.github\/PULL_REQUEST_TEMPLATE\.md$/]
const TESTS = [/\.test\.(ts|tsx|mts|mjs)$/, /\.test-helpers\.(ts|mts)$/, /^e2e\//, /^tooling\//, /^vitest\.config\.ts$/]
const HOST_TEST_INPUTS = [/^tooling\/fixtures\/node-floor\.json$/, /^tooling\/fixtures\/host-lock-store-work\.json$/, /^tooling\/fixtures\/node-flags\.json$/]
const REMOTE_NODE_READ = [
  /^packages\/(agent-host|protocol|common)\//,
  /^tooling\/(launcher-|key-pairing-vector)/,
  /^packaging\/remote-runtime\.json$/,
  /^tooling\/host-process\.test-helpers\.ts$/,
  /^vitest\.config\.ts$/,
  /^tooling\/(aliases|vitest-data-dir|vitest-stall-setup|vitest-stall-watch|vitest-tmp-root|test-timing)\.ts$/,
  /^packaging\/npm\/centralu\/(bin\/[\w-]+\.mjs|package\.json)$/,
  /^scripts\/(frames-[\w-]+\.m?[jt]s|is-main\.mjs|relative-inside\.mjs|stamp-version\.mjs|app-version\.mjs)$/,
  /^tooling\/(free-port|remove-tree)\.ts$/,
  /^tooling\/modules\.js$/,
  ...HOST_TEST_INPUTS,
  /^docs\/(generated\/(method-rights|schema)\.md|programs\.md|theme\.schema\.json)$/,
  /^apps\/desktop\/src-tauri\/keeper\/src\/host_proc\/tests\.rs$/,
  /^LICENSE$/,
]
const WINDOW = [/^packages\/(ui|core|platform)\//, /^apps\/web\//]
const HOST_PRODUCT = [/^packages\/(agent-host|protocol|common)\//]
const SCREEN_INPUTS = [
  /^packages\/agent-host\/src\/(links\/scripted-agent|adapters\/frames\/(replay-agent|replay|scenarios|fakes)|adapters\/(claude|codex)\/recorded|adapters\/claude\/own-answers|adapters\/codex\/no-git|mail\/(mail|host-mail|mail-tool|mail-texts|messages|old-wake|delivery)|miniapps\/miniapps|machines\/machines|usage\/usage|kernel\/recall-match)\.test-helpers\.ts$/,
  /^tooling\/(pure-calls\.mjs|served-policy\.ts)$/,
  /^apps\/desktop\/src\//,
  /^apps\/desktop\/src-tauri\/(tauri\.conf\.json|src\/traffic_lights\.rs)$/,
  /^\.centralu\/apps\/project-board\/(ui\/|runtime\/mcp-app\.js$)/,
  /^scripts\/e2e-web-server\.mjs$/,
]
const E2E_RUNNER = [/^tooling\/(with-e2e-lock|e2e-affected|e2e-lock|dev-server|host-process\.test-helpers|test-timing)\.ts$/]
const EVERYTHING = [
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)package\.json$/,
  /^pnpm-(lock|workspace)\.yaml$/,
  /^\.npmrc$/,
  /^\.nvmrc$/,
  /(^|\/)vite\.config\.[cm]?[jt]s$/,
  /^tooling\/(aliases|app-build)\.ts$/,
  /^\.github\/(workflows|scripts|actions)\//,
]
const CACHED_BY_MAIN = [...EVERYTHING, /(^|\/)Cargo\.(toml|lock)$/, /^packaging\/remote-runtime\.json$/]
const matches = (patterns, file) => patterns.some((p) => p.test(file))
const ALL = { bundle: true, host: true, host_tests: true, remote_node: true, code: true }
const GROUPS = Object.keys(ALL)

export function classify(files) {
  if (files === null || files.some((f) => matches(EVERYTHING, f))) return { ...ALL }
  const nonDocs = files.filter((f) => !matches(DOCS, f))
  const product = nonDocs.filter((f) => !matches(TESTS, f))
  return {
    bundle: product.length > 0,
    host: product.some((f) => !matches(WINDOW, f)) || nonDocs.some((f) => matches(HOST_TEST_INPUTS, f)),
    host_tests: nonDocs.some((f) => !matches(WINDOW, f) && !f.startsWith('e2e/')),
    remote_node: files.some((f) => matches(REMOTE_NODE_READ, f)),
    code: nonDocs.length > 0,
  }
}

export const JOB_GROUPS = [
  ['linux-x64', 'bundle'],
  ['linux-arm64', 'bundle'],
  ['darwin-arm64', 'bundle'],
  ['windows-x64', 'bundle'],
  ['keeper e2e', 'host'],
  ['host tests, remote Node', 'remote_node'],
  ['e2e (webkit', 'code'],
  ['e2e (chromium', 'code'],
  ['ux tasks', 'code'],
]

export function jobGroup(name) {
  const hit = JOB_GROUPS.find(([key]) => name === key || name.startsWith(`${key} `) || name.startsWith(`${key}(`))
  return hit ? hit[1] : null
}

export const reaches = (files, jobs) => {
  const needs = classify(files)
  return jobs.some((job) => {
    const group = jobGroup(job)
    return group === null || needs[group] === true
  })
}

export function screenFiles(files) {
  if (files === null) return null
  return files.filter((f) => !matches(DOCS, f) && (matches(EVERYTHING, f) || f.startsWith('e2e/') || matches(SCREEN_INPUTS, f) || matches(E2E_RUNNER, f) || (!matches(TESTS, f) && (matches(WINDOW, f) || matches(HOST_PRODUCT, f)))))
}

export const screenChanged = (files) => screenFiles(files)?.length !== 0

const needsEveryJob = (files) => Object.values(classify(files)).every(Boolean) && screenChanged(files)

export const maySkip = ({ onMain, dispatch, skipPassed }) => (dispatch ? skipPassed && !onMain : onMain)

export function tierOf({ files, onMain = false, dispatch = false, dispatchTier = 'full', draft = false, skipPassed = false, passed = null, next = null }) {
  if (next) return { tier: 'none', why: next }
  if (passed && maySkip({ onMain, dispatch, skipPassed })) return { tier: 'none', why: `run ${passed.id} on ${passed.branch} passed the full tier on this exact tree (${passed.url})` }
  if (onMain) return { tier: 'full', why: 'the commit is on main' }
  if (dispatch && dispatchTier === 'quick' && files !== null) {
    if (needsEveryJob(files)) return { tier: 'full', why: 'a batch whose files reach every job, so main need not run them again on its tree' }
    return { tier: 'batch', why: 'a manual run that asked for the quick tier, as the merge queue starts for a batch: the checks its files can affect' }
  }
  if (dispatch) return { tier: 'full', why: 'a manual run (workflow_dispatch)' }
  if (files === null) return { tier: 'full', why: 'the changed files are not known' }
  if (draft) return { tier: 'none', why: "a draft pull request, as a stack's lower PRs are: nothing runs until it is marked ready for review" }
  return { tier: 'quick', why: 'a pull request: the full tier runs in the merge queue' }
}

export const CHANGED_MAX = 16_000

export function outputs(tier, needs, files = null) {
  const full = tier === 'full'
  const batch = tier === 'batch'
  const listed = batch && files !== null && !files.some((f) => matches(EVERYTHING, f)) ? JSON.stringify(files.filter((f) => !matches(DOCS, f))) : ''
  const changed = listed.length <= CHANGED_MAX ? listed : ''
  return {
    quick: tier === 'none' ? 'off' : 'true',
    full: full ? 'true' : 'off',
    batch: batch ? 'true' : 'off',
    ...Object.fromEntries(GROUPS.map((g) => [g, full || batch ? String(needs[g]) : 'off'])),
    changed,
    e2e_affected: batch ? String(changed !== '' && !screenChanged(files)) : 'off',
  }
}

export function failFastOf({ files, onMain = false, dispatch = false }) {
  return dispatch && !onMain && files !== null
}

export function draftOf(eventPath) {
  if (!eventPath) return false
  try {
    return JSON.parse(readFileSync(eventPath, 'utf8'))?.pull_request?.draft === true
  } catch {
    return false
  }
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

export function changedFiles(cwd = process.cwd(), main = 'origin/main') {
  try {
    git(cwd, ['rev-parse', '--verify', '--quiet', `${main}^{commit}`])
  } catch {
    return { files: null, why: `${main} is not in this checkout` }
  }
  try {
    git(cwd, ['merge-base', '--is-ancestor', 'HEAD', main])
    return { files: null, onMain: true, why: `HEAD is on ${main}` }
  } catch {}
  let base
  try {
    base = git(cwd, ['merge-base', 'HEAD', main]).trim()
  } catch {
    return { files: null, why: `HEAD shares no history with ${main} here` }
  }
  const out = git(cwd, ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'])
  return { files: out.split('\0').filter(Boolean), base, why: `against its merge-base with ${main}, ${base.slice(0, 12)}` }
}

export function nextAnswers({ repo, cwd = process.cwd(), main = 'origin/main', batches = 'refs/remotes/origin/queue', api = ghApi }) {
  const [commit, tree] = git(cwd, ['log', '-1', '--format=%H %T']).trim().split(' ')
  const landing = git(cwd, ['for-each-ref', '--format=%(refname:lstrip=-2)%09%(refname)', batches]).split('\n').filter(Boolean).map((l) => l.split('\t')).find(([, b]) => {
    const [last, ...below] = git(cwd, ['log', '--first-parent', '--format=%T', `${main}..${b}`]).trim().split('\n')
    return last !== tree && below.includes(tree)
  })
  if (landing) return `the rest of ${landing[0]} lands on this commit next, and the run of its last commit answers for all`
  try {
    if (repo && api(`repos/${repo}/compare/${commit}...main`).status === 'ahead') return 'main has moved on past this commit, and the run of its newest commit answers for both'
  } catch {}
  return null
}

export const FULL_TIER_CHECK = 'full tier'
const WORKFLOW_PATH = '.github/workflows/build.yml'
const WORKFLOW_FILE = WORKFLOW_PATH.split('/').pop()

export const ranOnTree = (r, { repo, tree }) =>
  (r.event === 'workflow_dispatch' || r.event === 'push') && r.path === WORKFLOW_PATH && r.head_repository?.full_name === repo && r.head_commit?.tree_id === tree

export const standsForTree = (r, at) => r.event === 'workflow_dispatch' && r.status === 'completed' && r.conclusion === 'success' && ranOnTree(r, at)

export const fullTierPassed = (jobs) => jobs.some((j) => j.name === FULL_TIER_CHECK && j.conclusion === 'success')

export const sameTreeNote = (run) => `Ran no job: run ${run.id} on ${run.branch} passed the full tier on this exact tree.`

export const jsonOf = (command, args) => JSON.parse(execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }))
const COMPARE_LISTS = 300
const ghApi = (path) => jsonOf('gh', ['api', path])

export function passedOnTree({ repo, tree, base, api = ghApi }) {
  try {
    let why = 'no manual run passed the full tier on this tree'
    const runs = api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&status=success&per_page=100`).workflow_runs ?? []
    for (const r of runs.filter((x) => standsForTree(x, { repo, tree }))) {
      if (!fullTierPassed(api(`repos/${repo}/actions/runs/${r.id}/jobs?filter=latest&per_page=100`).jobs ?? [])) continue
      let under = base
      if (!under) {
        const { merge_base_commit, files } = api(`repos/${repo}/compare/main...${r.head_sha}`)
        if (files.length >= COMPARE_LISTS || files.some((f) => matches(CACHED_BY_MAIN, f.filename))) {
          why = `run ${r.id} changed what caches are made from, or too many files to tell, and only a run on main writes caches every branch reads`
          continue
        }
        under = merge_base_commit.sha
      }
      const own = (api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=push&branch=main&head_sha=${under}&per_page=10`).workflow_runs ?? [])[0]
      if (own?.status === 'completed' && own.conclusion === 'success') return { run: { id: r.id, branch: r.head_branch, url: r.html_url } }
      why = `the commit of main under it, ${under.slice(0, 12)}, has no successful run of its own${own ? ` (${own.conclusion ?? own.status})` : ''}, and a skip never stands on a main that is not green`
    }
    return { run: null, why }
  } catch (e) {
    return { run: null, why: `GitHub's runs could not be read: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` }
  }
}

function passedRun({ onMain, dispatch, skipPassed, base, repo, cwd = process.cwd() }) {
  if (!repo || !maySkip({ onMain, dispatch, skipPassed }) || !(onMain || base)) return null
  const found = passedOnTree({ repo, tree: git(cwd, ['rev-parse', 'HEAD^{tree}']).trim(), base })
  if (found.run) console.log(`::notice title=Same tree::${sameTreeNote(found.run)}`)
  else console.log(`${onMain ? 'The full tier runs on this commit of main' : 'This run stands on no other'}: ${found.why}.`)
  return found.run
}

function screenMain() {
  const files = JSON.parse(readFileSync(0, 'utf8'))
  if (!Array.isArray(files) || !files.every((f) => typeof f === 'string')) throw new Error('a JSON list of file names was expected on stdin')
  const hits = screenFiles(files)
  console.log(JSON.stringify({ screen: hits.length > 0, file: hits[0] ?? null, count: files.length }))
}

function reachMain() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const names = (list) => Array.isArray(list) && list.every((f) => typeof f === 'string')
  if (!names(input?.jobs) || !Array.isArray(input.commits) || !input.commits.every((c) => typeof c?.sha === 'string' && names(c.files)))
    throw new Error('{ jobs, commits: [{ sha, files }] } was expected on stdin')
  const groups = Object.fromEntries(input.jobs.map((j) => [j, jobGroup(j)]))
  console.log(JSON.stringify({ groups, reach: Object.fromEntries(input.commits.map((c) => [c.sha, reaches(c.files, input.jobs)])) }))
}

function main() {
  if (process.argv.includes('--screen')) return screenMain()
  if (process.argv.includes('--reach')) return reachMain()
  const dispatch = process.env.EVERYTHING === 'true' || process.env.EVERYTHING === 'false'
  const changed = changedFiles()
  const dispatchTier = process.env.DISPATCH_TIER === 'quick' ? 'quick' : 'full'
  const skipPassed = process.env.SKIP_PASSED === 'true'
  const repo = process.env.PASSED_RUNS_REPO
  const next = changed.onMain && process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_RUN_ATTEMPT === '1' ? nextAnswers({ repo }) : null
  const passed = next ? null : passedRun({ onMain: changed.onMain === true, dispatch, skipPassed, base: changed.base, repo })
  const { tier, why } = tierOf({ files: changed.files, onMain: changed.onMain === true, dispatch, dispatchTier, skipPassed, draft: !dispatch && draftOf(process.env.GITHUB_EVENT_PATH), passed, next })
  const files = process.env.EVERYTHING === 'true' && tier !== 'batch' ? null : changed.files
  const failFast = failFastOf({ files: changed.files, onMain: changed.onMain === true, dispatch })
  const lines = [...Object.entries(outputs(tier, classify(files), files)).map(([k, v]) => `${k}=${v}`), `fail_fast=${failFast}`, `next_answers=${next !== null}`]
  console.log(`The ${tier} tier: ${why}.`)
  if (failFast) console.log('A failed verify cancels the rest of this run (a manual run).')
  if (tier === 'full' || tier === 'batch') console.log(files === null ? `Every job runs: ${process.env.EVERYTHING === 'true' ? 'a manual run asked for everything' : changed.why}.` : `${files.length} changed file(s), ${changed.why}:\n${files.map((f) => `  ${f}`).join('\n')}`)
  console.log(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
