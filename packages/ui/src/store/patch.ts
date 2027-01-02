import type { MailItem } from '@cc/protocol/client'
import { EMPTY_DRAFT, EMPTY_REPLY, type AppState, type Draft, type DraftSecret, type OwnDraft, type ReplyDraft } from './state.js'
import type { ChatAttachment } from './transcript.js'

export function omitKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const next = { ...obj }
  delete next[key]
  return next
}

export function withDraft<D extends OwnDraft & Partial<ReplyDraft>>(drafts: Record<string, D>, key: string, draft: D): Record<string, D> {
  if (draft.text || draft.called || draft.attachments.length > 0 || draft.secrets?.length || draft.entry) return { ...drafts, [key]: draft }
  return key in drafts ? omitKey(drafts, key) : drafts
}

export const withUnsent = <D extends Draft>(cur: D, text: string, attachments: readonly ChatAttachment[] = []): D => ({
  ...cur,
  text: [text, cur.text].filter(Boolean).join('\n'),
  attachments: [...attachments, ...cur.attachments],
})

const withUnsentSecrets = (cur: readonly DraftSecret[], unsent: readonly DraftSecret[]): DraftSecret[] => [...unsent.filter((s) => cur.every((c) => c.name !== s.name)), ...cur]

export const withUnsentReply = (cur: ReplyDraft, { text, attachments, secrets }: Pick<ReplyDraft, 'text' | 'attachments' | 'secrets'>): ReplyDraft => ({
  ...withUnsent(cur, text, attachments),
  secrets: withUnsentSecrets(cur.secrets, secrets),
})

export const replyPlace = (s: Pick<AppState, 'sessions'>, mailId: string, sessionId?: string): string => (sessionId !== undefined && s.sessions[sessionId] ? `${sessionId}:${mailId}` : mailId)

export const replyOf = (s: Pick<AppState, 'sessions' | 'replyDrafts'>, mail: MailItem | null | undefined, sessionId?: string): ReplyDraft => (mail && s.replyDrafts[replyPlace(s, mail.id, sessionId)]) ?? EMPTY_REPLY

type Written = Pick<AppState, 'drafts' | 'replyDrafts'>
type Box = Written & Pick<AppState, 'replyingTo' | 'sessions'>

export function lifted(s: Box, sessionId: string): Written & { shown: Draft } {
  const mail = s.replyingTo[sessionId]
  if (mail) {
    const { text, attachments, ...rest } = replyOf(s, mail, sessionId)
    return { shown: { text, attachments }, drafts: s.drafts, replyDrafts: withDraft(s.replyDrafts, replyPlace(s, mail.id, sessionId), { ...rest, ...EMPTY_DRAFT }) }
  }
  const { text, attachments, called } = s.drafts[sessionId] ?? EMPTY_DRAFT
  return { shown: { text: called?.text ?? text, attachments }, drafts: withDraft(s.drafts, sessionId, { text: called ? text : '', attachments: [] }), replyDrafts: s.replyDrafts }
}

export function withReplyClosed(s: Box, sessionId: string): Written {
  const { shown, drafts, replyDrafts } = lifted(s, sessionId)
  const own = drafts[sessionId] ?? EMPTY_DRAFT
  return { replyDrafts, drafts: withDraft(drafts, sessionId, withUnsent(shown, own.text, own.attachments)) }
}

export function ifSessionStill(
  sessionId: string,
  patch: (st: AppState, cur: AppState['sessions'][string]) => Partial<AppState>,
): (st: AppState) => Partial<AppState> {
  return (st) => {
    const cur = st.sessions[sessionId]
    return cur ? patch(st, cur) : {}
  }
}

export function inOrder<T>(current: Record<string, T>, order: readonly string[]): Record<string, T> {
  const next: Record<string, T> = {}
  for (const id of order) if (Object.hasOwn(current, id)) next[id] = current[id]!
  for (const [id, v] of Object.entries(current)) if (!Object.hasOwn(next, id)) next[id] = v
  return next
}

export function stillInOrder(current: Record<string, unknown>, order: readonly string[]): boolean {
  const named = new Set(order)
  const shown = Object.keys(current).filter((id) => named.has(id))
  const ours = order.filter((id) => Object.hasOwn(current, id))
  return shown.length === ours.length && shown.every((id, i) => id === ours[i])
}
