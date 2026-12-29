import { foldable, mailIdsIn, type ChatItem, type FoldFacts } from '../../../store/store.js'
import { formatElapsed } from '../elapsed.js'
import { callName } from '../chat-rows/callName.js'

export type Fold = {
  first: number
  last: number
  keys: string[]
  thoughts: number
  tools: number
  mails: number
  notices: number
  approvals: number
  failed: number
  seconds: number | null
}

export function foldKeys(item: Pick<ChatItem, 'seq' | 'storedSeq'>): string[] {
  return item.storedSeq !== undefined ? [`s${item.storedSeq}`, `r${item.seq}`] : [`r${item.seq}`]
}

export function foldRuns(chat: readonly ChatItem[], facts: FoldFacts): { runs: Fold[]; runOf: Int32Array } {
  const runs: Fold[] = []
  const runOf = new Int32Array(chat.length).fill(-1)
  let open: Fold | null = null
  let worked = 0
  let at: number | undefined
  const close = () => {
    if (open && at !== undefined) open.seconds = Math.max(0, Math.round(worked / 1000))
    open = null
    worked = 0
    at = undefined
  }
  chat.forEach((item, i) => {
    if (!foldable(item, facts)) return close()
    if (!open) {
      open = { first: i, last: i, keys: [], thoughts: 0, tools: 0, mails: 0, notices: 0, approvals: 0, failed: 0, seconds: null }
      runs.push(open)
    }
    open.last = i
    open.keys.push(...foldKeys(item))
    runOf[i] = open.first
    const mail = item.kind === 'mark' && item.notice?.mail
    if (item.kind === 'reasoning') open.thoughts++
    else if (mail) open.mails += mailIdsIn([item]).length || 1
    else if (item.kind === 'mark') open.notices++
    else if (item.kind === 'approval') open.approvals++
    else {
      open.tools++
      if (item.kind === 'tool' && item.ok === false) open.failed++
    }
    if (item.at !== undefined) {
      const waited = (mail && !item.notice?.sent) || chat[i - 1]?.kind === 'approval'
      if (at !== undefined && !waited) worked += item.at - at
      at = item.at
    }
  })
  close()
  return { runs, runOf }
}

export function foldIsOpen(fold: Fold, opened: Record<string, true> | undefined, hit: number | null): boolean {
  if (hit !== null && hit >= fold.first && hit <= fold.last) return true
  return !!opened && fold.keys.some((k) => opened[k])
}

export function runningCall(
  chat: readonly ChatItem[],
  miniapps: Parameters<typeof callName>[1],
  background: readonly { parentCallId?: string | undefined }[],
  turnBegan: number | undefined,
  facts: FoldFacts,
): string | null {
  let beforeMessage = false
  for (let i = chat.length - 1; i >= 0; i--) {
    const item = chat[i]
    const standing = item?.kind === 'mark' && (item.notice?.folds === 'new turn' || !foldable(item, facts))
    if (item?.kind === 'user' || (standing && item.notice?.mail)) beforeMessage = true
    else if (!item || item.kind === 'assistant' || item.kind === 'reasoning' || standing) return null
    if (item?.kind !== 'tool' || item.result !== undefined || item.ok !== undefined) continue
    if (beforeMessage && (item.at ?? 0) < (turnBegan ?? Infinity)) return null
    if (!background.some((task) => task.parentCallId !== undefined && task.parentCallId === item.callId)) return callName(item, miniapps)
  }
  return null
}

export function liveRun(chat: readonly ChatItem[], runs: readonly Fold[], working: boolean): Fold | null {
  const run = runs.at(-1)
  if (!working || !run) return null
  for (let i = run.last + 1; i < chat.length; i++) if (chat[i]?.kind !== 'approval') return null
  return run
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function foldSummary(fold: Fold, live = false): string {
  const parts: string[] = []
  if (fold.thoughts > 0) parts.push(plural(fold.thoughts, 'thought', 'thoughts'))
  if (fold.tools > 0) parts.push(plural(fold.tools, 'tool', 'tools'))
  if (fold.mails > 0) parts.push(plural(fold.mails, 'mail', 'mails'))
  if (fold.notices > 0) parts.push(plural(fold.notices, 'notice', 'notices'))
  if (fold.approvals > 0) parts.push(plural(fold.approvals, 'approval', 'approvals'))
  if (!live && fold.seconds !== null && fold.seconds >= 5) parts.push(formatElapsed(fold.seconds))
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

export const drawnRows = (rows: readonly number[], hidden: ArrayLike<number>): number[] => rows.filter((i) => !hidden[i])

export function rowsBeyond(range: { startIndex: number; endIndex: number }, index: number, hidden: ArrayLike<number>, limit = 1_000): number {
  let drawn = 0
  if (index < range.startIndex) for (let i = index; i < range.startIndex && drawn <= limit; i++) drawn += hidden[i] ? 0 : 1
  else for (let i = index; i > range.endIndex && drawn <= limit; i--) drawn += hidden[i] ? 0 : 1
  return drawn
}
