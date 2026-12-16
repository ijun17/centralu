# Domain model

The one glossary: the words code, documents and screens use. A term's "not" words are the ones to avoid.

## 1. Glossary

### 1.1 Projects and sessions

- **Project**: a folder registered with Centralu, git or not (`ProjectInfo`; not workspace, repo).
- **Trusted project**: a project the person said yes to, so its apps run and its repository settings apply ([apps/trust-lifecycle-calls.md](apps/trust-lifecycle-calls.md#trust)).
- **Session**: one conversation with one agent tool, with its own state, model, permission preset and, when live, process (`SessionInfo`; not chat, thread, agent).
- **Agent tool**: the CLI a session runs, such as Claude Code or Codex (`ToolName`; not model, provider).
- **Project default tool**: the tool a new session in the project starts on when none is named, moved only by the person's pick in their own window (`projects.default_tool`).
- **Adapter**: the module that wraps one agent tool in the common contract and turns its output into normalized events (`AgentAdapter`; not driver).
- **Session kind**: what a session is created as: `worker`, `assistant` or `coordinator`, which no session has any more (`SessionKind`).
- **Report**: one HTML file an agent writes for the person under `~/Centralu/reports/`, shown isolated (`ReportEntry`; not artifact).
- **Assistant**: the one session of the whole app, in no project, that sees and directs every session.
- **Ordinary session**: a `worker` in a project that is not an app's agent or an old builder (`isOrdinary`).
- **Worktree session**: a session working in a git worktree of its own, apart from its project's folder (`SessionInfo.worktree`; not branch session).
- **Old builder**: a session an earlier build made to build one app, read only so it is never taken for an app's agent (`wasBuilder`).
- **App-agent session**: a session an app started with `run_agent`, a role read off its `appId` and never stored (`isAppAgent`).
- **Delegated session**: a session another session gave a task by mail with `kind: "ask"`, with no mark of its own (not delegate).
- **Started agent**: a session another session started with `sessions create_sub`, marked with `askedBy`.
- **Level**: a session's height in its project's sidebar, fixed when it is made (not depth).
- **Star**: the person's mark that keeps a session on top of its project's list and out of the archive (not pin).
- **Role**: which of Centralu's own tools a session's agent gets and what it may do to which session, `assistant` or `session` (`roleOf`; not tool profile, seat).
- **Short id**: the first 8 characters of a session's UUID, `<machine>.<short id>` on another machine (`shortId`).
- **Permission preset**: how much the agent may do without asking, `ask` or `auto` (`PermissionPreset`; not mode).
- **Live**: whether the session has a process now (`SessionInfo.live`; not hidden).
- **Asleep**: not live because the host ended an idle session's process or nothing has woken it since a restart (not dormant, suspended, hibernated).
- **Session archive**: where a finished or put-away session is kept until the person deletes it for good (not trash, recycle bin, bin).
- **Imported session**: a session continued from a conversation the tool started outside Centralu (`SessionInfo.importedFrom`).
- **Handoff**: a fresh successor session taking over from a predecessor through a note ([agent-host/assistant/handoff.md](agent-host/assistant/handoff.md)).
- **Switch tool**: keeping the session and swapping the agent tool under it, which starts a new thread (`agents.switchTool`).
- **Goal**: an objective set on a session and judged by the tool, live only (`SessionGoal`).
- **Background task**: work the agent left running inside its own process, such as a subagent or a shell, live only (`BackgroundTask`).

### 1.2 The conversation

- **Turn**: one run of the agent, from a message to `turn_complete`.
- **Interruption**: why the last turn did not run to its end when nobody here chose to stop it, independent of state (`SessionInfo.interruption`; not stopped, stalled).
- **Turn stop**: why the last turn stopped and what the person can do, derived from the state and the interruption and never stored (`turnStop`).
- **Normalized event**: what an adapter turns the tool's output into, the one stream the UI and the store read (`NormalizedEvent`).
- **Message**: one stored row of a conversation, numbered by `seq` within its session (`StoredMessage`).
- **Tool call / tool result**: the agent using a tool and what came back, paired by `callId` and drawn as one tool card.
- **Subagent step**: a step of a subagent the agent launched, hung off the launching tool call and outside the conversation's numbering.
- **Approval**: a pending yes/no on something the agent wants to do, at most one per session (`pendingApproval`; not permission request).
- **Approval detail**: what an approval asks about (`ApprovalDetail`).
- **Approval rule**: a remembered "always allow" for commands, scoped to a session or a project (`ApprovalRule`; not allowlist).
- **Question**: a choice the agent asks the person to make, of which any number may wait (`Question`; not prompt).
- **Unread**: whether there is content past what the person last saw (`lastReadSeq`), independent of state.

### 1.3 Apps

- **App**: a small MCP server with optional views, identified by project and id: a person uses its views, agents call its tools ([apps/](apps/README.md); not plugin, extension, mod).
- **Manifest**: `centralu.app.json`, the file that makes a folder an app.
- **Root app**: a project whose own folder has the manifest at its root, so the project is the app (not app project).
- **Project app**: an app in `<project>/.centralu/apps/<id>/`, which runs only in a trusted project.
- **User-folder app**: an app in `<data>/apps/<id>/`, with no project (not global app).
- **Off on this computer**: a project app the person turned off on one computer because another computer runs it (not disabled).
- **Reaching an app**: a session uses any app `app find` shows it, with no attach step (not attach, install).
- **App status**: derived each time, never stored (`ExternalAppStatus`).
- **View**: an app's screen, an MCP Apps `ui://` resource; an open one is a **view instance** (not iframe).
- **Inline view**: a view opened under the tool card of the call that produced it.
- **Pinned view**: the view the manifest's `home` tool opens in the app's screen (not home page).
- **App panel**: an app placed on the grid, with its own view instance and a span (not widget).
- **Span**: how many grid cells, columns by rows, an app panel takes (`GridSpan`; not size).
- **App run**: one recorded call of an app's tool or of the broker, chained by `parentRunId` (`AppRun`; not invocation).
- **Broker**: the MCP server the host offers an app to ask Centralu for things, such as `run_agent`.
- **Capability**: what an app may ask the broker for, declared in the manifest's `uses` and granted by the person once per app (not permission).
- **App secret**: a value an app's manifest names, kept on this machine and never in the store.
- **App version**: a kept copy of an app outside git, or a project app's git history.
- **App guide**: Centralu's guide to building an app (`app guide`), not a guide to one app.

### 1.4 Screens

- **Focus view**: the main layout, the sidebar plus one session.
- **Inbox**: everything waiting on the person, across projects.
- **Grid**: several session and app panels at once.
- **Project screen**: a project's page of panels the person added, plus git.
- **Workspace**: the UI's own state as one snapshot, saved on every change and restored at start.

### 1.5 Processes and builds

- **Window**: the Tauri shell and the webview showing the React UI (not client).
- **Host**: the Node process that owns sessions, the store and apps, one per data folder (not server, backend).
- **Store**: the host's SQLite database, which only the host writes.
- **Data folder**: `~/.centralu`, or the folder `CC_DATA_DIR` names (`chooseDataDir`).
- **Keeper**: the `centralu-keeper` executable of macOS release builds that starts and supervises the host and owns the front door (not daemon).
- **Front door**: the keeper's one loopback port and token, relaying to the current host (not proxy).
- **Per-build copy**: `<data>/hosts/<build>/`, the copy of a build's host that a keeper runs.
- **Drain**: refusing new calls and giving running ones time to end before a stop.
- **Stop / stop for an update**: how a host leaves; a stop for an update also lists the work the next host continues.
- **Codex bridge**: a small Node MCP server that `codex app-server` starts for a session to reach Centralu's tools and apps.
- **`centralu serve`**: the npm launcher that runs a host headless, with no window and no keeper.
- **Stream epoch**: a random id per host life; a client that sees it change resyncs instead of replaying.
- **Machine**: a computer running its own host, linked to the others host to host (`MachineInfo`; not remote, server).
- **Hub**: the host a window is attached to, which routes the window's calls to the machines it links.

### 1.6 Words that mean two things

- **Handoff**: a session handing its work to a successor; open views passed to the next host are the **view handover**.
- **Capability**: what an agent tool supports (`AdapterCapabilities`), or what an app may ask the broker for.
- **Commands**: the slash commands a tool offers, or a project's saved commands, run as **command runs**.
- **Sidecar**: only a host the Tauri shell started directly; under a keeper the host is the keeper's child.
- **`@cc`, `CC_*`**: the package scope and environment prefix, from the project's earlier name.

## 2. Stored tables

Every table of the store, by concept; `schema-doc.test.ts` fails while one is missing. Columns: [generated/schema.md](generated/schema.md).

### 2.1 Projects and sessions

Where it is stored:

- `projects`
- `sessions`
- `command_cache`

### 2.2 The conversation and decisions

Where it is stored:

- `messages`
- `messages_fts`
- `subagent_messages`
- `approval_rules`
- `project_consents`
- `agent_start_requests`
- `usage_readings`
- `usage_buckets`
- `report_links`
- `usage_local_totals`

### 2.3 Apps

Where it is stored:

- `app_runs`
- `app_run_records`
- `app_run_messages`
- `app_run_subagent_messages`
- `app_run_failures`
- `app_permissions`
- `app_settings`

### 2.4 Layout, history and usage

Where it is stored:

- `grid_layout`
- `workspace`
- `commit_sessions`

### 2.5 The mailbox

What mail is: [agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Mail".

Where it is stored:

- `mail`
- `mail_recipients`
- `mail_turns`
- `mail_numbers`
- `mail_watches`

### 2.6 Machines

Where it is stored:

- `linked_machines`
- `machine_headers`
- `machine_ask_consents`

## 3. Session state

Every change of state goes through the transition table in `packages/protocol/src/session-state.ts`, and the host runs the same rules on its copy (`core/session/state-parity.test.ts`).

- The UI never works out a session's state with conditions of its own.
- An approval or question request applies in any state: it is a fact the host received, not an inference.
