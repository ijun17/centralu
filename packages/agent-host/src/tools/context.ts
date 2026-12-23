import type { MachineInfo } from '@cc/protocol'
import type { HostMiniapps } from '../miniapps/port.js'
import type { MailPort, SessionMail } from '../mail/port.js'
import type { HostMachines } from '../machines/port.js'
import type { AppsPort, SessionsPort } from '../sessions/port.js'
import type { HostUsage } from '../usage/index.js'
import type { UpdatesAsked } from '../updates/port.js'
import type { SessionAssistant } from '../sessions/assistant/port.js'
import type { SessionHandoff } from '../sessions/handoff/port.js'
import type { ProjectCreation, TrustFlow } from '../projects/port.js'
import type { HostPreferences } from '../preferences/port.js'
import type { ArchiveCommands, HousekeepingFlow } from '../sessions/archive/port.js'
import type { GuideSeats } from './app-guide.js'
import { ROLES, type Role, type RoleName, type Seat } from './roles.js'
import { resolve, unresolvedText, type SessionRow } from '../kernel/session-ref.js'

export type ToolContext = {
  sessionId: string
  role: RoleName
  me: Seat
  mail: MailPort | null
  bodyRefusal: SessionMail['bodyRefusal']
  machines: { list(): MachineInfo[]; osOf: HostMachines['osOf'] }
  machineFlow: HostMachines['flow']
  usage: Pick<HostUsage, 'addRow' | 'tokensOf' | 'historyFor'>
  appsModule: Pick<HostMiniapps, 'namedMiniapp' | 'miniappsNotAsked' | 'offRefusal' | 'insideProjectRefusal' | 'miniappPlaces' | 'RUN_STATUS_TOOL'>
  updates: Pick<UpdatesAsked, 'updateCentraluAsked'>
  proposals: Pick<SessionAssistant['proposals'], 'proposeMcpServer' | 'proposeSkill'>
  handoff: Pick<SessionHandoff, 'handoffSession'>
  projects: Pick<ProjectCreation, 'createProjectWhere' | 'addFolderWhere'>
  trust: TrustFlow
  preferences: HostPreferences['flow']
  appUpkeep: HostMiniapps['upkeep']
  archive: ArchiveCommands
  housekeeping: HousekeepingFlow
  sessions: SessionsPort
  apps: AppsPort
  signal?: AbortSignal
  callId?: string
  waitMs?: number
  cards?: { raised(fn: () => void): () => void; notice(text: string): void }
  guide: () => GuideSeats
}

export const roleOfCtx = (ctx: ToolContext): Role => ROLES[ctx.role]

export const reads = (ctx: ToolContext) => (s: SessionRow) => roleOfCtx(ctx).reads(ctx.me, s)

export const others = (ctx: ToolContext) => (s: SessionRow) => s.id !== ctx.sessionId && reads(ctx)(s)

export function sessionNamed(ctx: ToolContext, word: string, among = reads(ctx)): { ok: true; session: SessionRow; heir?: SessionRow } | { ok: false; why: string; onHub?: true } {
  const r = resolve(ctx.sessions.directory, word, among)
  return r.ok ? r : { ok: false, why: unresolvedText(r), ...(r.why === 'on_hub' ? { onHub: true as const } : {}) }
}
