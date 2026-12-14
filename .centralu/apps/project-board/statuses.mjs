import { board, itemOf, matches } from './board.mjs'
import { setItemFields } from './board-tools.mjs'
import { config, STATUSES } from './config.mjs'
import { listOpenIssues } from './github.mjs'
import { reason } from './reply.mjs'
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
    return `The board's Status was not set: ${reason(e)}`
  }
}

async function itemsNow(refs) {
  const b = await board({ fresh: true })
  return Object.fromEntries(refs.map((r) => [r, { item: b.items.find(matches(itemOf(r))), archived: b.archived?.some(matches(itemOf(r))) }]))
}

export async function intoReview(refs, stillQueued = () => true) {
  let now
  try {
    now = await itemsNow(refs)
  } catch (e) {
    return { before: null, line: `The board's Status was not set: ${reason(e)}` }
  }
  const finished = ({ item }) => item?.status === STATUSES.done && item.state !== 'OPEN'
  const moving = refs.filter((r) => !now[r].archived && !finished(now[r]))
  const before = Object.fromEntries(moving.map((r) => [r, now[r].item?.status ?? null]))
  if (!stillQueued()) return { before: null, line: null }
  return { before, line: await moveStatuses(moving.map((item) => ({ item, status: STATUSES.inReview }))) }
}

export async function backFromReview(before = {}) {
  const refs = STATUSES_ON ? Object.keys(before) : []
  if (!refs.length) return null
  let now
  try {
    now = await itemsNow(refs)
  } catch (e) {
    return `The board's Status was not set back: ${reason(e)}`
  }
  return moveStatuses(refs.filter((r) => now[r].item?.status === STATUSES.inReview).map((item) => ({ item, status: before[item] ?? STATUSES.filed })))
}

export const intoDone = (refs) => moveStatuses(refs.map((item) => ({ item, status: STATUSES.done })))

export async function sweepPlan(repo = config.repository) {
  const [issues, b] = await Promise.all([listOpenIssues(repo), board({ fresh: true })])
  const onBoard = new Set([...b.items, ...(b.archived ?? [])].filter((i) => sameRepo(i.repository, repo)).map((i) => i.number))
  const add = issues.filter((i) => !onBoard.has(i.number)).map((i) => ({ item: `#${i.number}`, status: filedStatus(i.labels) }))
  const finished = (i) => (i.type === 'issue' && i.state === 'CLOSED') || i.state === 'MERGED'
  const done = b.items
    .filter((i) => i.number !== null && sameRepo(i.repository, repo) && finished(i) && i.status !== STATUSES.done)
    .map((i) => ({ item: `#${i.number}`, status: STATUSES.done }))
  return { add, done }
}
