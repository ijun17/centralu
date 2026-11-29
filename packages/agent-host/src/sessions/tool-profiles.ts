import type { SessionKind } from '@cc/protocol'
import { RESERVED_APP_IDS, isAssistantKind } from '@cc/protocol'
import type { Seat } from '../apps/contract.js'

/**
 * Which seat a session holds for Centralu's own tools (#69, #320), as a function of what the session
 * is. The manager asks the same question at creation, at every wake and on every bridge call
 * (`SessionTools.seatOf`); the one rule lives here so those answers cannot drift apart.
 *
 * Everything the rule reads is a fact about the session's row or the person's settings. The tool
 * (Claude or Codex) and the permission preset are deliberately not inputs: the seat is the same
 * under either tool and any preset, and the adapters narrow by the seat they are handed.
 */
export type SeatFacts = {
  kind: SessionKind
  /** null for a session with no project (the Assistant, a user-folder app's builder) */
  projectId: string | null
  /** The app that created this session (#81): a builder's own app, or the app that asked for an agent (M4 D-1) */
  appId: string | null
  /**
   * This session is that app's builder session (M4 C-3): the app's builder slot points at it. Checked
   * before anything else about an app, so the bundle the session received (`check`) matches the bundle
   * the bridge asks about.
   */
  builder: boolean
  assistantChild: boolean
}

/**
 * Is this an agent session stood up at an external app's request (M4 D-1): one of the workers an
 * external app owns (`appId`) that is not that app's own builder session. No separate marker exists
 * for this; ownership (`appId`) and the builder slot already say it. A row stamped with a reserved
 * id belongs to the removed control app (#372), never to an external app.
 */
export function isAppAgent(f: Pick<SeatFacts, 'kind' | 'appId' | 'builder'>): boolean {
  return !!f.appId && f.kind === 'worker' && !RESERVED_APP_IDS.includes(f.appId) && !f.builder
}

/**
 * An ordinary project worker (#2162): a `worker` in a project that no external app owns, so neither a builder nor an app's
 * agent. The one answer for the reader set (#320: always, in a project, owner decision 2026-10-20), who ask_project and a
 * machine's ask may reach, a hub's list of a machine's sessions, and handoff. An app's agent is never one: it hands its answer
 * back to the app, so reading the project's conversations would carry them out to an app that was never given them (M4 D-1,
 * the same reason it gets no apps, `appsFor`).
 *
 * The builder rule: a builder is never ordinary. A caller that knows the builder slot says so (`builder`); a row alone says it
 * by its app id, which a builder always carries and which is never a reserved one (discovery refuses those, `newEntry`)
 */
export function isOrdinary(f: { kind: unknown; builder?: boolean } & Pick<SeatFacts, 'projectId' | 'appId'>): boolean {
  const appOwned = !!f.appId && !RESERVED_APP_IDS.includes(f.appId)
  return f.kind === 'worker' && !!f.projectId && !appOwned && f.builder !== true
}

/** Each seat a session can hold, for the call sites and tests that name one */
export const SEATS = {
  assistant: { base: 'assistant', assistantChild: false },
  coordinator: { base: 'coordinator', assistantChild: false },
  builder: { base: 'builder', assistantChild: false },
  worker: { base: 'worker', assistantChild: false },
  assistantChild: { base: 'worker', assistantChild: true },
} as const satisfies Record<string, Seat>

/**
 * The seat this session holds, or null for no tools: the one place the facts' precedence is written (#2633). The Assistant
 * and a coordinator (#80) are told apart by their kind; among workers the builder comes first, then an ordinary worker, then
 * the Assistant's child; an app's agent and any other session outside a project get nothing.
 */
export function seatFor(f: SeatFacts): Seat | null {
  if (isAssistantKind(f.kind)) return SEATS.assistant
  if (f.kind === 'coordinator') return SEATS.coordinator
  if (f.builder) return SEATS.builder
  if (isOrdinary(f)) return SEATS.worker
  return f.assistantChild ? SEATS.assistantChild : null
}

/**
 * What decides a session's code intelligence (#686): whether it is a child, and the caller's choice for it.
 */
export type CodeIntelligenceFacts = Pick<SeatFacts, 'kind' | 'appId' | 'builder'> & {
  /** The session that started it with start_agent (#561), or the requester of a fork (#677) */
  askedBy: string | null
  /** The session whose conversation it copies (#677) */
  forkedFrom: string | null
  /** start_agent's `lsp`; absent when the caller did not choose */
  lsp?: boolean
}

/**
 * Is this a child session: one an agent or an app started, not the person (#686)? A start_agent child (`askedBy`), a
 * fork of a busy session (`forkedFrom`), and an agent an app asked for (`isAppAgent`).
 */
function isChildSession(f: CodeIntelligenceFacts): boolean {
  return !!f.askedBy || !!f.forkedFrom || isAppAgent(f)
}

/**
 * Whether this session starts with its code intelligence (the language servers its CLI's plugins declare, LSP) turned
 * off (#686, owner decision 2026-10-15). Decided once, when the session is created, and kept for every wake.
 *
 * Each child with code intelligence may run its own language server: `tsserver` measured 0.5–1.1 GB per child in this
 * monorepo, about twice the CLI itself. Most children's tasks (research, docs, small fixes, tests) do well with search
 * and a final typecheck, so a child starts without it unless its caller asks (`lsp: true`, for refactors and large
 * cross-file changes). The caller chooses per task; Centralu does not guess the kind of task from its words.
 *
 * Sessions the person starts keep the person's own setting, whatever they are; so does the Assistant. Only the
 * adapter knows what code intelligence is for its CLI (Claude: the plugins that declare `lspServers`); an adapter whose
 * CLI starts no language server (Codex) has nothing to turn off.
 */
export function codeIntelligenceOff(f: CodeIntelligenceFacts): boolean {
  return isChildSession(f) && f.lsp !== true
}

/**
 * A session created without code intelligence (#686, `codeIntelligenceOff`): `off`. Decided once at creation and read on
 * every wake, so a child keeps what it started with, and a session made before this build keeps the person's setting.
 * A setting rather than a column: it only matters to the adapter's launch, and needs no migration.
 */
export const codeIntelligenceKey = (sessionId: string) => `code_intelligence:${sessionId}`

/**
 * Where each bundle comes from. The Assistant and the builder share one object (the builder's
 * seat blocks everything but `check` through `seatAllows`); a coordinator's object sees only
 * its members; a worker's object refuses directing calls, and the Assistant's child's everything but reading its folder and mail.
 */
export type ToolBundleSources<T> = {
  assistant: () => T
  coordinator: (scopeSessionIds: string[]) => T
  worker: () => T
  assistantChild: () => T
}

/** The tool bundle that goes with a seat; undefined when the session has none. */
export function toolBundleFor<T>(seat: Seat, scopeSessionIds: string[] | null | undefined, sources: ToolBundleSources<T>): T
export function toolBundleFor<T>(
  seat: Seat | null | undefined,
  scopeSessionIds: string[] | null | undefined,
  sources: ToolBundleSources<T>,
): T | undefined
export function toolBundleFor<T>(
  seat: Seat | null | undefined,
  scopeSessionIds: string[] | null | undefined,
  sources: ToolBundleSources<T>,
): T | undefined {
  if (seat?.assistantChild) return sources.assistantChild()
  switch (seat?.base) {
    case 'assistant':
    case 'builder':
      return sources.assistant()
    case 'coordinator':
      return sources.coordinator(scopeSessionIds ?? [])
    case 'worker':
      return sources.worker()
    default:
      return undefined
  }
}
