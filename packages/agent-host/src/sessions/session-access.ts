import { asksAbout, UNKNOWN_PRESET, type PresetAction, type SessionInfo } from '@cc/protocol'
import { canonicalPath } from '../dev-services/path-guard.js'
import { realOs } from '../os/real.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { SessionsModules } from './other-modules.js'
import type { SessionWorktree } from './worktree/port.js'

export type SessionAccessHost = Pick<SessionCore, 'meta' | 'rowOf' | 'starting' | 'store'> & Pick<SessionTable, 'sessionOf'>

export type SessionAccessOwn = {
  readonly worktree: Pick<SessionWorktree, 'worktrees'>
}

const worktreeGoing = () => rpcError('The session worktree is being removed')

export class SessionAccess {
  constructor(
    private readonly host: SessionAccessHost,
    private readonly own: () => SessionAccessOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  cwdFor(m: SessionInfo): string {
    const stored = this.host.store.sessions.sessionCwd(m.id)
    if (stored) return stored
    const derived = m.worktree?.path ?? this.modules().projects.registry.cwdOf(m.projectId)
    this.host.store.sessions.setSessionCwd(m.id, derived)
    return derived
  }

  presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean {
    const preset = this.host.rowOf(sessionId)?.permissionPreset ?? UNKNOWN_PRESET
    if (asksAbout(preset, action, risky)) return true
    if (log) console.error(`[permissions] ${preset} session ${sessionId}: ${log} allowed`)
    return false
  }

  sessionsInside(folder: string): string[] {
    const { meta, starting, store } = this.host
    const root = canonicalPath(folder)
    const there = [...meta.values()].map((s) => ({ name: s.name, cwd: store.sessions.sessionCwd(s.id) ?? s.worktree?.path }))
    const coming = [...starting].filter(([id, s]) => !s.ended && !meta.has(id)).map(([, s]) => ({ name: s.row?.name ?? 'New session', cwd: s.cwd }))
    return [...there, ...coming].filter(({ cwd }) => !!cwd && realOs().paths.inside(root, canonicalPath(cwd))).map((s) => s.name)
  }

  notBeingRemoved(sessionId: string): void {
    if (this.own().worktree.worktrees.worktreeCleanupBlocks(sessionId)) throw worktreeGoing()
  }

  folderNotBeingRemoved(cwd: string): void {
    if (this.own().worktree.worktrees.beingRemoved(cwd)) throw worktreeGoing()
  }

  openSession(sessionId: string): SessionInfo {
    this.notBeingRemoved(sessionId)
    return this.host.sessionOf(sessionId)
  }
}
