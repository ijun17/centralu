import { isInTurn } from '@cc/protocol'
import type { RecallHit } from '../adapters/contract.js'
import type { ToolOutput } from '../apps/contract.js'
import { quote, refuse, wordsRefused } from './answer.js'
import { givenWords, wordsTooLong } from '../find.js'
import { call } from '../call-shape.js'
import { reads, type ToolContext } from './context.js'
import { headingProject, sidebarList } from './sidebar-list.js'
import { sinceOf, sinceRefused } from './since.js'
import { label, shortId } from '../session-ref.js'
import { notAsked } from './remote-texts.js'

/**
 * sessions find: the projects and sessions the caller reads, as the sidebar shows them (sidebar-list.ts), and with words
 * the places past conversations matched them
 */
export async function findSessions(args: { words?: string | string[]; project?: string; since?: string }, ctx: ToolContext): Promise<ToolOutput> {
  if (wordsTooLong(args.words)) return wordsRefused('listed')
  const words = givenWords(args.words)
  const since = sinceOf(args.since, Date.now())
  if (since === null) return sinceRefused('listed', args.since ?? '')
  const { projects, sessions } = await ctx.sessions.directory.sidebar()
  if (args.project?.trim()) {
    const named = headingProject(projects, args.project)
    if (typeof named === 'string') return refuse('listed', named)
  }
  // Only working or resting (owner, #2633): why it rests is read with `read`
  // The caller is in the list too, where the sidebar has it, so it sees where it stands
  const listed = sessions.filter((s) => s.id === ctx.sessionId || reads(ctx)(s)).map((s) => ({ ...s, state: `${isInTurn(s.state) ? 'working' : 'resting'}${s.id === ctx.sessionId ? ' · you' : ''}` }))
  const lines = sidebarList(projects, listed, { ...(words.length ? { words } : {}), ...(args.project?.trim() ? { project: args.project } : {}), ...(since !== undefined ? { since } : {}) }, ctx.me.projectId)
  if (!lines.length) lines.push('No project or session matches.')
  const recalled = words.length ? await pastMatches(words, ctx) : []
  const others = listed.filter((s) => s.id !== ctx.sessionId)
  const first = lines.map((l) => others.find((s) => l.includes(`(${shortId(s.id)})`))).find(Boolean)
  const next = recalled.length ? [] : first ? [`Next: ${call('sessions', 'read', { sessionId: shortId(first.id) })} reads one.`] : []
  return { text: [...lines, ...recalled, ...next].join('\n') }
}

/** Where past conversations the caller reads matched the words, each string searched as it is, the places most strings hit first */
async function pastMatches(words: readonly string[], ctx: ToolContext): Promise<string[]> {
  const known = new Map(ctx.sessions.directory.here().map((s) => [s.id, s]))
  const readable = (id: string) => {
    const s = known.get(id) ?? ctx.sessions.directory.archived(id).find((a) => a.id === id)
    return !s || reads(ctx)(s)
  }
  const found = await Promise.all(words.map((w) => ctx.sessions.recall(ctx.sessionId, w)))
  const byPlace = new Map<string, { hit: RecallHit; words: number }>()
  for (const r of found) for (const h of r.hits.filter((x) => readable(x.sessionId))) {
    const key = `${h.sessionId}:${h.seq}`
    byPlace.set(key, { hit: h, words: (byPlace.get(key)?.words ?? 0) + 1 })
  }
  const hits = [...byPlace.values()].sort((a, b) => b.words - a.words).map((x) => x.hit)
  // One line per machine: every word's search asked it
  const unsearched = [...new Map(found.flatMap((r) => r.notSearched ?? []).map((said) => [notAsked([said]), said])).values()]
  const out: string[] = []
  const [first] = hits
  if (first) {
    out.push(`In past conversations, ${hits.length} matches in ${new Set(hits.map((h) => h.sessionId)).size}:`)
    // Each hit's words are the session's, under "> " so no line of them reads as Centralu's own (W24)
    for (const h of hits) out.push(`- ${label({ id: h.sessionId, name: h.session })}, ${h.at ? `${h.at} ` : ''}turn ${h.seq}:`, quote(h.snippet))
    out.push(`Next: ${call('sessions', 'read', { sessionId: shortId(first.sessionId), around: first.seq })} opens it there.`)
  } else out.push('Nothing in past conversations matches.')
  if (unsearched.length) out.push(`Not searched: ${notAsked(unsearched)}.`)
  return out
}
