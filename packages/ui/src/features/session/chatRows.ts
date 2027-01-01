import { isInTurn } from '@cc/core'
import { shallow } from 'zustand/shallow'
import { useStore, type AppState, type ChatItem } from '../../store/store.js'
import { EMPTY_CHAT } from './empty.js'

const STREAMED = { text: '', live: '', at: 0, unbroken: undefined }

function onlyStreamed(before: readonly ChatItem[], now: readonly ChatItem[]): boolean {
  return before.length === now.length && now.every((row, i) => row === before[i] || shallow({ ...before[i], ...STREAMED }, { ...row, ...STREAMED }))
}

export function rowsSinceDrawn(sessionId: string): (s: Pick<AppState, 'chat' | 'sessions'>) => ChatItem[] {
  let drawn: ChatItem[] | undefined
  return (s) => {
    const now = s.chat[sessionId] ?? EMPTY_CHAT
    return (drawn = drawn && isInTurn(s.sessions[sessionId]?.state) && onlyStreamed(drawn, now) ? drawn : now)
  }
}

export function useChatRows(sessionId: string): ChatItem[] {
  return useStore(rowsSinceDrawn(sessionId))
}

export function useStreamedRow(sessionId: string, row: ChatItem, place: number): ChatItem {
  const now = useStore((s) => s.chat[sessionId]?.[place])
  return now?.seq === row.seq ? now : row
}
