import { centraluCallOf } from '@cc/protocol/client'
import type { ChatItem } from '../../../store/store.js'

const mailKey = (id: string): string => id.slice(id.lastIndexOf('.') + 1)

export function withoutSentCalls(chat: ChatItem[]): ChatItem[] {
  const sent = new Set(chat.flatMap((it) => (it.kind === 'mark' && it.notice?.sent ? (it.notice.delivered ?? []).map((d) => mailKey(d.messageId)) : [])))
  if (sent.size === 0) return chat
  return chat.filter((it) => {
    if (it.kind !== 'tool' || !it.result) return true
    const call = centraluCallOf(it)
    if (call?.tool !== 'mail' || call.app) return true
    const named = / as \S*\.(m_\w+)/.exec(it.result)?.[1]
    return named === undefined || !sent.has(named)
  })
}
