import { cardOrTurn } from '@cc/protocol'
import type { RecallMatch } from '../kernel/linked-sessions.js'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { quote, toolRefusal, wordsRefused } from './answer.js'
import { givenWords, wordsTooLong } from '../kernel/find.js'
import { call } from '../kernel/call-shape.js'
import { reads, type ToolContext } from './context.js'
import { LIST_LINES, headingProject, sidebarList } from './sidebar-list.js'
import { sinceOf, sinceRefused } from './since.js'
import { sessionLabel, shortId } from '../kernel/session-ref.js'
import { notAsked } from './remote-texts.js'

const PAST_LINES = LIST_LINES / 2
export async function findSessions(args: { words?: string | string[]; project?: string; since?: string }, ctx: ToolContext): Promise<ToolOutput> {
  if (wordsTooLong(args.words)) return wordsRefused('listed')
  const words = givenWords(args.words)
  const since = sinceOf(args.since, Date.now())
  if (since === null) return sinceRefused('listed', args.since ?? '')
  const recalled = words.length ? await pastMatches(words, ctx, PAST_LINES) : []
  const { projects, sessions } = await ctx.sessions.directory.sidebar()
  if (args.project?.trim()) {
    const named = headingProject(projects, args.project)
    if (typeof named === 'string') return toolRefusal('listed', named)
  }
  const listed = sessions.filter(reads(ctx)).map((s) => ({ ...s, state: cardOrTurn(s) !== null ? 'working' : 'resting', you: s.id === ctx.sessionId }))
  const lines = sidebarList(projects, listed, { ...(words.length ? { words } : {}), ...(args.project?.trim() ? { project: args.project } : {}), ...(since !== undefined ? { since } : {}), lines: LIST_LINES - recalled.length }, ctx.me.projectId)
  if (!lines.length) lines.push('No project or session matches.')
  const others = listed.filter((s) => s.id !== ctx.sessionId)
  const first = lines.map((l) => others.find((s) => l.includes(`(${shortId(s.id)})`))).find(Boolean)
  const next = recalled.length ? [] : first ? [`Next: ${call('sessions', 'read', { sessionId: shortId(first.id) })} reads one.`] : []
  return { text: [...lines, ...recalled, ...next].join('\n') }
}

async function pastMatches(words: readonly string[], ctx: ToolContext, room: number): Promise<string[]> {
  const found = await Promise.all(words.map((w) => ctx.sessions.recall(ctx.sessionId, w)))
  const known = new Map(ctx.sessions.directory.here().map((s) => [s.id, s]))
  const readable = (id: string) => {
    const s = known.get(id) ?? ctx.sessions.directory.archived(id).find((a) => a.id === id)
    return !s || reads(ctx)(s)
  }
  const hidden = new Set([...new Set(found.flatMap((r) => r.hits.map((h) => h.sessionId)))].filter((id) => !readable(id)))
  const byPlace = new Map<string, { hit: RecallMatch; words: number }>()
  for (const r of found) for (const h of r.hits.filter((x) => !hidden.has(x.sessionId))) {
    const key = `${h.sessionId}:${h.seq}`
    byPlace.set(key, { hit: h, words: (byPlace.get(key)?.words ?? 0) + 1 })
  }
  const hits = [...byPlace.values()].sort((a, b) => b.words - a.words).map((x) => x.hit)
  const unsearched = [...new Map(found.flatMap((r) => r.notSearched ?? []).map((said) => [notAsked([said]), said])).values()]
  const out: string[] = []
  const [first] = hits
  if (first) {
    out.push(`In past conversations, ${hits.length} matches in ${new Set(hits.map((h) => h.sessionId)).size}:`)
    const free = room - out.length - 2 - (unsearched.length ? 1 : 0)
    let shown = 0
    for (const match of hits) {
      const h = match.read()
      const block = [`- ${sessionLabel({ id: h.sessionId, name: h.session })}, ${h.at ? `${h.at} ` : ''}turn ${h.seq}:`, ...quote(h.snippet).split('\n')]
      if (out.length - 1 + block.length > free) break
      out.push(...block)
      shown++
    }
    if (shown < hits.length) out.push(`+${hits.length - shown} more matches: find {words: "more words"}`)
    out.push(`Next: ${call('sessions', 'read', { sessionId: shortId(first.sessionId), around: first.seq })} opens it there.`)
  } else out.push('Nothing in past conversations matches.')
  if (unsearched.length) out.push(`Not searched: ${notAsked(unsearched)}.`)
  return out
}
