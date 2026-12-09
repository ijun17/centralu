import type { MachineInfo } from '@cc/protocol'
import type { HostApps } from '../apps/port.js'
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

/**
 * What one call of a tool runs with: who calls, under which role, and the ports its actions call (design §10). The role's
 * rules are checked by the actions, here, before a port runs
 */
export type ToolContext = {
  sessionId: string
  role: RoleName
  me: Seat
  /** null in a host that has no mailbox */
  mail: MailPort | null
  /** The mailbox's limit on a body: a start's task goes as mail, so it is refused before a session is made for it */
  bodyRefusal: SessionMail['bodyRefusal']
  /** list_machines: the linked machines as Settings lists them, and the OS and shell the hub reaches each with, in words */
  machines: { list(): MachineInfo[]; osOf: HostMachines['osOf'] }
  /** The machine commands: add, install or update, remove, reconnect, Auto reconnect, start at boot, roll back, uninstall, and reads */
  machineFlow: HostMachines['flow']
  /** usage_history's answer, and the row sums its text takes */
  usage: Pick<HostUsage, 'addRow' | 'tokensOf' | 'historyFor'>
  /** What the app tool reads of apps: an app by its name, why one cannot be reached or asked, where apps live, and the run_status tool's name */
  appsModule: Pick<HostApps, 'namedApp' | 'appsNotAsked' | 'offRefusal' | 'insideProjectRefusal' | 'appPlaces' | 'RUN_STATUS_TOOL'>
  /** update_centralu: check, install or apply behind the caller's preset and the person's card */
  updates: Pick<UpdatesAsked, 'updateCentraluAsked'>
  /** propose_mcp_server and propose_skill: saved for the person to approve, nothing more */
  proposals: Pick<SessionAssistant['proposals'], 'proposeMcpServer' | 'proposeSkill'>
  /** handoff_session: the session handed off to a fresh one, by the Assistant that calls */
  handoff: Pick<SessionHandoff, 'handoffSession'>
  /** create_project and add_project: on the machine named, or this computer, behind the person's card where one is needed */
  projects: Pick<ProjectCreation, 'createProjectWhere' | 'addFolderWhere'>
  /** The trust commands: projects' trust, approval rules, app answers and the limits on agents, through the window's own calls */
  trust: TrustFlow
  /** get_preferences, set_preferences and apply_agent_versions, through the window's own calls */
  preferences: HostPreferences['flow']
  /** The app upkeep commands: an app's versions, runs, errors and usage, restarting, checking and removing it */
  appUpkeep: HostApps['upkeep']
  /** The session archive commands: listing it, subagent steps in and out, and deleting for good behind the person's card */
  archive: ArchiveCommands
  /** The housekeeping and read commands: a session's name, star and ended tasks, the agent CLIs, a project's git state and files */
  housekeeping: HousekeepingFlow
  sessions: SessionsPort
  apps: AppsPort
  signal?: AbortSignal
  /** The card's id where the agent's MCP client sends it, and the bound a bridge cuts a call at: only `app call` reads them */
  callId?: string
  waitMs?: number
  /** Cards the call raises in the caller's session, and Centralu's notice to it: a command behind a card answers at once (`asked`) */
  cards?: { raised(fn: () => void): () => void; notice(text: string): void }
  /** The tools each role is served, for the app guide */
  guide: () => GuideSeats
}

export const roleOfCtx = (ctx: ToolContext): Role => ROLES[ctx.role]

/** Whether the caller's role reads this session: itself too, like any other (owner B-13) */
export const reads = (ctx: ToolContext) => (s: SessionRow) => roleOfCtx(ctx).reads(ctx.me, s)

/** A session the caller reads that is not itself: what it mails, stops or archives */
export const others = (ctx: ToolContext) => (s: SessionRow) => s.id !== ctx.sessionId && reads(ctx)(s)

/** The session `word` names among those the caller reads (`among`: `others` for an act on it), or why none */
export function sessionNamed(ctx: ToolContext, word: string, among = reads(ctx)): { ok: true; session: SessionRow; heir?: SessionRow } | { ok: false; why: string } {
  const r = resolve(ctx.sessions.directory, word, among)
  return r.ok ? r : { ok: false, why: unresolvedText(r) }
}
