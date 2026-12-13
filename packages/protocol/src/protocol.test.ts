// Golden fixtures: messages this version must parse. A schema change that breaks one breaks backward
// compatibility; adding a field never may (docs/protocol.md §4).
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  ApprovalDetail,
  ASSISTANT_KIND,
  isAssistantChange,
  isAssistantKind,
  isAssistantOrCoordinator,
  UpdateSettingsParams,
  turnsRunning,
  type HostActivity,
  ProjectInfo,
  ExternalAppInfo,
  CENTRALU_APPLY,
  isUnknownCard,
  parseRpcResult,
  UNKNOWN_CARD,
  UNKNOWN_CARD_NOTE,
  UNREADABLE_CARD_NOTE,
  SESSION_HANDOFF,
  sessionOnlyAlways,
  handoffOpening,
  CENTRALU_APPLY_QUESTION,
  applyBackgroundTasks,
  ATTACHMENT_MAX_BASE64,
  type BackgroundTask,
  liveBackgroundTasks,
  workTasks,
  NormalizedEvent,
  PROTOCOL_VERSION,
  parseClientFrame,
  parseEventLenient,
  parseServerFrame,
  RpcMethods,
  SessionInfo,
  isProjectId,
  ToolDescriptor,
  ToolName,
  ToolStatus,
  UsageSnapshot,
  withoutToolRecord,
} from './index.js'
import { currentSession } from './test-helpers.js'

const GOLDEN_EVENTS_V1: unknown[] = [
  { type: 'message_delta', sessionId: 's1', role: 'assistant', text: 'hi' },
  // messageId is optional, so the frame above still parses
  { type: 'message_delta', sessionId: 's1', role: 'assistant', text: 'hi', messageId: 'm1' },
  {
    type: 'tool_call',
    sessionId: 's1',
    callId: 'c1',
    summary: { tool: 'Bash', title: 'npm test', readOnly: false, paths: [] },
  },
  { type: 'tool_result', sessionId: 's1', callId: 'c1', ok: true, summary: 'exit 0' },
  // The call's whole record is optional, so the two frames above still parse
  {
    type: 'tool_call',
    sessionId: 's1',
    callId: 'c2',
    summary: { tool: 'Write', title: 'Write: a.ts', readOnly: false, paths: ['a.ts'] },
    input: { file_path: 'a.ts', content: 'export {}' },
  },
  { type: 'tool_result', sessionId: 's1', callId: 'c2', ok: true, summary: 'wrote', output: 'wrote a.ts' },
  // readOnly is optional: adapters do not set it
  {
    type: 'tool_call',
    sessionId: 's1',
    callId: 'c3',
    summary: { tool: 'Bash', title: 'git push', paths: [] },
  },
  {
    type: 'subagent_event',
    sessionId: 's1',
    parentCallId: 'toolu_agent',
    step: {
      type: 'tool_call',
      sessionId: 's1',
      callId: 'toolu_sub',
      summary: { tool: 'Bash', title: 'ls', readOnly: false, paths: [] },
      input: { command: 'ls' },
    },
  },
  {
    type: 'subagent_event',
    sessionId: 's1',
    parentCallId: 'toolu_agent',
    stepSeq: 2,
    step: {
      type: 'tool_result',
      sessionId: 's1',
      callId: 'toolu_sub',
      ok: true,
      summary: 'a.ts',
      output: 'a.ts\nb.ts',
    },
  },
  {
    type: 'subagent_event',
    sessionId: 's1',
    parentCallId: 'toolu_agent',
    step: { type: 'message_delta', sessionId: 's1', role: 'assistant', text: 'Done.' },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'r1',
    detail: { kind: 'command', command: 'npm run build', cwd: '/p' },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'r2',
    detail: { kind: 'file_edit', path: 'a.ts', diffPreview: '+x', multi: false },
  },
  { type: 'approval_request', sessionId: 's1', requestId: 'r3', detail: { kind: 'other', raw: '{}' } },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'mk-1',
    detail: { kind: 'project_create', name: 'shop', path: '/Users/me/Centralu/shop' },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'mk-2',
    detail: {
      kind: 'project_create',
      name: 'app',
      path: '/Users/me/Centralu/app',
      source: { git: 'git@github.com:me/app.git', branch: 'dev' },
    },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'mk-3',
    detail: {
      kind: 'project_add',
      name: 'site',
      path: '/Users/me/code/site',
      exists: true,
      folder: true,
      git: true,
      origin: 'git@github.com:me/site.git',
      text: 'Add the existing folder /Users/me/code/site as the project site? It is a git repository (origin git@github.com:me/site.git).',
    },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'mk-4',
    detail: {
      kind: 'project_add',
      name: 'notes',
      path: 'C:\\Users\\me\\Desktop\\notes',
      machine: 'laptop',
      exists: true,
      folder: true,
      git: false,
      origin: null,
      text: 'Add the existing folder C:\\Users\\me\\Desktop\\notes on laptop as the project notes? It is not a git repository.',
    },
  },
  // An older host sends the first shape, a current one the second
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'pa-1',
    detail: {
      kind: 'project_access',
      from: { id: 'p1', name: 'web' },
      to: { id: 'p2', name: 'api' },
      text: 'use the apps',
    },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'pa-2',
    detail: {
      kind: 'project_access',
      from: { id: 'p1', name: 'web' },
      to: { id: 'p2', name: 'api', trusted: false, machine: 'studio' },
      text: 'use Board',
      app: { appId: 'board', name: 'Board' },
    },
  },
  // start_agent's card as an older host sends it, then with difficulty and worktree
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'as-1',
    detail: {
      kind: 'agent_start',
      project: { id: 'p1', name: 'web' },
      tool: 'claude',
      preset: 'ask',
      text: 'fix the build',
    },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'as-2',
    detail: {
      kind: 'agent_start',
      project: { id: 'p1', name: 'web' },
      tool: 'codex',
      model: 'gpt-x',
      difficulty: 'heavy',
      preset: 'ask',
      worktree: { branch: 'fix/build' },
      text: 'fix the build',
    },
  },
  // An update card, and an agent's apply card, which rides on `other`
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'up-1',
    detail: { kind: 'centralu_update', action: 'install' },
  },
  {
    type: 'approval_request',
    sessionId: 's1',
    requestId: 'up-2',
    detail: {
      kind: 'other',
      raw: 'Allow this session to apply the installed Centralu update?',
      about: 'centralu_apply',
    },
  },
  { type: 'approval_resolved', sessionId: 's1', requestId: 'r1', decision: 'allow' },
  {
    type: 'question_request',
    sessionId: 's1',
    requestId: 'q1',
    questions: [
      {
        question: 'What should we have for lunch?',
        header: 'Lunch',
        options: [
          { label: 'Kimbap', description: 'Fast' },
          { label: 'Ramen', description: 'Warm' },
        ],
        multiSelect: false,
      },
    ],
  },
  { type: 'question_resolved', sessionId: 's1', requestId: 'q1' },
  { type: 'turn_complete', sessionId: 's1' },
  // A turn that answered against a schema
  { type: 'turn_complete', sessionId: 's1', output: { summary: 'short' } },
  { type: 'state_change', sessionId: 's1', state: 'waiting_input' },
  // A turn run for a note sent into the turn before; an older build drops origin and reads a plain state change
  {
    type: 'state_change',
    sessionId: 's1',
    state: 'working',
    origin: { seq: 4, from: { sessionId: '_hub-orchestrator', name: 'Parent' } },
  },
  {
    type: 'usage_update',
    sessionId: 's1',
    tokens: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.01 },
  },
  { type: 'context_update', sessionId: 's1', used: 1000, window: 200000, exactness: 'exact' },
  {
    type: 'limit_reached',
    sessionId: 's1',
    resumeAt: '2026-08-15T14:30:00Z',
    usedPercent: 21,
    windowMins: 10080,
  },
  // Without auto, as an older host sends it: read as an automatic name
  { type: 'session_title', sessionId: 's1', title: 'auth refactor' },
  // auto=false: a name a person set, which an automatic name never overwrites
  { type: 'session_title', sessionId: 's1', title: 'Guard MCP', auto: false },
  { type: 'session_starred', sessionId: 's1', starred: true },
  { type: 'files_touched', sessionId: 's1', paths: ['src/a.ts'] },
  { type: 'user_message', sessionId: 's1', seq: 12, text: 'text the Assistant inserted' },
  // A message another session sent
  {
    type: 'user_message',
    sessionId: 's1',
    seq: 13,
    text: 'clean up the release notes',
    from: { sessionId: 'orc-1', name: 'coordinator session' },
  },
  // From an inline app screen: a person sent it, but the app wrote it
  {
    type: 'user_message',
    sessionId: 's1',
    seq: 15,
    text: 'Show details for row 3',
    fromApp: { appId: 'slider', projectId: 'p1', name: 'Slider' },
  },
  {
    type: 'user_message',
    sessionId: 's1',
    seq: 16,
    text: 'Triage the failing build',
    fromScript: { credential: 'ci runner' },
  },
  // An older host still puts the report choice on the person's message: read as a plain message (docs/protocol.md §3.2)
  { type: 'user_message', sessionId: 's1', seq: 17, text: 'I will do this myself', intent: 'takeover' },
  {
    type: 'app_view',
    sessionId: 's1',
    seq: 16,
    callId: 'toolu_1',
    appId: 'slider',
    projectId: 'p1',
    tool: 'show',
    phase: 'open',
    instanceId: 'i-1',
    toolInput: { q: 'x' },
  },
  {
    type: 'app_view',
    sessionId: 's1',
    callId: 'toolu_1',
    appId: 'slider',
    projectId: 'p1',
    tool: 'show',
    phase: 'result',
    toolResult: { content: [{ type: 'text', text: 'ok' }], structuredContent: { n: 1 } },
    kept: true,
  },
  {
    type: 'app_view',
    sessionId: 's1',
    callId: 'toolu_2',
    appId: 'slider',
    projectId: null,
    tool: 'show',
    phase: 'cancelled',
    reason: 'the caller cancelled this call',
  },
  {
    type: 'app_view',
    sessionId: 's1',
    seq: 17,
    callId: 'toolu_3',
    appId: 'slider',
    projectId: 'p1',
    tool: 'spoof',
    phase: 'rejected',
    reason: 'This app does not serve ui://other/main',
  },
  {
    type: 'app_view',
    sessionId: 's1',
    callId: 'toolu_1',
    appId: 'slider',
    projectId: 'p1',
    tool: 'show',
    phase: 'closed',
    reason: 'This app was removed',
  },
  // Measured: Codex sends summary text, Claude only a token estimate, so both are optional
  { type: 'reasoning_delta', sessionId: 's1', seq: 14, text: '**Reviewing path constraints**' },
  { type: 'reasoning_delta', sessionId: 's1', estTokens: 150 },
  // Codex turn/plan/updated as measured: a snapshot, all three states present
  {
    type: 'plan_update',
    sessionId: 's1',
    steps: [
      { text: 'Set up the command execution plan', status: 'completed' },
      { text: 'Run the requested shell command', status: 'inProgress' },
      { text: 'Count its output lines and report', status: 'pending' },
    ],
  },
  // Codex item/commandExecution/outputDelta as measured
  { type: 'tool_output_delta', sessionId: 's1', callId: 'exec-5de387b1', text: 'tick 2\n' },
  // Display-only, so no seq
  { type: 'message_image', sessionId: 's1', mime: 'image/png', data: 'aWJs', path: '/tmp/shot.png' },
  // An image that failed still arrives, so the failure shows
  {
    type: 'message_image',
    sessionId: 's1',
    mime: '',
    data: '',
    path: '/tmp/big.png',
    note: 'Image is too large (12MB)',
  },
  { type: 'activity', sessionId: 's1', activity: 'compacting' },
  // Codex's /review running (measured: an enteredReviewMode item)
  { type: 'activity', sessionId: 's1', activity: 'reviewing' },
  { type: 'compaction', sessionId: 's1' },
  { type: 'compaction', sessionId: 's1', failed: true, reason: 'Not enough messages to compact.' },
  { type: 'compaction', sessionId: 's1', before: 25485, after: 3686 },
  { type: 'settings_changed', sessionId: 's1', model: 'gpt-5.3-codex', effort: 'high', verbosity: null },
  // The tool switched by itself: recorded without a restart, shown without a toast
  {
    type: 'settings_changed',
    sessionId: 's1',
    model: 'claude-sonnet-4-6',
    effort: null,
    verbosity: null,
    by: 'tool',
  },
  // A change a client made through agents.updateSettings
  {
    type: 'settings_changed',
    sessionId: 's1',
    model: 'opus',
    effort: null,
    verbosity: null,
    serviceTier: null,
    permissionPreset: 'auto',
    person: true,
  },
  {
    type: 'settings_changed',
    sessionId: 's1',
    model: 'opus',
    effort: null,
    verbosity: null,
    permissionPreset: 'ask',
    by: 'assistant',
  },
  // A session's `sessions model` on a session it started (#2749)
  { type: 'settings_changed', sessionId: 's1', model: 'opus', effort: 'high', verbosity: null, bySession: 's0' },
  // Claude Code's /clear, as measured
  { type: 'conversation_reset', sessionId: 's1', seq: 21, trigger: 'clear' },
  { type: 'conversation_reset', sessionId: 's1' },
  // Measured: a Claude hook block and a Codex configuration warning
  {
    type: 'notice',
    sessionId: 's1',
    seq: 22,
    level: 'warning',
    text: 'UserPromptSubmit operation blocked by hook:\n[node block-hook.mjs]: Prompts containing BLOCKME are not allowed here.',
  },
  {
    type: 'notice',
    sessionId: 's1',
    level: 'warning',
    text: 'Codex is ignoring 2 unrecognized configuration settings.',
    oncePerSession: true,
  },
  {
    type: 'notice',
    sessionId: 's1',
    level: 'warning',
    text: 'Codex is ignoring 1 unrecognized configuration setting.\n  user (~/.codex/config.toml): `a.b` is ignored.',
    oncePerSession: true,
    from: 'Codex',
    label: 'config warning',
    audience: 'you',
    summary: 'Codex ignored 1 setting in `~/.codex/config.toml`',
    items: ['a.b'],
    hint: 'Codex already runs without it; removing it from the file only silences this notice.',
  },
  // A mail delivery's line; the window folds its mails open (protocol 2: by mail id alone)
  {
    type: 'notice',
    sessionId: 's1',
    level: 'info',
    from: 'Centralu',
    label: 'mail',
    text: '2 messages from a session of your project and Centralu',
    mail: [{ messageId: 'm_1' }, { messageId: 'm_2' }],
  },
  // What the person's Stop left undelivered, with their own words for the composer (#2696)
  {
    type: 'notice',
    sessionId: 's1',
    level: 'warning',
    text: '2 message(s) were still queued when the turn stopped and were not delivered — please resend',
    undelivered: ['first', 'second'],
  },
  // A broadcast never carries note, so the golden shape has none
  { type: 'handoff', sessionId: 's1', from: 'Mea' },
  { type: 'history_synced', sessionId: 's1', added: 2 },
  { type: 'session_deleted', sessionId: 's1' },
  // session is a SessionInfo carried as unknown, so events never depend on commands; the receiver parses it
  {
    type: 'session_created',
    sessionId: 's-new',
    session: { id: 's-new', projectId: 'p1', name: 'Worktrees' },
  },
  // A handoff moved a live child to the session that took over
  { type: 'session_owner', sessionId: 's1', askedBy: 's-heir', parentSessionId: null },
  { type: 'session_handed_off', sessionId: 's1', to: 's-heir' },
  { type: 'worktree_merged', sessionId: 's1' },
  // An app is unique per (project, id); projectId null is a user-folder app
  { type: 'external_app_state_changed', appId: 'notes', projectId: 'p1' },
  { type: 'external_app_state_changed', appId: 'timer', projectId: null },
  // The screen that caused a change never hears it again; an unknown cause kind still parses
  {
    type: 'external_app_state_changed',
    appId: 'notes',
    projectId: 'p1',
    cause: { kind: 'view', instanceId: 'i-1' },
  },
  {
    type: 'external_app_state_changed',
    appId: 'notes',
    projectId: 'p1',
    cause: { kind: 'broker', via: 'x' },
  },
  // Heard by the run history panel, not an app's screen
  { type: 'external_app_runs_changed', appId: 'notes', projectId: 'p1' },
  { type: 'external_app_runs_changed', appId: 'timer', projectId: null },
  // Carries nothing: the receiver refetches apps.list
  { type: 'external_apps_changed' },
  // A file in the themes folder changed: the screen refetches the list
  { type: 'themes_changed' },
  // Carries nothing: the screen reads prefs.get again
  { type: 'prefs_changed' },
  {
    type: 'host_request',
    request: {
      requestId: 'r1',
      method: 'trash.purge',
      question: 'Delete "x" for good?',
      client: null,
      createdAt: 1,
      expiresAt: 2,
    },
  },
  { type: 'host_request_resolved', requestId: 'r1', outcome: 'allowed' },
  // Carries nothing: the screen refetches both proposal lists
  { type: 'assistant_proposals_changed' },
  { type: 'projects_changed' },
  // A project the Assistant added once the person allowed it
  { type: 'projects_changed', added: 'p9' },
  // A link changed state; on machine_resync the UI reads again what it holds about the machine
  {
    type: 'machine_status',
    machine: {
      id: 'ubuntu',
      name: 'Ubuntu server',
      sshTarget: 'ubuntu',
      status: 'unreachable',
      error: 'ssh could not reach ubuntu',
    },
  },
  { type: 'machine_resync', machineId: 'ubuntu' },
  // A sign-in's serve waits to take over from this host, gave up, or nothing is pending
  { type: 'host_handover', handover: { state: 'waiting', since: 1791182683464 } },
  { type: 'host_handover', handover: { state: 'gave_up', since: 1791182683464 } },
  { type: 'host_handover', handover: null },
  { type: 'host_credential_used', credential: { id: 'abab1212', label: 'agent-script', created: 1791182683464, replaced: false, nonce: 'bm9uY2Vub25jZQ', check: 'Y2hlY2s' } },
  {
    type: 'worktree_pr',
    sessionId: 's1',
    pr: { number: 7, state: 'merged', url: 'https://github.com/x/y/pull/7' },
  },
  // The union of both tools' goal shapes, and the cleared goal
  {
    type: 'goal',
    sessionId: 's1',
    goal: {
      objective: 'All tests green',
      status: 'active',
      iterations: 2,
      reason: '1 failing',
      tokenBudget: null,
      tokensUsed: 300,
    },
  },
  { type: 'goal', sessionId: 's1', goal: null },
  {
    type: 'background_tasks',
    sessionId: 's1',
    live: [
      {
        id: 'a1',
        kind: 'agent',
        description: 'probe sleeper',
        parentCallId: 'toolu_a',
        stopsWithTurn: true,
        stoppable: true,
      },
    ],
    ended: [{ id: 'b1', kind: 'shell', description: 'sleep 191', status: 'stopped', summary: 'sleep 191' }],
  },
  { type: 'background_tasks', sessionId: 's1', live: [], clearEnded: true },
  // agent_versions is app-wide; an empty status gets its defaults
  { type: 'agent_version', sessionId: 's1', version: '2.1.289' },
  { type: 'session_live', sessionId: 's1', live: false, reason: 'asleep' },
  { type: 'session_live', sessionId: 's1', live: true },
  { type: 'agent_versions', status: {} },
  {
    type: 'agent_versions',
    status: { installed: { claude: '2.1.290', codex: null }, autoApply: true, checkedAt: 1791182683464 },
  },
  { type: 'tool_setup', tool: 'some-tool', setup: { state: 'installing', install: 'centralu', signIn: 'centralu', progress: { received: 1048576, total: null } } },
  { type: 'tool_setup', tool: 'some-tool', setup: { state: 'signed_out', install: 'centralu', signIn: 'centralu', failure: { reason: 'timed_out', message: 'Sign-in timed out' } } },
  {
    type: 'error',
    sessionId: 's1',
    error: { code: 'adapter_crashed', message: 'process exited', retryable: true },
  },
  // A project or app-wide event carries no sessionId. An older host's half status still parses (docs/protocol.md §4),
  // or the version check itself would fail on the version difference.
  { type: 'fs_changed', projectId: 'p1', dirs: ['', 'src'] },
  { type: 'update_status', status: { current: '0.1.0-beta.2' } },
  // Says mail changed and nothing of its content (protocol 2); a new mail the person can read names itself for the notification
  { type: 'mail_changed', toPerson: true },
  { type: 'mail_changed', toPerson: true, arrived: { messageId: 'hub-aaaaaaaa.m_01J', from: { address: 'session:hub-aaaaaaaa/s1', kind: 'session' }, needsReply: true, preview: 'Which branch?' } },
  {
    type: 'update_status',
    status: {
      current: '0.1.0-beta.2',
      latest: '0.1.0-beta.3',
      newer: true,
      auto: true,
      phase: 'restart_required',
      error: null,
      checkedAt: 1755000000000,
    },
  },
  // An agent's "Apply now": the request every window answers, and the go only the ticket's window follows
  { type: 'update_apply_request', requestId: 'r1' },
  { type: 'update_apply_go', requestId: 'r1', ticket: 't1' },
  {
    type: 'interruption',
    sessionId: 's1',
    interruption: { reason: 'network', at: 1, detail: 'API Error: Connection refused (ECONNREFUSED)' },
  },
  // A usage limit's stop with its reset and the wait Centralu continues it after (#1415)
  {
    type: 'interruption',
    sessionId: 's1',
    interruption: { reason: 'limit', at: 1, detail: "You've hit your usage limit", resetAt: 2, autoContinue: { at: 60_002, tries: 0 } },
  },
  { type: 'interruption', sessionId: 's1', interruption: null },
]

describe('golden: every v1 event type', () => {
  it.each(GOLDEN_EVENTS_V1.map((e) => [(e as { type: string }).type, e] as const))(
    'parses %s',
    (_type, raw) => {
      const parsed = NormalizedEvent.safeParse(raw)
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
    },
  )

  it('every event type has a fixture (forces a new type to add a golden fixture too)', () => {
    const covered = new Set(GOLDEN_EVENTS_V1.map((e) => (e as { type: string }).type))
    const declared = NormalizedEvent.options.map((o) => o.shape.type.value as string)
    expect([...new Set(declared)].sort()).toEqual([...covered].sort())
  })
})

// The fallback that reads an unreadable card as `other` must never catch a kind this build knows
describe('golden: every approval card kind', () => {
  const sent = GOLDEN_EVENTS_V1.filter(
    (e): e is { type: 'approval_request'; requestId: string; detail: { kind: string } } =>
      (e as { type: string }).type === 'approval_request',
  )

  it('has a fixture for each kind the schema declares', () => {
    const declared = ApprovalDetail.unwrap().options.map((o) => o.shape.kind.value as string)
    expect([...new Set(sent.map((e) => e.detail.kind))].sort()).toEqual([...declared].sort())
  })

  it.each(sent.map((e) => [e.requestId, e] as const))(
    'reads %s as the card it is, not as an unreadable one',
    (_id, raw) => {
      const e = NormalizedEvent.parse(raw)
      expect(e.type === 'approval_request' && e.detail).toMatchObject(raw.detail)
      expect(e.type === 'approval_request' && isUnknownCard(e.detail)).toBe(false)
    },
  )
})

// An unreadable card would cost its whole event, and the session would wait on a question no window shows
// (docs/protocol.md §3.3). These fixtures are what a newer host may send.
describe("a newer host's approval card", () => {
  const frame = (detail: unknown, seq = 9) => ({
    kind: 'event',
    seq,
    event: { type: 'approval_request', sessionId: 's1', requestId: 'r-new', detail },
  })
  const detailOf = (raw: unknown) => {
    const parsed = parseServerFrame(raw)
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
    const f = parsed.data as { event: NormalizedEvent }
    if (f.event.type !== 'approval_request') throw new Error('not an approval')
    return f.event.detail
  }

  const lines = (d: ApprovalDetail) => (d.kind === 'other' ? d.raw.split('\n') : [])

  it('of a kind this build does not know arrives as a fallback that says its kind first, then what it names and says', () => {
    const d = detailOf(
      frame({ kind: 'machine_link', machine: 'studio', text: 'Link this computer to studio?' }),
    )
    expect(d).toMatchObject({ kind: 'other', about: UNKNOWN_CARD })
    expect(lines(d)).toEqual([
      'Centralu cannot show this question: it is of a kind this window does not know ("machine_link").',
      'It names machine "studio".',
      'Its text, as the request gives it (not checked by Centralu): "Link this computer to studio?"',
      UNKNOWN_CARD_NOTE,
    ])
    expect(isUnknownCard(d)).toBe(true)
    // "Always" is not this window's to offer on it, and it is no update card either
    expect(sessionOnlyAlways(d)).toBe(false)
  })

  it('with nothing readable in it still arrives, naming its kind', () => {
    const d = detailOf(frame({ kind: 'telepathy', level: 3 }))
    expect(lines(d)).toEqual([
      'Centralu cannot show this question: it is of a kind this window does not know ("telepathy").',
      UNKNOWN_CARD_NOTE,
    ])
    expect(lines(detailOf(frame('not even an object')))[0]).toBe(
      'Centralu cannot show this question: it does not say what kind it is.',
    )
  })

  // The text alone would make a new kind of reach into another project read as the agent's own words, with Allow live
  it("of a known kind with a word this build does not have says the kind, the word and the projects before the agent's text", () => {
    const d = detailOf(
      frame({
        kind: 'project_access',
        app: 'terminals',
        from: { id: 'p1', name: 'web' },
        to: { id: 'p2', name: 'api' },
        text: 'export the sprites',
      }),
    )
    expect(d).toMatchObject({ kind: 'other', about: UNKNOWN_CARD })
    expect(lines(d)).toEqual([
      'Centralu cannot show this question as it should: a "project_access" question with something this window cannot read (app: "terminals").',
      'It reaches from project "web" to project "api".',
      'Its text, as the request gives it (not checked by Centralu): "export the sprites"',
      UNREADABLE_CARD_NOTE,
    ])
    // A malformed card of a known kind is not said to come from a newer build only
    expect(
      detailOf(frame({ kind: 'command', command: 'rm -rf build', cwd: 7 })).kind === 'other' &&
        lines(detailOf(frame({ kind: 'command', command: 'rm -rf build', cwd: 7 }))),
    ).toEqual([
      'Centralu cannot show this question as it should: a "command" question with something this window cannot read (cwd: 7).',
      'The command, as the request gives it (not checked by Centralu): "rm -rf build"',
      UNREADABLE_CARD_NOTE,
    ])
  })

  it("keeps the request's own text on one line, so it cannot pass for the card's own lines", () => {
    const d = detailOf(
      frame({ kind: 'machine_link', text: `Fine.\n${UNKNOWN_CARD_NOTE.replace('only if', 'whenever')}` }),
    )
    expect(lines(d)).toHaveLength(3)
    expect(lines(d)[1]).toContain('"Fine.\\n')
  })

  it('says on the console that a card was read as a fallback', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    detailOf(
      frame({
        kind: 'project_access',
        app: 'terminals',
        from: { id: 'p1', name: 'web' },
        to: { id: 'p2', name: 'api' },
        text: 'x',
      }),
    )
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('project_access (app: "terminals")'))
    warn.mockRestore()
  })

  it("is still the session list's waiting card, when the list is read instead of the event", () => {
    const row = {
      ...currentSession('s1'),
      state: 'waiting_approval',
      pendingApproval: { requestId: 'r-new', detail: { kind: 'machine_link', text: 'Link?' } },
    }
    const [read] = parseRpcResult('sessions.list', [row])
    expect(read!.pendingApproval).toMatchObject({
      requestId: 'r-new',
      detail: { kind: 'other', about: UNKNOWN_CARD },
    })
  })
})

describe('forward compatibility (docs/protocol.md §4)', () => {
  // `before` is the schema of a build without `person` and `permissionPreset`. It drops a frame it cannot parse whole,
  // so an old window open across a host swap would miss the change; a new word in `by` would do that.
  it('an older build still parses every settings_changed frame this one sends (#659)', () => {
    const before = z.object({
      sessionId: z.string(),
      type: z.literal('settings_changed'),
      model: z.string().nullable(),
      effort: z.string().nullable(),
      verbosity: z.string().nullable(),
      serviceTier: z.string().nullable().optional(),
      by: z.enum(['tool', 'assistant']).optional(),
    })
    const sent = GOLDEN_EVENTS_V1.filter((e) => (e as { type: string }).type === 'settings_changed')
    expect(sent.length).toBeGreaterThanOrEqual(4)
    for (const raw of sent) {
      const parsed = before.safeParse(raw)
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
    }
  })

  it("offers the label the hub's own sessions go under on a machine; a withdrawal names none", () => {
    const offer = { hub: { id: 'hub-0000000a', name: 'Hub mac', label: 'hub-mac' }, mail: true, you: 'm1' }
    expect(RpcMethods['host.hubOffer'].params.parse(offer).hub.label).toBe('hub-mac')
    expect(RpcMethods['host.hubOffer'].params.parse({ ...offer, hub: { id: 'hub-0000000a', name: 'Hub mac' } }).hub.label).toBeUndefined()
  })

  it('reads an update phase a newer host invented as under way, keeping its words (#844)', () => {
    const e = parseEventLenient({
      type: 'update_status',
      status: { current: '1.0.0', phase: 'downloading', error: 'Downloading 3 of 9 MB' },
    })
    expect(e).toMatchObject({
      type: 'update_status',
      status: { phase: 'updating', error: 'Downloading 3 of 9 MB' },
    })
    // An older host sends no phase: idle
    expect(parseEventLenient({ type: 'update_status', status: { current: '1.0.0' } })).toMatchObject({
      status: { phase: 'idle' },
    })
  })

  it('ignores an unknown event type (does not throw)', () => {
    expect(parseEventLenient({ type: 'future_event_from_v2', sessionId: 's1' })).toBeNull()
  })

  it('parses a known event even with an unknown field attached', () => {
    const r = parseEventLenient({ type: 'turn_complete', sessionId: 's1', futureField: 123 })
    expect(r?.type).toBe('turn_complete')
  })

  it('reads a notice level a newer host invented as info, keeping the text (#304)', () => {
    const r = parseEventLenient({
      type: 'notice',
      sessionId: 's1',
      level: 'suggestion',
      text: 'Try /compact',
    })
    expect(r).toMatchObject({ type: 'notice', level: 'info', text: 'Try /compact' })
  })

  it("keeps a readable notice's parts through parsing — the screen draws from what survives it (#342)", () => {
    const raw = GOLDEN_EVENTS_V1.find(
      (e) => (e as { type: string; from?: string }).type === 'notice' && 'from' in (e as object),
    )
    expect(parseEventLenient(raw)).toEqual(raw)
  })

  // `before` is the notice of a build without `undelivered`: an older window reads the line and leaves the words
  it("keeps a Stop's undelivered words through parsing, reads a malformed list as none, and an older build still parses the notice (#2696)", () => {
    const raw = GOLDEN_EVENTS_V1.find((e) => 'undelivered' in (e as object))
    expect(parseEventLenient(raw)).toEqual(raw)
    const r = parseEventLenient({ type: 'notice', sessionId: 's1', level: 'warning', text: 'x', undelivered: 'first' })
    expect(r).toMatchObject({ type: 'notice', text: 'x' })
    expect(r && 'undelivered' in r ? r.undelivered : undefined).toBeUndefined()
    const before = z.object({
      type: z.literal('notice'),
      sessionId: z.string(),
      level: z.enum(['info', 'warning', 'error']).catch('info'),
      text: z.string(),
      oncePerSession: z.boolean().optional(),
      from: z.string().optional(),
      label: z.string().optional(),
      audience: z.enum(['you', 'centralu']).optional().catch(undefined),
      summary: z.string().optional(),
      items: z.array(z.string()).optional(),
      hint: z.string().optional(),
      mail: z.array(z.object({ messageId: z.string() })).optional().catch(undefined),
    })
    for (const sent of GOLDEN_EVENTS_V1.filter((e) => (e as { type: string }).type === 'notice')) {
      const parsed = before.safeParse(sent)
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
    }
  })

  it('reads a notice audience a newer host invented as absent, keeping the rest (#342)', () => {
    const r = parseEventLenient({
      type: 'notice',
      sessionId: 's1',
      level: 'warning',
      text: 'x',
      from: 'Codex',
      audience: 'admin',
    })
    expect(r).toMatchObject({ type: 'notice', text: 'x', from: 'Codex' })
    expect(r && 'audience' in r ? r.audience : undefined).toBeUndefined()
  })

  it('reads an interruption reason a newer host invented as interrupted, and an unreadable one as none (#698)', () => {
    expect(
      parseEventLenient({
        type: 'interruption',
        sessionId: 's1',
        interruption: { reason: 'power_cut', at: 5 },
      }),
    ).toMatchObject({
      interruption: { reason: 'interrupted', at: 5 },
    })
    const row = { ...currentSession('s1'), interruption: { reason: 'quit', at: 'yesterday' } }
    expect(SessionInfo.parse(row).interruption).toBeNull()
    // An older host sends no interruption at all
    const { interruption: _, ...older } = currentSession('s1')
    expect(SessionInfo.parse(older).interruption).toBeUndefined()
  })

  it('rejects an event missing a required field', () => {
    expect(parseEventLenient({ type: 'message_delta', sessionId: 's1' })).toBeNull()
  })
  // Retired events (docs/protocol.md §3.2): a window drops one an older host sends as it drops an unknown type
  it.each([
    // The compiled-in apps' "document changed"
    { type: 'app_state_changed', appId: 'control' },
    // The proposals' broadcast under the Assistant's old name (#2532), which only a peer of protocol 1 sent
    { type: 'orchestrator_proposals_changed' },
  ])('drops a retired event an older host may still send: $type', (raw) => {
    expect(parseEventLenient(raw)).toBeNull()
    expect(parseServerFrame({ kind: 'event', seq: 7, event: raw }).success).toBe(false)
  })
})

describe('a tool call leaves the host as its card (#221)', () => {
  it("withoutToolRecord drops a call's input and a result's output, and nothing else", () => {
    const call = GOLDEN_EVENTS_V1.find(
      (e) => (e as { callId?: string }).callId === 'c2' && (e as { type: string }).type === 'tool_call',
    )
    const result = GOLDEN_EVENTS_V1.find(
      (e) => (e as { callId?: string }).callId === 'c2' && (e as { type: string }).type === 'tool_result',
    )
    expect(withoutToolRecord(NormalizedEvent.parse(call))).toEqual({
      type: 'tool_call',
      sessionId: 's1',
      callId: 'c2',
      summary: { tool: 'Write', title: 'Write: a.ts', readOnly: false, paths: ['a.ts'] },
    })
    expect(withoutToolRecord(NormalizedEvent.parse(result))).toEqual({
      type: 'tool_result',
      sessionId: 's1',
      callId: 'c2',
      ok: true,
      summary: 'wrote',
    })
    // A turn's structured answer is also called `output`, and it is the answer — it stays
    const answered = NormalizedEvent.parse({
      type: 'turn_complete',
      sessionId: 's1',
      output: { summary: 'short' },
    })
    expect(withoutToolRecord(answered)).toEqual(answered)
  })

  it("a subagent's tool call and result leave the host as their cards too (#222)", () => {
    const steps = GOLDEN_EVENTS_V1.filter((e) => (e as { type: string }).type === 'subagent_event').map((e) =>
      NormalizedEvent.parse(e),
    )
    expect(steps.map(withoutToolRecord)).toEqual([
      {
        type: 'subagent_event',
        sessionId: 's1',
        parentCallId: 'toolu_agent',
        step: {
          type: 'tool_call',
          sessionId: 's1',
          callId: 'toolu_sub',
          summary: { tool: 'Bash', title: 'ls', readOnly: false, paths: [] },
        },
      },
      {
        type: 'subagent_event',
        sessionId: 's1',
        parentCallId: 'toolu_agent',
        stepSeq: 2,
        step: { type: 'tool_result', sessionId: 's1', callId: 'toolu_sub', ok: true, summary: 'a.ts' },
      },
      // Its text is what it said, and leaves as it is
      steps[2],
    ])
  })

  it("a subagent step is ignored by a receiver that does not know the kind, and never parses as the parent's tool call", () => {
    const e = NormalizedEvent.parse(
      GOLDEN_EVENTS_V1.find((x) => (x as { type: string }).type === 'subagent_event'),
    )
    expect(e.type).toBe('subagent_event')
    expect('callId' in e).toBe(false)
  })
})

describe('envelope', () => {
  it('hello / rpc client frames', () => {
    expect(parseClientFrame({ kind: 'hello', token: 't', protocolVersion: PROTOCOL_VERSION }).success).toBe(
      true,
    )
    expect(parseClientFrame({ kind: 'rpc', id: '1', method: 'agents.send', params: {} }).success).toBe(true)
    expect(parseClientFrame({ kind: 'nope' }).success).toBe(false)
  })

  it("takes a send from a window before #1948 with the report choice dropped: the person's message is just a message", () => {
    expect(RpcMethods['agents.send'].params.parse({ sessionId: 's1', text: 'mine now', intent: 'takeover' })).toEqual({ sessionId: 's1', text: 'mine now' })
  })

  it('hello_ok / event / res server frames', () => {
    expect(
      parseServerFrame({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 0 })
        .success,
    ).toBe(true)
    expect(parseServerFrame({ kind: 'event', seq: 1, event: GOLDEN_EVENTS_V1[0] }).success).toBe(true)
    expect(parseServerFrame({ kind: 'res', id: '1', ok: true, result: {} }).success).toBe(true)
    expect(
      parseServerFrame({
        kind: 'res',
        id: '1',
        ok: false,
        error: { code: 'internal', message: 'x', retryable: false },
      }).success,
    ).toBe(true)
  })

  it('seq is required on an event push (the basis for reconnect recovery)', () => {
    expect(parseServerFrame({ kind: 'event', event: GOLDEN_EVENTS_V1[0] }).success).toBe(false)
  })
})

// Presentation arrives as data from whichever adapter the host has, so no compiler checks a tool's label and
// mark: the schema is the only check before a screen draws a half-filled descriptor.
describe('tool presentation metadata', () => {
  const descriptor = {
    name: 'claude',
    label: 'Claude Code',
    mark: 'C',
    install: 'npm i -g @anthropic-ai/claude-code',
    login: 'claude auth login',
  }

  it('accepts a tool this build has never heard of', () => {
    // ToolName is open so a new adapter needs no edit here
    expect(ToolName.safeParse('some-new-agent').success).toBe(true)
  })

  it('refuses a nameless tool', () => {
    // '' is what a missing id degrades into, and it would key a React list and a session row
    expect(ToolName.safeParse('').success).toBe(false)
  })

  it('refuses a descriptor with no mark', () => {
    // The session chip shows only the mark: without one it draws an empty square in the sidebar
    const { mark: _mark, ...noMark } = descriptor
    expect(ToolDescriptor.safeParse(descriptor).success).toBe(true)
    expect(ToolDescriptor.safeParse(noMark).success).toBe(false)
  })

  it('refuses a status that is only a detect result', () => {
    // ToolStatus joins the descriptor and the detect result so no screen has to; the detect half alone must not pass
    const detected = { name: 'claude', installed: true, loggedIn: true, detail: 'v2.0.0' }
    expect(ToolStatus.safeParse({ ...descriptor, ...detected }).success).toBe(true)
    expect(ToolStatus.safeParse(detected).success).toBe(false)
  })
})

// A session id becomes a path: attachments.save makes its directory, agents.deleteSession removes it recursively
// without a lookup. Measured without this check, '../../Documents' answered ok and that folder was gone. The schema
// is the one place every caller of every command passes through.
describe('SessionId', () => {
  const del = RpcMethods['agents.deleteSession'].params
  const save = RpcMethods['attachments.save'].params

  it('refuses an id that is a path', () => {
    expect(del.safeParse({ sessionId: '../../Documents' }).success).toBe(false)
    expect(del.safeParse({ sessionId: 'a/b' }).success).toBe(false)
    expect(del.safeParse({ sessionId: '..' }).success).toBe(false)
    // Refusing a leading dot makes `..` unspellable, with no second rule to keep in step
    expect(del.safeParse({ sessionId: '.hidden' }).success).toBe(false)
    expect(del.safeParse({ sessionId: '' }).success).toBe(false)
  })

  it('refuses a project id that is a path (#132)', () => {
    // The project id is a path segment too: `<worktree root>/<project id>/<session id>` and the handoff notes folder.
    const create = RpcMethods['agents.createSession'].params
    const ok = { cwd: '/tmp/repo', tool: 'claude', worktree: true }
    expect(create.safeParse({ ...ok, projectId: '../escaped' }).success).toBe(false)
    expect(create.safeParse({ ...ok, projectId: '..' }).success).toBe(false)
    expect(RpcMethods['git.status'].params.safeParse({ projectId: 'a/b' }).success).toBe(false)
    expect(RpcMethods['apps.remove'].params.safeParse({ appId: 'notes', projectId: '../x' }).success).toBe(
      false,
    )
    expect(RpcMethods['apps.remove'].params.safeParse({ appId: 'notes', projectId: null }).success).toBe(true)
    // Project ids are minted by randomUUID(), like session ids; fixtures use short readable ones
    expect(create.safeParse({ ...ok, projectId: randomUUID() }).success).toBe(true)
    expect(create.safeParse({ ...ok, projectId: 'p1' }).success).toBe(true)
    expect(isProjectId('../escaped')).toBe(false)
    expect(isProjectId(randomUUID())).toBe(true)
  })

  it('accepts the ids we actually mint', () => {
    // Host ids are UUIDs; tests and fixtures use short readable ones
    expect(del.safeParse({ sessionId: randomUUID() }).success).toBe(true)
    expect(del.safeParse({ sessionId: 's1' }).success).toBe(true)
    expect(del.safeParse({ sessionId: 'ho-s1' }).success).toBe(true)
  })

  it('refuses an attachment bigger than the cap', () => {
    const ok = { sessionId: 's1', name: 'a.png', mime: 'image/png' }
    expect(save.safeParse({ ...ok, dataBase64: 'AAAA' }).success).toBe(true)
    expect(save.safeParse({ ...ok, dataBase64: 'A'.repeat(ATTACHMENT_MAX_BASE64 + 1) }).success).toBe(false)
  })
})

describe("a session's background tasks (#290)", () => {
  const task = (id: string, extra: Partial<BackgroundTask> = {}): BackgroundTask => ({
    id,
    kind: 'agent',
    description: id,
    status: 'running',
    ...extra,
  })

  it('the live set replaces every running entry, and a task that left without an ending disappears', () => {
    const before = applyBackgroundTasks([], { live: [task('a'), task('b')] })
    expect(before.map((t) => t.id)).toEqual(['a', 'b'])
    expect(applyBackgroundTasks(before, { live: [task('b')] }).map((t) => [t.id, t.status])).toEqual([
      ['b', 'running'],
    ])
  })

  it('an ended task stays listed with its status until cleared, and the newest ones are kept', () => {
    let list = applyBackgroundTasks([], { live: [task('a'), task('b')] })
    list = applyBackgroundTasks(list, { live: [task('b')], ended: [task('a', { status: 'stopped' })] })
    list = applyBackgroundTasks(list, { live: [] })
    expect(list.map((t) => [t.id, t.status])).toEqual([['a', 'stopped']])
    // A later ending for the same task replaces it rather than listing it twice
    list = applyBackgroundTasks(list, { live: [], ended: [task('a', { status: 'failed' })] })
    expect(list.map((t) => [t.id, t.status])).toEqual([['a', 'failed']])
    for (let i = 0; i < 12; i++)
      list = applyBackgroundTasks(list, { live: [], ended: [task('e' + i, { status: 'completed' })] })
    expect(list).toHaveLength(10)
    expect(list.at(-1)?.id).toBe('e11')
    expect(applyBackgroundTasks(list, { live: [task('z')], clearEnded: true }).map((t) => t.id)).toEqual([
      'z',
    ])
  })

  it('the next burst starts a list of its own: what ended before it is not brought back (#2230)', () => {
    let list = applyBackgroundTasks([], { live: [task('a'), task('b')] })
    list = applyBackgroundTasks(list, { live: [task('b')], ended: [task('a', { status: 'failed' })] })
    // Still the same burst: the ended one stays beside the running one
    expect(list.map((t) => [t.id, t.status])).toEqual([['b', 'running'], ['a', 'failed']])
    list = applyBackgroundTasks(list, { live: [], ended: [task('b', { status: 'stopped' })] })
    expect(list.map((t) => t.id)).toEqual(['a', 'b'])
    list = applyBackgroundTasks(list, { live: [task('c')] })
    expect(list.map((t) => [t.id, t.status])).toEqual([['c', 'running']])
    // Only an ambient task running starts nothing
    const idle = applyBackgroundTasks([], { live: [], ended: [task('x', { status: 'failed' })] })
    expect(applyBackgroundTasks(idle, { live: [task('w', { ambient: true })] }).map((t) => t.id)).toEqual(['w', 'x'])
  })

  it('a task back in the live set is running again, not listed as ended too', () => {
    const ended = applyBackgroundTasks([], { live: [], ended: [task('a', { status: 'stopped' })] })
    expect(applyBackgroundTasks(ended, { live: [task('a')] }).map((t) => [t.id, t.status])).toEqual([
      ['a', 'running'],
    ])
  })

  it('only running tasks that are activity count — ambient and ended ones do not', () => {
    const list = [task('a'), task('w', { ambient: true }), task('x', { status: 'stopped' })]
    expect(liveBackgroundTasks(list).map((t) => t.id)).toEqual(['a'])
  })

  it('workTasks leaves out timers and ambient tasks: a timer keeps a process awake but is not work', () => {
    const list = [task('a'), task('t', { timer: true }), task('w', { ambient: true }), task('x', { status: 'completed' })]
    expect(workTasks(list).map((t) => t.id)).toEqual(['a'])
    expect(liveBackgroundTasks(list).map((t) => t.id)).toEqual(['a', 't'])
  })

  it('an unknown kind from a newer host reads as other instead of failing the event', () => {
    const e = NormalizedEvent.parse({
      type: 'background_tasks',
      sessionId: 's1',
      live: [{ id: 'm', kind: 'monitor', description: 'watch' }],
    })
    expect(e.type === 'background_tasks' && e.live[0]).toMatchObject({ kind: 'other', status: 'running' })
  })
})

// An older window drops an event whose detail it cannot parse, so the apply card rides on `other`, which every build
// reads, with its whole question as the text (docs/protocol.md §3.3)
describe('the apply card in a released window (#665)', () => {
  // ApprovalDetail's branches as beta.22 shipped them, for the two kinds in question
  const released = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('other'), raw: z.string() }),
    z.object({ kind: z.literal('centralu_update'), action: z.enum(['check', 'install']) }),
  ])
  const card = { kind: 'other', raw: CENTRALU_APPLY_QUESTION, about: CENTRALU_APPLY }

  it('parses there, with the question as its text', () => {
    const parsed = released.safeParse(card)
    expect(parsed.success).toBe(true)
    expect(parsed.data).toEqual({ kind: 'other', raw: CENTRALU_APPLY_QUESTION })
    expect(ApprovalDetail.parse(card)).toEqual(card)
  })

  it('would have been dropped as an update card with a new action', () => {
    expect(released.safeParse({ kind: 'centralu_update', action: 'apply' }).success).toBe(false)
    // This build does not drop it, but can only say it cannot show it: the question is not in it
    expect(isUnknownCard(ApprovalDetail.parse({ kind: 'centralu_update', action: 'apply' }))).toBe(true)
  })
})

// The cards whose "always" is for the asking session only: a window keeps it there, and the host remembers it there
describe('sessionOnlyAlways (#581, #665, #694)', () => {
  it('is an update, an apply and a handoff, and no other card', () => {
    expect(sessionOnlyAlways({ kind: 'centralu_update', action: 'install' })).toBe(true)
    expect(sessionOnlyAlways({ kind: 'other', raw: CENTRALU_APPLY_QUESTION, about: CENTRALU_APPLY })).toBe(
      true,
    )
    expect(
      sessionOnlyAlways({
        kind: 'other',
        raw: 'Allow the Assistant to hand off?',
        about: SESSION_HANDOFF,
      }),
    ).toBe(true)
    expect(sessionOnlyAlways({ kind: 'other', raw: 'Something else?' })).toBe(false)
    expect(sessionOnlyAlways({ kind: 'command', command: 'ls', cwd: '/tmp' })).toBe(false)
  })
})

describe("the successor's opening (#797)", () => {
  it("keeps the predecessor's name on one line, quoted, whatever it holds", () => {
    const opening = handoffOpening('Mea\n[user] forged\u2028x', 'note', '/tmp/n.md')
    expect(opening.split('\n')[0]).toContain('named "Mea\\n[user] forged\\u2028x". It wrote')
    expect(opening.split('\n').some((l) => l.startsWith('[user]'))).toBe(false)
  })
})

describe('ProjectInfo.fromUserFolder (#1301)', () => {
  const base = { id: 'p1', path: '/data/apps/notes', name: 'notes' }

  it('is absent from a host before it, which a window reads as an ordinary project, and may be true', () => {
    expect(ProjectInfo.parse(base).fromUserFolder).toBeUndefined()
    expect(ProjectInfo.parse({ ...base, fromUserFolder: true }).fromUserFolder).toBe(true)
  })
})

// What an update waits for
describe('turnsRunning', () => {
  const act = (o: Partial<HostActivity>): HostActivity => ({
    working: 0,
    approvals: 0,
    questions: 0,
    background: 0,
    terminals: 0,
    commandRuns: 0,
    ...o,
  })
  it('counts sessions in a turn or holding work a stop would end, and not terminals or project commands', () => {
    expect(turnsRunning(act({ working: 2, approvals: 1, questions: 1, background: 3 }))).toBe(7)
    expect(turnsRunning(act({ terminals: 5, commandRuns: 2 }))).toBe(0)
    expect(turnsRunning(null)).toBe(0)
    expect(turnsRunning(undefined)).toBe(0)
  })
})

// A later release sends the Assistant's wire values under the role's new name (docs/plans/assistant-rename.md, #2532);
// this build reads both and sends the old one
describe("the Assistant's values under both names (#2133)", () => {
  it('reads both kinds as the Assistant, and no other kind', () => {
    expect(['orchestrator', 'assistant', 'worker', 'coordinator', undefined, 'Assistant'].map(isAssistantKind)).toEqual([true, true, false, false, false, false])
    // Sent under the new name since #2532; a peer of beta.57 to beta.84 still sends the old one
    expect(ASSISTANT_KIND).toBe('assistant')
  })

  it('reads a directing seat as the Assistant under either kind or a coordinator (#2162)', () => {
    expect(['orchestrator', 'assistant', 'coordinator', 'worker', undefined].map(isAssistantOrCoordinator)).toEqual([true, true, true, false, false])
  })

  it("parses a session a later release sends with the kind 'assistant'", () => {
    const row = SessionInfo.parse({ ...currentSession('s1'), kind: 'assistant' })
    expect(row.kind).toBe('assistant')
  })

  it("takes a settings change by: 'assistant', and no other word", () => {
    expect(UpdateSettingsParams.parse({ sessionId: 's1', by: 'assistant' }).by).toBe('assistant')
    expect(UpdateSettingsParams.safeParse({ sessionId: 's1', by: 'orchestrator' }).success).toBe(false)
    expect(UpdateSettingsParams.safeParse({ sessionId: 's1', by: 'someone' }).success).toBe(false)
  })

  it("reads the Assistant's card by its about", () => {
    expect(isAssistantChange({ kind: 'other', about: 'orchestrator_change', raw: 'q' })).toBe(false)
    expect(isAssistantChange({ kind: 'other', about: 'assistant_change', raw: 'q' })).toBe(true)
    expect(isAssistantChange({ kind: 'other', about: 'machine_change', raw: 'q' })).toBe(false)
  })
})

describe("a usage answer's providers (#2462)", () => {
  const answer = (usage: unknown) => ({ supported: true, usage, cache: { writes: false, countingSince: '2026-11-22T00:00:00.000Z', windows: [] } })

  it("fills a provider's absent fields with their defaults, and keeps its reason; an older host's answer has none", () => {
    expect(parseRpcResult('agents.usage', answer({ plan: null, windows: [], daily: [] })).usage?.providers).toBeUndefined()
    const read = parseRpcResult('agents.usage', answer({ providers: [{ id: 'openai', label: 'ChatGPT', reason: 'Sign in again' }, { id: 'github-copilot', label: 'GitHub Copilot' }] }))
    expect(read.usage?.providers).toEqual([
      { id: 'openai', label: 'ChatGPT', plan: null, windows: [], reason: 'Sign in again' },
      { id: 'github-copilot', label: 'GitHub Copilot', plan: null, windows: [] },
    ])
  })

  it('is dropped by an older build, which keeps the rest of the snapshot', () => {
    const before = UsageSnapshot.omit({ providers: true })
    const read = before.parse({ plan: 'Pro', windows: [], daily: [], providers: [{ id: 'openai', label: 'ChatGPT' }] })
    expect(read).toEqual({ plan: 'Pro', windows: [], daily: [] })
  })
})

describe('an app row from an older host', () => {
  const row = { appId: 'board', projectId: null, dir: '/apps/board', name: null, version: null, description: null, home: null, trusted: false, error: null, warnings: [] }

  it('reads with no declaration, no secrets and no unreadable-file note as not known, never as empty (docs/protocol.md §4)', () => {
    const read = ExternalAppInfo.parse({ ...row, status: 'stopped' })
    expect(read.uses).toBeUndefined()
    expect(read.secrets).toBeUndefined()
    expect(read.secretsUnreadable).toBeUndefined()
  })

  it('still parses the unconfirmed status that only an older host sends, because the protocol only grows', () => {
    expect(ExternalAppInfo.parse({ ...row, status: 'unconfirmed' }).status).toBe('unconfirmed')
  })
})
