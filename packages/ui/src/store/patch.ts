import type { AppState, Draft, DraftSecret, ReplyDraft } from './state.js'
import type { ChatAttachment } from './transcript.js'

export function omitKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const next = { ...obj }
  delete next[key]
  return next
}

export function withDraft<D extends Draft & Partial<ReplyDraft>>(drafts: Record<string, D>, key: string, draft: D): Record<string, D> | null {
  if (draft.text || draft.attachments.length > 0 || draft.secrets?.length || draft.entry) return { ...drafts, [key]: draft }
  return key in drafts ? omitKey(drafts, key) : null
}

export const withUnsent = (cur: Draft, text: string, attachments: readonly ChatAttachment[] = []): Draft => ({
  text: [text, cur.text].filter(Boolean).join('\n'),
  attachments: [...attachments, ...cur.attachments],
})

export const withUnsentSecrets = (cur: readonly DraftSecret[], unsent: readonly DraftSecret[]): DraftSecret[] => [...unsent.filter((s) => cur.every((c) => c.name !== s.name)), ...cur]

export const withUnsentReply = (cur: ReplyDraft, { text, attachments, secrets }: Pick<ReplyDraft, 'text' | 'attachments' | 'secrets'>): ReplyDraft => ({
  ...withUnsent(cur, text, attachments),
  entry: cur.entry,
  waited: cur.waited,
  secrets: withUnsentSecrets(cur.secrets, secrets),
})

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
