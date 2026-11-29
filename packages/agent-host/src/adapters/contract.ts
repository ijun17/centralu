import type {
  AdapterCapabilities,
  Attachment,
  ModelOption,
  UsageProvider,
  UsageSnapshot,
  ApprovalDecision,
  ApprovalScope,
  NormalizedEvent,
  PermissionPreset,
  QuestionAnswer,
  SessionGoal,
  ToolName,
  ToolDescriptor,
  ToolSetup,
} from '@cc/protocol'
import type { ToolProfile } from '../apps/contract.js'
import type { CentraluTools } from './contract/centralu-tools.js'
import type { ProcessSource } from './contract/process.js'
import type { SessionApps } from './contract/session-apps.js'
import type { AdapterSurface } from './contract/surface.js'
import type { ToolRecords } from './folder-records.js'

/**
 * The adapter contract (docs/agent-host/adapters/contract.md).
 *
 * Rule: an external SDK type must not step even one foot outside adapters/<tool>/ (anti-corruption).
 *
 * There are three axes an adapter deals with. What something is tied to is what decides where it lives:
 *   session   — SessionHandle's methods (conversation, approval, slash commands)
 *   directory — AgentAdapter's methods that take a cwd argument (listing previous sessions)
 *   account   — AgentAdapter's argument-less methods (usage, limits)
 *
 * **Capability is expressed through optional methods.** Do not record the same thing again in
 * capabilities — if the flag and the implementation drift apart, it silently does nothing (we
 * have actually hit this).
 */

// The contract's parts, one file per concept (#843): the Centralu tools, the apps a session has, the tool's process
export * from './contract/centralu-tools.js'
export * from './contract/session-apps.js'
export * from './contract/process.js'
export * from './contract/surface.js'

/**
 * The `state_change` reason an adapter gives a turn the tool interrupted when nobody here asked it to (#698): Codex's
 * `turn/completed` with `interrupted` that no `turn/interrupt` of ours preceded. The manager reads it as an
 * interruption the person and the Assistant are told of. A Stop of ours ends a turn with `interrupted`.
 */
export const INTERRUPTED_BY_TOOL = 'interrupted_by_tool'

/**
 * A message's attachments as the agent reads them in text: one `@<path>` line each after a blank line, which the CLI resolves
 * itself (a project file relative to the session's folder, a pasted image by its saved absolute path). The one wording for every
 * tool and for every attachment an ACP agent is not handed as content (`promptContent`)
 */
export function withAttachmentPaths(text: string, attachments: readonly Pick<Attachment, 'path'>[] | undefined): string {
  return attachments?.length ? `${text}\n\n${attachments.map((a) => `@${a.path}`).join('\n')}` : text
}

export type CreateSessionOpts = {
  /** Absent: the adapter spawns its tool itself, as a child of this host */
  processSource?: ProcessSource
  sessionId: string
  cwd: string
  model?: string
  /** Reasoning effort. Carried as a plain string, since the levels differ per model */
  effort?: string
  /** Response verbosity (#54). Ignored by an adapter whose capabilities.verbosities is empty */
  verbosity?: string
  /** Response speed (codex's service_tier). Supported tiers are stated by the model list (ModelOption.tiers) */
  serviceTier?: string
  /**
   * Where the agent compacts its conversation by itself, in tokens (#1376): Centralu's share of the model's window
   * (`sessions/auto-compact.ts`). Claude takes it as `autoCompactWindow` (it compacts a little before it, by its own
   * reserve), Codex as `model_auto_compact_token_limit`. Absent: nothing is passed and the agent's own settings decide.
   */
  autoCompactTokens?: number
  /**
   * For a process the host adopts (a host swap): the compaction window it was started with, which it keeps whatever the
   * setting says by now (`ModelWindows.started`). Absent when it was started without one, or the host that started it did not
   * say. The adapter compares where the tool says it compacts with this, not with `autoCompactTokens`.
   */
  autoCompactCeiling?: number
  permissionPreset: PermissionPreset
  /**
   * Whether this session's working folder is trusted (M4 decision 3, #92, #152) — **whether files
   * in the repository are allowed to alter this session.**
   *
   * When untrusted, tool settings committed to the repository never reach this session: Claude
   * does not read `.claude/`'s settings, hooks and commands or CLAUDE.md, and Codex does not read
   * `.codex/`'s settings, hooks and rules or AGENTS.md. The user's own settings (`~/.claude`, `~/.codex`) still apply.
   *
   * **Absent means untrusted.** The manager decides it from what the session **is** (`settingFilesFor`): a project's
   * session (worker, manager, the one that creates a project app) gets that project's trust, and the one that creates a
   * user-folder app gets trust without a project, since that folder is the user's (decision 3). It is read from the
   * repository at every start (creation or waking), so a running session gets a changed trust only when it next starts.
   */
  projectTrusted?: boolean
  /**
   * A session that reads **no** settings files at all (#92) — the Assistant and coordination
   * sessions. Takes precedence over `projectTrusted`.
   *
   * Those sessions have no project, and their working folder (assistantHome) is a spot a
   * worker can write into. If a session that can instruct many other sessions read instructions
   * from there, it would become a path from low privilege to high privilege — its role is instead
   * given through `systemPromptAppend` rather than a file. Claude turns off even the user's own
   * settings (`settingSources: []`). Codex turns off the repository layer (`.codex/`, AGENTS.md)
   * per thread, while the user's own `~/.codex` is still read as usual.
   *
   * Independent of `centraluTools`: the worktree manager and the session that creates the worktree get tools but follow
   * `projectTrusted`, since they belong to a project.
   */
  noSettingFiles?: boolean
  /**
   * Start without code intelligence (#686): the language servers the CLI would start for this session are turned off,
   * for this session only. The manager sets it for child sessions (start_agent's, a fork, an app's agent) unless their
   * caller asked for it (`codeIntelligenceOff`); sessions the person starts never get it. What it means is the adapter's:
   * Claude disables, in this session's flag settings, every enabled plugin that declares `lspServers`; the person's
   * settings files are not touched. An adapter whose CLI starts no language server (Codex) ignores it.
   */
  noCodeIntelligence?: boolean
  /**
   * Folders outside the working folder that **must be read** (#142): the folder holding an inherited handoff note
   * (`<data>/handoff/<project id>/`), while the successor's cwd is the project. The two tools differ here:
   *  - Claude **asks** before reading outside the working folder, so it receives this as `additionalDirectories`. Measured
   *    (SDK 0.3.263 / CLI 2.1.263, haiku, permissionMode 'default', 2026-09-29): a read outside invoked canUseTool as `Read`
   *    (an approval card); with the folder in `additionalDirectories` it read without the callback.
   *  - Codex does not block reads at all. In the generated type (codex-cli 0.153.4
   *    `SandboxPolicy`), neither the readOnly nor the workspaceWrite sandbox has a read scope — the
   *    only thing it restricts is the writable roots (`writableRoots`). So Codex does not use this
   *    value: touching the thread's sandbox would only end up overriding the user's own settings.
   */
  readableDirs?: string[]
  /**
   * Paths this session was given to read **after it started** (#371 part B): the output files another project named
   * in its answer to this session's ask_project. Asked on every read, since grants arrive mid-turn and
   * `readableDirs` is fixed when the process starts. Claude uses it in `canUseTool` (a read outside the folder lands
   * there and is allowed without a card when this says yes); Codex does not restrict reads, so it has no use for it.
   */
  mayRead?: (path: string) => boolean
  resumeExternalId?: string
  /**
   * The running cost of the conversation, for a tool that reports only its total (an ACP tool's `usage_update.cost`, OpenCode's):
   * `last` is the total the session's previous process read last, null when none is known (a new conversation starts from 0, an
   * import or a fork from nothing); `keep` saves each new one, so a turn after a restart or a host swap still has its cost
   */
  runningCost?: { last: number | null; keep(total: number): void }
  /**
   * The goal the host last heard of for this conversation, when a new process resumes it (the badge's
   * `goal` event). Codex has no use for it — it asks the thread (`thread/goal/get`). Claude does: its
   * CLI restores the goal from the transcript and says nothing about it on the stream (measured
   * 2026-10-03), so without this the new process would not know the goal it is running, and a met
   * goal would leave the badge up. Absent after a host restart, since the goal is live-only.
   */
  knownGoal?: SessionGoal
  /**
   * The tool's version the process runs as the host knows it before the process says (`SessionInfo.agentVersion`: what is installed when it
   * starts, #297), so what that version does can be counted on from the first input. Absent when unknown; the process's own word wins
   */
  agentVersion?: string
  /** If given, this session receives Centralu's own tools — each adapter attaches them its own way */
  centraluTools?: CentraluTools
  /**
   * External apps of this session (M4 A-5), reached through Centralu's `app` tool (#2231). The adapter only tells the
   * host which card a call is and stops the calls with the session (`SessionApps`).
   */
  /*
   * An MCP server the person approved (propose_mcp_server) does not arrive here separately — it
   * becomes a user-folder app and arrives through `apps` instead (M4 A-7), so its calls go through mediation and logging.
   */
  apps?: SessionApps
  /**
   * The JSON schema this session's answer must follow (M4 D-1 — an agent an app asked for by
   * giving a `schema`). The root is an object.
   *
   * The two tools take it in different places: Claude receives it only **when starting the
   * query** (`outputFormat`, per query). Codex receives it **per turn** (`outputSchema` on
   * `turn/start`). So an app's request is always given to a fresh session per request — the format
   * of a running session cannot be changed mid-flight. A turn answered with the schema arrives as
   * `turn_complete.output` (Claude) — for Codex, the last message itself is that JSON.
   */
  outputSchema?: Record<string, unknown>
  /**
   * Which bundle of tools is received (#69). 'assistant' gets all of them; 'reader' is an ordinary
   * session's light set (#320), with ask_project and start_agent beside it. Only meaningful when centraluTools is present. Both exposure and execution use the same decision
   * (profileAllows) — narrowing only the exposure would let a caller who already knows the name
   * just call it anyway.
   */
  toolProfile?: ToolProfile
  /**
   * The role description the app vouches for. **Appended** to the tool's default prompt.
   *
   * Why this is not kept as a file (AGENTS.md): it would disappear along with a person deleting or
   * mis-editing it. What the person is meant to control and what we must guarantee do not belong
   * in the same place.
   */
  systemPromptAppend?: string
  /**
   * The path back to the host for an adapter that **cannot attach tools in-process**.
   *
   * Claude does not need this (a function simply becomes a tool). Codex can only attach an stdio
   * server through per-thread config, so a separate process starts, and that process calls back to
   * this address. The bridge for Centralu tools and the bridge for an external app (M4 A-5)
   * both use the same path — the name follows whichever one existed first.
   *
   * `token` is this session's bridge credential, not the host's token: it opens only this
   * session's bridge calls (`transport/bridge-token.ts`, #382).
   */
  centraluBridge?: { url: string; token: string }
  /**
   * The host's address and this session's credential (#1405, `transport/session-token.ts`), put in the environment of
   * the agent's process (`CC_HOST_URL`, `CC_HOST_CREDENTIAL`; `hostAccessEnv`), so a script the agent writes can call
   * the host the sanctioned way. The credential has the limited credential's rights and names the session on a card.
   * Not a launch setting: derived from the host's token, the same on every host behind the door
   */
  hostAccess?: { url: string; credential: string }
}

/** Whether the project's own files may reach this session's tool (`projectTrusted`, `noSettingFiles`): absent trust is untrusted */
export function readsRepoFiles(opts: Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'>): boolean {
  return opts.projectTrusted === true && !opts.noSettingFiles
}

/** The seat a session's Centralu tools are for: the Assistant's when the caller named none. One answer for the adapters (the tools' server, Claude's disallowed tools, Codex's instructions) */
export function toolProfileOf(opts: Pick<CreateSessionOpts, 'toolProfile'>): ToolProfile {
  return opts.toolProfile ?? 'assistant'
}

/**
 * The variables a session's agent finds the host by (#1405): its address and the session's credential. Nothing when the
 * session has none (a host whose port is not known yet, a test)
 */
export function hostAccessEnv(access: CreateSessionOpts['hostAccess']): Record<string, string> {
  return access ? { CC_HOST_URL: access.url, CC_HOST_CREDENTIAL: access.credential } : {}
}

/**
 * The stable, session-specific inputs an adapter may use to describe what it launches.
 *
 * The host persists the adapter's fingerprint across a keeper handoff. It deliberately does
 * not include a process source, bridge credential, callbacks or session id: those are transport
 * details that change on every host, not settings a kept CLI can retain.
 */
export type LaunchSettings = Pick<
  CreateSessionOpts,
  'cwd' | 'model' | 'effort' | 'verbosity' | 'serviceTier' | 'permissionPreset' | 'projectTrusted' | 'noSettingFiles' | 'toolProfile' | 'noCodeIntelligence'
>

/** A single previous session kept by the tool (a tool's own type never reaches this far) */
export type ExternalSessionSummary = {
  externalId: string
  title: string
  updatedAt: number
  createdAt?: number
  branch?: string
}

/**
 * A tool's list of a folder's conversations. `complete`: the adapter knows it holds every one the tool keeps there, so one
 * missing is gone (true), or that it may not (false); absent, the host judges by its length against the limit asked
 */
export type ExternalSessionList = ExternalSessionSummary[] & { readonly complete?: boolean }

/**
 * One line of conversation for restoration: what the person said, what the model said, and the recorded events the
 * tool's record holds between them, read by the adapter's live normalizer (#843): its tool calls and their results,
 * and the points where it compacted its context (#303). Each event is stored as the row the same event leaves live,
 * so a conversation read back from the tool shows its tool cards and where it was folded, just as one watched live
 * does. The event's `sessionId` is the adapter's placeholder; the host stores it under the session's own.
 */
export type HistoryEvent = Extract<NormalizedEvent, { type: 'tool_call' | 'tool_result' | 'compaction' }>
export type HistoryMessage =
  | {
      role: 'user' | 'assistant'
      text: string
      ts?: number
      /**
       * An input Centralu itself wrote into the conversation (the person's message, a caller's, its mail or note), known
       * by the id Centralu gave the line, not by its words (#1618). Absent where the tool keeps no id of ours.
       */
      sent?: true
    }
  | { role: 'system'; event: HistoryEvent; ts?: number }

export type DetectResult = { tool: ToolName; installed: boolean; loggedIn: boolean; detail: string; setup?: ToolSetup }

/**
 * Centralu's own install and sign-in of a tool that has them (#59: Antigravity's agent, `ToolSetup.install/signIn: centralu`).
 * Each start answers at once with the setup as it stands; how it goes on comes through `onChange` (the host turns it into
 * `tool_setup` events). A second start while one runs joins it. Absent: the tool is installed and signed in from a terminal.
 */
export interface ToolSetupControl {
  current(): ToolSetup
  install(): ToolSetup
  cancelInstall(): Promise<ToolSetup>
  signIn(): ToolSetup
  cancelSignIn(): Promise<ToolSetup>
  onChange(listener: (setup: ToolSetup) => void): () => void
  /** Optional background check for a newer managed tool release; called by the host at startup */
  checkUpdate?(): Promise<boolean>
}

export type EventSink = (event: NormalizedEvent) => void

/**
 * A session handle. Its adapter reports the running CLI's version once per process as an
 * `agent_version` event (#297), from what the tool itself says when it starts.
 */
export type InputObserver = {
  complete(): void
  fail(error: Error): void
  /**
   * The tool took the input: Codex answered `turn/start`, Claude started a turn for it. Before `complete`, which waits for the turn to be
   * recorded. The mailbox's delivery counts a wake as delivered from here, not from the write (docs/agent-host/lifecycle/turn-endings-and-mail.md "The mailbox's delivery in the host")
   */
  accepted?(): void
}

/**
 * Who wrote an input, when the host can say so. The person's own typing is stamped `human`; the mailbox's delivery is stamped
 * `channel` from `centralu` (docs/plans/mailbox.md §7.1: it carries nothing to the model, but is the record and what a later CLI
 * may honour). A report, an app's notice and Centralu's other words carry none. Claude passes it to the CLI as the user
 * message's `origin`, where an absent one is "unattributed" and fails closed at its strict `isHuman()` gates.
 */
export type InputOrigin = { kind: 'human' } | { kind: 'channel'; server: 'centralu' }

export interface SessionHandle {
  readonly sessionId: string
  readonly externalId: string | null
  /** Limits the parent should know before delegating more work; decided by the adapter's effective settings. */
  delegationNotice?(): string | undefined
  /**
   * `id`: a name the host gives the input, which `turnInputs` then reports back (a UUID). `quiet`: appended to the conversation without
   * starting a turn, and read with the next message that does (Claude's `shouldQuery: false`). Only an adapter with `quietInput` takes
   * it; the mailbox's mail that must not wake goes this way. `compact`: this is Centralu's own compact command
   * (`SessionEvents.sendCompact`), for a tool that can tell its compaction only from that turn (ACP, §5.6); others ignore it.
   * `attachments`: the files the message carries; a tool that takes no file of its own names each by path (`withAttachmentPaths`)
   */
  send(text: string, opts?: { origin?: InputOrigin; id?: string; quiet?: boolean; compact?: boolean; attachments?: readonly Attachment[] }): void
  /**
   * A note for the model that never starts a turn and never interrupts one (#1492): Claude takes it as quiet input, read with
   * the next message or at the running turn's next tool round; Codex steers it into the regular turn that is running
   * (`turn/steer`, which names the turn and is refused for one that has ended). Says whether the tool took it: false when Codex has
   * no turn it can steer (none running, or a compact or review one) or refuses the steer, where a send would start a turn. A tool
   * that only knows later (Codex) answers with a promise. Absent: the tool takes no such note.
   */
  nudge?(text: string): boolean | Promise<boolean>
  /**
   * How many inputs the host handed to the tool that no turn has answered yet and that are not the turn that just ended: queued behind a running turn, or
   * written and not yet started. Asked when a turn ends, to send a note of the host's own (`compact_self`'s `then`) after them and not beside them, and to
   * tell a turn the tool ran on its own while one of them waits from the work's end (#2318). Absent: the tool cannot say
   */
  queuedInputs?(): number
  /**
   * Which of the inputs given an `id` the turn that just ended took in (#1377), read while the event that ends it is
   * handled. Absent: the tool takes every message into the turn it is running (Codex merges one into an active turn; one it
   * runs as a turn after is named by `turnStartInputs` instead). Present:
   * a message sent mid-turn may instead run as a turn of its own after (Claude folds one in only at a tool round);
   * `null`: the tool cannot tell which it took (an older CLI). What that means for each reader is said where it reads it
   * (`ChildOwnership.turnEnded`, `MailDelivery.turnInputs`)
   */
  turnInputs?(): readonly string[] | null
  /**
   * The inputs the turn that is starting runs for (#1604), read while the `state_change` that opens it is handled: the
   * tool names the input it began that turn from, which for a message that did not run in the turn it was sent into (a
   * note a turn did not read, one sent just after a turn ended, one queued behind a compact) is that message's `id`. The
   * `state_change` may be a second `working` for the turn, said when the tool names the input. Three answers (#1639): the ids;
   * `[]`, an opening that names no input (a turn the tool runs on its own), only from a tool that names its inputs; `null`, not an
   * opening, or a tool that does not say. Absent: the tool never names an input a turn began from
   */
  turnStartInputs?(): readonly string[] | null
  /** Completes after the consuming turn is recorded. The observer runs synchronously, before later turn frames. */
  sendTracked?(text: string, observer?: InputObserver, opts?: { origin?: InputOrigin; id?: string }): Promise<void>
  /** The matcher is computed by core and passed along by the UI (boundary rule: the host does not know core) */
  /**
   * The approval response. **Returns whether it reached anything** (false = no such request exists).
   *
   * Ignoring it silently leaves the screen holding the approval card forever — pressing it does
   * nothing, and the user cannot even tell whether the command ran. This actually got stuck this
   * way during dogfooding.
   */
  respondApproval(requestId: string, decision: ApprovalDecision, scope?: ApprovalScope, matcher?: string): boolean
  /**
   * Answers a set of choices (AskUserQuestion). Same rule as approval — **returns whether it
   * reached anything.** An adapter that does not support this tool leaves it unimplemented.
   */
  answerQuestion?(requestId: string, answers: QuestionAnswer[]): boolean
  /** Injects saved "always allow" rules — so they survive a restart (FR-10, C-2) */
  applyRules?(matchers: readonly string[]): void
  /**
   * The input that makes this session's tool compact (#1451), for a tool that can only say so per process (ACP: from the
   * commands its agent advertised, docs/plans/acp-adapter.md §5.6). `null`: the tool has no compact command, so Centralu never
   * compacts the session and `compact_self` answers that it cannot. Absent: `AgentAdapter.compactCommand` decides.
   */
  compactCommand?(focus: string | null): string | null
  /**
   * The model and effort the tool's conversation turned out to run with when it was opened, when they are not what the
   * session was asked to run (#1369): a conversation started elsewhere keeps the model it was started with. Taken once,
   * by the host, as it registers the handle, so it can record them before anything reads the session's settings; a
   * handle that is not registered yet cannot hear a `settings_changed`. After it is taken, a later answer (a slow
   * background resume) comes as a `settings_changed` the tool made. Left unimplemented by a tool that always runs what it is asked.
   */
  takeOpenedSettings?(): { model: string | null; effort: string | null } | null
  /**
   * The preset the session is set to now, for the one grant that is decided on the host's side of a call and needs no
   * new process: `edits` (#1525) differs from `normal` only in what the adapter answers itself, so lowering `edits` to
   * `normal` (or raising `normal` to `edits`) takes effect at once, in the next call. Called with every saved change of
   * the preset; a change that does alter the launch still restarts the process (`settingsDrifted`)
   */
  setPermissionPreset?(preset: PermissionPreset): void
  /** Changes model or permission (starting next turn). Left unimplemented if unsupported */
  updateSettings?(settings: {
    model?: string | null
    effort?: string | null
    verbosity?: string | null
    permissionPreset?: PermissionPreset
  }): void
  /**
   * Slash commands (skills) usable in this session.
   * May throw if the tool is still starting up — the manager falls back to the cache.
   */
  listCommands?(): Promise<{ name: string; description?: string; argumentHint?: string }[]>
  interrupt(): void
  /**
   * Stops one background task (#290) by the id its `background_tasks` entry carries. Only a task marked `stoppable`
   * is asked for. The ending arrives as an ordinary `background_tasks` event; a rejection is thrown, so the person
   * hears that it did not stop. An adapter that cannot stop a task alone leaves this unimplemented.
   *
   * **Reporting background work is the `background_tasks` event, declared by `capabilities.backgroundTasks`.** An
   * adapter that reports it also releases it: when its process goes away it sends the last live set empty, with the
   * tasks it held as ended (`stopped`) — the work went with the process (measured for both tools).
   */
  stopBackgroundTask?(taskId: string): Promise<void>
  /**
   * Whether this live agent runs under the person's own setting that lets it act without asking (#2231): Claude's
   * `bypassPermissions` mode, Codex's `approval_policy = "never"`, read where the preset leaves the choice to the person
   * (`normal`, `edits`). The host asks about an app call under those presets unless this says so, as each CLI's own card
   * did. An adapter that cannot tell leaves it out, which reads as no.
   */
  bypassesApprovals?(): boolean
  dispose(): Promise<void>
}

/** Whose price ratios between uncached input, a cache read and a cache write the tool's model is billed by (`sessions/cache-cost.ts`, #1492) */
export type CacheBilling = 'anthropic' | 'openai'

/** What a tool with no limits says about its usage (`AgentAdapter.localUsage`) */
export type LocalUsage = {
  plan: string | null
  totals?: NonNullable<UsageSnapshot['totals']>
  /** The command ran and says nobody is logged in: the host answers as it does for any tool that is not logged in */
  loggedOut?: boolean
  /** Stands in for what the command has not finished reading: nothing yet, or the last answer while it is read again */
  provisional?: boolean
}

/**
 * A `listUsage` answer for a plan its tool sets no limit on (#2459: Cursor's Free plan): the host says it as it says a tool
 * that reports no limits, with what `localUsage` says, never as a percent nor as a failed read
 */
export const NO_LIMITS = 'no-limits'

/**
 * No limit of the tool's own, but the providers it signs in to have theirs (#2462: OpenCode). Said as `NO_LIMITS` is, with
 * the providers on the answer, so a window that does not know them sees what it saw before
 */
export type ProvidersOnly = { noLimitsOfItsOwn: true; providers: UsageProvider[] }
export type LimitsAnswer = UsageSnapshot | typeof NO_LIMITS | ProvidersOnly

/** The tool's own limits in an answer, or null when it has none */
export function ownLimits(answer: LimitsAnswer): UsageSnapshot | null {
  return answer === NO_LIMITS || 'noLimitsOfItsOwn' in answer ? null : answer
}

/** Why a tool's usage was not read: `label` is the tool's name as the person knows it */
export const notLoggedInHere = (label: string): string => `${label} is not logged in on this computer`
/** `listModels` of a tool that learns its models from a session, with none running */
export const NO_SESSION_FOR_MODELS = 'A running session is required to list models'

export interface AgentAdapter {
  readonly tool: ToolName
  /** Absent: Anthropic's, the ratios the cache figures were first drawn with */
  readonly cacheBilling?: CacheBilling
  /**
   * The tool says the context size itself with its requests (Codex's `thread/tokenUsage/updated`; Claude's session asks for it after
   * a top-level request, throttled, #1526), so the figure needs no estimate from the request during a turn (`ContextMeter`).
   * Absent: the tool reads it once at a turn's end.
   */
  readonly contextAtRequest?: boolean
  /** Whether a live session takes a `quiet` input (see `SessionHandle.send`): the mailbox sends mail that must not wake only to such a tool */
  readonly quietInput?: boolean
  readonly capabilities: AdapterCapabilities
  /**
   * For a tool whose reported context window is the smaller of the model's and the compaction point it was started with
   * (#1376: Claude's CLI is; Codex reports the model's own): the largest window a process started with `autoCompactTokens`
   * can report. The host reads a reading against it (`ModelWindows.note`): below it is the model's real window, at it only
   * "at least this".
   */
  windowCeilingFor?(autoCompactTokens: number): number
  /**
   * The input that makes this tool compact its conversation (#1451), with the focus line for the summary when it takes one:
   * what `SessionHandle.send` is given when Centralu compacts a session at a break. A session's own
   * `SessionHandle.compactCommand` comes first. Absent from both: `/compact` (Codex's slash handling routes it).
   */
  compactCommand?(focus: string | null): string
  /**
   * Where the tool's model API is (#1415, #2238): the host asks it for any answer to tell that the network is back before it continues
   * a turn the network stopped (`TurnContinue`). A request with no credentials, so no quota is spent; any HTTP answer counts. Absent:
   * nothing to ask, and the continue goes on the probe steps alone
   */
  apiUrl?(): string | Promise<string>
  /**
   * Who this tool is, for the screens that draw a row per tool.
   *
   * It lives on the adapter because the adapter is the only thing that knows the tool
   * exists. A record in `@cc/protocol` listing vendors by name would make adding one an edit of
   * the shared protocol — an adapter that cannot introduce itself is not really a plug-in point.
   */
  readonly descriptor: ToolDescriptor

  /**
   * A versioned fingerprint of the launch settings this adapter derives for one session (#589).
   *
   * A keeper can retain a process across a host swap. When this changes, the manager restarts an
   * idle retained process (or waits for its turn) so it receives the new adapter settings.
   * Adapters without a fingerprint remain compatible; they simply cannot opt into that check.
   */
  launchSettingsFingerprint?(settings: LaunchSettings): string

  /**
   * What the installed tool offers, against what this adapter blocks, drops or works around (#270,
   * `contract/surface.ts`). The weekly drift run reads it for every registered adapter and files an issue for what is
   * new, so the tool gaining a command or a message type the adapter does not know is heard of. Optional like the rest
   * of the contract, for test doubles; every adapter the registry ships has one (`descriptors.test.ts`).
   */
  readonly surface?: AdapterSurface

  detect(): Promise<DetectResult>
  /** Centralu's own install and sign-in, for a tool that has them (`ToolSetupControl`) */
  readonly setup?: ToolSetupControl
  /**
   * The version of this tool installed on the machine now, or null when it is not installed or
   * cannot be told (#297). Read without starting a session, and cheaply: it runs every ten minutes
   * and whenever a window gains focus (`cli-version.ts` reads npm's `package.json`). Compared with
   * the version each session's process reports (the `agent_version` event), it says which sessions
   * still run an older CLI. An adapter that cannot tell leaves it unimplemented, and its sessions
   * are never moved.
   */
  installedVersion?(): Promise<string | null>
  createSession(opts: CreateSessionOpts, emit: EventSink): Promise<SessionHandle>
  /**
   * The list of previous sessions the tool keeps for this directory.
   * Treated as unsupported when unimplemented — support is stated by capabilities.listExternal.
   * May throw when facing an older tool version: the manager degrades with a reason.
   */
  listExternalSessions?(cwd: string, limit: number): Promise<ExternalSessionList>

  /**
   * Each list or read of the tool's conversations starts a process of the tool (an ACP tool's lookup: a whole agent start,
   * docs/plans/acp-adapter.md §8). The host then checks and catches up on a wake only a conversation imported from the
   * tool's list, and reads none whose last change is Centralu's own turn. Absent: every conversation is (Claude, Codex)
   */
  readonly readCostsAProcess?: true

  /**
   * What the tool keeps of a conversation by its working folder, for the folder move of the Assistant's rename (#2532,
   * `folder-records.ts`). Unimplemented: the tool keeps nothing that has to move
   */
  folderRecords?(): ToolRecords

  /**
   * **Truly** deletes the original conversation on the tool's own side (a dogfooding request —
   * "actually delete it").
   *
   * Deleting our own session only cleared our own database: the codex rollout (measured at 550MB)
   * and claude's JSONL belong to the tool, so they were left alone. The rule that leaving things
   * behind is the default still holds — this method is only called when the person has explicitly
   * checked the box. Thrown failures propagate: the manager stops deleting on our side and reports
   * it as-is (saying "deleted" while the original survives would be the worst outcome).
   */
  deleteExternalConversation?(externalId: string, cwd: string): Promise<void>
  /** Removes what it keeps per session (Antigravity's TEMP on Windows) of each session `kept` does not keep. Never throws */
  sweepSessionFiles?(kept: (sessionId: string) => boolean): Promise<void>
  /**
   * The last compact summary of a dead tool process (#78) — becomes the head of the handoff
   * record when one exists.
   *
   * Must work **without the tool's process running** — this method is only called at the moment
   * that tool's service has stopped. codex reads it from the rollout file; claude has no
   * implementation because its stream never carries the summary body — when absent, the record
   * builder falls back to compressing the raw text.
   */
  lastCompactSummary?(externalId: string): Promise<string | null>
  /** Reads a previous session's conversation (a display snapshot — the model's actual context is held by the tool) */
  readExternalHistory?(externalId: string, cwd: string, limit: number): Promise<HistoryMessage[]>

  /**
   * Account usage and limits (FR-9).
   *
   * Takes no argument because it is a property of the **account**, not a session or a directory.
   * Only covers subscription limits — additional billing (credits) is out of scope.
   * Throws when it cannot be fetched: the manager degrades with a reason. `NO_LIMITS` when the plan has none.
   */
  listUsage?(): Promise<LimitsAnswer>

  /**
   * What a tool says about its usage from its own command (#1623): its plan, the totals it counted here. A tool reports no
   * limits when `listUsage` is absent or answers `NO_LIMITS`; with `localUsage` the host then answers `supported: false,
   * notReported: true` carrying this. Beside a `listUsage`, it is what stands when that read fails (#2459). Never reads the
   * tool's credential or state files, and never waits long: past `settle` the answer may be `provisional` (still running).
   *
   * `seed` is the last answer the host kept across a restart (its totals carry `asOf`, when they were read). A reader that has
   * read nothing yet in this process stands on it, as on a stale answer: returned at once while a fresh read goes on.
   */
  localUsage?(ask?: { settle?: boolean; seed?: LocalUsage }): Promise<LocalUsage>

  /**
   * Which account the tool is logged in to on this host, as an opaque fingerprint (#726); `fingerprint` is null when the
   * tool does not say. An adapter without it never has its account compared, so a linked machine's usage is read there.
   */
  account?(): Promise<{ loggedIn: boolean | null; fingerprint: string | null }>

  /**
   * The models available to choose from, and the reasoning effort levels each supports.
   *
   * Takes no argument because it is the same **account** axis as usage — the answer is the same no
   * matter which directory it is asked from. Exists so that we do not have to maintain the list
   * ourselves: when the tool ships a new model, it simply follows through here. May throw when
   * facing an older tool version — the manager degrades with a reason.
   */
  listModels?(): Promise<ModelOption[]>

  /**
   * **Splits off** a new thread from a locked conversation — returns a new externalId.
   *
   * Depending on the tool, only one writer can hold a conversation at a time: codex blocks this with a lock ("already has an
   * active writer"), leaving no way to continue it from this app short of the person closing the other app.
   *
   * But **only writing is blocked.** What we confirmed by measurement:
   *   thread/resume  blocked
   *   thread/read    works even while locked
   *   thread/fork    works even while locked
   *
   * So we leave the original untouched and continue from the copy. Claude never locks (a concurrent resume works, measured)
   * but implements it for a fork a requester chose for a busy session (#677, `ifBusy: "fork"`). Unimplemented: a fork is
   * not offered.
   */
  forkConversation?(externalId: string, cwd: string): Promise<string>

  /**
   * Called once by the host on its way out, after every session was disposed: waits a moment for
   * the processes those disposals closed to leave by themselves, so the host's own exit does not end
   * them mid-write. Resolves quickly when there is nothing to wait for, and never takes longer than
   * the adapter's own short cap. Unimplemented: nothing to wait for.
   */
  settle?(): Promise<void>
}
