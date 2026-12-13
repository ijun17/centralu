import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addLabels, closeIssue, closePr, createIssue, createPr, FATAL, GitHubError, isOutage, postComment, prsWithHead, readIssueText, readPr, readRepo } from './github.mjs'
import { config } from './config.mjs'
import { fetchRefs, git, GitError, remoteFor, topLevel } from './git.mjs'
import { dequeue, enqueue, pushEvent } from './queue.mjs'
import { numberKey, short } from './util.mjs'
import { now as clock } from './clock.mjs'

const REF_SPACE = 'refs/centralu-guard'
const PR_SUFFIX = /\s*\(#\d+\)\s*$/

export const prOfSubject = (subject) => {
  const m = /\(#(\d+)\)\s*$/.exec(String(subject ?? ''))
  return m ? Number(m[1]) : null
}

export function landedItem(q, sha, subject) {
  const byCommit = q.items.find((i) => i.state === 'merged' && i.commit === sha)
  if (byCommit) return byCommit
  const pr = prOfSubject(subject)
  if (pr === null) return null
  return [...q.items].reverse().find((i) => i.state === 'merged' && numberKey(i.repo, i.pr) === numberKey(config.repository, pr)) ?? null
}

const kindText = (red) =>
  red?.kind === 'infrastructure' ? 'infrastructure failure' : red?.kind === 'setup' ? 'setup failure, after a rerun' : red?.kind === 'test' ? 'test failure' : ''

const failureLine = (red) => {
  const kind = kindText(red)
  return `${red.jobs?.length ? red.jobs.join(', ') : 'CI'} failed at ${short(red.red)}${kind ? ` (${kind})` : ''}${red.line ? `: ${red.line}` : ''}`
}

const revertBranch = (sha) => `revert/${String(sha).slice(0, 12)}`

function revertTitle(subject) {
  const title = `revert: ${String(subject ?? '').replace(PR_SUFFIX, '')}`
  return title.length <= 64 ? title : `${title.slice(0, 63).trimEnd()}…`
}

export async function commitWithout({ dir, repo, base, shas, branch, message }) {
  const root = await topLevel(dir)
  const remote = await remoteFor(root, repo)
  if (!remote) return { error: `the checkout at ${root} has no remote for github.com/${repo}` }
  const there = (await git(root, ['ls-remote', remote, `refs/heads/${branch}`])).trim().split(/\s+/)[0]
  if (there) {
    await fetchRefs(root, remote, [`refs/heads/${branch}`], REF_SPACE)
    return { sha: there, base: (await git(root, ['rev-parse', `${there}^`])).trim(), reused: true }
  }
  const tmp = await mkdtemp(join(tmpdir(), 'centralu-revert-'))
  const env = { GIT_INDEX_FILE: join(tmp, 'index') }
  try {
    await git(root, ['read-tree', base], { env })
    for (const sha of [...shas].reverse()) {
      const patch = await git(root, ['diff', '--binary', '--no-renames', sha, `${sha}^`])
      try {
        await git(root, ['apply', '--cached', '--whitespace=nowarn'], { env, input: patch })
      } catch (e) {
        if (!(e instanceof GitError)) throw e
        return { error: `the reverse of ${short(sha)} does not apply to ${short(base)} (${e.message})` }
      }
    }
    const tree = (await git(root, ['write-tree'], { env })).trim()
    const commit = (await git(root, ['commit-tree', tree, '-p', base, '-F', '-'], { input: message })).trim()
    await git(root, ['push', '--quiet', remote, `${commit}:refs/heads/${branch}`])
    return { sha: commit, base }
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
}

async function revertCommit({ dir, repo, defaultBranch, sha, branch, message }) {
  const root = await topLevel(dir)
  const remote = await remoteFor(root, repo)
  if (!remote) return { error: `the checkout at ${root} has no remote for github.com/${repo}` }
  const [tip] = await fetchRefs(root, remote, [`refs/heads/${defaultBranch}`], REF_SPACE)
  const made = await commitWithout({ dir, repo, base: tip, shas: [sha], branch, message })
  if (made.error) return { error: made.error.replace(`to ${short(tip)}`, `to ${defaultBranch} at ${short(tip)}`) }
  return { sha: made.sha, tip: made.base, reused: made.reused === true }
}

function redIssue({ red, culprit, how, why, did, ref }) {
  const pr = culprit ? prOfSubject(culprit.subject) : null
  const infra = !culprit && red.kind === 'infrastructure'
  const title = infra
    ? `Main is red at ${short(red.red)}: an infrastructure failure, not reverted`
    : culprit
      ? `Main is red since ${pr ? `${ref(config.repository, pr)} ` : `${short(culprit.sha)} `}${culprit.subject.replace(PR_SUFFIX, '')}`.slice(0, 120)
      : red.unreached
        ? `Main is red at ${short(red.red)}, not attributable to ${red.unreached.shas.map(short).join(', ')}`.slice(0, 120)
        : `Main is red at ${short(red.red)}; the culprit was not found`
  const body = [
    `## What failed`,
    '',
    `The full tier on main failed at ${red.red}${red.url ? ` (${red.url})` : ''}: ${red.jobs?.length ? red.jobs.join(', ') : 'see the run'}.`,
    ...(kindText(red) ? ['', `Kind of failure: **${kindText(red)}**${red.kind === 'infrastructure' ? ' (the runner or its setup, not a commit)' : red.kind === 'setup' ? ` (a step that sets the job up failed on both attempts, and a commit since the last green one changed what it installs${red.touched?.length ? `: ${red.touched.join(', ')}` : ''})` : ' (a step of the job ran and failed)'}.${red.step ? ` The step that failed first: "${red.step}".` : ''}${red.repeats ? ` The same test failed ${red.repeats.times} times on main within its last ${red.repeats.window} runs and passed a rerun of its failed jobs each time before this one, so it is not taken for a flake.` : ''}`] : []),
    ...(red.line ? ['', '```', red.line, '```'] : []),
    '',
    `## The culprit`,
    '',
    culprit ? `${culprit.sha} "${culprit.subject}": ${how}.` : infra ? `None: ${why}` : `Not found: ${why}`,
    ...(red.commits?.length ? ['', `Commits since main was last fully green (${short(red.green)}):`, ...red.commits.map((c) => `- ${short(c.sha)} ${c.subject}`)] : []),
    '',
    `## What the merge queue did`,
    '',
    did,
    '',
    "Filed by the merge queue's main guard (#1259): changes land after the fast tier, and the full tier runs on main after they land.",
  ].join('\n')
  return { title, body }
}

function revertBody({ red, culprit, how, name, defaultBranch, tip }) {
  return [
    '## Why',
    '',
    `Main's full tier failed after ${name} landed: ${failureLine(red)}. Found as ${how}.`,
    '',
    '## What changed',
    '',
    `Reverts ${culprit.sha} ("${culprit.subject}") on ${defaultBranch} at ${short(tip)}. Made and queued by the merge queue's main guard (#1259); it lands after the fast tier, at the front of the queue.`,
    '',
    '## Not exercised',
    '',
    'Nothing beyond what CI runs: the revert is mechanical.',
    '',
    '## Closes',
    '',
    'None: a revert; the issue the main guard files for the failure stays open for the fix.',
  ].join('\n')
}

export async function actOnRed(dir, found, { now = clock(), ref, update, renew = () => true }) {
  const { red, culprit, how, why } = found
  const repo = config.repository
  const pr = culprit ? prOfSubject(culprit.subject) : null
  const name = culprit ? (pr ? ref(repo, pr) : short(culprit.sha)) : null
  let revert = null
  let did
  if (!culprit) did = 'Reported it here; nothing was reverted.'
  else if (!dir) did = 'The queue has no checkout to make the revert in: revert it by hand.'
  else {
    if (!renew()) return null
    const { defaultBranch } = await readRepo(repo)
    const branch = revertBranch(culprit.sha)
    const message = `Revert "${culprit.subject}"\n\nThis reverts commit ${culprit.sha}: main's full tier failed on it (${failureLine(red)}). Made by the merge queue's main guard (#1259).\n`
    let made
    try {
      made = await revertCommit({ dir, repo, defaultBranch, sha: culprit.sha, branch, message })
    } catch (e) {
      if (!(e instanceof GitError)) throw e
      made = { error: e.message }
    }
    if (made.error) did = `The queue could not revert it: ${made.error}. Revert it by hand.`
    else {
      const open = (await prsWithHead(repo, branch)).find((p) => p.state === 'OPEN')
      const opened = open ?? (await createPr(repo, { title: revertTitle(culprit.subject), head: branch, base: defaultBranch, body: revertBody({ red, culprit, how, name, defaultBranch, tip: made.tip }) }))
      revert = { pr: opened.number, branch, sha: made.sha }
      did = `Reverted it in ${ref(repo, opened.number)}, queued at the front of the merge queue; it lands after the fast tier.`
    }
  }
  let acting = null
  update((q) => (acting = q.guard?.acting?.red === red.red ? q.guard.acting : null))
  const issue = acting?.issue ? { number: acting.issue } : await createIssue(repo, redIssue({ red, culprit, how, why, did, ref }))
  update((q) => (q.guard = { ...(q.guard ?? {}), acting: { red: red.red, issue: issue.number } }))
  const at = new Date(now).toISOString()
  update((q) => {
    const item = culprit ? landedItem(q, culprit.sha, culprit.subject) : null
    if (revert) {
      const owner = item?.owner ?? null
      const out = enqueue(q, { repo, pr: revert.pr, lowers: [], owner, author: item?.author ?? owner, notice: item?.notice ?? null, deleteBranch: true, title: revertTitle(culprit.subject), at }, ref)
      if (out.item) Object.assign(out.item, { front: out.item.front ?? at, guardRevert: true })
    }
    const text = culprit
      ? `Merge queue: main went red after ${name} (${culprit.subject}) landed: ${failureLine(red)}. Found as ${how}. ${did} ${ref(repo, issue.number)} has the failure; fix it on a new branch and queue it again.`
      : red.kind === 'infrastructure'
        ? `Merge queue: main went red at ${short(red.red)}, an infrastructure failure, not a commit's (${failureLine(red)}): ${why} ${ref(repo, issue.number)} has the failure.`
        : `Merge queue: main went red at ${short(red.red)} (${failureLine(red)}), and its culprit was not found: ${why} ${ref(repo, issue.number)} has the failure.`
    pushEvent(q, item ?? { repo, pr: pr ?? null, owner: null }, { kind: 'main-red', text, notify: true, at, data: { issue: issue.number, ...(revert ? { revert: revert.pr } : {}) } })
    if (q.guard) delete q.guard.acting
  })
  return { outcome: revert ? 'reverting' : 'reported', issue: issue.number, ...(revert ? { revert } : {}) }
}

const MISSING_PR = /could not resolve|not found|no pull requests? found|HTTP 404/i

const retractMark = (hunt) => `<!-- main-guard-retract run=${hunt.run} -->`

export const blameRestedOnMore = (hunt) => (hunt.attempt ?? 1) > 1 || /^bisected/.test(hunt.culprit?.how ?? '')

export async function retractRed(hunt, run, { now = clock(), ref, update, renew = () => true }) {
  const repo = config.repository
  const at = new Date(now).toISOString()
  const pr = hunt.culprit ? prOfSubject(hunt.culprit.subject) : null
  const name = hunt.culprit ? (pr ? ref(repo, pr) : short(hunt.culprit.sha)) : null
  const same = (h) => h && String(h.run) === String(hunt.run)
  const mark = (patch) =>
    update((q) => {
      for (const h of [q.guard?.hunt, ...(q.guard?.blamed ?? [])]) if (same(h)) h.retracted = { ...(h.retracted ?? {}), ...patch }
    })
  const done = hunt.retracted ?? {}
  const more = blameRestedOnMore(hunt)
  const failed = hunt.attempt ?? 1
  const passed = `Main's run at ${short(hunt.red)} (${run.url ?? `run ${run.id}`}) failed ${hunt.jobs?.length ? `in ${hunt.jobs.join(', ')} ` : ''}and then passed when its jobs were run again (attempt ${run.attempt ?? 2}), so the failure was intermittent${more ? ' at least some of the time' : name ? ` and ${name} is not shown to be at fault` : ''}.`
  const closing = "The merge queue's main guard filed this and takes it back on its own once the run passes (#2082)."
  const tag = retractMark(hunt)

  let revert = done.revert ?? null
  if (hunt.revert?.pr && !revert) {
    if (!renew()) return null
    let open = null
    try {
      open = await readPr(repo, hunt.revert.pr)
    } catch (e) {
      if (!(e instanceof GitHubError) || e.kind !== 'not-found' || isOutage(e) || !MISSING_PR.test(e.message)) throw e
    }
    revert = !open || open.state === 'CLOSED' ? 'gone' : open.state === 'MERGED' ? 'landed' : 'closed'
    if (revert === 'closed') {
      const refused = await closePr(repo, hunt.revert.pr, `Closing this revert. ${passed}${more ? ' The commit stays on main as it was; a person decides.' : ''} ${closing}`)
      if (refused) throw new GitHubError('github', `could not close the revert ${ref(repo, hunt.revert.pr)}: ${refused}`)
      update((q) => void dequeue(q, { repo, pr: hunt.revert.pr, at }, ref))
    }
    mark({ revert })
  }
  let issue = done.issue ?? null
  if (hunt.issue != null && !issue) {
    if (!renew()) return null
    const seen = await readIssueText(repo, hunt.issue)
    const keepOpen = more || revert === 'landed'
    if (seen.text.includes(tag)) issue = keepOpen ? 'commented' : 'closed'
    else if (seen.state === 'CLOSED' && done.closing !== true) issue = 'closed-by-person'
    else if (revert === 'landed') {
      await postComment(repo, hunt.issue, `${tag}
${passed} The revert ${ref(repo, hunt.revert.pr)} had already landed, so it is left to a person: put the change back if it should be on main. ${closing}`)
      issue = 'commented'
    } else if (more) {
      const rested = failed > 1 ? `${failed - 1} failed attempt${failed > 2 ? 's' : ''} of the run` : 'a bisect probe that failed on the commit'
      await addLabels(repo, hunt.issue, ['flaky-suspect']).catch((e) => {
        if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      })
      await postComment(
        repo,
        hunt.issue,
        `${tag}
${passed} The blame rested on ${rested}, so this stays open for a person to judge: a race ${name ?? 'the commit'} brought in would fail some of the time too. ${revert === 'closed' ? `The revert ${ref(repo, hunt.revert.pr)} is closed and main is as it was. ` : ''}${closing}`,
      )
      issue = 'commented'
    } else {
      const body = `${tag}
${passed}${revert === 'closed' ? ` The revert ${ref(repo, hunt.revert.pr)} is closed.` : ''} ${closing}`
      await mark({ closing: true })
      if (seen.state === 'CLOSED') await postComment(repo, hunt.issue, body)
      else await closeIssue(repo, hunt.issue, body)
      issue = 'closed'
    }
    mark({ issue })
  }
  update((q) => {
    const item = hunt.culprit ? landedItem(q, hunt.culprit.sha, hunt.culprit.subject) : null
    const what = [
      revert === 'closed' ? `The revert ${ref(repo, hunt.revert.pr)} is closed${issue === 'closed' ? ' and ' : '.'}` : '',
      issue === 'closed' ? `${revert === 'closed' ? '' : 'The issue '}${ref(repo, hunt.issue)} is closed.` : '',
      issue === 'commented' && more && revert !== 'landed' ? ` ${ref(repo, hunt.issue)} stays open: the blame rested on more than one failure, so a person decides whether ${name ?? 'the commit'} is at fault.` : '',
      revert === 'landed' ? ` The revert ${ref(repo, hunt.revert.pr)} had landed already: ${ref(repo, hunt.issue)} says what to do.` : '',
    ].join('')
    const text = `Merge queue: main is green again at ${short(hunt.red)}: the failed run passed when rerun (${run.url ?? `run ${run.id}`}). ${what}`.trimEnd()
    pushEvent(q, item ?? { repo, pr, owner: null }, { kind: 'main-green', text, notify: true, at, data: { ...(hunt.issue != null ? { issue: hunt.issue } : {}), ...(hunt.revert ? { revert: hunt.revert.pr } : {}) } })
    if (same(q.guard?.hunt)) q.guard.hunt.retracted = { ...(q.guard.hunt.retracted ?? {}), done: at }
    if (q.guard?.blamed) q.guard.blamed = q.guard.blamed.filter((h) => !same(h))
  })
  return { revert, issue }
}
