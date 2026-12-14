import { runProgram } from './system.mjs'
import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchRefs, git, GitError, remoteFor, remoteHas, showFile, topLevel } from './git.mjs'
import { GitHubError } from './github.mjs'
import { short } from './util.mjs'

const TIER_SCRIPT = 'scripts/tier.mjs'
const TIER_RULES = '.centralu/tiers.json'
const JUDGE_MS = 60_000

const unjudged = (why, extra = {}) => ({ tier: 'deep', unjudged: why, line: `Tier: deep (${why}).`, because: [], counts: {}, ...extra })

async function runJudge(root, script, base, head) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'centralu-integrate-')))
  try {
    const file = join(tmp, 'tier.mjs')
    await writeFile(file, script)
    const { stdout, stderr, error } = await runProgram(process.execPath, [file, '--base', base, '--head', head, '--json'], { cwd: root, timeoutMs: JUDGE_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }).then(
      (r) => ({ ...r, error: null }),
      (e) => ({ stdout: e.stdout, stderr: e.stderr, error: e }),
    )
    try {
      return JSON.parse(stdout.trim().split('\n').at(-1) ?? '')
    } catch {
      const said = stderr.trim().split('\n').filter(Boolean).at(-1) ?? ''
      return { failed: `it exited ${error?.code ?? 0}${said ? `: ${said.slice(0, 200)}` : ' and printed no answer'}` }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
}

function gitFailure(e) {
  const lines = String(e.stderr ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const tail = lines.slice(-6).join(' | ').slice(-500)
  return `exited ${e.code ?? 'without a code'}${tail ? `, stderr: ${tail}` : e.message ? ` (${e.message})` : ''}`
}

export async function judgeBranch({ dir, repo, branch, defaultBranch, head: want = null }) {
  if (!dir) return unjudged('the integrator has no checkout to judge it in (project.json queue.conflicts.checkout)', { setup: true })
  let root
  try {
    root = await topLevel(dir)
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    return unjudged(`${dir} is not a git checkout (${e.message})`, { setup: true })
  }
  const remote = await remoteFor(root, repo)
  if (!remote) return unjudged(`the checkout at ${root} has no remote for github.com/${repo}`, { setup: true })
  const space = `refs/centralu-integrate/${process.pid}-${randomBytes(3).toString('hex')}`
  let main
  try {
    ;[main] = await fetchRefs(root, remote, [`refs/heads/${defaultBranch}`], `${space}/main`)
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    return unjudged(`${defaultBranch} could not be fetched: the fetch of ${defaultBranch} (the first fetch) ${gitFailure(e)}`, { retry: true })
  }
  let tip
  try {
    ;[tip] = await fetchRefs(root, remote, [`refs/heads/${branch}`], `${space}/head`)
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    let asked = ''
    try {
      if (!(await remoteHas(root, remote, `refs/heads/${branch}`))) {
        if (await remoteHas(root, remote, `refs/heads/${defaultBranch}`)) {
          if (!/couldn't find remote ref/i.test(e.stderr)) console.error(`[project-board] integrate: ls-remote says ${branch} is not on the remote, but its fetch did not say so: the fetch of ${branch} (the second fetch) ${gitFailure(e)}`)
          return unjudged(`the branch ${branch} is not on GitHub`, { missing: true, main })
        }
        asked = `; ls-remote exit 2 for ${branch} and for ${defaultBranch}, which was fetched a moment ago: the remote listed nothing`
      } else asked = `; ls-remote exit 0: ${branch} is on the remote`
    } catch (a) {
      if (!(a instanceof GitError)) throw a
      asked = `; ls-remote ${gitFailure(a)}`
    }
    return unjudged(`the branch ${branch} could not be fetched: the fetch of ${branch} (the second fetch, after ${defaultBranch} was fetched) ${gitFailure(e)}${asked}`, { retry: true, main })
  }
  let head = tip
  if (want && want !== tip) {
    try {
      await git(root, ['cat-file', '-e', `${want}^{commit}`])
      head = want
    } catch {
      return unjudged(`${short(want)} is no longer on ${branch} (now ${short(tip)})`, { main, head: want })
    }
  }
  const script = await showFile(root, main, TIER_SCRIPT)
  if (script === null) return unjudged(`${defaultBranch} at ${short(main)} has no ${TIER_SCRIPT}`, { main, head })
  if ((await showFile(root, main, TIER_RULES)) === null) return unjudged(`${defaultBranch} at ${short(main)} has no ${TIER_RULES}`, { main, head })
  const r = await runJudge(root, script, main, head)
  if (r.failed || typeof r.tier !== 'string') return unjudged(`${defaultBranch}'s ${TIER_SCRIPT} gave no answer (${r.failed ?? 'no tier in it'})`, { main, head })
  if (r.unjudged || r.rulesFrom !== main) return unjudged(r.unjudged ?? `the rules were not read from ${defaultBranch}`, { main, head })
  const files = Object.values(r.counts ?? {}).reduce((a, b) => a + b, 0)
  return { tier: r.tier, line: r.line, because: r.because ?? [], counts: r.counts ?? {}, main, head, files, code: Array.isArray(r.code) ? r.code : null }
}

export function becauseLines(j, max = 12) {
  const lines = (j.because ?? []).slice(0, max).map((f) => `${f.path} (${f.mode ?? (f.rules?.length ? f.rules.join(', ') : 'no rule names it')}${f.tests ? `, as the test of ${f.tests}` : ''})`)
  const more = (j.because ?? []).length - lines.length
  return more > 0 ? [...lines, `and ${more} more`] : lines
}

const LABEL_TIERS = ['auto', 'light', 'deep', 'person']

export const tierLabels = (labels) => (labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).filter((l) => typeof l === 'string' && l.startsWith('tier:'))

export function labelTier(labels) {
  const names = tierLabels(labels)
  if (!names.length) return null
  return names.map((l) => (LABEL_TIERS.includes(l.slice(5)) ? l.slice(5) : 'deep')).reduce((a, b) => (LABEL_TIERS.indexOf(b) > LABEL_TIERS.indexOf(a) ? b : a))
}

export function notAutoText(j, branch) {
  const why = j.unjudged ? `it could not be judged: ${j.unjudged}, so it counts as deep` : `its tier is ${j.tier}, not auto`
  return `${branch}: ${why}. Only an auto-tier change (docs, fixture data, UI assets: .centralu/tiers.json) lands through integrate. Open a pull request (open_pr, after the review its tier asks for) and queue it (queue_merge).`
}

export function recordVerified(j, { branch, defaultBranch, owner, verified }) {
  return [
    String(verified ?? '').trim(),
    `${j.line} Judged by the integrator (#1259 step 3) from the diff of ${branch} at ${short(j.head)} against ${defaultBranch} at ${short(j.main)}, with ${defaultBranch}'s ${TIER_SCRIPT} and ${TIER_RULES}.`,
    `Handed over with the board's integrate${owner ? ` by ${owner}` : ''}: this pull request is the record. The merge queue lands it after the fast gate (a batch's quick tier on ${defaultBranch}: the checks its files can affect); an auto-tier change gets no review beyond the checks.`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

function tierReason(n, j, { branch, head }) {
  const files = becauseLines(j, 6)
  const why = j.unjudged ? `it could not be judged (${j.unjudged}), so it counts as deep` : `its tier is now ${j.tier}${files.length ? `, from ${files.join(', ')}` : ''}`
  return {
    kind: 'tier',
    text: `${n} was handed over with integrate as an auto-tier change, but at ${short(head)} ${why}. The queue lands nothing through integrate that is not auto. Take what is not auto out of ${branch} and push (the queue judges the new head), or take it out (unqueue), get the review its tier asks for, mark it ready and queue it with queue_merge, which lands it as a pull request of its tier.`,
  }
}

export function labelReason(n, labels) {
  const labelled = labelTier(labels)
  if (!labelled || labelled === 'auto') return null
  return { kind: 'tier', text: `${n} was handed over with integrate, but it is labelled tier:${labelled}, and the queue lands nothing through integrate above auto. Take the label off if it was wrong, or take it out (unqueue), get the review its tier asks for, mark it ready and queue it with queue_merge, which lands it as a pull request of its tier.` }
}

export async function judgeHead({ dir, repo, n, pr, defaultBranch }) {
  const j = pr.isCrossRepository
    ? unjudged(`${n} is a fork's pull request, which integrate never lands`)
    : await judgeBranch({ dir, repo, branch: pr.headRefName, defaultBranch, head: pr.headRefOid })
  if (j.unjudged) throw new GitHubError('github', `the integrator could not judge ${n} at ${short(pr.headRefOid)}: ${j.unjudged}.`)
  const reason = j.tier === 'auto' ? null : tierReason(n, j, { branch: pr.headRefName, head: pr.headRefOid })
  return { head: pr.headRefOid, main: j.main ?? null, tier: j.tier, line: j.line, reason }
}
