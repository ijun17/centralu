import type { ChatItem } from '../../../store/store.js'
import { formatElapsed } from '../elapsed.js'

export type Fold = {
  first: number
  last: number
  keys: string[]
  thoughts: number
  tools: number
  failed: number
  seconds: number | null
}

export function foldKeys(item: Pick<ChatItem, 'seq' | 'storedSeq'>): string[] {
  return item.storedSeq !== undefined ? [`s${item.storedSeq}`, `r${item.seq}`] : [`r${item.seq}`]
}

function foldable(item: ChatItem, hasView: (callId: string) => boolean): boolean {
  if (item.kind === 'reasoning') return true
  if (item.kind !== 'tool') return false
  if (/propose_worktree_session$/.test(item.tool)) return false
  return !(item.callId && hasView(item.callId))
}

export function foldRuns(chat: readonly ChatItem[], hasView: (callId: string) => boolean): { runs: Fold[]; runOf: Int32Array } {
  const runs: Fold[] = []
  const runOf = new Int32Array(chat.length).fill(-1)
  let open: Fold | null = null
  let from: number | undefined
  let to: number | undefined
  const close = () => {
    if (open && from !== undefined && to !== undefined) open.seconds = Math.max(0, Math.round((to - from) / 1000))
    open = null
    from = to = undefined
  }
  chat.forEach((item, i) => {
    if (!foldable(item, hasView)) return close()
    if (!open) {
      open = { first: i, last: i, keys: [], thoughts: 0, tools: 0, failed: 0, seconds: null }
      runs.push(open)
    }
    open.last = i
    open.keys.push(...foldKeys(item))
    runOf[i] = open.first
    if (item.kind === 'reasoning') open.thoughts++
    else {
      open.tools++
      if (item.kind === 'tool' && item.ok === false) open.failed++
    }
    if (item.at !== undefined) {
      from ??= item.at
      to = item.at
    }
  })
  close()
  return { runs, runOf }
}

export function foldIsOpen(fold: Fold, opened: Record<string, true> | undefined, hit: number | null): boolean {
  if (hit !== null && hit >= fold.first && hit <= fold.last) return true
  return !!opened && fold.keys.some((k) => opened[k])
}

export function liveStep(chat: readonly ChatItem[], fold: Fold): string | null {
  const last = chat[fold.last]
  if (last?.kind === 'tool') return toolStep(last)
  return last ? 'Thinking' : null
}

export function liveRun(chat: readonly ChatItem[], runs: readonly Fold[], working: boolean): Fold | null {
  const run = runs.at(-1)
  if (!working || !run) return null
  for (let i = run.last + 1; i < chat.length; i++) if (chat[i]?.kind !== 'approval') return null
  return run
}

function toolStep(item: Extract<ChatItem, { kind: 'tool' }>): string {
  const name = item.centralu?.label ?? item.tool
  const title = item.title.split('\n').find((l) => l.trim() !== '')?.trim() ?? ''
  const more = item.title.trim().includes('\n') ? ' …' : ''
  return !title || title === item.tool ? name : `${name}: ${title}${more}`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function foldSummary(fold: Fold): string {
  const parts: string[] = []
  if (fold.thoughts > 0) parts.push(plural(fold.thoughts, 'thought', 'thoughts'))
  if (fold.tools > 0) parts.push(plural(fold.tools, 'tool', 'tools'))
  if (fold.seconds !== null && fold.seconds >= 5) parts.push(formatElapsed(fold.seconds))
  return parts.join(' · ')
}

export function dayBreaksOnPage(breaks: Map<number, string>, runs: readonly Fold[], chatLength: number, isOpen: (fold: Fold) => boolean): Map<number, string> {
  const out = new Map(breaks)
  for (const fold of runs) {
    if (isOpen(fold)) continue
    let inside: string | undefined
    for (let i = fold.first + 1; i <= fold.last; i++) {
      const label = breaks.get(i)
      if (label === undefined) continue
      out.delete(i)
      inside = label
    }
    if (inside === undefined) continue
    const after = fold.last + 1
    if (after < chatLength && !out.has(after)) out.set(after, inside)
    else if (after >= chatLength && !out.has(fold.first)) out.set(fold.first, inside)
  }
  return out
}

export function rowsBeyond(range: { startIndex: number; endIndex: number }, index: number, hidden: ArrayLike<number>, limit = 1_000): number {
  let drawn = 0
  if (index < range.startIndex) for (let i = index; i < range.startIndex && drawn <= limit; i++) drawn += hidden[i] ? 0 : 1
  else for (let i = index; i > range.endIndex && drawn <= limit; i--) drawn += hidden[i] ? 0 : 1
  return drawn
}
