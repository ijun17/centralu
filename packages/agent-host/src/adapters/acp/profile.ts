import { randomBytes } from 'node:crypto'
import type { AdapterCapabilities, ModelOption, ToolDescriptor } from '@cc/protocol'
import type { AgentSpawnSpec, CreateSessionOpts, DetectResult, LimitsAnswer, LocalUsage } from '../contract.js'
import type { AdapterSurface } from '../contract/surface.js'
import type { RpcError } from './connection.js'
import type { ConfigOption, RequestPermission, ToolCallFields } from './wire.js'

/** What every ACP tool keeps alike (Cursor, OpenCode, Antigravity): each profile spreads it and overrides what differs */
export const ACP_CAPABILITIES: AdapterCapabilities = {
  approvals: true,
  contextUsage: 'exact',
  resume: true,
  autoTitle: true,
  attachments: ['image', 'file'],
  verbosities: [],
  exclusiveWriter: false,
  backgroundTasks: false,
  midTurnInput: false,
  toolDeferral: false,
  processModel: 'per-session',
  builtInSubagents: false,
  peerMessaging: false,
  sleep: false,
  keepsRepoFilesOut: false,
  roleText: false,
}

/** Everything one tool adds to the generic ACP adapter (docs/plans/acp-adapter.md §2), the only place a tool is named: data and small hooks */
export type AcpProfile = {
  readonly descriptor: ToolDescriptor
  readonly capabilities: AdapterCapabilities
  readonly surface: AdapterSurface
  /** How to start this tool's ACP server for this session (its environment may carry the preset), or null when it is not installed here */
  launch(opts: CreateSessionOpts): Promise<(Pick<AgentSpawnSpec, 'command' | 'args'> & { env?: Record<string, string>; signInWanted?: SignInWanted }) | null>
  detect(): Promise<DetectResult>
  installedVersion(): Promise<string | null>
  /**
   * Which of Centralu's own tools a call is (the stdio bridge's, `CENTRALU_MCP_NAME`), by the way this tool names an
   * MCP call, or null. Such a call is answered without a card, as Claude and Codex take the bridge: each tool there carries
   * its own rights
   */
  centraluToolOf?(call: ToolCallFields): string | null
  /** The tool's limits (`AgentAdapter.listUsage`); absent, the tool reports none */
  listUsage?(): Promise<LimitsAnswer>
  /** What the tool says about its usage, from its own command (#1623; `adapters/usage-read.ts`). Absent: it says nothing */
  localUsage?(ask?: { settle?: boolean; seed?: LocalUsage }): Promise<LocalUsage>
  /** What it keeps per session, swept as the adapter's (`AgentAdapter.sweepSessionFiles`). Absent: it keeps nothing */
  sweepSessionFiles?(kept: (sessionId: string) => boolean): Promise<void>
  /**
   * Its `/compact` compacts though the agent does not advertise the command, and leaves no protocol frame: the core reads
   * Centralu's compact turn instead (`AcpSessionDeps.infersCompaction`). Measured, never assumed: without it a session is
   * compacted only when its agent advertises `compact` (`AcpSession.compactCommand`)
   */
  readonly infersCompaction?: boolean
  /** The models available to choose from (`AgentAdapter.listModels`); absent, the tool reports none */
  listModels?(): Promise<ModelOption[]>
  /** The parts of a tool's ACP that differ from the common shape the core reads (`AcpToolShape`) */
  readonly shape?: AcpToolShape
}

/**
 * A lookup's id (`lookup.ts`), in place of a session's: what the launch makes for it (Antigravity's TEMP) is the lookup's alone.
 * No longer than a session's id, as Antigravity's Windows TEMP path has a ceiling (`WINDOWS_TEMP_MAX`)
 */
const LOOKUP_ID_PREFIX = 'lookup-'
export const isLookupId = (id: string): boolean => id.startsWith(LOOKUP_ID_PREFIX)
export const newLookupId = (): string => `${LOOKUP_ID_PREFIX}${randomBytes(6).toString('hex')}`

/** The tool's own field names read into the core's (`AcpToolShape.readCall`) */
export function readToolCall<T extends ToolCallFields>(shape: Pick<AcpToolShape, 'readCall'> | undefined, call: T): T {
  if (!shape?.readCall) return call
  return { ...call, ...shape.readCall(call), toolCallId: call.toolCallId }
}

/** A launch started in `cwd`, a session's or a lookup's. `PWD` names it too: OpenCode reads its folder from `PWD` first (its 1.19.4 bundle) */
export function launchedIn(launch: Pick<AgentSpawnSpec, 'command' | 'args'> & { env?: Record<string, string> }, cwd: string): AgentSpawnSpec {
  return { command: launch.command, args: launch.args, cwd, env: { ...process.env, ...launch.env, PWD: cwd } }
}

/**
 * How a session's process says its agent wants the person to sign in in a browser, which a session never asks for: the
 * tool's sign-in is its own process (Antigravity's `runSignIn`). Antigravity 1.4.3, when its stored sign-in fails
 * (the refresh fails, or the token file is damaged) while its settings still name it, starts its own browser login inside
 * `session/new`, `session/load` or a prompt and waits there up to 300 s (#1685). The signal is structural: the
 * process's `BROWSER` helper ran (`browserFolder`), not a line of its stderr. The session then fails what it asked as not
 * signed in (`AcpToolShape.signedOut`) and ends the process
 */
export type SignInWanted = {
  /** Calls `wanted` each time the agent asks (from the session's start: every process of the session shares it) */
  watch(wanted: () => void): void
  /** At the session's end */
  remove(): Promise<void>
}

/**
 * How one tool's ACP differs from the shape the core reads (#59, Antigravity's agent): hooks the core calls at fixed points,
 * each absent for a tool that speaks the common shape (Cursor, OpenCode).
 */
export type AcpToolShape = {
  /**
   * A call's fields in the shape the core reads: the command in `rawInput.command` and its folder in `rawInput.cwd`, an
   * edit's file in `rawInput.file_path`, the output in `rawOutput.output`. Applied to every `tool_call`, update and
   * permission request before the core reads it; the tool's own fields stay beside the added ones
   */
  readCall?(call: ToolCallFields): Partial<ToolCallFields>
  /** A permission request that is a question to the person (one option per answer), not an approval: asked as a question card */
  isQuestion?(req: RequestPermission): boolean
  /**
   * A permitted edit runs as a new call (another id) and the asked one later ends `failed` though the edit ran (measured on
   * Antigravity 1.4.3): the core folds the new call into the asked one, so its card ends as the edit did
   */
  readonly editRunsAsNewCall?: boolean
  /** A `session/list` page that says the tool left conversations out of it (`listAllPages`) */
  readonly listPartial?: (page: unknown) => boolean
  /** The code the tool refuses any request with while it is sent too often: it says nothing of the request's subject */
  readonly rateLimitCode?: number
  /** A refusal with `rateLimitCode` that is a quota spent for hours, not a per-minute limit: the host does not retry it */
  readonly quotaSpent?: (err: RpcError) => boolean
  /** The tool's own `_`-led notifications left out on purpose, so only one it adds later is logged as unmapped */
  readonly ownNotifications?: readonly string[]
  /** The error for a conversation the tool refused as not signed in (`-32000`), for a tool Centralu signs in; the profile also notes the tool signed out */
  signedOut?(): Error
  /** A line the tool wrote to stderr as it may reach host.log and a crash message: changed, or null to leave it out */
  stderrLine?(line: string): string | null
  /**
   * A line of stderr that says the model's provider refused the running turn for good (a usage limit, a quota), in the
   * provider's words, or null. A tool may retry such a request quietly and send no frame meanwhile (OpenCode, measured: about
   * 70 s, then an error), so this is the earliest the host can tell: the turn ends at once with those words, and the tool is
   * cancelled so it stops retrying (#1569). `conversation`: this session's id in the tool, for a tool whose log also names
   * other sessions' requests (a sub-agent's)
   */
  refusalOf?(line: string, conversation: string): string | null
  /**
   * The provider's words when the turn's whole answer (the agent's message text, joined) is a refusal sent as an ordinary
   * reply: a finished turn (`end_turn`), no error frame, nothing on stderr (Cursor out of quota answers every prompt
   * "Upgrade your plan to continue", #1969). The turn then ends as refused, as `refusalOf` ends one. Match the whole
   * answer, never a reply that merely contains the words: a model may well quote them
   */
  refusalIn?(answer: string): string | null
  /** Session-scoped model and effort options (`session/set_config_option`) */
  readonly supportsModelOption?: boolean
  readonly interruptForInput?: boolean
  onConfigOptions?(options: readonly ConfigOption[]): void
  /** Extra `_meta` fields attached to `session/new`, `session/load`, and `session/resume` requests */
  sessionMeta?(opts: CreateSessionOpts): Record<string, unknown> | undefined
}
