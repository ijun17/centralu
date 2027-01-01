import { createIssue, isByUs, recentIssues } from './github.mjs'
import { config } from './config.mjs'
import { pushEvent } from './queue.mjs'
import { numberKey, short } from './util.mjs'
import { now as clock } from './clock.mjs'

const TITLE = 'Main is red'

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

const failureLine = (red) =>
  `${red.jobs?.length ? red.jobs.join(', ') : 'CI'} failed at ${short(red.red)} (${red.kind === 'infrastructure' ? 'infrastructure failure' : 'test failure'})${red.line ? `: ${red.line}` : ''}`

const canReach = (red) => (red.commits ?? []).filter((c) => c.reaches !== false)

const commitLines = (red) =>
  red.commits?.length
    ? [
        `Commits since main was last fully green (${short(red.green)}), oldest first${red.commits.some((c) => 'reaches' in c) ? '' : '; which of them reach the failed jobs is not known'}:`,
        ...red.commits.map((c) => `- ${short(c.sha)} ${c.subject}${c.reaches === true ? ' **(reaches the failed jobs)**' : ''}`),
      ]
    : [`They could not be listed: ${red.unlisted ?? 'the report does not say why'}.`]

function redIssue({ red, why }) {
  const infra = red.kind === 'infrastructure'
  const title = infra
    ? `${TITLE} at ${short(red.red)}: an infrastructure failure`
    : `${TITLE} at ${short(red.red)}: ${red.jobs?.length ? red.jobs.join(', ') : 'CI'} failed`.slice(0, 120)
  const body = [
    `## What failed`,
    '',
    `The full tier on main failed at ${red.red}${red.url ? ` (${red.url})` : ''}: ${red.jobs?.length ? red.jobs.join(', ') : 'see the run'}.`,
    '',
    `Kind of failure: **${infra ? 'infrastructure failure** (the runner, or a step that sets the job up; a commit that changed what the setup installs can cause it too)' : 'test failure** (a step of the job ran and failed)'}.${red.step ? ` The step that failed first: "${red.step}".` : ''}`,
    ...(why ? ['', why] : []),
    ...(red.line ? ['', '```', red.line, '```'] : []),
    '',
    `## What landed since`,
    '',
    ...commitLines(red),
    '',
    `## What to do`,
    '',
    `Nothing was changed on main, and no commit is named as the cause. Look at the failure above and decide what follows: a repair, a revert, or a rerun.`,
    '',
    'Filed by the merge queue: a change lands after the checks its files can affect, and main runs every check after it landed, unless its batch ran them all. It files at most one issue for a failing test until main is fully green again.',
  ].join('\n')
  return { title, body }
}

function sessionsOf(q, red) {
  const told = new Map()
  for (const c of red.kind === 'infrastructure' ? [] : canReach(red)) {
    const item = landedItem(q, c.sha, c.subject)
    const session = item?.notice ?? item?.owner
    if (session) told.set(session, { item, commits: [...(told.get(session)?.commits ?? []), c] })
  }
  if (told.size) return [...told.values()]
  const newest = red.commits?.at(-1)
  return [{ item: landedItem(q, red.red, newest?.subject) ?? { repo: config.repository, pr: prOfSubject(newest?.subject), owner: null }, commits: [] }]
}

export async function actOnRed({ red, why = '' }, { now = clock(), ref, update, renew = () => true }) {
  if (!renew()) return null
  const repo = config.repository
  update((q) => (q.guard = { ...(q.guard ?? {}), acting: { red: red.red, found: { red, why } } }))
  const named = (await recentIssues(repo)).filter((i) => i.title?.startsWith(TITLE) && i.body?.includes(red.red))
  const ours = await Promise.all(named.map((i) => isByUs(i.user?.login)))
  const filed = named.find((_i, n) => ours[n])
  const issue = filed ?? (await createIssue(repo, redIssue({ red, why })))
  const at = new Date(now).toISOString()
  update((q) => {
    if (q.guard?.acting?.red !== red.red) return
    for (const { item, commits } of sessionsOf(q, red)) {
      const yours = commits.map((c) => (prOfSubject(c.subject) ? ref(repo, prOfSubject(c.subject)) : short(c.sha))).join(', ')
      const whose = yours
        ? `You landed ${yours} since main was last fully green, and ${red.commits.some((c) => c.reaches) ? 'what it changes reaches the failed jobs' : 'it may be the cause'}: look whether it is the cause, and then decide between a repair and a revert.`
        : `${why} ${red.commits?.length && !canReach(red).length ? 'No commit since the last fully green one reaches the failed jobs. ' : ''}You are told because you landed the newest commit of that run.`
      const text = `Merge queue: main went red: ${failureLine(red)}. ${whose} Nothing was changed on main. ${ref(repo, issue.number)} has the failure and the commits that landed since.`
      pushEvent(q, item, { kind: 'main-red', text, notify: true, at, data: { issue: issue.number } })
    }
    delete q.guard.acting
    q.guard.hunt = { ...red, outcome: 'reported', issue: issue.number, endedAt: at }
  })
  return { outcome: 'reported', issue: issue.number }
}
