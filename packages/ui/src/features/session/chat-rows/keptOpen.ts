import { useCallback } from 'react'
import { useStore, type ChatItem } from '../../../store/store.js'

export type RowPlace = { sessionId: string; item: Pick<ChatItem, 'seq' | 'storedSeq'>; insideCall?: string | undefined }

export function useKeptOpen({ sessionId, item, insideCall = '' }: RowPlace, part: 'card' | 'mark' | 'words'): readonly [open: boolean, keep: (open: boolean) => void] {
  const key = `${part}:${insideCall}:${item.storedSeq ?? `live${item.seq}`}`
  const open = useStore((s) => s.foldOpen[sessionId]?.[key] ?? false)
  const keep = useCallback((next: boolean) => useStore.getState().setFoldOpen(sessionId, [key], next), [sessionId, key])
  return [open, keep]
}
