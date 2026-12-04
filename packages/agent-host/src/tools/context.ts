import type { CentraluTools } from '../adapters/contract.js'
import type { GuideSeats } from '../sessions/app-guide.js'
import { ROLES, type Role, type RoleName, type Seat } from './roles.js'
import { resolve, unresolvedText, type SessionDirectory, type SessionRow } from '../session-ref.js'

/**
 * What one call of a tool runs with: who calls, under which role, the host's operations for that session (`CentraluTools`),
 * and where its sessions are looked up. The role's rules are checked by the actions, here, before an operation runs
 */
export type ToolContext = {
  sessionId: string
  role: RoleName
  me: Seat
  ops: CentraluTools
  dir: SessionDirectory
  signal?: AbortSignal
  /** The card's id where the agent's MCP client sends it, and the bound a bridge cuts a call at: only `app call` reads them */
  callId?: string
  waitMs?: number
  /** The tools each role is served, for the app guide */
  guide: () => GuideSeats
  /** Which app the caller builds, for the top of the app guide; null for a session that builds none */
  building: () => string | null
}

export const roleOfCtx = (ctx: ToolContext): Role => ROLES[ctx.role]

/** Whether the caller's role reads this session */
export const reads = (ctx: ToolContext) => (s: SessionRow) => s.id !== ctx.sessionId && roleOfCtx(ctx).reads(ctx.me, s)

/** The session `word` names among those the caller reads, or why none */
export function sessionNamed(ctx: ToolContext, word: string): { ok: true; session: SessionRow; heir?: SessionRow } | { ok: false; why: string } {
  const r = resolve(ctx.dir, word, reads(ctx))
  return r.ok ? r : { ok: false, why: unresolvedText(r) }
}
