import type { ChatItem } from '../../store/store.js'

export function sentMessages(chat: ChatItem[]): string[] {
  const out: string[] = []
  for (const item of chat) {
    if (item.kind !== 'user') continue
    if (item.from || item.fromApp || item.fromScript) continue
    if (out[out.length - 1] === item.text) continue
    out.push(item.text)
  }
  return out
}

export const onFirstLine = (text: string, caret: number): boolean => !text.slice(0, caret).includes('\n')

export const onLastLine = (text: string, caret: number): boolean => !text.slice(caret).includes('\n')

export type HistoryStep = { kind: 'none' } | { kind: 'recall'; at: number; text: string } | { kind: 'draft' }

export function stepHistory(p: { history: string[]; at: number | null; dir: -1 | 1 }): HistoryStep {
  const last = p.history.length - 1
  if (last < 0) return { kind: 'none' }

  if (p.dir === -1) {
    const at = p.at === null ? last : Math.max(0, p.at - 1)
    return { kind: 'recall', at, text: p.history[at]! }
  }

  if (p.at === null) return { kind: 'none' }
  if (p.at >= last) return { kind: 'draft' }
  return { kind: 'recall', at: p.at + 1, text: p.history[p.at + 1]! }
}
