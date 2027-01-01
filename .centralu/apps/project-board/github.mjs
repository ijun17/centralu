import { runProgram } from './system.mjs'
import { tmpdir } from 'node:os'
import { CANCELED_NOTE, LOST_RUNNER_NOTE, shutdownAt } from './run-failure.mjs'
import { short } from './util.mjs'
import { doneStatus } from './ci.mjs'
import { isOurs } from './ours.mjs'
import { now as clock } from './clock.mjs'

const GH_TIMEOUT_MS = 30_000
const MAX_PAGES = 20

export class GitHubError extends Error {
  constructor(kind, message, { lost = false, status = 0 } = {}) {
    super(message)
    this.kind = kind
    this.lost = lost
    this.status = status
  }
}

const SCOPE = /INSUFFICIENT_SCOPES|required scopes|has not been granted the required scope|needs the "(read:)?project" scope/i
const FORBIDDEN = /\bFORBIDDEN\b|Resource not accessible by|does not have permission to|must have (?:write|admin) access/i
const RATE = /rate limit|HTTP 429|abuse detection/i
const AUTH = /gh auth login|not logged in|authentication required|HTTP 401|Bad credentials|no oauth token/i
const NETWORK =
  /error connecting to|could not resolve host|no such host|dial tcp|i\/o timeout|connection refused|network is unreachable|TLS handshake|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND/i

export function classify(text) {
  const t = String(text ?? '').trim()
  const first = t.split('\n').find((l) => l.trim()) ?? ''
  if (SCOPE.test(t))
    return new GitHubError(
      'scope',
      'The GitHub login gh uses lacks the "project" scope this app needs. Run `gh auth refresh -s project` in a terminal, then refresh.',
    )
  if (RATE.test(t)) return new GitHubError('rate', `GitHub's rate limit was reached (${first.replace(/^gh:\s*/, '')}). Wait a few minutes, then try again.`)
  if (FORBIDDEN.test(t))
    return new GitHubError(
      'forbidden',
      `The GitHub login gh uses may not change this project (GitHub said: ${first.replace(/^gh:\s*/, '')}). Ask the project's owner for write access, then try again.`,
    )
  if (AUTH.test(t)) return new GitHubError('auth', 'gh is not logged in to github.com. Run `gh auth login` in a terminal, then refresh.')
  if (NETWORK.test(t)) return new GitHubError('network', `GitHub could not be reached (${first.replace(/^gh:\s*/, '')}). Check the network, then refresh.`)
  return new GitHubError('github', `GitHub answered with an error: ${first.replace(/^gh:\s*/, '') || 'no message'}`)
}

async function runGh(args, { timeoutMs = GH_TIMEOUT_MS, cwd, input } = {}) {
  try {
    const env = { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: '' }
    const { stdout } = await runProgram('gh', args, { cwd, timeoutMs, input, maxBuffer: 64 * 1024 * 1024, env })
    return stdout
  } catch (error) {
    if (error.code === 'ENOENT')
      throw new GitHubError('gh-missing', 'The GitHub CLI (gh) was not found on this machine. Install it from https://cli.github.com, run `gh auth login`, then refresh.')
    if (error.killed) throw new GitHubError('network', `gh did not answer within ${Math.round(timeoutMs / 1000)} s. Check the network, then refresh.`)
    throw Object.assign(classify(`${error.stderr}
${error.stdout}`), { stdout: error.stdout, stderr: error.stderr, status: httpStatus(error) })
  }
}

export async function graphql(query, variables = {}) {
  const args = ['api', 'graphql', '-f', `query=${query}`]
  for (const [k, v] of Object.entries(variables)) {
    if (v === undefined || v === null) continue
    args.push(typeof v === 'string' ? '-f' : '-F', `${k}=${v}`)
  }
  let out
  let status = 0
  try {
    out = await runGh(args)
  } catch (e) {
    if (!(e instanceof GitHubError) || !e.stdout) throw e
    out = e.stdout
    status = e.status
    const errors = parseJson(out)?.errors
    if (!Array.isArray(errors) || errors.length === 0) throw e
  }
  const json = parseJson(out)
  if (!json) throw new GitHubError('github', 'gh answered with something that is not JSON.')
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const text = json.errors.map((x) => `${x.type ?? ''} ${x.message ?? ''}`.trim()).join('\n')
    const err = classify(text)
    if (err.kind === 'github' && json.errors.some((x) => x.type === 'NOT_FOUND')) err.kind = 'not-found'
    err.status = status || httpStatus({ stderr: text })
    throw err
  }
  return json.data
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const BOARD_QUERY = `query($owner: String!, $number: Int!, $after: String) {
  repositoryOwner(login: $owner) {
    ... on ProjectV2Owner {
      projectV2(number: $number) {
        id title url
        fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
        items(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id isArchived
            content {
              __typename
              ... on Issue { number title url state repository { nameWithOwner } }
              ... on PullRequest { number title url state isDraft repository { nameWithOwner } }
              ... on DraftIssue { title }
            }
            fieldValues(first: 30) {
              nodes { ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2SingleSelectField { name } } } }
            }
          }
        }
      }
    }
  }
}`

export async function readBoard(config) {
  const nodes = []
  let project = null
  let after
  for (let page = 0; page < MAX_PAGES; page++) {
    let data
    try {
      data = await graphql(BOARD_QUERY, { owner: config.owner, number: config.number, after })
    } catch (e) {
      if (e instanceof GitHubError && e.kind === 'not-found') throw notFound(config)
      throw e
    }
    const p = data?.repositoryOwner?.projectV2
    if (!p) throw notFound(config)
    project ??= p
    nodes.push(...(p.items?.nodes ?? []))
    if (!p.items?.pageInfo?.hasNextPage) break
    after = p.items.pageInfo.endCursor
  }
  const selects = (project.fields?.nodes ?? []).filter((f) => f && Array.isArray(f.options))
  const field = (name) => {
    const f = selects.find((x) => x.name.toLowerCase() === name.toLowerCase())
    if (!f) throw new GitHubError('setup', `The project has no single-select field named "${name}" (see project.json).`)
    return { id: f.id, name: f.name, options: f.options.map((o) => ({ id: o.id, name: o.name })) }
  }
  const fields = { status: field(config.fields.status), priority: field(config.fields.priority), area: field(config.fields.area) }
  const items = nodes.filter((n) => n && !n.isArchived).map((n) => toItem(n, fields))
  const archived = nodes.filter((n) => n?.isArchived).map((n) => toItem(n, fields))
  return {
    project: { id: project.id, title: project.title, url: project.url, owner: config.owner, number: config.number },
    fields,
    items,
    archived,
    fetchedAt: new Date(clock()).toISOString(),
  }
}

const notFound = (config) =>
  new GitHubError('not-found', `GitHub Project #${config.number} of ${config.owner} was not found, or the account gh is logged in as cannot see it. A project can be private to its owner: ask for access, or point project.json at a project your account can see.`)

function toItem(node, fields) {
  const values = {}
  for (const v of node.fieldValues?.nodes ?? []) if (v?.field?.name) values[v.field.name] = v.name
  const c = node.content
  const type = !c ? 'hidden' : c.__typename === 'PullRequest' ? 'pull' : c.__typename === 'Issue' ? 'issue' : 'draft'
  return {
    itemId: node.id,
    type,
    number: c?.number ?? null,
    title: c?.title ?? 'An item this GitHub login cannot see',
    url: c?.url ?? null,
    state: c?.state ?? null,
    draft: c?.isDraft === true,
    repository: c?.repository?.nameWithOwner ?? null,
    status: values[fields.status.name] ?? null,
    priority: values[fields.priority.name] ?? null,
    area: values[fields.area.name] ?? null,
  }
}

export async function setOption(projectId, itemId, fieldId, optionId) {
  await graphql(
    `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
      updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } }
    }`,
    { project: projectId, item: itemId, field: fieldId, option: optionId },
  )
}

export async function findContent(repo, number) {
  const [owner, name] = repo.split('/')
  let data
  try {
    data = await graphql(
      `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          issueOrPullRequest(number: $number) {
            __typename
            ... on Issue { id number title url }
            ... on PullRequest { id number title url }
          }
        }
      }`,
      { owner, name, number },
    )
  } catch (e) {
    if (e instanceof GitHubError && e.kind === 'not-found') return null
    throw e
  }
  const c = data?.repository?.issueOrPullRequest
  if (!c) return null
  return { id: c.id, type: c.__typename === 'PullRequest' ? 'pull' : 'issue', number: c.number, title: c.title, url: c.url }
}

export async function addContent(projectId, contentId) {
  const data = await graphql(
    `mutation($project: ID!, $content: ID!) {
      addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
    }`,
    { project: projectId, content: contentId },
  )
  return data?.addProjectV2ItemById?.item?.id ?? null
}

export function parseItemRef(input, defaultRepo) {
  const s = String(input ?? '').trim()
  let m = /^#?(\d+)$/.exec(s)
  if (m) return { repo: defaultRepo, number: Number(m[1]) }
  m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(s)
  if (m) return { repo: m[1], number: Number(m[2]) }
  m = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/i.exec(s)
  if (m) return { repo: m[1], number: Number(m[2]) }
  throw new GitHubError(
    'input',
    `"${s}" is not an issue or pull request. Give a number such as 8 or #8, owner/repo#8, or a github.com issue or pull request URL.`,
  )
}

const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim()

export function resolveOption(field, value) {
  const o = field.options.find((x) => norm(x.name) === norm(value))
  if (!o) throw new GitHubError('input', `${field.name} "${value}" does not exist in this project. Choose one of: ${field.options.map((x) => x.name).join(', ')}.`)
  return o
}

const REPO = /^[\w.-]+\/[\w.-]+$/
const REF = /^[\w./-]+$/
const GRAPHQL_FAILED = /Something went wrong while executing your query/i
const httpStatus = (e) => {
  if (e instanceof GitHubError && e.status) return e.status
  const said = String(e?.stderr ?? '')
  return Number(/HTTP (\d{3})/.exec(said)?.[1] ?? (GRAPHQL_FAILED.test(said) ? 500 : 0))
}
const firstLine = (e) =>
  String(e?.stderr || e?.message || e)
    .split('\n')
    .map((l) => l.replace(/^gh:\s*/, '').trim())
    .find(Boolean) ?? 'no message'
export const FATAL = new Set(['network', 'auth', 'gh-missing', 'rate'])

const DROPPED = /\bEOF\b|connection (?:reset|closed)|broken pipe/i

export const isOutage = (e) => e instanceof GitHubError && (FATAL.has(e.kind) || e.status >= 500 || (e.lost === true && e.status === 0 && DROPPED.test(e.message)))
export const ownFailure = (e) => e instanceof GitHubError && !isOutage(e)

export const countsTowardLimit = (e) => !(FATAL.has(e.kind) && !(e.status >= 500))

function refusal(what, e) {
  const status = httpStatus(e)
  return new GitHubError('github', `GitHub refused ${what}: ${firstLine(e)}`, { lost: status < 400 || status >= 500, status })
}

async function refusing(what, call) {
  try {
    return await call()
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    throw refusal(what, e)
  }
}

export function checkRepo(repo) {
  if (!REPO.test(String(repo))) throw new GitHubError('input', `"${repo}" is not a repository; give owner/name.`)
}

async function restJson(path, { missing = [] } = {}) {
  let out
  try {
    out = await runGh(['api', path])
  } catch (e) {
    if (e instanceof GitHubError && !FATAL.has(e.kind) && missing.includes(httpStatus(e))) return null
    if (e instanceof GitHubError && !FATAL.has(e.kind)) throw new GitHubError('github', `GitHub answered ${path.split('?')[0]} with: ${firstLine(e)}`, { status: httpStatus(e) })
    throw e
  }
  const json = parseJson(out)
  if (json === null) throw new GitHubError('github', `gh answered ${path.split('?')[0]} with something that is not JSON.`)
  return json
}

export async function readRepo(repo) {
  checkRepo(repo)
  const r = await restJson(`repos/${repo}`, { missing: [404] })
  if (!r) throw new GitHubError('not-found', `The repository ${repo} was not found, or the account gh is logged in as cannot see it.`)
  return { permissions: r.permissions ?? {}, defaultBranch: r.default_branch ?? 'main' }
}

const PR_FIELDS = 'number,title,body,state,isDraft,mergeable,headRefOid,headRefName,baseRefName,isCrossRepository,url,mergeCommit,author'

export const QUEUE_PR_FIELDS = `${PR_FIELDS},mergeStateStatus,labels`

export async function readPr(repo, number, fields = PR_FIELDS) {
  checkRepo(repo)
  let out
  try {
    out = await runGh(['pr', 'view', String(number), '-R', repo, '--json', fields])
  } catch (e) {
    if (e instanceof GitHubError && !FATAL.has(e.kind)) throw new GitHubError('not-found', `${repo}#${number} is not a pull request this GitHub login can see (${firstLine(e)}).`, { status: httpStatus(e) })
    throw e
  }
  const pr = parseJson(out)
  if (!pr) throw new GitHubError('github', 'gh pr view answered with something that is not JSON.')
  return pr
}

export async function resolveRef(repo, ref) {
  checkRepo(repo)
  if (!REF.test(String(ref))) throw new GitHubError('input', `"${ref}" is not a branch, tag or commit.`)
  const c = await restJson(`repos/${repo}/commits/${ref}`, { missing: [404, 422] })
  if (!c?.sha) throw new GitHubError('not-found', `${repo} has no branch, tag or commit "${ref}".`)
  return c.sha
}

export async function readRequired(repo, base, workflows, workflowCheckNames, head, { at } = {}) {
  checkRepo(repo)
  const names = new Set()
  const protection = await restJson(`repos/${repo}/branches/${encodeURIComponent(base)}/protection/required_status_checks`, { missing: [403, 404] })
  for (const c of protection?.contexts ?? []) names.add(c)
  for (const c of protection?.checks ?? []) if (c?.context) names.add(c.context)
  const rules = await restJson(`repos/${repo}/rules/branches/${encodeURIComponent(base)}`, { missing: [403, 404] })
  for (const r of Array.isArray(rules) ? rules : [])
    if (r?.type === 'required_status_checks') for (const c of r.parameters?.required_status_checks ?? []) if (c?.context) names.add(c.context)
  if (names.size) return { names: [...names], unresolved: [], source: `branch protection of ${base}` }

  const found = []
  const ownJobs = new Map()
  const unresolved = []
  const read = []
  let added = 0
  const own = at ?? base
  for (const ref of at ? [at] : head ? [base, head] : [base]) {
    for (const path of workflows ?? []) {
      let text
      try {
        text = await runGh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`])
      } catch (e) {
        if (e instanceof GitHubError && !FATAL.has(e.kind) && httpStatus(e) === 404) continue
        throw e
      }
      const w = workflowCheckNames(text)
      const file = path.split('/').pop()
      if (ref === own) {
        found.push(...w.names)
        for (const [id, ns] of Object.entries(w.jobs)) ownJobs.set(`${file} ${id}`, ns)
        unresolved.push(...w.unresolved.map((j) => `${file} job ${j}`))
        read.push(file)
      } else {
        const swapped = new Set()
        for (const [id, ns] of Object.entries(w.jobs)) {
          const old = ownJobs.get(`${file} ${id}`)
          if (!old) continue
          for (const n of old) if (!ns.includes(n) && found.includes(n)) found.splice(found.indexOf(n), 1)
          for (const n of ns) swapped.add(n)
        }
        for (const n of w.names) if (!found.includes(n)) (found.push(n), swapped.has(n) || added++)
        unresolved.push(...w.unresolved.map((j) => `${file} job ${j} (added by the pull request)`))
      }
    }
  }
  if (!found.length && !unresolved.length) return { names: null, unresolved: [], source: 'no required set found, so every reported check counts' }
  const plus = added ? `, plus ${added} job${added === 1 ? '' : 's'} the pull request adds` : ''
  return { names: [...new Set(found)], unresolved, added, source: `${read.join(', ')} on ${at ? short(at) : base}${plus}` }
}

export async function readWorkflowChecks(repo, sha, { workflows, event, branch, pr, runId } = {}) {
  checkRepo(repo)
  const runs = new Map()
  let associated = null
  for (const path of workflows ?? []) {
    const file = path.split('/').pop()
    if (!WORKFLOW.test(file)) throw new GitHubError('input', `"${path}" is not a workflow file name.`)
    const q = new URLSearchParams({ head_sha: sha, per_page: '100', ...(event ? { event } : {}), ...(branch ? { branch } : {}) })
    const pages = parseJson(await runGh(['api', '--paginate', '--slurp', `repos/${repo}/actions/workflows/${file}/runs?${q}`]))
    for (const page of pages ?? []) for (const run of page.workflow_runs ?? []) {
      if (run.head_sha !== sha || (event && run.event !== event) || (branch && run.head_branch !== branch) || (runId !== undefined && run.id !== runId)) continue
      if (pr) {
        if (run.head_branch !== pr.headRefName || run.head_repository?.full_name !== repo) continue
        let prs = run.pull_requests ?? []
        if (!prs.length) {
          associated ??= await restJson(`repos/${repo}/commits/${sha}/pulls?per_page=100`)
          if (associated?.length !== 1) continue
          prs = associated
        }
        if (!prs.some((p) => p.number === pr.number && p.base?.ref === pr.baseRefName && p.head?.sha === sha && p.head?.ref === pr.headRefName)) continue
      }
      const old = runs.get(run.id)
      if (!old || (run.run_attempt ?? 1) >= (old.run_attempt ?? 1)) runs.set(run.id, { ...run, status: doneStatus(run) })
    }
  }
  const suites = new Set([...runs.values()].map((r) => r.check_suite_id).filter(Boolean))
  const reported = (await readChecks(repo, sha)).filter((c) => c.kind === 'run' && c.appSlug === 'github-actions' && suites.has(c.suiteId))
  return { reported, runs: [...runs.values()] }
}

export async function readChecks(repo, sha) {
  checkRepo(repo)
  const out = []
  for (let page = 1; page <= 10; page++) {
    const r = await restJson(`repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`)
    const runs = r?.check_runs ?? []
    for (const c of runs) {
      const job = /\/job\/(\d+)/.exec(c.html_url ?? '')?.[1] ?? (c.app?.slug === 'github-actions' ? String(c.id) : null)
      out.push({ kind: 'run', appSlug: c.app?.slug, suiteId: c.check_suite?.id, name: c.name, status: doneStatus(c), conclusion: c.conclusion, id: c.id, jobId: job, url: c.html_url ?? null, at: c.started_at ?? c.completed_at ?? null })
    }
    if (runs.length < 100) break
  }
  const s = await restJson(`repos/${repo}/commits/${sha}/status`)
  for (const st of s?.statuses ?? []) out.push({ kind: 'status', name: st.context, state: st.state, id: st.id, jobId: null, url: st.target_url ?? null, at: st.updated_at ?? null })
  return out
}

export async function readJobLog(repo, jobId) {
  checkRepo(repo)
  const path = `repos/${repo}/actions/jobs/${jobId}/logs`
  try {
    return await runGh(['api', '--allow-escape-sequences', path], { timeoutMs: 60_000 }).catch((e) => {
      if (/unknown flag/.test(e?.stderr ?? '')) return runGh(['api', path], { timeoutMs: 60_000 })
      throw e
    })
  } catch (e) {
    if (e instanceof GitHubError && !FATAL.has(e.kind)) throw new GitHubError('github', `the log of job ${jobId} could not be read: ${firstLine(e)}`, { status: httpStatus(e) })
    throw e
  }
}

export const GUARD_NOTE = '<!-- main-guard note -->'

async function issueView(repo, number, fields) {
  checkRepo(repo)
  const j = parseJson(await runGh(['issue', 'view', String(number), '-R', repo, '--json', fields]))
  if (!j) throw new GitHubError('github', 'gh issue view answered with something that is not JSON.')
  return j
}

export async function readIssueText(repo, number) {
  const j = await issueView(repo, number, 'body,comments,state')
  const comments = (j.comments ?? []).filter((c) => isOurs(c?.author?.login, c?.viewerDidAuthor)).map((c) => c?.body ?? '').filter((b) => !b.startsWith(GUARD_NOTE))
  return { text: [j.body ?? '', ...comments].join('\n\n'), state: j.state ?? null }
}

export async function listOpenIssues(repo) {
  checkRepo(repo)
  const pages = parseJson(await runGh(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=open&per_page=100`]))
  return (pages ?? []).flat().filter((i) => i && !i.pull_request && Number.isInteger(i.number)).map((i) => ({ number: i.number, author: i.user?.login, labels: (i.labels ?? []).map((l) => l?.name).filter((n) => typeof n === 'string') }))
}

export async function readIssue(repo, number) {
  let j
  try {
    j = await issueView(repo, number, 'title,body,state,url')
  } catch (e) {
    if (ownFailure(e)) throw new GitHubError('not-found', `${repo}#${number} is not an issue or pull request this GitHub login can see (${firstLine(e)}).`, { status: httpStatus(e) })
    throw e
  }
  return { title: j.title ?? '', body: j.body ?? '', state: j.state ?? null, pull: /\/pull\/\d+$/.test(j.url ?? '') }
}

export async function mergePr(repo, number, sha, subject, body) {
  checkRepo(repo)
  try {
    await runGh(['pr', 'merge', String(number), '-R', repo, '--squash', '--match-head-commit', sha, '--subject', subject, '--body', body], {
      cwd: tmpdir(),
      timeoutMs: 120_000,
    })
    return null
  } catch (e) {
    if (isOutage(e)) throw e
    return firstLine(e)
  }
}

export async function markReady(repo, number) {
  checkRepo(repo)
  await refusing(`to mark ${repo}#${number} ready for review`, () => runGh(['pr', 'ready', String(number), '-R', repo], { cwd: tmpdir() }))
}

export async function markDraft(repo, number) {
  checkRepo(repo)
  await refusing(`to turn ${repo}#${number} into a draft`, () => runGh(['pr', 'ready', String(number), '--undo', '-R', repo], { cwd: tmpdir() }))
}

export async function deleteBranch(repo, branch) {
  checkRepo(repo)
  if (!REF.test(String(branch))) return `"${branch}" is not a branch name`
  try {
    await runGh(['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`])
    return null
  } catch (e) {
    return firstLine(e)
  }
}

export async function rerunRun(repo, runId, { failedOnly = false } = {}) {
  checkRepo(repo)
  await refusing(`to rerun run ${runId}`, () => runGh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${Number(runId)}/${failedOnly ? 'rerun-failed-jobs' : 'rerun'}`]))
}

export async function closePr(repo, number, comment) {
  checkRepo(repo)
  try {
    await runGh(['pr', 'close', String(number), '-R', repo, '--comment', comment], { cwd: tmpdir() })
    return null
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    return firstLine(e)
  }
}

export async function containsCommit(repo, ancestor, head) {
  checkRepo(repo)
  const c = await restJson(`repos/${repo}/compare/${encodeURIComponent(ancestor)}...${encodeURIComponent(head)}`, { missing: [404] })
  return c?.status === 'ahead' || c?.status === 'identical'
}

export const COMPARE_FILES_MAX = 300

export async function readBehind(repo, head, base) {
  checkRepo(repo)
  const c = await restJson(`repos/${repo}/compare/${encodeURIComponent(head)}...${encodeURIComponent(base)}`, { missing: [404, 422] })
  if (!c || !Number.isFinite(c.ahead_by)) return null
  return { behind: c.ahead_by, files: Array.isArray(c.files) ? c.files.flatMap((f) => [f.filename, f.previous_filename]).filter((f) => typeof f === 'string' && f) : null }
}

export async function openPrsOnBase(repo, branch) {
  checkRepo(repo)
  if (!REF.test(String(branch))) return []
  const list = parseJson(await runGh(['pr', 'list', '-R', repo, '--base', branch, '--state', 'open', '--limit', '50', '--json', 'number']))
  return Array.isArray(list) ? list.map((p) => p.number) : []
}

export async function readCommit(repo, ref) {
  checkRepo(repo)
  if (!REF.test(String(ref))) throw new GitHubError('input', `"${ref}" is not a branch or commit.`)
  const c = await restJson(`repos/${repo}/commits/${encodeURIComponent(ref)}`, { missing: [404, 422] })
  if (!c?.sha || !c.commit?.tree?.sha) throw new GitHubError('not-found', `${repo} has no branch or commit "${ref}".`)
  return { sha: c.sha, tree: c.commit.tree.sha }
}

export async function createBranch(repo, branch, sha) {
  checkRepo(repo)
  if (!REF.test(String(branch))) throw new GitHubError('input', `"${branch}" is not a branch name.`)
  await restWrite('POST', `repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha }, `the branch ${branch}`)
}

export async function mergeInto(repo, base, head, message) {
  checkRepo(repo)
  let out
  try {
    out = await runGh(['api', '-X', 'POST', `repos/${repo}/merges`, '--input', '-'], { input: JSON.stringify({ base, head, commit_message: message }) })
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    if (httpStatus(e) === 409) return { conflict: true }
    throw refusal(`to merge ${short(head)} into ${base}`, e)
  }
  if (!String(out ?? '').trim()) return { nothing: true }
  const c = parseJson(out)
  if (!c?.sha || !c.commit?.tree?.sha) throw new GitHubError('github', `GitHub answered the merge into ${base} with something that is not a commit.`)
  return { sha: c.sha, tree: c.commit.tree.sha }
}

export async function postStatus(repo, sha, { state, context, description, targetUrl }) {
  checkRepo(repo)
  await restWrite('POST', `repos/${repo}/statuses/${sha}`, { state, context, description: String(description).slice(0, 140), ...(targetUrl ? { target_url: targetUrl } : {}) }, `the ${context} status`)
}

export async function readStatus(repo, sha, context) {
  checkRepo(repo)
  const s = (await restJson(`repos/${repo}/commits/${sha}/status?per_page=100`))?.statuses?.find((x) => x?.context === context)
  return s ? { state: s.state, description: s.description ?? '' } : null
}

const THREAD_PAGE = 100
export const THREAD_MAX_COMMENTS = 1000

const COMMENTS = `comments(last: ${THREAD_PAGE}, before: $before) {
  totalCount
  pageInfo { hasPreviousPage startCursor }
  nodes { id url body createdAt viewerDidAuthor author { login } }
}`
const THREAD_QUERY = `query($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $number) {
      __typename
      ... on Issue { number title url state stateReason body createdAt viewerDidAuthor author { login } labels(first: 50) { nodes { name } } ${COMMENTS} }
      ... on PullRequest { number title url state isDraft merged body createdAt viewerDidAuthor author { login } labels(first: 50) { nodes { name } } ${COMMENTS} }
    }
  }
}`

export async function readThread(repo, number, { max = THREAD_MAX_COMMENTS } = {}) {
  checkRepo(repo)
  const [owner, name] = repo.split('/')
  let item = null
  let before
  const pages = []
  let total = 0
  for (let fetched = 0; fetched < max; ) {
    let data
    try {
      data = await graphql(THREAD_QUERY, { owner, name, number, before })
    } catch (e) {
      if (e instanceof GitHubError && e.kind === 'not-found') return null
      throw e
    }
    const c = data?.repository?.issueOrPullRequest
    if (!c) return null
    item ??= c
    const page = c.comments?.nodes ?? []
    total = c.comments?.totalCount ?? total
    pages.unshift(page)
    fetched += page.length
    if (!c.comments?.pageInfo?.hasPreviousPage || page.length === 0) break
    before = c.comments.pageInfo.startCursor
  }
  const comments = pages
    .flat()
    .slice(-max)
    .map((n) => ({ id: n.id, url: n.url ?? null, author: n.author?.login ?? 'ghost', ours: isOurs(n.author?.login, n.viewerDidAuthor), createdAt: n.createdAt ?? null, body: n.body ?? '' }))
  return {
    type: item.__typename === 'PullRequest' ? 'pull' : 'issue',
    repository: repo,
    number: item.number,
    title: item.title,
    url: item.url,
    state: item.merged ? 'MERGED' : item.state,
    stateReason: item.stateReason ?? null,
    draft: item.isDraft === true,
    author: item.author?.login ?? 'ghost',
    ours: isOurs(item.author?.login, item.viewerDidAuthor),
    createdAt: item.createdAt ?? null,
    body: item.body ?? '',
    labels: (item.labels?.nodes ?? []).map((l) => l?.name).filter(Boolean),
    comments,
    totalComments: Math.max(total, comments.length),
  }
}

const WORD = '__typename viewerDidAuthor author { __typename login } url reactionGroups { viewerHasReacted }'
const touchedQuery = (list, reviews = '') => `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    touched: ${list}(first: 100, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { number title state updatedAt at: createdAt ${WORD} comments(last: 100) { nodes { at: createdAt ${WORD} } } ${reviews} }
    }
  }
}`
const TOUCHED = [touchedQuery('issues'), touchedQuery('pullRequests', `reviews(last: 100) { nodes { at: submittedAt ${WORD} } }`)]

export async function threadsSince(repo, since) {
  checkRepo(repo)
  const [owner, name] = repo.split('/')
  const readPage = async (query, after) => {
    const { nodes, pageInfo } = (await graphql(query, { owner, name, after })).repository.touched
    const threads = nodes.filter((t) => t.updatedAt >= since).map((t) => [t.number, t])
    return { threads, next: threads.length === nodes.length && pageInfo.hasNextPage ? pageInfo.endCursor : null }
  }
  const readAll = async (query) => {
    const first = await readPage(query)
    const pages = [first]
    while (pages.at(-1).next) pages.push(await readPage(query, pages.at(-1).next))
    if (first.next) pages.push(await readPage(query))
    return pages.flatMap((p) => p.threads)
  }
  return [...new Map((await Promise.all(TOUCHED.map(readAll))).flat()).values()]
}

export async function readRepoFile(repo, path, ref) {
  checkRepo(repo)
  try {
    return await runGh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`])
  } catch (e) {
    if (e instanceof GitHubError && !FATAL.has(e.kind) && httpStatus(e) === 404) return null
    if (e instanceof GitHubError && !FATAL.has(e.kind)) throw new GitHubError('github', `${path} could not be read from ${repo}: ${firstLine(e)}`, { status: httpStatus(e) })
    throw e
  }
}

async function restWrite(method, path, payload, what) {
  let out
  try {
    out = await runGh(['api', '-X', method, path, '--input', '-'], { input: JSON.stringify(payload) })
  } catch (e) {
    if (e instanceof GitHubError && e.kind === 'network') throw new GitHubError('network', `${e.message} ${what} may have gone through anyway: look on GitHub before trying again.`)
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    const detail = parseJson(e?.stdout ?? '')?.errors?.map((x) => x?.message ?? x?.code).filter(Boolean)
    const { message, lost, status } = refusal(what, e)
    throw new GitHubError('github', `${message}${detail?.length ? ` (${detail.join('; ')})` : ''}`, { lost, status })
  }
  const json = parseJson(out)
  if (!json) throw new GitHubError('github', `GitHub answered ${what} with something that is not JSON. Look on GitHub before trying again.`)
  return json
}

export async function createPr(repo, { title, head, base, body, draft }) {
  checkRepo(repo)
  const pr = await restWrite('POST', `repos/${repo}/pulls`, { title, head, base, body, draft: draft === true }, 'the pull request')
  return { number: pr.number, url: pr.html_url ?? null, head: pr.head?.sha ?? null }
}

export async function storeAssets(repo, ref, files, message) {
  checkRepo(repo)
  const path = ref.split('/').map(encodeURIComponent).join('/')
  const before = await restJson(`repos/${repo}/git/ref/${path}`, { missing: [404] })
  const tree = []
  for (const f of files) {
    const blob = await restWrite('POST', `repos/${repo}/git/blobs`, { content: f.bytes.toString('base64'), encoding: 'base64' }, `the image ${f.name}`)
    tree.push({ path: f.name, mode: '100644', type: 'blob', sha: blob.sha })
  }
  const t = await restWrite('POST', `repos/${repo}/git/trees`, { tree }, 'the tree of the images')
  const parent = before?.object?.sha
  const c = await restWrite('POST', `repos/${repo}/git/commits`, { message, tree: t.sha, parents: parent ? [parent] : [] }, 'the commit of the images')
  if (parent) await restWrite('PATCH', `repos/${repo}/git/refs/${path}`, { sha: c.sha, force: false }, `refs/${ref}`)
  else await restWrite('POST', `repos/${repo}/git/refs`, { ref: `refs/${ref}`, sha: c.sha }, `refs/${ref}`)
  return c.sha
}

export async function addLabels(repo, number, labels) {
  checkRepo(repo)
  await restWrite('POST', `repos/${repo}/issues/${number}/labels`, { labels }, `the labels of #${number}`)
}

export async function createIssue(repo, { title, body, labels }) {
  checkRepo(repo)
  const issue = await restWrite('POST', `repos/${repo}/issues`, { title, body, ...(labels?.length ? { labels } : {}) }, 'the issue')
  return { number: issue.number, url: issue.html_url ?? null }
}

export async function recentIssues(repo) {
  checkRepo(repo)
  return onlyOurs(await restJson(`repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=100`), (i) => i.user?.login)
}

export async function setIssueClosed(repo, number, reason) {
  checkRepo(repo)
  await restWrite('PATCH', `repos/${repo}/issues/${number}`, { state: 'closed', state_reason: reason }, `closing #${number}`)
}

export async function setPrBase(repo, number, base) {
  checkRepo(repo)
  await restWrite('PATCH', `repos/${repo}/pulls/${number}`, { base }, `the new base of #${number}`)
}

export async function prsWithHead(repo, branch) {
  checkRepo(repo)
  if (!REF.test(String(branch))) return []
  const out = await runGh(['pr', 'list', '-R', repo, '--head', branch, '--state', 'all', '--limit', '100', '--json', 'author,number,state,isDraft,headRefName,baseRefName,headRefOid,mergeCommit,isCrossRepository,labels'])
  const list = parseJson(out)
  return Array.isArray(list) ? (await onlyOurs(list.filter((p) => !p.isCrossRepository), (p) => p.author?.login)).sort((a, b) => b.number - a.number) : []
}

export async function postComment(repo, number, body) {
  checkRepo(repo)
  let out
  try {
    out = await runGh(['api', '-X', 'POST', `repos/${repo}/issues/${number}/comments`, '--input', '-'], { input: JSON.stringify({ body }) })
  } catch (e) {
    if (e instanceof GitHubError && e.kind === 'network') throw new GitHubError('network', `${e.message} The comment may have been posted anyway: read the item again before posting it a second time.`)
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    if (httpStatus(e) === 404) throw new GitHubError('not-found', `${repo}#${number} is not an issue or pull request this GitHub login can see. Nothing was posted.`)
    throw new GitHubError('github', `GitHub refused the comment on ${repo}#${number}: ${firstLine(e)}. Nothing was posted.`)
  }
  const c = parseJson(out)
  if (!c?.id) throw new GitHubError('github', 'GitHub answered the comment with something that is not one. Look at the item on GitHub before posting again.')
  return { id: c.node_id ?? String(c.id), url: c.html_url ?? null, author: c.user?.login ?? 'ghost', createdAt: c.created_at ?? null, body: c.body ?? body }
}

export async function viewerLogin() {
  const user = await restJson('user')
  if (!user?.login) throw new GitHubError('github', 'GitHub did not say which account gh is using.')
  return user.login
}

export async function onlyOurs(list, loginOf) {
  const viewer = list.every((x) => isOurs(loginOf(x))) ? null : await viewerLogin()
  return list.filter((x) => isOurs(loginOf(x), loginOf(x) === viewer))
}

export async function editComment(repo, id, body) {
  checkRepo(repo)
  const c = await restWrite('PATCH', `repos/${repo}/issues/comments/${Number(id)}`, { body }, 'the comment edit')
  if (!c?.id) throw new GitHubError('github', 'GitHub answered the edited comment with something that is not one.')
  return { id: c.node_id ?? String(c.id), url: c.html_url ?? null, author: c.user?.login ?? 'ghost', createdAt: c.updated_at ?? c.created_at ?? null, body: c.body ?? body }
}

export async function readComment(repo, id) {
  checkRepo(repo)
  const c = await restJson(`repos/${repo}/issues/comments/${Number(id)}`, { missing: [404] })
  if (!c) return null
  return { number: Number(/\/issues\/(\d+)$/.exec(c.issue_url ?? '')?.[1] ?? 0), body: c.body ?? '', author: c.user?.login ?? 'ghost', url: c.html_url ?? null }
}

const WORKFLOW = /^[\w.-]+\.ya?ml$/

const runOf = (w) => ({
  id: w.id,
  status: doneStatus(w),
  conclusion: w.conclusion ?? null,
  event: w.event,
  headBranch: w.head_branch ?? null,
  headSha: w.head_sha,
  url: w.html_url ?? null,
  createdAt: w.created_at ?? null,
  attempt: w.run_attempt ?? 1,
  title: w.display_title ?? null,
})

export async function workflowRuns(repo, workflow, { event, headSha, branch } = {}) {
  checkRepo(repo)
  if (!WORKFLOW.test(String(workflow))) throw new GitHubError('input', `"${workflow}" is not a workflow file name.`)
  if (branch !== undefined && !REF.test(String(branch))) return []
  const q = new URLSearchParams({ per_page: '30', ...(event ? { event } : {}), ...(headSha ? { head_sha: headSha } : {}), ...(branch ? { branch } : {}) })
  const r = await restJson(`repos/${repo}/actions/workflows/${workflow}/runs?${q}`, { missing: [404] })
  return (r?.workflow_runs ?? []).map(runOf)
}

export async function workflowRun(repo, runId) {
  checkRepo(repo)
  return await restJson(`repos/${repo}/actions/runs/${Number(runId)}`, { missing: [404] })
}

export async function runJobs(repo, runId) {
  checkRepo(repo)
  const r = await restJson(`repos/${repo}/actions/runs/${Number(runId)}/jobs?per_page=100`)
  return (r?.jobs ?? []).map((j) => ({ name: j.name, status: doneStatus(j), conclusion: j.conclusion ?? null, url: j.html_url ?? null }))
}

export async function runJobSteps(repo, runId) {
  checkRepo(repo)
  const r = await restJson(`repos/${repo}/actions/runs/${Number(runId)}/jobs?per_page=100`)
  return (r?.jobs ?? []).map((j) => ({
    id: j.id ?? null,
    name: j.name,
    status: doneStatus(j),
    conclusion: j.conclusion ?? null,
    steps: (j.steps ?? []).map((s) => ({ name: s.name, conclusion: s.conclusion ?? null })),
  }))
}

export async function checkRunNotes(repo, checkRunId) {
  checkRepo(repo)
  const r = await restJson(`repos/${repo}/check-runs/${Number(checkRunId)}/annotations?per_page=50`, { missing: [404] })
  return (Array.isArray(r) ? r : []).map((a) => String(a?.message ?? '')).filter(Boolean)
}

export async function jobNotes(repo, jobId) {
  const notes = await checkRunNotes(repo, jobId)
  if (notes.some((n) => LOST_RUNNER_NOTE.test(n)) || !notes.length || !notes.every((n) => CANCELED_NOTE.test(n.trim()))) return notes
  try {
    const lines = String(await readJobLog(repo, jobId))
      .split(/\r?\n/)
      .map((l) => l.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ''))
    const at = shutdownAt(lines)
    return at < 0 ? notes : [...notes, String(lines[at]).replace(/^##\[error\]/, '')]
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    return notes
  }
}

export async function pendingDeployments(repo, runId) {
  checkRepo(repo)
  const r = await restJson(`repos/${repo}/actions/runs/${Number(runId)}/pending_deployments`)
  return (Array.isArray(r) ? r : []).map((d) => ({
    environmentId: d.environment?.id,
    environment: d.environment?.name ?? '?',
    canApprove: d.current_user_can_approve === true,
    reviewers: (d.reviewers ?? []).map((x) => x?.reviewer?.login ?? x?.reviewer?.name).filter(Boolean),
  }))
}

export async function approveDeployments(repo, runId, environmentIds, comment) {
  checkRepo(repo)
  await restWrite('POST', `repos/${repo}/actions/runs/${Number(runId)}/pending_deployments`, { environment_ids: environmentIds, state: 'approved', comment }, 'the approval')
}

export async function cancelWorkflowRun(repo, runId) {
  checkRepo(repo)
  await refusing(`to cancel run ${runId}`, () => runGh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${Number(runId)}/cancel`]))
}

export async function dispatchWorkflow(repo, workflow, ref, inputs) {
  checkRepo(repo)
  if (!WORKFLOW.test(String(workflow))) throw new GitHubError('input', `"${workflow}" is not a workflow file name.`)
  await refusing(`to start ${workflow}`, () => runGh(['api', '-X', 'POST', `repos/${repo}/actions/workflows/${workflow}/dispatches`, '--input', '-'], { input: JSON.stringify({ ref, inputs }) }))
}
