import { z } from 'zod'
import type { ExternalSessionSummary, HistoryMessage } from '../contract.js'
import { cleanTitle } from '../history-text.js'
import { realOs } from '../../os/real.js'
import { ReplayedHistory } from './history.js'
import type { AcpLookup } from './lookup.js'
import type { AcpToolShape } from './profile.js'
import { ForkedSession, offers, SessionList } from './wire.js'

/**
 * The conversations an ACP tool keeps (#2479), each asked of a lookup's process (`withAcpLookup`), and each only of a tool
 * whose `initialize` offers it: a list (`session/list`), one read back (`session/load`, whose replay is the record), and a
 * fork (`session/fork`, #2575).
 */

/** The most pages of `session/list` read for one list, as for the session's own check that a conversation is gone */
const LIST_PAGES = 20

/** The conversations of `cwd`, newest first. A conversation of another folder is never one of them, whatever the tool lists */
export async function listConversations(lookup: AcpLookup, label: string, cwd: string, limit: number): Promise<ExternalSessionSummary[]> {
  if (!offers(lookup.init.agentCapabilities?.sessionCapabilities?.list)) throw new Error(`${label} does not list its past conversations`)
  const found: ExternalSessionSummary[] = []
  let cursor: string | undefined
  // Every page, then the newest: ACP sets no order for the list
  for (let page = 0; page < LIST_PAGES; page++) {
    const listed = await lookup.request('session/list', { cwd, ...(cursor ? { cursor } : {}) }, SessionList)
    // The tool is asked for this folder's alone, and checked: one without a folder is no conversation of this one
    for (const s of listed.sessions) if (s.cwd && realOs().paths.same(s.cwd, cwd)) found.push(summaryOf(s))
    if (!listed.nextCursor) break
    cursor = listed.nextCursor
  }
  return found.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
}

function summaryOf(s: z.infer<typeof SessionList>['sessions'][number]): ExternalSessionSummary {
  const at = s.updatedAt ? Date.parse(s.updatedAt) : Number.NaN
  // A time the tool does not give reads as now: catching up then reads the conversation again, never skips it
  return { externalId: s.sessionId, title: cleanTitle(s.title ?? '') || 'Untitled session', updatedAt: Number.isFinite(at) ? at : Date.now() }
}

/** The last `limit` lines of conversation `id`, from the replay its load sends */
export async function readConversation(
  lookup: AcpLookup,
  label: string,
  shape: AcpToolShape | undefined,
  id: string,
  cwd: string,
  limit: number,
): Promise<HistoryMessage[]> {
  if (!lookup.init.agentCapabilities?.loadSession) throw new Error(`${label} cannot read back a past conversation`)
  const history = new ReplayedHistory(label, shape)
  lookup.onUpdate(id, (u) => history.add(u))
  // Every update of the replay comes before the answer (measured on all three tools): the answer itself is not read
  await lookup.request('session/load', { cwd, mcpServers: [], sessionId: id }, z.unknown())
  return history.read(limit)
}

/** A copy of conversation `id` the tool keeps as a new one, the original left as it is: the copy's id */
export async function forkConversation(lookup: AcpLookup, label: string, id: string, cwd: string): Promise<string> {
  if (!offers(lookup.init.agentCapabilities?.sessionCapabilities?.fork)) throw new Error(`${label} cannot fork a conversation`)
  const forked = await lookup.request('session/fork', { sessionId: id, cwd, mcpServers: [] }, ForkedSession)
  return forked.sessionId
}
