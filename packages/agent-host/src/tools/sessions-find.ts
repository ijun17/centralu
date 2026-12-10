import { isInTurn } from '@cc/protocol'
import type { RecallHit } from '../kernel/linked-sessions.js'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { quote, toolRefusal, wordsRefused } from './answer.js'
import { givenWords, wordsTooLong } from '../kernel/find.js'
import { call } from '../kernel/call-shape.js'
import { reads, type ToolContext } from './context.js'
import { LIST_LINES, headingProject, sidebarList } from './sidebar-list.js'
import { sinceOf, sinceRefused } from './since.js'
import { sessionLabel, shortId } from '../kernel/session-ref.js'
import { notAsked } from './remote-texts.js'

/**
 * sessions find: the projects and sessions the caller reads, as the sidebar shows them (sidebar-list.ts), and with words
 * the places past conversations matched them. Both together within the list's LIST_LINES (design §6 "찾기 결과"): what does
 * not fit folds into a count line naming the call that narrows to it
 */

/** The lines past conversations' matches may take of the list, their count and next step included (provisional (owner question)): half */
const PAST_LINES = LIST_LINES / 2
export async function findSessions(args: { words?: string | string[]; project?: string; since?: string }, ctx: ToolContext): Promise<ToolOutput> {
  if (wordsTooLong(args.words)) return wordsRefused('listed')
  const words = givenWords(args.words)
  const since = sinceOf(args.since, Date.now())
  if (since === null) return sinceRefused('listed', args.since ?? '')
  const { projects, sessions } = await ctx.sessions.directory.sidebar()
  if (args.project?.trim()) {
    const named = headingProject(projects, args.project)
    if (typeof named === 'string') return toolRefusal('listed', named)
  }
  // Only working or resting (owner, #2633): why it rests is read with `read`
  // The caller is in the list too, where the sidebar has it, so it sees where it stands
  const listed = sessions.filter(reads(ctx)).map((s) => ({ ...s, state: `${isInTurn(s.state) ? 'working' : 'resting'}${s.id === ctx.sessionId ? ' · you' : ''}` }))
  const recalled = words.length ? await pastMatches(words, ctx, PAST_LINES) : []
  const lines = sidebarList(projects, listed, { ...(words.length ? { words } : {}), ...(args.project?.trim() ? { project: args.project } : {}), ...(since !== undefined ? { since } : {}), lines: LIST_LINES - recalled.length }, ctx.me.projectId)
  if (!lines.length) lines.push('No project or session matches.')
  const others = listed.filter((s) => s.id !== ctx.sessionId)
  const first = lines.map((l) => others.find((s) => l.includes(`(${shortId(s.id)})`))).find(Boolean)
  const next = recalled.length ? [] : first ? [`Next: ${call('sessions', 'read', { sessionId: shortId(first.id) })} reads one.`] : []
  return { text: [...lines, ...recalled, ...next].join('\n') }
}

/**
 * Where past conversations the caller reads matched the words, each string searched as it is, the places most strings hit first:
 * as many whole as fit in `room` lines, the rest one count line
 */
async function pastMatches(words: readonly string[], ctx: ToolContext, room: number): Promise<string[]> {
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
    // The next step, the count line and the machines not searched keep their lines
    const free = room - out.length - 2 - (unsearched.length ? 1 : 0)
    let shown = 0
    for (const h of hits) {
      // Each hit's words are the session's, under "> " so no line of them reads as Centralu's own (W24)
      const block = [`- ${sessionLabel({ id: h.sessionId, name: h.session })}, ${h.at ? `${h.at} ` : ''}turn ${h.seq}:`, ...quote(h.snippet).split('\n')]
      if (out.length - 1 + block.length > free) break
      out.push(...block)
      shown++
    }
    if (shown < hits.length) out.push(`+${hits.length - shown} more matches: find {words: "a longer phrase"}`)
    out.push(`Next: ${call('sessions', 'read', { sessionId: shortId(first.sessionId), around: first.seq })} opens it there.`)
  } else out.push('Nothing in past conversations matches.')
  if (unsearched.length) out.push(`Not searched: ${notAsked(unsearched)}.`)
  return out
}
