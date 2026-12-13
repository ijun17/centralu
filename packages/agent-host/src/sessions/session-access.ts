import { asksAbout, UNKNOWN_PRESET, type PermissionPreset, type PresetAction, type SessionInfo } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { canonicalPath, isInside } from '../dev-services/path-guard.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { SessionCore } from './session-core.js'

export type SessionAccessHost = Pick<SessionCore, 'meta'> & {
  readonly store: Pick<Store, 'sessions'>
  cwdOf(projectId: string | null): string
  cleanupBlocks(sessionId: string): boolean
  sessionOf(sessionId: string): Readonly<SessionInfo>
  readonly starting: ReadonlyMap<string, { permissionPreset: PermissionPreset }>
}

export class SessionAccess {
  constructor(private readonly host: SessionAccessHost) {}

  cwdFor(m: SessionInfo): string {
    const stored = this.host.store.sessions.sessionCwd(m.id)
    if (stored) return stored
    const derived = m.worktree?.path ?? this.host.cwdOf(m.projectId)
    this.host.store.sessions.setSessionCwd(m.id, derived)
    return derived
  }

  presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean {
    const preset = (this.host.meta.get(sessionId) ?? this.host.starting.get(sessionId))?.permissionPreset ?? UNKNOWN_PRESET
    if (asksAbout(preset, action, risky)) return true
    if (log) console.error(`[permissions] ${preset} session ${sessionId}: ${log} allowed`)
    return false
  }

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

  notBeingRemoved(sessionId: string): void {
    if (this.host.cleanupBlocks(sessionId)) throw rpcError('The session worktree is being removed')
  }

  openSession(sessionId: string): SessionInfo {
    this.notBeingRemoved(sessionId)
    return this.host.sessionOf(sessionId)
  }
}
