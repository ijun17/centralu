import type { NormalizedEvent } from '@cc/protocol/client'
import type { AppState } from './state.js'
import { omitKey } from './patch.js'
import { appendChat, streamedAs, type ChatItem } from './transcript.js'

type HeardAside = Pick<AppState, 'heardAside'>

export function notedAside({ heardAside }: HeardAside, sessionId: string, e: NormalizedEvent): HeardAside {
  if (!('storedTextLength' in e) || e.storedTextLength === undefined) return { heardAside }
  const aside = heardAside[sessionId]
  const next = appendChat(aside ? [aside] : [], e).at(-1)
  return next ? { heardAside: { ...heardAside, [sessionId]: next } } : { heardAside }
}

export function withHeardAside(s: AppState, sessionId: string, chat: ChatItem[]): Pick<AppState, 'chat' | 'heardAside'> {
  const aside = s.heardAside[sessionId]
  const row = aside && chat.find((it) => it.storedSeq === aside.storedSeq)
  if (!row) return { chat: { ...s.chat, [sessionId]: chat }, heardAside: s.heardAside }
  return { chat: { ...s.chat, [sessionId]: chat.map((it) => (it === row ? { ...row, ...streamedAs(aside, row), seq: row.seq } : it)) }, heardAside: omitKey(s.heardAside, sessionId) }
}
