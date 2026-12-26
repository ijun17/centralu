import { createIssue, recentIssues } from './github.mjs'
import { config } from './config.mjs'
import { pushEvent } from './queue.mjs'
import { numberKey, short } from './util.mjs'
import { now as clock } from './clock.mjs'

const PR_SUFFIX = /\s*\(#\d+\)\s*$/

const plainSubject = (subject) => String(subject ?? '').replace(PR_SUFFIX, '')

const prOfSubject = (subject) => {
  const m = /\(#(\d+)\)\s*$/.exec(String(subject ?? ''))
  return m ? Number(m[1]) : null
}

function landedItem(q, sha, subject) {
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

const TIMING = 'It may also be a failure of timing: one green run on the commit before it proves little.'
const CHOICE = 'Nothing was changed on main: decide between a repair and a revert.'

function redIssue({ red, culprit, how, why, name }) {
  const infra = !culprit && red.kind === 'infrastructure'
  const title = infra
    ? `Main is red at ${short(red.red)}: an infrastructure failure, not a commit's`
    : culprit
      ? `Main is red since ${name} ${plainSubject(culprit.subject)}`.slice(0, 120)
      : red.unreached
        ? `Main is red at ${short(red.red)}, not attributable to ${red.unreached.shas.map(short).join(', ')}`.slice(0, 120)
        : `Main is red at ${short(red.red)}; the commit that caused it was not found`
  const body = [
    `## What failed`,
    '',
    `The full tier on main failed at ${red.red}${red.url ? ` (${red.url})` : ''}: ${red.jobs?.length ? red.jobs.join(', ') : 'see the run'}.`,
    ...(kindText(red) ? ['', `Kind of failure: **${kindText(red)}**${red.kind === 'infrastructure' ? ' (the runner or its setup, not a commit)' : red.kind === 'setup' ? ` (a step that sets the job up failed on both attempts, and a commit since the last green one changed what it installs${red.touched?.length ? `: ${red.touched.join(', ')}` : ''})` : ' (a step of the job ran and failed)'}.${red.step ? ` The step that failed first: "${red.step}".` : ''}${red.repeats ? ` The same test failed ${red.repeats.times} times on main within its last ${red.repeats.window} runs and passed a rerun of its failed jobs each time before this one, so it is not taken for a flake.` : ''}`] : []),
    ...(red.line ? ['', '```', red.line, '```'] : []),
    '',
    `## The likely commit`,
    '',
    culprit ? `${culprit.sha} "${culprit.subject}": ${how}.` : infra ? `None: ${why}` : `Not found: ${why}`,
    ...(red.commits?.length ? ['', `Commits since main was last fully green (${short(red.green)}):`, ...red.commits.map((c) => `- ${short(c.sha)} ${c.subject}`)] : []),
    '',
    `## What to do`,
    '',
    culprit ? `${CHOICE} ${TIMING}` : 'Nothing was changed on main, and no commit is named. Look at the failure above and decide what follows.',
    '',
    'Filed by the merge queue: a change lands after a quick run of CI, and every check runs on main after it landed.',
  ].join('\n')
  return { title, body }
}

export async function actOnRed({ red, culprit, how, why }, { now = clock(), ref, update, renew = () => true }) {
  if (!renew()) return null
  const repo = config.repository
  const pr = culprit ? prOfSubject(culprit.subject) : null
  const name = culprit ? (pr ? ref(repo, pr) : short(culprit.sha)) : null
  update((q) => (q.guard = { ...(q.guard ?? {}), acting: { red: red.red, found: { red, culprit, how, why } } }))
  const wanted = redIssue({ red, culprit, how, why, name })
  const filed = (await recentIssues(repo)).find((i) => i.title === wanted.title && i.body?.includes(red.red))
  const issue = filed ?? (await createIssue(repo, wanted))
  const at = new Date(now).toISOString()
  update((q) => {
    if (q.guard?.acting?.red !== red.red) return
    const item = (culprit && landedItem(q, culprit.sha, culprit.subject)) ?? landedItem(q, red.red)
    const failure = `${ref(repo, issue.number)} has the failure.`
    const text = culprit
      ? `Merge queue: main went red after ${name} (${culprit.subject}) landed: ${failureLine(red)}. ${name} is the likely cause: ${how}. ${TIMING} ${CHOICE} ${failure}`
      : red.kind === 'infrastructure'
        ? `Merge queue: main went red at ${short(red.red)}, an infrastructure failure, not a commit's (${failureLine(red)}): ${why} ${failure}`
        : `Merge queue: main went red at ${short(red.red)} (${failureLine(red)}), and the commit that caused it was not found: ${why} ${failure}`
    pushEvent(q, item ?? { repo, pr, owner: null }, { kind: 'main-red', text, notify: true, at, data: { issue: issue.number } })
    const { guard: g } = q
    delete g.acting
    const hunt = { ...red, probe: null, ...(culprit ? { culprit: { sha: culprit.sha, subject: culprit.subject, how } } : {}), outcome: 'reported', issue: issue.number, endedAt: at }
    const known = [...(g.known ?? []), ...(culprit ? [{ sha: culprit.sha, subject: culprit.subject }] : [])].slice(-50)
    Object.assign(g, { hunt, hunted: [...(g.hunted ?? []), red.red].slice(-50), known })
  })
  return { outcome: 'reported', issue: issue.number }
}
