import type { NormalizedEvent } from '@cc/protocol'

export type FileChange = { path: string; diff: string; change?: 'add' | 'update' | 'delete' | 'move'; movePath?: string }

const CHANGE_TOOL = { add: 'Create', update: 'Edit', delete: 'Delete', move: 'Move' } as const

export function fileChangeTool(changes: readonly FileChange[]): string {
  const kinds = new Set(changes.map((c) => c.change ?? 'update'))
  const [only] = kinds
  return kinds.size === 1 && only ? CHANGE_TOOL[only] : 'Edit'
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
