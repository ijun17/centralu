import { board, itemOf, matches } from './board.mjs'
import { setItemFields } from './board-tools.mjs'
import { config, STATUSES } from './config.mjs'
import { listOpenIssues, onlyOurs } from './github.mjs'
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

export async function moveStatuses(entries, read) {
  if (!entries.length) return null
  try {
    const a = await setItemFields({ items: entries }, read)
    const s = a.structuredContent ?? {}
    if (a.isError) return `The board's Status was not set: ${(s.failed ?? [s.summary]).join(' ')}`
    return `Board: ${[...(s.results ?? []), ...(s.failed ?? [])].join('; ')}.`
  } catch (e) {
    return `The board's Status was not set: ${reason(e)}`
  }
}

async function itemsNow(refs) {
  const b = await board({ fresh: true })
  return { b, now: Object.fromEntries(refs.map((r) => [r, b.items.find(matches(itemOf(r)))])) }
}

export async function intoReview(refs) {
  let b, now
  try {
    ;({ b, now } = await itemsNow(refs))
  } catch (e) {
    return { before: null, line: `The board's Status was not set: ${reason(e)}` }
  }
  const moving = refs.filter((r) => now[r]?.state !== 'CLOSED')
  const before = Object.fromEntries(moving.map((r) => [r, now[r]?.status ?? null]))
  return { before, line: await moveStatuses(moving.map((item) => ({ item, status: STATUSES.inReview })), b) }
}

export async function backFromReview(before = {}) {
  const refs = STATUSES_ON ? Object.keys(before) : []
  if (!refs.length) return null
  let b, now
  try {
    ;({ b, now } = await itemsNow(refs))
  } catch (e) {
    return `The board's Status was not set back: ${reason(e)}`
  }
  return moveStatuses(refs.filter((r) => now[r]?.status === STATUSES.inReview).map((item) => ({ item, status: before[item] ?? STATUSES.filed })), b)
}

export const intoDone = (refs) => moveStatuses(refs.map((item) => ({ item, status: STATUSES.done })))

export async function sweepPlan(repo = config.repository) {
  const [issues, b] = await Promise.all([listOpenIssues(repo), board({ fresh: true })])
  const onBoard = new Set([...b.items, ...(b.archived ?? [])].filter((i) => sameRepo(i.repository, repo)).map((i) => i.number))
  const missing = issues.filter((i) => !onBoard.has(i.number))
  const ours = await onlyOurs(missing, (i) => i.author)
  const add = missing.map((i) => ({ item: `#${i.number}`, status: ours.includes(i) ? filedStatus(i.labels) : config.decisionStatus }))
  const finished = (i) => (i.type === 'issue' && i.state === 'CLOSED') || i.state === 'MERGED'
  const done = b.items
    .filter((i) => i.number !== null && sameRepo(i.repository, repo) && finished(i) && i.status !== STATUSES.done)
    .map((i) => ({ item: `#${i.number}`, status: STATUSES.done }))
  return { add, done, b }
}
