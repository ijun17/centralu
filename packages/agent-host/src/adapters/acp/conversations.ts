import { z } from 'zod'
import type { ExternalSessionList, ExternalSessionSummary, HistoryMessage } from '../contract.js'
import { cleanTitle } from '../history-text.js'
import { realOs } from '../../os/real.js'
import { ReplayedHistory } from './history.js'
import type { AcpLookup } from './lookup.js'
import type { AcpToolShape } from './profile.js'
import { listAllPages, offers, SessionList } from './wire.js'

export async function listConversations(lookup: AcpLookup, label: string, shape: AcpToolShape | undefined, cwd: string, limit: number): Promise<ExternalSessionList> {
  if (!offers(lookup.init.agentCapabilities?.sessionCapabilities?.list)) throw new Error(`${label} does not list its past conversations`)
  const here = await canonical(cwd)
  const found: ExternalSessionSummary[] = []
  let dropped = false
  const listed = await listAllPages((cursor) => lookup.request('session/list', { cwd, ...(cursor ? { cursor } : {}) }, SessionList), shape?.listPartial)
  for (const s of listed.sessions) {
    if (s.cwd && (await canonical(s.cwd)) === here) found.push(summaryOf(s))
    else dropped = true
  }
  const newest = found.sort((a, b) => b.updatedAt - a.updatedAt)
  return Object.assign(newest.slice(0, limit), { complete: listed.complete && !dropped && newest.length <= limit })
}

async function canonical(path: string): Promise<string> {
  const os = realOs()
  return os.paths.key(await os.files.promises.realpath(path).catch(() => path))
}

function summaryOf(s: z.infer<typeof SessionList>['sessions'][number]): ExternalSessionSummary {
  const at = s.updatedAt ? Date.parse(s.updatedAt) : Number.NaN
  return { externalId: s.sessionId, title: cleanTitle(s.title ?? '') || 'Untitled session', updatedAt: Number.isFinite(at) ? at : Date.now() }
}

export async function readConversation(
  lookup: AcpLookup,
  label: string,
  shape: AcpToolShape | undefined,
  id: string,
  cwd: string,
  limit: number,
): Promise<HistoryMessage[]> {
  if (!lookup.init.agentCapabilities?.loadSession) throw new Error(`${label} cannot read back a past conversation`)
  const history = new ReplayedHistory(shape)
  lookup.onUpdate(id, (u) => history.add(u))
  await lookup.request('session/load', { cwd, mcpServers: [], sessionId: id }, z.unknown())
  return history.read(limit)
}
