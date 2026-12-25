import { errorMessage, isRecord } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { formatBytes } from '../../app/format.js'
import type { AppState, Draft, StoreGet, StoreSet } from '../state.js'
import { EMPTY_DRAFT } from '../state.js'
import { ifSessionStill, omitKey, withDraft, withUnsent } from '../patch.js'
import { trackWorkingSince } from '../sessionList.js'
import { attachmentKey, images } from '../images.js'
import { nextChatKey, type ChatAttachment, type ChatItem } from '../transcript.js'
import { STILL_SENDING_ANSWER } from './answers.js'

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)))
  }
  return btoa(parts.join(''))
}

export function composerTarget(
  open: SessionSummary['pendingQuestions'],
  hasAttachments: boolean,
): 'answer' | 'drops' | 'none' {
  if (open.length === 0) return 'none'
  return open.length === 1 && open[0]!.questions.length === 1 && !hasAttachments ? 'answer' : 'drops'
}

export function droppedQuestionsText(questions: string[]): string {
  const quoted = questions.map((q) => `"${q}"`).join(', ')
  return questions.length === 1
    ? `Question dropped — this message started a new turn instead of answering ${quoted}`
    : `Questions dropped — this message started a new turn instead of answering ${quoted}`
}

type UnsureSend = {
  sessionId: string
  text: string
  attachments?: ChatAttachment[]
  prevState?: SessionSummary['state']
  prevInterruption?: SessionSummary['interruption']
}
const unsureSends = new Map<number, UnsureSend>()

const linkDropped = (e: unknown): boolean => isRecord(e) && isRecord(e.data) && e.data.reason === 'dropped'

export const sendIsUnsure = (sessionId: string): boolean => [...unsureSends.values()].some((u) => u.sessionId === sessionId)

function unsend(
  set: (fn: (s: AppState) => Partial<AppState>) => void,
  u: UnsureSend & { seq: number },
  reason: string,
): void {
  set((s) => {
    const sessions =
      s.sessions[u.sessionId] && u.prevState
        ? {
            ...s.sessions,
            [u.sessionId]: {
              ...s.sessions[u.sessionId]!,
              state: u.prevState,
              interruption: u.prevInterruption ?? null,
            },
          }
        : s.sessions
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

function draftsWith(
  drafts: Record<string, Draft>,
  sessionId: string,
  text: string,
  attachments?: ChatAttachment[],
): Record<string, Draft> {
  return { ...drafts, [sessionId]: withUnsent(drafts[sessionId] ?? EMPTY_DRAFT, text, attachments) }
}

export function withUndelivered(drafts: Record<string, Draft>, sessionId: string, texts: readonly string[]): Record<string, Draft> {
  const back = texts.filter((t) => t !== '').join('\n\n')
  if (!back) return drafts
  const cur = drafts[sessionId] ?? EMPTY_DRAFT
  return { ...drafts, [sessionId]: { ...cur, text: cur.text ? `${cur.text}\n\n${back}` : back } }
}

function restoreDraft(
  set: (fn: (s: AppState) => Partial<AppState>) => void,
  sessionId: string,
  text: string,
  attachments?: ChatAttachment[],
): void {
  set((s) => (s.sessions[sessionId] ? { drafts: draftsWith(s.drafts, sessionId, text, attachments) } : {}))
}

export async function settleUnsureSends(
  get: () => AppState,
  set: (fn: (s: AppState) => Partial<AppState>) => void,
): Promise<void> {
  const mine = [...unsureSends].filter(([, u]) => get().sessions[u.sessionId])
  for (const [seq] of [...unsureSends]) if (!mine.some(([s]) => s === seq)) unsureSends.delete(seq)
  const settleIn = async (sessionId: string) => {
    await get().loadHistory(sessionId, { rowsChanged: true })
    for (const [seq, u] of mine.filter(([, sent]) => sent.sessionId === sessionId).reverse()) {
      unsureSends.delete(seq)
      const item = get().chat[sessionId]?.find((i) => i.seq === seq)
      if (item?.kind === 'user' && item.pending) unsend(set, { ...u, seq }, 'Connection lost')
    }
  }
  await Promise.all([...new Set(mine.map(([, u]) => u.sessionId))].map(settleIn))
}

type SendActions = Pick<AppState, 'setDraft' | 'dismissKeptDraft' | 'attachFile' | 'send'>

export const sendActions = (set: StoreSet, get: StoreGet): SendActions => ({
  setDraft(sessionId, draft) {
    set((s) => {
      const drafts = withDraft(s.drafts, sessionId, draft)
      return drafts ? { drafts } : {}
    })
  },

  dismissKeptDraft(sessionId) {
    set((s) => (s.keptDrafts.some((d) => d.sessionId === sessionId) ? { keptDrafts: s.keptDrafts.filter((d) => d.sessionId !== sessionId) } : {}))
  },

  async attachFile(sessionId, file, countedBy = sessionId) {
    const platform = get().platform
    if (!platform) return null
    if (file.size > MAX_ATTACHMENT_BYTES) {
      set({ toast: `${file.name} is too large (max ${formatBytes(MAX_ATTACHMENT_BYTES)})` })
      return null
    }
    const count = (d: number) =>
      set((s) => {
        const n = (s.uploading[countedBy] ?? 0) + d
        return { uploading: n > 0 ? { ...s.uploading, [countedBy]: n } : omitKey(s.uploading, countedBy) }
      })
    count(1)
    try {
      const buf = await file.arrayBuffer()
      const b64 = toBase64(new Uint8Array(buf))
      const saved = await platform.attachments.save({ sessionId, name: file.name, mime: file.type || 'application/octet-stream', dataBase64: b64 })
      if (saved.kind !== 'image') return saved
      images.put(attachmentKey(saved.path), { ok: true, mime: saved.mime ?? '', data: b64 })
      return { ...saved, data: b64 }
    } catch (e) {
      set({ toast: `Could not attach: ${errorMessage(e)}` })
      return null
    } finally {
      count(-1)
    }
  },

  async send(sessionId, text, attachments) {
    const open = get().sessions[sessionId]?.pendingQuestions ?? []
    const target = composerTarget(open, !!attachments?.length)
    if (target === 'answer' && text.trim()) {
      const only = open[0]!
      const outcome = await get().answerQuestion(sessionId, only.requestId, [
        { question: only.questions[0]!.question, answers: [text.trim()] },
      ])
      if (outcome === 'failed') restoreDraft(set, sessionId, text, attachments)
      if (outcome === 'unsure') set({ toast: STILL_SENDING_ANSWER })
      return
    }
    const dropped = target === 'drops' ? open.flatMap((q) => q.questions.map((x) => x.question)) : []

    const seq = nextChatKey()
    const prevState = get().sessions[sessionId]?.state
    const prevInterruption = get().sessions[sessionId]?.interruption ?? null
    set((s) => {
      const sessions = s.sessions[sessionId]
        ? {
            ...s.sessions,
            [sessionId]: { ...s.sessions[sessionId]!, state: 'working' as const, interruption: null },
          }
        : s.sessions
      return {
        chat: {
          ...s.chat,
          [sessionId]: [
            ...(s.chat[sessionId] ?? []),
            {
              kind: 'user',
              seq,
              text,
              ...(attachments?.length ? { attachments } : {}),
              pending: true,
              at: Date.now(),
            },
          ],
        },
        sessions,
        workingSince: trackWorkingSince(s.workingSince, sessions, Date.now()),
      }
    })
    const waking = get().sessions[sessionId]?.live === false && !get().resuming[sessionId]
    if (waking) set((st) => ({ resuming: { ...st.resuming, [sessionId]: true } }))
    try {
      await get().platform!.agents.send({ sessionId, text, attachments: attachments?.map(({ data: _, ...a }) => a) })
      if (dropped.length) {
        const mark: ChatItem = { kind: 'mark', seq: nextChatKey(), text: droppedQuestionsText(dropped), mark: 'notice' }
        set((s) => {
          const items = s.chat[sessionId] ?? []
          const at = items.findIndex((i) => i.seq === seq)
          return at < 0
            ? {}
            : { chat: { ...s.chat, [sessionId]: [...items.slice(0, at), mark, ...items.slice(at)] } }
        })
      }
      set(
        ifSessionStill(sessionId, (s, cur) => ({
          sessions: cur.live ? s.sessions : { ...s.sessions, [sessionId]: { ...cur, live: true } },
          wakeError: omitKey(s.wakeError, sessionId),
          wakeLocked: omitKey(s.wakeLocked, sessionId),
        })),
      )
    } catch (err) {
      const e = err as Error & { code?: string }
      const behindLink = linkDropped(err)
      if (behindLink || e.code === 'connection_lost') {
        unsureSends.set(seq, { sessionId, text, attachments, prevState, prevInterruption })
        set({ toast: 'Connection lost while sending — checking whether it arrived once reconnected' })
        if (behindLink) void settleUnsureSends(get, set)
        return
      }
      unsend(set, { seq, sessionId, text, attachments, prevState, prevInterruption }, e.message)
    } finally {
      if (waking) set((st) => ({ resuming: omitKey(st.resuming, sessionId) }))
    }
  },
})
