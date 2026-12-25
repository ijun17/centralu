import type { SessionSummary } from '@cc/core'
import type { AppState, Draft, StoreGet, StoreSet } from '../state.js'
import { EMPTY_DRAFT } from '../state.js'
import { HISTORY_PAGE, settle } from '../historyPages.js'
import { rowsToChat } from '../images.js'
import { withUnsent } from '../patch.js'
import { retryUntilStopped } from '../retry.js'
import { trackWorkingSince } from '../sessionList.js'
import { isPendingSend, type ChatAttachment, type ChatItem } from '../transcript.js'

type Unsent = { sessionId: string; text: string; attachments?: ChatAttachment[] }
type SentRow = ChatItem & { kind: 'user'; storedSeq: number }

const unsureSends = new Map<number, Unsent>()
const takenRows = new Set<string>()
const newestSettle = new Map<string, object>()

export const holdUnsure = (seq: number, u: Unsent): void => void unsureSends.set(seq, u)

export const sendIsUnsure = (sessionId: string): boolean => [...unsureSends.values()].some((u) => u.sessionId === sessionId)

export function draftsWith(
  drafts: Record<string, Draft>,
  sessionId: string,
  text: string,
  attachments?: ChatAttachment[],
): Record<string, Draft> {
  return { ...drafts, [sessionId]: withUnsent(drafts[sessionId] ?? EMPTY_DRAFT, text, attachments) }
}

export function unsend(
  set: StoreSet,
  u: Unsent & { seq: number; prevState?: SessionSummary['state']; prevInterruption?: SessionSummary['interruption'] },
  reason: string,
): void {
  set((s) => {
    const cur = s.sessions[u.sessionId]
    const sessions = cur && u.prevState ? { ...s.sessions, [u.sessionId]: { ...cur, state: u.prevState, interruption: u.prevInterruption ?? null } } : s.sessions
    const drafts = draftsWith(s.drafts, u.sessionId, u.text, u.attachments)
    return {
      chat: { ...s.chat, [u.sessionId]: (s.chat[u.sessionId] ?? []).filter((i) => i.seq !== u.seq) },
      drafts,
      sessions,
      workingSince: trackWorkingSince(s.workingSince, sessions, Date.now()),
      toast: `Could not send: ${reason}`,
    }
  })
}

export async function settleUnsureSends(get: StoreGet, set: StoreSet): Promise<void> {
  for (const [seq, u] of unsureSends) if (!get().sessions[u.sessionId]) unsureSends.delete(seq)
  const sent = [...unsureSends].sort(([a], [b]) => a - b)
  const inSession = (id: string) => sent.filter(([, u]) => u.sessionId === id)
  await Promise.all([...new Set(sent.map(([, u]) => u.sessionId))].map((id) => settleIn(id, inSession(id), get, set)))
}

async function settleIn(sessionId: string, sent: [number, Unsent][], get: StoreGet, set: StoreSet): Promise<void> {
  const run = {}
  newestSettle.set(sessionId, run)
  const pending = (seq: number) => get().chat[sessionId]?.find((i) => i.seq === seq && i.kind === 'user' && i.pending)
  const wanted = () => newestSettle.get(sessionId) === run && sent.some(([seq]) => pending(seq))
  noteTaken(get(), sessionId)
  await get().loadHistory(sessionId, { rowsChanged: true })
  const rows = wanted() ? await rowsOnceSettled(sessionId, get, wanted) : null
  noteTaken(get(), sessionId)
  const lost: (Unsent & { seq: number })[] = []
  for (const [seq, u] of sent) {
    const item = pending(seq)
    if (item && !rows) continue
    if (!unsureSends.delete(seq) || !item) continue
    const row = rows?.find((r) => isPendingSend(item, r, r.storedSeq) && !takenRows.has(rowKey(sessionId, r.storedSeq)))
    if (row) take(set, sessionId, item, row)
    else lost.push({ ...u, seq })
  }
  for (const u of lost.reverse()) unsend(set, u, 'Connection lost')
}

async function rowsOnceSettled(sessionId: string, get: StoreGet, wanted: () => boolean): Promise<SentRow[] | null> {
  const read = async () => get().platform?.messages.load({ sessionId, limit: HISTORY_PAGE, role: 'user', settled: true })
  const page = await retryUntilStopped(read, () => !!get().sessions[sessionId] && wanted(), { asks: () => {}, failed: () => {} }).done
  if (!page) return null
  return rowsToChat(sessionId, page).filter((i): i is SentRow => i.kind === 'user' && i.storedSeq !== undefined)
}

const rowKey = (sessionId: string, storedSeq: number): string => `${sessionId}\u0000${storedSeq}`

function noteTaken(s: AppState, sessionId: string): void {
  for (const i of s.chat[sessionId] ?? []) if (i.kind === 'user' && i.after !== undefined && i.storedSeq !== undefined) takenRows.add(rowKey(sessionId, i.storedSeq))
}

function take(set: StoreSet, sessionId: string, item: ChatItem, row: SentRow): void {
  takenRows.add(rowKey(sessionId, row.storedSeq))
  set((s) => {
    const held = s.history[sessionId]
    const have = s.chat[sessionId] ?? []
    const fits = !!held && row.storedSeq >= (held.gap?.before ?? held.oldestSeq) && !have.some((i) => i.storedSeq === row.storedSeq)
    const chat = have.flatMap((i) => (i.seq !== item.seq ? [i] : fits ? [settle(i, row)] : []))
    return { chat: { ...s.chat, [sessionId]: chat } }
  })
}
