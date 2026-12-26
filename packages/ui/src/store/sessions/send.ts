import { errorMessage, isRecord, newInputId } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { formatBytes } from '../../app/format.js'
import type { AppState, Draft, StoreGet, StoreSet } from '../state.js'
import { EMPTY_DRAFT } from '../state.js'
import { ifSessionStill, omitKey, withDraft } from '../patch.js'
import { trackWorkingSince } from '../sessionList.js'
import { attachmentKey, images } from '../images.js'
import { nextChatKey, type ChatAttachment, type ChatItem } from '../transcript.js'
import { outlivedBudget, stillSending } from './answers.js'
import { draftsWith, holdUnsure, settleUnsureSends, unsend } from './unsureSends.js'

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

const linkSilent = (e: unknown): boolean => isRecord(e) && isRecord(e.data) && (e.data.reason === 'dropped' || e.data.reason === 'no_answer')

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
      if (outcome === 'unsure') set({ toast: stillSending('answer') })
      return
    }
    const dropped = target === 'drops' ? open.flatMap((q) => q.questions.map((x) => x.question)) : []

    const seq = nextChatKey()
    const inputId = newInputId()
    const prevState = get().sessions[sessionId]?.state
    const after = get().sessions[sessionId]?.lastSeq ?? 0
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
              inputId,
              after,
              at: Date.now(),
            },
          ],
        },
        sessions,
        workingSince: trackWorkingSince(s.workingSince, sessions, Date.now()),
      }
    })
    const whileStill = get().sessions[sessionId]
    const waking = get().sessions[sessionId]?.live === false && !get().resuming[sessionId]
    if (waking) set((st) => ({ resuming: { ...st.resuming, [sessionId]: true } }))
    try {
      await get().platform!.agents.send({ sessionId, text, attachments: attachments?.map(({ data: _, ...a }) => a), id: inputId, after })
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
      const slow = outlivedBudget(err)
      const silent = slow || linkSilent(err)
      if (silent || e.code === 'connection_lost') {
        holdUnsure(seq, { sessionId, text, attachments, reason: slow ? e.message : 'Connection lost', ...(silent ? { prevState, prevInterruption, whileStill } : {}) })
        set({ toast: slow ? stillSending('message') : 'Connection lost while sending — checking whether it arrived once reconnected' })
        if (silent) void settleUnsureSends(get, set)
        return
      }
      unsend(set, { seq, sessionId, text, attachments, reason: e.message, prevState, prevInterruption })
    } finally {
      if (waking) set((st) => ({ resuming: omitKey(st.resuming, sessionId) }))
    }
  },
})
