import { asksAbout, UNKNOWN_PRESET, type PermissionPreset, type PresetAction, type SessionInfo } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { canonicalPath, isInside } from '../dev-services/path-guard.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { SessionCore } from './session-core.js'

/** What the session access reads: the store's paths, the rows, a project's folder, the worktree removals and the sessions still starting */
export type SessionAccessHost = Pick<SessionCore, 'meta'> & {
  readonly store: Pick<Store, 'sessions'>
  cwdOf(projectId: string | null): string
  /** Whether a worktree removal holds the session (`WorktreeSessions.worktreeCleanupBlocks`) */
  cleanupBlocks(sessionId: string): boolean
  sessionOf(sessionId: string): Readonly<SessionInfo>
  /** The sessions still starting, with the preset they were created with (`SessionAppWiring.starting`) */
  readonly starting: ReadonlyMap<string, { permissionPreset: PermissionPreset }>
}

/** Where a session runs and whether it may be reached now: its folder, the sessions inside its worktree, a removal that holds it, and its preset's asks */
export class SessionAccess {
  constructor(private readonly host: SessionAccessHost) {}

  /**
   * Where this session runs: **the stored path beats the recomputed one** (#28). Claude Code files conversations by working
   * directory, so a path re-derived from things that can move (a renamed data folder) loses the session's history; a worktree's
   * path is this same value, stamped once at creation. Rows from before v14 have none (store/migrations/v13-v27.ts step 14):
   * theirs is derived once, here, and written down
   */
  cwdFor(m: SessionInfo): string {
    const stored = this.host.store.sessions.sessionCwd(m.id)
    if (stored) return stored
    const derived = m.worktree?.path ?? this.host.cwdOf(m.projectId)
    this.host.store.sessions.setSessionCwd(m.id, derived)
    return derived
  }

  /**
   * Whether `action` raises a card for this session (`PRESET_ASKS`), by the caller's own preset read at the boundary, never
   * its project's or parent's; one still starting has its created one (#2159), one gone is `UNKNOWN_PRESET`
   */
  presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean {
    const preset = (this.host.meta.get(sessionId) ?? this.host.starting.get(sessionId))?.permissionPreset ?? UNKNOWN_PRESET
    if (asksAbout(preset, action, risky)) return true
    if (log) console.error(`[permissions] ${preset} session ${sessionId}: ${log} allowed`)
    return false
  }

  /**
   * The other sessions whose folder is inside this worktree (#647): a helper the child started without a worktree of
   * its own works in the child's. One asleep counts too — after a host swap no session has a process, and a message
   * wakes it right there. Removing the worktree under it would lose what it writes next, so cleanup is refused.
   */
  sessionsInside(target: SessionInfo): SessionInfo[] {
    const root = target.worktree?.path
    if (!root) return []
    const folder = canonicalPath(root)
    return [...this.host.meta.values()].filter((s) => {
      if (s.id === target.id) return false
      const cwd = this.host.store.sessions.sessionCwd(s.id) ?? s.worktree?.path
      return !!cwd && isInside(folder, canonicalPath(cwd))
    })
  }

  /** Refuses a session whose worktree, or the worktree its folder is in, is being removed (#647) */
  notBeingRemoved(sessionId: string): void {
    if (this.host.cleanupBlocks(sessionId)) throw rpcError('The session worktree is being removed')
  }

  /** A session that may be woken, sent to or changed now: it exists and no worktree removal holds it (#647) */
  openSession(sessionId: string): SessionInfo {
    this.notBeingRemoved(sessionId)
    return this.host.sessionOf(sessionId)
  }
}
