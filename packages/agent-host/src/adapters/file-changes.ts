import { NO_PATH, type ApprovalDetail, type NormalizedEvent } from '@cc/protocol'

export type FileChange = { path: string; diff: string; change?: 'add' | 'update' | 'delete' | 'move'; movePath?: string }

const CHANGE_TOOL = { add: 'Create', update: 'Edit', delete: 'Delete', move: 'Move' } as const

export function fileChangeTool(changes: readonly FileChange[]): string {
  const kinds = new Set(changes.map((c) => c.change ?? 'update'))
  const [only] = kinds
  return kinds.size === 1 && only ? CHANGE_TOOL[only] : 'Edit'
}

export const DIFF_PREVIEW_CHARS = 4000

export function fileEditDetail(changes: readonly FileChange[]): ApprovalDetail {
  const named = changes.filter((c) => c.path)
  const diff =
    named.length > 1
      ? named.map((c) => `${c.path}\n${c.diff}`).join('\n\n')
      : changes.map((c) => c.diff).filter(Boolean).join('\n')
  const one = named.length === 1 ? named[0]! : null
  return {
    kind: 'file_edit',
    path: named[0]?.path || NO_PATH,
    diffPreview: diff.slice(0, DIFF_PREVIEW_CHARS),
    multi: named.length > 1,
    ...(one?.change ? { change: one.change } : {}),
    ...(one?.movePath ? { movePath: one.movePath } : {}),
  }
}

export function diffLines(prefix: '-' | '+', text: string): string {
  if (!text) return ''
  return text
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n')
}

const DIFF_CONTEXT = 2

export function lineDiff(oldText: string | null | undefined, newText: string | null | undefined): string {
  const lines = (t: string | null | undefined) => (t ? t.replace(/\n$/, '').split('\n') : [])
  const before = lines(oldText)
  const after = lines(newText)
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head++
  let tail = 0
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  if (head + tail === before.length && head + tail === after.length) return ''
  const context = (from: number, to: number) => after.slice(from, to).map((l) => ` ${l}`)
  return [
    ...context(Math.max(0, head - DIFF_CONTEXT), head),
    ...before.slice(head, before.length - tail).map((l) => `-${l}`),
    ...after.slice(head, after.length - tail).map((l) => `+${l}`),
    ...context(after.length - tail, Math.min(after.length, after.length - tail + DIFF_CONTEXT)),
  ].join('\n')
}

export class TouchedFiles {
  private readonly open = new Map<string, string[]>()

  constructor(private readonly sessionId: string) {}

  call(callId: string, paths: readonly string[]): void {
    if (!callId || paths.length === 0) return
    this.open.set(callId, [...paths])
    if (this.open.size > 256) this.open.delete(this.open.keys().next().value!)
  }

  result(callId: string, ok: boolean): NormalizedEvent[] {
    const paths = this.open.get(callId)
    if (!paths) return []
    this.open.delete(callId)
    return ok ? [{ type: 'files_touched', sessionId: this.sessionId, paths }] : []
  }
}
