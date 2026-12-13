import { z } from './runtime/centralu-app-runtime.mjs'
import { freshCache } from './cache.mjs'
import { APP_DIR, CACHE_MS, config } from './config.mjs'
import { isFolder } from './git.mjs'
import { checkRepo, GitHubError, parseItemRef, readBoard } from './github.mjs'
import { linesAnswer } from './reply.mjs'
import { numberKey, sameRepo } from './util.mjs'

const boards = freshCache({ ttlMs: CACHE_MS })
export const board = ({ fresh = false } = {}) => boards.get('board', () => readBoard(config), { fresh })
export const forget = () => boards.forget('board')

export const FIELDS = ['status', 'priority', 'area']
const TYPE = { issue: 'issue', pull: 'pull request', draft: 'draft issue', hidden: 'hidden item' }
export const refOf = (repo, number) => (sameRepo(repo, config.repository) ? `#${number}` : `${repo}#${number}`)
const ref = (item) => (item.number == null ? TYPE[item.type] : refOf(item.repository, item.number))
const label = (item) => `${ref(item)} ${item.title}`
export const none = (v) => v ?? '(none)'
const line = (item) =>
  `${label(item)}${item.type === 'pull' ? (item.draft ? ' (draft PR)' : ' (PR)') : ''} — ${none(item.status)} · ${none(item.priority)} · ${none(item.area)}`
const fullLine = (item) =>
  `${line(item)} · ${TYPE[item.type]}${item.state ? ` ${item.state.toLowerCase()}` : ''}${item.url ? ` · ${item.url}` : ''} · item ${item.itemId}`

export function columns(b) {
  const names = b.fields.status.options.map((o) => o.name)
  const first = names.find((n) => n.toLowerCase() === String(config.decisionStatus).toLowerCase())
  return first ? [first, ...names.filter((n) => n !== first)] : names
}
export const where = (b) => `${b.project.title} (GitHub Project #${b.project.number} of ${b.project.owner}), read from GitHub at ${b.fetchedAt}`
const RANK = { High: 0, Medium: 1, Low: 2 }
export const byPriority = (a, b) => (RANK[a.priority] ?? 3) - (RANK[b.priority] ?? 3) || (a.number ?? 0) - (b.number ?? 0)

export const itemRef = z.union([z.string(), z.number()])
export const REF_HELP = '8, "#8", "owner/repo#8" or its URL'
export const detailInput = z.enum(['compact', 'full']).optional().describe('"full" adds type, state, URL and ids; default "compact"')
export const itemInput = itemRef.describe(`The issue or pull request: ${REF_HELP}`)
export const refreshInput = z.boolean().optional().describe('Skip the short cache and ask GitHub now')
export const repoInput = z.string().optional().describe("owner/name; default this project's repository")
export const pathInput = z.string().optional().describe('A checkout of the repository on the computer this app runs on; default the one this app is in')

export async function checkoutDir(path) {
  if (path === undefined) return APP_DIR
  if (!(await isFolder(path))) {
    throw new GitHubError(
      'input',
      `The checkout ${path} is not a folder on the computer this app runs on. Leave path out to use this app's own checkout, which fetches what it reads (the pushed branches, main, the tags) from GitHub.`,
    )
  }
  return path
}

export const matches = (want) => (i) => i.number === want.number && sameRepo(i.repository, want.repo)

export function itemOf(input, defaultRepo = config.repository) {
  const want = parseItemRef(input, defaultRepo)
  return { ...want, ref: refOf(want.repo, want.number) }
}
export const unseen = (ref) => `${ref} is not an issue or pull request this GitHub login can see.`

export function pick(b, inputs) {
  const found = []
  const missing = []
  const seen = new Set()
  for (const input of inputs) {
    const want = itemOf(input)
    const key = numberKey(want.repo, want.number)
    if (seen.has(key)) continue
    seen.add(key)
    const item = b.items.find(matches(want))
    if (item) found.push(item)
    else missing.push(want.ref)
  }
  return { found, missing }
}

export function itemsAnswer(b, summary, items, detail, extra = [], suffix = () => '') {
  const full = detail === 'full'
  const lists = [['items', '', items.map((i) => `${(full ? fullLine : line)(i)}${suffix(i)}`)], ...extra]
  if (!full) return linesAnswer(summary, lists)
  const a = linesAnswer(`${summary} ${where(b)}.`, lists, { project: b.project, fetchedAt: b.fetchedAt })
  a.structuredContent.items = items
  return a
}

export const fieldsOf = (item) => ({ status: item?.status ?? null, priority: item?.priority ?? null, area: item?.area ?? null })

export const repoOf = (repo) => {
  const r = repo ?? config.repository
  checkRepo(r)
  return r
}
