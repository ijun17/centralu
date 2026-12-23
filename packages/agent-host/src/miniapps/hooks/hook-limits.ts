import type { HookPoint } from '@cc/protocol'
import type { HookGiven } from '../../sessions/port.js'

type HookLimits<P extends HookPoint> = { waitMs: number; maxChars: number; gives: readonly (keyof HookGiven[P])[] }

export const HOOK_LIMITS: { readonly [P in HookPoint]: HookLimits<P> } = {
  'session.start': { waitMs: 3_000, maxChars: 600, gives: ['by', 'askedBy', 'worktree', 'machine'] },
  'turn.start': { waitMs: 1_000, maxChars: 1_000, gives: ['source', 'text'] },
  compact: { waitMs: 1_000, maxChars: 1_000, gives: ['phase', 'percent'] },
}
