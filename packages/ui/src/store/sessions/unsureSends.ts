import type { Platform } from '@cc/platform/ports'
import type { Draft, StoreGet, StoreSet } from '../state.js'
import { EMPTY_DRAFT } from '../state.js'
import { inHole, withHeard } from '../heldRows.js'
import { settle } from '../historyPages.js'
import { withUnsent } from '../patch.js'
import { retryUntilStopped } from '../retry.js'
import { forgetSessions, mergeListedSince, trackWorkingSince, watchLiveEvents } from '../sessionList.js'
import { settledAt, type ChatAttachment, type ChatItem } from '../transcript.js'

type Unsent = { sessionId: string; text: string; attachments?: ChatAttachment[] | undefined; reason: string }
type Sent = ChatItem & { kind: 'user' }
type SentRow = Sent & { storedSeq: number }

const unsureSends = new Map<number, Unsent>()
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

export function unsend(get: StoreGet, set: StoreSet, sessionId: string, lost: readonly (Unsent & { seq: number })[]): void {
  for (const u of lost)
    set((s) => ({
      chat: { ...s.chat, [sessionId]: (s.chat[sessionId] ?? []).filter((i) => i.seq !== u.seq) },
      drafts: draftsWith(s.drafts, sessionId, u.text, u.attachments),
      toast: `Could not send: ${u.reason}`,
    }))
  if (lost.length) void rereadSession(sessionId, get, set)
}

async function rereadSession(sessionId: string, get: StoreGet, set: StoreSet): Promise<void> {
  const watch = watchLiveEvents()
  let asked = get().sessions
  const list = (platform: Platform) => {
    asked = get().sessions
    watch.touched.clear()
    return platform.sessions.list()
  }
  const listed = await untilRead(sessionId, get, () => true, list).finally(watch.stop)
  if (!listed) return
  set((s) => {
    const { sessions, gone } = mergeListedSince(asked, s.sessions, listed.filter(({ id }) => id === sessionId), watch.touched, ({ id }) => id === sessionId)
    return { sessions, ...forgetSessions(s, gone), workingSince: trackWorkingSince(s.workingSince, sessions, Date.now()) }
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
  const pending = (seq: number) => get().chat[sessionId]?.find((i): i is Sent => i.seq === seq && i.kind === 'user' && !!i.pending)
  const wanted = () => newestSettle.get(sessionId) === run && sent.some(([seq]) => pending(seq))
  await get().loadHistory(sessionId, { rowsChanged: true })
  const stored = wanted() ? await storedSeqs(sessionId, sent.flatMap(([seq]) => pending(seq) ?? []), get, wanted) : null
  const lost: (Unsent & { seq: number })[] = []
  for (const [seq, u] of sent) {
    const item = pending(seq)
    if (item && !stored) continue
    if (!unsureSends.delete(seq) || !item) continue
    const storedSeq = stored?.get(item.inputId ?? '')
    if (typeof storedSeq === 'number') take(set, sessionId, item, { ...item, storedSeq })
    else lost.push({ ...u, seq })
  }
  unsend(get, set, sessionId, lost.reverse())
}

const untilRead = <T,>(sessionId: string, get: StoreGet, wanted: () => boolean, read: (platform: Platform) => Promise<T>): Promise<T | null | undefined> =>
  retryUntilStopped(async () => { const { platform } = get(); return platform ? read(platform) : undefined }, () => !!get().sessions[sessionId] && wanted(), { asks: () => {}, failed: () => {} }).done

async function storedSeqs(sessionId: string, items: readonly Sent[], get: StoreGet, wanted: () => boolean): Promise<Map<string, number | null> | null> {
  const found = await untilRead(sessionId, get, wanted, (platform) =>
    Promise.all(items.map(async ({ inputId = '', after = 0 }) => [inputId, (await platform.agents.sent({ sessionId, id: inputId, after })).seq] as const)))
  return found ? new Map(found) : null
}

function take(set: StoreSet, sessionId: string, item: ChatItem, row: SentRow): void {
  set((s) => {
    const missed = inHole(s.held[sessionId] ?? [], row.storedSeq)
    const held = missed ? s.held : withHeard(s.held, sessionId, row.storedSeq)
    const have = s.chat[sessionId] ?? []
    const fits = !missed && !have.some((i) => i.storedSeq === row.storedSeq)
    const at = have.findIndex((i) => i.seq === item.seq)
    const chat = at < 0 ? have : fits ? settledAt(have, at, settle(have[at] ?? item, row), row.storedSeq) : have.filter((_, i) => i !== at)
    return { held, chat: { ...s.chat, [sessionId]: chat } }
  })
}
