import { board, itemOf, matches } from './board.mjs'
import { setItemFields } from './board-tools.mjs'
import { config, STATUSES } from './config.mjs'
import { listOpenIssues } from './github.mjs'
import { closedIssues } from './rules.mjs'
import { sameRepo } from './util.mjs'

export const filedStatus = (labels = []) => (labels.includes(STATUSES.proposalLabel) ? config.decisionStatus : STATUSES.filed)

export const STATUSES_ON = process.env.PROJECT_BOARD_STATUSES !== 'off'
export const onBoard = (repo) => STATUSES_ON && sameRepo(repo, config.repository)

export function closedOnBoard(body, repo) {
  if (!onBoard(repo)) return []
  return closedIssues(body, repo).filter((r) => r.startsWith('#'))
}

export async function moveStatuses(entries) {
  if (!entries.length) return null
  try {
    const a = await setItemFields({ items: entries })
    const s = a.structuredContent ?? {}
    if (a.isError) return `The board's Status was not set: ${(s.failed ?? [s.summary]).join(' ')}`
    return `Board: ${[...(s.results ?? []), ...(s.failed ?? [])].join('; ')}.`
  } catch (e) {
    return `The board's Status was not set: ${e?.message ?? e}`
  }
}

export async function statusesNow(refs) {
  if (!refs.length) return {}
  const b = await board({ fresh: true })
  return Object.fromEntries(refs.map((r) => [r, b.items.find(matches(itemOf(r)))?.status ?? null]))
}

export async function intoReview(refs) {
  let before
  try {
    before = await statusesNow(refs)
  } catch (e) {
    return { before: {}, line: `The board's Status was not set: ${e?.message ?? e}` }
  }
  const moving = refs.filter((r) => before[r] !== STATUSES.done)
  return { before, line: await moveStatuses(moving.map((item) => ({ item, status: STATUSES.inReview }))) }
}

export async function backFromReview(before = {}) {
  const refs = STATUSES_ON ? Object.keys(before) : []
  if (!refs.length) return null
  let now
  try {
    now = await statusesNow(refs)
  } catch (e) {
    return `The board's Status was not set back: ${e?.message ?? e}`
  }
  return moveStatuses(refs.filter((r) => now[r] === STATUSES.inReview).map((item) => ({ item, status: before[item] ?? STATUSES.filed })))
}

export const intoDone = (refs) => moveStatuses(refs.map((item) => ({ item, status: STATUSES.done })))

export async function sweepPlan(repo = config.repository) {
  const [issues, b] = await Promise.all([listOpenIssues(repo), board({ fresh: true })])
  const onBoard = new Set(b.items.filter((i) => sameRepo(i.repository, repo)).map((i) => i.number))
  const add = issues.filter((i) => !onBoard.has(i.number)).map((i) => ({ item: `#${i.number}`, status: filedStatus(i.labels) }))
  const done = b.items
    .filter((i) => i.number !== null && sameRepo(i.repository, repo) && (i.state === 'CLOSED' || i.state === 'MERGED') && i.status !== STATUSES.done)
    .map((i) => ({ item: `#${i.number}`, status: STATUSES.done }))
  return { add, done }
}
