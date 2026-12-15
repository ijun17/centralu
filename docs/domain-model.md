# Domain model

The words Centralu's code, documents and screens use, what each one means, how the things they name relate, and
where each is defined and stored. Read this before the other design documents when a name is unfamiliar.

Based on the model drawn by GyuHo123 in [#411](https://github.com/ijun17/centralu/issues/411), checked against the
code on `main` and brought up to date (2026-10-06).

There are two layers:

| Layer | What | Kept how |
|---|---|---|
| Concepts (this document) | Vocabulary, relationships, the session state machine, the process tree, the main flows | By hand, in the same PR as the code that changes a concept |
| Schema ([generated/schema.md](generated/schema.md)) | Every table and column of the store, with keys and the migration step that added it | Generated from a real store by `pnpm docs:schema`; a test fails when it is stale |

This document stays at the level of concepts: no column lists. Two tests hold the layers together
(`packages/agent-host/src/dev-services/schema-doc.test.ts`): the generated file must match what the migrations
produce, and every table in the store must be named in one of the **Where it is stored** lists below.

Diagrams are UML in Mermaid. `<<kind>>` marks what a session is created as; `<<role>>` marks something a session
**is by its relationships**, read off them each time. Paths are relative to the repository root.

## 1. Glossary

### 1.1 Projects and sessions

| Term | Meaning | Defined in | Avoid |
|---|---|---|---|
| Project | A folder registered with Centralu. Sessions, rules, consents, apps, saved commands and commit attribution hang off it. It need not be a git repository | `ProjectInfo`, `packages/protocol/src/commands/projects.ts` | workspace, repo |
| Trusted project | A project the person said yes to. Trust lets its apps run and its repository settings (`.claude/`) apply; a new project starts untrusted, except an empty folder Centralu made itself | `projects.trusted`; [apps/trust-lifecycle-calls.md](apps/trust-lifecycle-calls.md#trust) | |
| Session | One conversation with one agent tool: its own process (when live), state, model and permission preset | `SessionInfo`, `packages/protocol/src/commands/sessions.ts` | chat, thread, agent |
| Agent tool | The CLI a session runs: Claude Code, Codex, OpenCode, Antigravity or Grok Build. A string so another can be added | `ToolName`, `packages/protocol/src/entities/ids.ts`; adapters in `packages/agent-host/src/adapters/` | model, provider |
| Project default tool | The tool a new session in the project starts on when none is named, and `sessions create_sub`'s when its caller names none (`sessions create` always). It is the tool the person last picked for a new session (or a handoff) in their own window on that computer; no other start moves it: `sessions create_sub` or `create`, a fork, an app's agent, a script, or a linked hub. So a person's window on a hub that starts a session in a linked machine's project does not move that project's default either (accepted, #2350). A default an agent moved before #2350 returns with the person's next pick | `projects.default_tool`; the rule in `SessionStarts.createSession` (`personsPick`, `sessions/session-start.ts`), set only by `agents.createSession` on a call from the window (`rpc.ts`) | |
| Adapter | The module that wraps one agent tool in the common contract and turns its output into normalized events | `AgentAdapter`, `packages/agent-host/src/adapters/contract.ts` | driver |
| Session kind | What a session is created as: `worker` (every ordinary session), `assistant` (the Assistant; a linked machine of beta.57 to beta.84 still sends its old name `orchestrator`, read alike, [plans/assistant-rename.md](plans/assistant-rename.md) §3.4) or `coordinator` (which no session has since store step 80). Not stored as such: read from `is_assistant` (`is_orchestrator` is not written, #2532) and from whether a coordinator's member list is set | `SessionKind`, `packages/protocol/src/commands/sessions.ts`; derivation in `readSessions`, `packages/agent-host/src/dev-services/store/sessions.ts` | |
| Report | One HTML file an agent writes for the person, `~/Centralu/reports/<YYYY-MM-DD>-<short-name>/index.html`, across all projects. Its id is the folder's name; its title its `<title>` (else its first `<h1>`, else the short name); its age the file's time; its session and project those of the session whose reply first linked it. On a hub, a linked machine's reports are listed too, each with its `machine`; two machines can hold reports of one name, so the window tells reports apart by `reportKey` (`<machine>/<id>`). Shown isolated ([security-boundaries/reports.md](security-boundaries/reports.md)) | `ReportEntry`, `packages/protocol/src/entities/reports.ts`; `packages/agent-host/src/apps/reports/` | artifact |
| Assistant | The one session of the whole app that sees and directs every session. Belongs to no project. Has the `assistant` role | `kind: 'assistant'`; `packages/agent-host/src/sessions/centralu-commands.ts`, `assistantHome` (`data-dir.ts`) | project assistant (retired) |
| Ordinary session | A `worker` in a project that is not an app's agent or an old builder (worktree sessions, started agents and delegated sessions too). Like every session but the Assistant it has the `session` role | `isOrdinary`, `packages/agent-host/src/sessions/session-facts.ts` | |
| Worktree session (worker) | A session working in a folder of its own, apart from its project's original folder, made by a copy method (owner 2026-12-12, #2677). Git is the only method: a git worktree and branch here, or a clone on a new branch in a new place on a linked machine; a project that is not a git repository has no worktrees. One the person makes stands on its own; one a session started with `sessions create_sub` and `worktree` hangs under that session (`parentSessionId`). The worktree manager that held them is gone (#561 part 3) | `SessionInfo.worktree`, `parentSessionId` | branch session |
| Coordinator | A kind no session has: a session with a list of sessions it could see (`scopeSessionIds`), made only by the control app's tasks, which were removed in #372 with the RPC that created one. Store step 80 cleared every such list, so a former coordinator reads as a `worker` and has the `session` role (it keeps `appId: 'control'`). The kind stays in the protocol for older builds and linked machines | `kind: 'coordinator'`; derivation in `readSessions` | sub-assistant |
| Old builder | A session an earlier build made to build one app: it carries `appId` **and** that app names it in the stored builder map (`apps.builders`). No build makes one now; the map is read only so such a session is never taken for an app's agent | `wasBuilder`, `APP_BUILDERS_KEY`, `packages/agent-host/src/sessions/session-facts.ts` | |
| App-agent session | `<<role>>` A session an app started through `run_agent` (design §7): carries `appId`, is not an old builder, runs under `auto` held to every session with a call open into its app (owner decision 2026-11-05), has the `session` role. Its work is an ask from the app; the app reads the answers itself (`answers`). The app's code (`archive`) or the person archives it | `isAppAgent`, `packages/agent-host/src/sessions/session-facts.ts`; `startAppAgent`, `packages/agent-host/src/apps/app-sessions.ts`; `appAnswers`, `packages/agent-host/src/mail/mail-reads.ts` | |
| Delegated session | `<<role>>` An existing session that another session gave a task by `mail send` with `kind: "ask"`. Centralu puts no mark on it: the asker is the mail's sender, and its result is its answer ([plans/mail-kinds.md](plans/mail-kinds.md)). The Assistant's `sessions create` makes a new session at the top level of another project, at level 1 there, given the task as mail from the Assistant; another session's `create` is its ask to the Assistant for one (#2829) | the role table's shown actions in `packages/agent-host/src/tools/roles.ts`; [agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Roles" | delegate |
| Started agent (child) | `<<role>>` A session another session started with `sessions create_sub` (#561), in that session's folder and under its preset; marked with `askedBy`, and the only sessions that one may stop or archive (the `session` role's `acts`). Its task is its first mail, which needs its reply; that reply is its result. One started on a linked machine (#1038) is a session of a new place of its caller's project there (#2677); the hub names its parent as `askedBy` in that machine's rows, and the sidebar and `sessions find` draw it under its caller inside the caller's project, naming its machine (`sidebarProjectOf`; owner 2026-12-07, B12). How deep children may start others is the session's level | `SessionInfo.askedBy`; `startAgent` in `sessions/children/start-agent-flow.ts`, `sessions create_sub` and `create` in `tools/sessions-start.ts`; `packages/agent-host/src/sessions/start-agent.ts` | child, worker |
| Level | A session's height in its project's sidebar, fixed when it is made: 1 directly under the project (the person's sessions, and a session another project's started there), one deeper for a child of a session of the same project, 2 for an app's session and a project-less child of the Assistant. The person's setting is how many levels a project may have (2 by default); a session at the last level starts none | `SessionInfo.level`, `sessions.level` (store step 81); `packages/agent-host/src/sessions/levels.ts`; [agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Levels" | depth |
| Star | The person's mark on a session that keeps it on top of its project's list and out of the archive. A session the person makes in their window starts starred; the Assistant never is. Only the person and the Assistant (`centralu star`/`unstar`) set it | `SessionInfo.starred`, `sessions.starred` (store step 81); `SessionTrash.keptByStar`; [agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Stars" | pin |
| Role | What a session's agent is served of Centralu's own tools (`centralu` MCP server) and what its actions may do to which session: `assistant` (the Assistant: `mail`, `sessions`, `app`, `centralu`; reads and acts on every session) or `session` (every other session: `mail`, `sessions`, `app`; reads every session but the Assistant's conversation, stops and archives the ones it started, starts sessions only in its own project with `create_sub`; its `create`, a session in another project, asks the Assistant, whose start it is). A future role is one more row of the table. Not the `<<role>>` relationships (app-agent session, started agent), which are read off relationships | `ROLES`, `roleOf`, `packages/agent-host/src/tools/roles.ts`; [agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Roles" | tool profile, seat |
| Short id | How a session is named in tools and answers: the first 8 characters of its UUID, `<machine>.<short id>` for a session on another machine; shown as `"name" (short id)`. A name where an id goes runs nothing and is answered with the sessions it may mean | `shortId`, `label`, `resolve`, `packages/agent-host/src/kernel/session-ref.ts`; [agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Naming a session" | |
| Permission preset | How much the agent may do without asking: `ask` (the CLI's own permission settings, the person's; Centralu adds nothing) or `auto` (rarely asks: only the cards outside `PRESET_ASKS` and a risky machine start; the default of a new session in a trusted project, here or on a linked machine, and of an app's agent, never above a session with a call open into its app, owner decision 2026-11-05). Which of Centralu's own actions card under each is `PRESET_ASKS` (#2633, owner 2026-12-06) | `PermissionPreset`, `entities/presets.ts` | mode |
| Live | Whether the session has a process now. A session that is not live is resumed when addressed | `SessionInfo.live` | hidden (FR-20 was retired) |
| Asleep | Not live because the host ended an idle session's process (#568, after 15 minutes by default) or nothing has woken it since a restart. Typing to it or sending it a message wakes it; selecting it does not | `session_live`, `sessions/sleep.ts` | dormant, suspended, hibernated |
| Session archive | A finished or put-away session, kept until the person deletes it for good; it can be opened and restored. It also holds the kept records of app-agent sessions and archived subagent steps. Called the trash until #1404, and not FR-20, the retired hide-a-session feature that had no way out | `sessions.deleted_at`, `sessions.trash`, `trash.*`; product-spec FR-22 | trash, recycle bin, bin |
| Imported session | A session continued from a conversation the tool started outside Centralu | `SessionInfo.importedFrom`; [agent-host/importing-sessions.md](agent-host/importing-sessions.md) | |
| Handoff | A fresh successor session, on either tool, taking over from a predecessor through a note: built from the stored conversation with no model (#78; the default since #694; it opens with a contents section, and a tool result is cut to its head, #1481), or written by the agent itself. The person starts one from the session menu; the Assistant with `handoff_session`, behind the person's card unless it is `auto` or the session is at rest and its preset (the successor's) is within the Assistant's own (#1509), never mid-turn, and always keeping the predecessor (#694). The note is a file, `<data>/handoff/<project>/<session>.md`, and the successor's first message points at it. Every child of the predecessor (working, waiting, queued, unreported or unread, a start card still standing, or finished and waiting for more work) becomes the successor's, listed at the top of the note (#693, #738, #1475; except, for a predecessor that stays, one doing a task the predecessor owes its own giver, which stays so that its report finishes that task, #1932), and so do the apps the predecessor attached itself, copied (#1638). The window archives the predecessor by default (#1477; it kept it by default from #694 to then, and deleted it before), and one box turns that off to branch; a predecessor that stays keeps its own copy of the apps and the mail the successor did not take, and a child it starts after the handoff goes to the successor when it is deleted later. What a handoff carries and what it leaves: agent-host/assistant/handoff.md | `handoff` event, `packages/protocol/src/events.ts`; `packages/agent-host/src/sessions/handoff/handoff-note-files.ts`, `tools/handoff-record.ts`, `sessions/handoff/handoff-flow.ts` | |
| Switch tool | Keeping the session (name, order, history, panel) and swapping the agent tool under it. The new tool starts a new thread: the old tool's conversation does not carry over to the agent, though the record stays on screen | `agents.switchTool`, `packages/protocol/src/commands/methods/sessions.ts`; `switchTool`, `manager.ts` | |
| Goal | An objective set on a session, judged by the tool. Live only | `SessionGoal`, `entities/sessions.ts` | |
| Background task | Work the agent left running inside its own process (a subagent, a shell). Live only | `BackgroundTask`, `entities/sessions.ts` | |

### 1.2 The conversation

| Term | Meaning | Defined in | Avoid |
|---|---|---|---|
| Turn | One run of the agent, from a message to `turn_complete` | `turn_complete`, `events.ts` | |
| Interruption | Why the last turn did not run to its end when nobody here chose to stop it: `network` (the model's API could not be reached), `quit` (Centralu quit mid-turn), `shutdown` (the computer shut down, restarted or signed out mid-turn, as the last host was told, #1397), `interrupted` (the tool interrupted it), `limit` (a usage limit; `resetAt` when the host knows the reset, #1415), `reconnecting` (still working, but retrying a request for over 5 minutes: a dropped connection or a rate limit). Independent of state; cleared when the session works again. The person's own Stop is not one (#698) | `SessionInfo.interruption`, `interruption` event; `sessions.interruption` (store v53); `sessions/interruptions.ts`; [agent-host/lifecycle/turn-endings-and-mail.md](agent-host/lifecycle/turn-endings-and-mail.md) | stopped, stalled |
| Turn stop | Why a session's last turn stopped and what the person can do, as the window shows it: `wait` (Centralu continues it by itself), `stopped` (cut short, nothing continues it; a limit's reset when known), `error` (failed, no continue fixes it); with `error` also on the first two while the state is `error`. Derived, never stored: from the state and the interruption alone (#1415) | `turnStop`, `waitStands` (`packages/protocol/src/turn-stop.ts`: the host's stop notice reads it too); `StopNote` (`features/session/SessionNotes.tsx`) | the error note, the interrupted note |
| Normalized event | What an adapter turns the tool's output into: deltas, tool calls and results, approvals, questions, state changes. The one stream the UI and the store read | `NormalizedEvent`, `packages/protocol/src/events.ts` | |
| Message | One stored row of a conversation, numbered (`seq`) within its session. Kinds: text, tool call, tool result, approval, marker, image, reasoning, app view | `StoredMessage`, `commands/sessions.ts` | |
| Tool call / tool result | The agent using a tool, and what came back. Paired by `callId`; drawn as one tool card | `tool_call`, `tool_result`, `events.ts` | |
| Subagent step | A step of a subagent the agent launched (Claude's Task). Hangs off the launching tool call, never part of the conversation's numbering. A session's steps can go to the session archive without it (#418) | `subagent_event`, `events.ts`; `subagent_messages` (store v41, `trashed_at` v58) | |
| Approval | A pending yes/no on something the agent wants to do. At most one per session at a time | `pendingApproval`, `ApprovalDetail`, `entities/approvals.ts` | permission request |
| Approval detail | What is being asked: `command`, `file_edit`, `other` (from an adapter; the host's apply and handoff cards ride on it too, with an `about`), `capability`, `agent_start`, `centralu_update` and `project_create` (raised by the host), and `project_access`, which only an earlier build's host raises | `ApprovalDetail`, `entities/approvals.ts` | |
| Approval rule | A remembered "always allow" for commands, matched by a pattern with `*`, scoped to a session or a project (a session with no project keeps a project-scope answer for itself). Only allows are stored; the adapter checks them before it asks | `ApprovalRule`, `packages/core/src/approval/approval.ts`; `rulesFor`, `sessions/cards/approval-rules.ts` | allowlist |
| Question | A choice the agent asks the person to make (AskUserQuestion), answered with `agents.answerQuestion`. Any number may wait. A session with Centralu's mail may also ask by mail (`mail send` to `person`, with `choices`); the CLI's tool stays on for it too, and its question is the session's card, not mail (owner 2026-12-05, which undid #1630's switch-off) | `Question`, `pendingQuestions`, `entities/sessions.ts` | prompt |
| Project consent | Retired word: a remembered "always" letting one project reach another, which earlier builds kept and this one neither reads nor writes; a project's inner app is reached by its own project's sessions only | `project_consents` (store v44), kept for earlier builds | |
| Report mark | What a build before #1948 step 3 kept for "you will be told when it ends": a session that owed a report of its work's end to the session that gave it work (#646, #1233). This build reads and keeps none: an open task is the record of an owed answer, answered by its reply or by the session's last response once it is at rest (plans/mailbox.md §10.6.3). Store step 74 turned each mark left by a build before v70 that had no open task into a delivered task, and raised the store's floor to 70; the builds of v70 to v73 still leave marks as they go, so step 75 raised the floor to 74 and the store refuses them (#2258) | `report_marks` (store v49), dropped by store step 76 | |
| Delegated turn | Retired word (#1948 step 4): a turn belongs to no one, so no session owns the turn its work started. A card in a session is the person's alone (design §6, §9 #676). Store step 74 deleted the rows of `delegated_turns` (store v51) and step 76 dropped the table (#2258) | (none) | |
| Mailed send | Retired word (#2633): mail to a session that is working goes into its running turn when its tool takes input mid-turn, else waits for the turn's end, as the person's typing does; it is plain mail, not a task. Store step 74 had turned each queued request (#677) a build before v70 left into mail | `MailDelivery`, `packages/agent-host/src/mail/delivery.ts` | Queued request |
| Fork | Retired: a busy session's copy for another session's request went with `ifBusy` (#2633), a locked conversation's "Continue in a fork" with the owner's answer of 12-07 (a locked conversation says only that it is open elsewhere). A fork an older build made stands under the session that asked for it; `forkedFrom` is unread | `SessionInfo.forkedFrom`; `sessions.forked_from_session_id` (store v52), both unread until a later contract step drops them | |
| Unread | Whether there is content past what the person last saw (`lastReadSeq`). Independent of state | `SessionInfo.lastReadSeq` | |

### 1.3 Apps

| Term | Meaning | Defined in | Avoid |
|---|---|---|---|
| App | A small MCP server with optional views, identified by (project, id). A person uses its views, agents call its tools: one call path | [apps/](apps/README.md); `packages/agent-host/src/apps/external/runtime.ts` | plugin, extension, mod |
| Manifest | `centralu.app.json`, the file that makes a folder an app | `packages/agent-host/src/apps/external/manifest.ts` | |
| Root app | A project whose own folder has the manifest at its root: the project is the app. Key `<project id>/<manifest id>`; trust, sessions and state follow the project. Added and removed with the file (#1141) | `root` on `ExternalAppInfo`; `packages/agent-host/src/apps/external/discovery.ts`; [plans/root-apps.md](plans/root-apps.md) | app project |
| Project app | An app in `<project>/.centralu/apps/<id>/`, committed with the repository. Runs only in a trusted project. A root app is also its project's app | `packages/agent-host/src/apps/external/discovery.ts` | |
| User-folder app | An app in `<data>/apps/<id>/` (project null). Since #1141 each is registered as a project in place and becomes a root app; one stays a user-folder app only until that happens, or on a linked machine running an older build | `packages/agent-host/src/apps/external/discovery.ts` | global app |
| Shared app | Retired word: a project app an earlier build let a linked hub's sessions attach; this one neither reads nor writes the setting, and a machine gives a hub its root apps only | `app_shared:<project>/<app>` setting, kept for earlier builds; `packages/agent-host/src/apps/linked-apps.ts` | public |
| Off on this computer | A project app the person turned off on one computer (its switch: "Runs on this computer"), because another computer runs it for the same repository: it never starts there and no session there gets it. Its status reads `stopped`, with `off` | `app_off:<project>/<app>` setting, `off` on `ExternalAppInfo`; [plans/remote-hub.md](plans/remote-hub.md) §13.7 | disabled |
| Reaching an app | A session uses an app `app find` shows it: its own project's, the user-folder apps and the root apps, on a hub a linked machine's root apps too. There is no attach step: `app call` reaches the app | `packages/agent-host/src/apps/app-access.ts`, `session-apps.ts`, `tools/app-tool.ts`; [apps/other-projects-apps.md](apps/other-projects-apps.md) | attach, install |
| App status | Derived each time, first match wins: `invalid`, `untrusted`, `failed`, `running`, `starting`, `crashed`, `stopped` (an app off on this computer reads `stopped`, #1938); `unconfirmed` comes only from an older host | `ExternalAppStatus`, `entities/apps.ts`; `ExternalApps.status`, `runtime.ts` | |
| Unconfirmed | An older host's imported user-folder app the person has not enabled there. This build reviews no app: a user-folder app is trusted because the person put it there | `ExternalAppStatus`, `entities/apps.ts` | |
| View | An app's screen (an MCP Apps `ui://` resource). An open one is a **view instance** with its own id | `packages/agent-host/src/apps/view-host.ts` | iframe |
| Inline view | A view opened under the tool card of the call that produced it | `app_view` event, `events.ts`; `packages/agent-host/src/apps/inline-views.ts` | |
| Pinned view | The view the manifest's `home` tool opens in the app's screen (and reused by the project screen's panel) | `packages/agent-host/src/apps/app-home-view.ts` | home page |
| App panel | An app placed on the grid, with its own view instance and a span | `GridPanel` (`kind: 'app'`), `GridSpan`, `entities/grid.ts`; `packages/core/src/grid/span.ts` | widget |
| Span | How many grid cells (columns × rows, 1–4 each) an app panel takes: the placement, then the person's setting, then the manifest's `view.span`, then 1 × 1 | `GridSpan`, `entities/grid.ts` | size |
| App run | One recorded call: an app tool called by a view, a session or another app (`kind: tool`), or the app asking Centralu for something (`kind: broker`). Chained by `parentRunId` | `AppRun`, `entities/apps.ts`; `packages/agent-host/src/apps/external/runs.ts` | invocation |
| Broker | The MCP server the host offers an app on fd 3: `run_agent` (start a session whose work is the app's mail that needs its reply; answers at once with the session and mail ids), `answers` (the replies to a mail the app sent, and where it stands), `call_app`, `host_data`, `notify`, `busy` | `packages/agent-host/src/apps/external/broker.ts`, `desk.ts` | |
| Capability | What an app may ask the broker for: `agent:<tool>`, `app:<scope>/<id>`, `host:<name>`. Declared in the manifest's `uses`, granted by the person once per app | `packages/agent-host/src/apps/external/capabilities.ts`; `AppPermission`, `entities/apps.ts` | permission (that is an approval) |
| App secret | A value an app's manifest names; kept on this machine in `<data>/app-secrets.json`, never in the store | `packages/agent-host/src/apps/external/secrets.ts` | |
| App version | A kept copy of a user-folder app or of a root app outside git (5 kept), or the git history of a project app | `packages/agent-host/src/apps/external/versions.ts` | |
| App guide | Centralu's guide to building an app (`app guide`), not a guide to one app | `packages/agent-host/src/tools/app-guide.ts` | |

### 1.4 Screens

| Term | Meaning | Defined in |
|---|---|---|
| Focus view | The main layout: sidebar plus one session | product-spec §5.1 |
| Inbox | Everything waiting on the person, across projects, newest first (undelivered mail pinned on top, what is read folded under Earlier): sessions, and the Assistant's MCP-server and skill proposals not yet answered (listed and counted like an approval; they have no session, the jump goes to the Assistant's screen where the card stands, #703); and an app a trusted project gained since the window last looked, said once (#1141) | `packages/ui/src/features/inbox/`; product-spec FR-15 |
| Grid | Several panels at once: sessions and apps | `packages/ui/src/features/grid/`; product-spec §5.4 |
| Project screen | A project's page: explicitly added session and app panels, plus git; starts empty | `packages/ui/src/features/project/`; product-spec §5.5 |
| Workspace | The UI's own state as one snapshot (layout, open sessions), saved on every change and restored at start | `Store.saveWorkspace`; [state-management.md](state-management.md) §5 |

### 1.5 Processes and builds

| Term | Meaning | Defined in | Avoid |
|---|---|---|---|
| Window | The Tauri shell (Rust) and the webview showing the React UI | `apps/desktop/src-tauri/`, `packages/ui/` | client |
| Host | The Node process that owns sessions, the store and apps. One per data folder (ownership lock) | `packages/agent-host/src/main.ts`; `dev-services/instance-lock.ts` | server, backend, sidecar (only the direct path is) |
| Store | The host's SQLite database, `<data>/store.db`; the only writer is the host | `packages/agent-host/src/dev-services/store.ts`; [generated/schema.md](generated/schema.md) | |
| Data folder | `~/.centralu` (`~/.centralu-dev` in development; `CC_DATA_DIR` overrides, also without `--db`; without it, a `--db` names its own folder and `--memory` makes a temporary one; the legacy folder is moved only into the default one) | `packages/agent-host/src/data-dir.ts` (`chooseDataDir`) | |
| Keeper | Its own executable, `centralu-keeper`, shipped next to the window's and started detached from it (until 0.1.0-beta.11, the window's executable started as `centralu --keeper`, which since #461 refuses unless a debug window asked). Starts and supervises the host and owns the front door; the host's children are the host's own (#1895). macOS release builds, and macOS debug builds with `CC_USE_KEEPER=1` (Linux too until #1895 step 4 PR 7) | `apps/desktop/src-tauri/keeper/` (crate `centralu-keeper-core`, no Tauri), started by `src-tauri/src/sidecar/`; [architecture.md](architecture.md) §4.1 | daemon |
| Front door | The keeper's one loopback port and token, relaying bytes to whichever host is current, so clients never see a host's own port | `apps/desktop/src-tauri/keeper/src/keeper/front_door.rs`; [architecture.md](architecture.md) §4.2 | proxy |
| Per-build copy | `<data>/hosts/<build>/`: the copy of a build's host that a keeper runs, so a rebuild cannot mix two builds | `apps/desktop/src-tauri/keeper/src/keeper/source.rs` | |
| Swap | Replacing the running host with another build's, blue-green, behind the front door. No keeper swaps since #1895 step 4 PR 4 and no host stands by for one since PR 5: an update or another build is a stop | gone; `packages/agent-host/src/transport/keeper-control.ts` keeps the control lines and the front door's addresses | restart |
| Drain | Refusing new calls and giving running ones 10 s before a stop. Only `host.stop {ifIdle}` (the stop gate) drains | `packages/agent-host/src/drain.ts` | |
| Stop / stop for an update | How a host leaves: a **stop** ends its agents, terminals and commands; a **stop for an update** ends them too and lists the turns, terminals and Run commands for the next host, which continues and reopens them. **Detach**, which left the keeper's children running for the next host, went with #1895 step 4 PR 1 | `packages/agent-host/src/lifecycle/shutdown.ts`; [architecture.md](architecture.md) §4.3 | |
| Codex bridge | A small Node MCP server that `codex app-server` starts for a session: one for Centralu's tools and one per attached app. It calls back into the host over the front door (or the host's own port without a keeper). Claude needs none: its servers run inside the host | `packages/agent-host/src/adapters/codex/centralu-bridge.mjs` | Centralu tools bridge (it carries more) |
| `centralu serve` | The npm launcher running a host headless on `127.0.0.1:17175`, no window and no keeper, for remote mode phase 1 | `packaging/npm/centralu/bin/serve.mjs`; [agent-host/remote/serve.md](agent-host/remote/serve.md) | |
| Stream epoch | A random id per host life. A client whose epoch differs after a reconnect resyncs instead of replaying | `packages/agent-host/src/transport/event-log.ts`; [protocol.md](protocol.md) | |
| Machine | A computer running its own host, linked to the others host to host (§6). Ids it hands over read `<machine>.<id>` | `MachineInfo`, `packages/protocol/src/machines.ts`; `packages/agent-host/src/links/`; [agent-host/remote/hub-links.md](agent-host/remote/hub-links.md) | remote, server |
| Hub | The host a window is attached to, seen from the machines it links to: it routes the window's calls to them and mirrors what they last said | `packages/agent-host/src/links/router.ts`; [plans/remote-hub.md](plans/remote-hub.md) | |

### 1.6 Words that mean two things

| Word | The two meanings |
|---|---|
| Handoff | A session handing its work to a successor (§1.1). Open views passed to the next host are the **view handover** |
| Manager | The sessions module (`sessions/wire.ts`), which runs every session; before #561 part 3 also the worktree manager, a role folded into ordinary sessions (a session now starts and owns its worktree agents) |
| Delegate | The consent kind `delegate` was the **caller's** side of a session's start in another project; with only the Assistant starting there (owner 12-05 B-21) it lets nothing, and a stored one is not listed |
| Capability | `AdapterCapabilities`: what an agent tool supports; an app's capability: what it may ask the broker for |
| Commands | Slash commands a tool offers (`agents.commands`); a project's saved commands (`projects.commands`), run as **command runs** in a pty |
| Sidecar | Only the host started directly by the Tauri shell; under a keeper the host is the keeper's child |
| Rail | The control rail is gone (#372); the evidence rail and the Settings rail are unrelated parts of the UI |
| `@cc`, `CC_*` | The package scope and environment prefix come from the project's earlier name; the product and data folder are Centralu's (`packages/protocol/src/brand.ts`) |

## 2. Entities and relationships

### 2.1 Projects and sessions

```mermaid
classDiagram
  direction LR
  class Project {
    path
    name
    trusted
    defaultTool, defaultModels
    commands
  }
  class Session {
    kind : worker | assistant | coordinator
    tool
    state : SessionState
    live
    permissionPreset : ask | auto
    appId?
    parentSessionId?
    askedBy?
  }
  class Worktree {
    path
    branch
    base
  }
  class Assistant {
    <<kind>>
  }
  class Coordinator {
    <<kind>>
  }
  class DelegatedSession {
    <<role>>
  }
  class StartedAgent {
    <<role>>
  }
  Project "0..1" o-- "*" Session : runs
  Session "1" --> "0..1" Worktree : works in
  Session <|-- Assistant : kind assistant, no project
  Session <|-- Coordinator : kind coordinator
  Session <|-- DelegatedSession : askedBy set
  Session "1" --> "*" StartedAgent : parentSessionId, a worktree child in the sidebar
  DelegatedSession "*" --> "1" Session : askedBy, in another project
  Session <|-- StartedAgent : askedBy set
  StartedAgent "*" --> "1" Session : askedBy, sessions create_sub
```

- A session belongs to **at most one** project. With no project: the Assistant, a coordinator, an
  app-agent session (or old builder) of a user-folder app (it stands under that app's row in the sidebar), and a session in the session archive
  (its project is kept in the archive record). The inbox and the palette label every session with no project
  "Assistant".
- `kind` is all a session is created as. Every other role is read off a relationship each time: an app-agent session
  carries an `appId` the stored builder map does not point back to; a started agent has `askedBy` naming the session that
  started it. A delegated session is told by the open task it has from another project's session, not by a stored relationship (#614). Moving a role into a
  stored flag was avoided on purpose, so the flag cannot drift from the relationship (#13, #80).
- The tools' role (the Role row of §1) follows from the kind alone: the Assistant has `assistant`, every other session
  `session` (`roleOf`). The relationships above change no tool a session is served; only the targets' `askedBy` decides
  what a `session` may stop or archive.

Where it is stored:

- `projects`: projects, their trust, defaults, saved commands, worktree setup, and the worktree trunk (in the former manager slot's row, `worktree_manager`).
- `sessions`: sessions, including kind, worktree, parent, app, asked-by and archive (`trash` column) marks.
- `command_cache`: the slash commands (skills) a tool offers in a folder, so a session that is not live can list them.

Live only (host memory): `live`, the pending approval and questions, goal, background tasks, agent version.

### 2.2 The conversation and decisions

```mermaid
classDiagram
  direction LR
  class Session
  class Project
  class Message {
    seq
    role : user | assistant | system
    kind
    payload
  }
  class SubagentStep {
    parentCallId
    seq
  }
  class PendingApproval {
    requestId
    detail : ApprovalDetail
  }
  class PendingQuestion {
    requestId
    questions
  }
  class ApprovalRule {
    scope : session | project
    matcher
  }
  Session "1" *-- "*" Message : conversation
  Message "1" *-- "*" SubagentStep : launch card
  Session "1" *-- "0..1" PendingApproval : while live
  Session "1" *-- "*" PendingQuestion : while live
  Session "1" o-- "*" ApprovalRule : session scope
  Project "1" o-- "*" ApprovalRule : project scope
```

- A pending approval or question lives in the host's memory while the session's process is alive. What was asked
  and how it was answered is also written into the conversation (message kind `approval`), so it survives.
  It closes when it is answered, when Stop refuses it, or when the agent withdraws it: Claude Code cancelling the
  permission request, Codex ending the request or the turn it was asked in, or the process going away.
- An approval rule only ever matches a `command`, and only "always allow" is stored. Answering "always" on a
  `project_access` card (only an earlier build's host raises one) stores nothing; a `capability` card is remembered per app either way
  (§2.3).
- A subagent's steps are stored apart from the conversation so a running subagent never moves the conversation's
  numbering (#222).

Where it is stored:

- `messages`: the conversation, one row per message.
- `messages_fts`: the full-text index over messages (trigram, for conversation search).
- `subagent_messages`: subagent steps, keyed by the tool call that launched them.
- `approval_rules`: "always allow" command rules.
- `project_consents`: one project's remembered consent to reach another; no longer read or written, kept for earlier builds.
- `agent_start_requests`: unread since owner 12-05 Q4 (a start card does not outlive its host); kept, as tables are only added (#673).
- `usage_readings`: the limit windows' percentages and reset times over time, per tool and account; kept 90 days, on this computer only (agent-host/usage.md "Usage over time").
- `usage_buckets`: the requests of each hour per session, project, tool and model: tokens, cache reads and writes, rebuilds by cause. Kept 90 days, on this computer only; a purged session's buckets go with it.
- `report_links`: for each report, the session whose reply first linked it and that session's project, so a report shows where it came from (#2919). A row keeps the session's id once the session is archived or purged; the report then shows the project only (`Reports.entry` asks whether the session is still listed).
- `usage_local_totals`: the last good totals of a tool that reports no limits (OpenCode's `opencode stats`) and when they were read, one row per tool, so a restart shows them at once. Counts only, on this computer only (agent-host/usage.md).

### 2.3 Apps

```mermaid
classDiagram
  direction LR
  class Project
  class Session
  class App {
    projectId?
    appId
    status : AppStatus
    shared
  }
  class ViewInstance {
    instanceId
    uri : ui://
  }
  class InlineView {
    sessionId
    callId
  }
  class PinnedView
  class AppPanel {
    span
  }
  class AppRun {
    kind : tool | broker
    callerKind : view | session | app
    status
  }
  class AppPermission {
    capability
    decision : allow | deny
  }
  class AppAgentSession {
    <<role>>
  }
  Project "0..1" o-- "*" App : project apps (inner or root), or user folder when null
  App "1" o-- "*" ViewInstance : open
  ViewInstance <|-- InlineView
  ViewInstance <|-- PinnedView
  ViewInstance <|-- AppPanel
  App "1" o-- "*" AppRun : run ledger
  AppRun "0..1" <-- "*" AppRun : parentRunId
  App "1" o-- "*" AppPermission : granted capabilities
  Session "*" --> "*" App : gets tools of
  Session <|-- AppAgentSession
  AppAgentSession "*" --> "1" App : started by run_agent
  AppRun "0..1" --> "0..1" AppAgentSession : run_agent stood up
```

Which apps a session gets (`givesApp`, `session-apps.ts`; `allowed`, `app-access.ts`):

| Session | Gets by default | May reach with `app call` (attached on its first call) |
|---|---|---|
| Assistant | user-folder apps | the root apps of trusted projects (#1205: its tool list does not grow with every project that is an app) |
| Session in a trusted project (an untrusted project's apps reach no other project, `auto` included) | that project's apps | user-folder apps and other trusted projects' root apps, on a hub a linked machine's too; never another project's inner app |
| App-agent session | none | none |

An app that is `invalid`, `untrusted`, `unconfirmed` or `failed` is given to nobody.

Where it is stored:

- `app_runs`: the run ledger; a `run_agent` row also keeps its task (#378; an older build's rows keep the answer).
- `app_run_records`: the record an older build kept of a deleted app-agent session in the session archive (#378), with what the archive lists; no build writes one now (design §7).
- `app_run_messages`: that record's copy of the session's whole conversation (#378).
- `app_run_subagent_messages`: that record's copy of the session's subagent steps (#378).
- `app_run_failures`: the raw arguments and result of an app's latest failed calls (20 kept), read with the run ledger (`apps.runs`).
- `app_permissions`: a person's answer per app and capability, with the `uses` fingerprint it was given for.
- `app_settings`: host-owned settings as key and value; for apps the builder map an earlier build wrote (`apps.builders`; only moving a user-folder app into a project writes it now), the sharing
  an earlier build wrote (`app_shared:*`, not read), on-demand attachments (`session_apps:*`), view ports, the view handover and the user-folder apps
  registered as projects (`apps.adoptedUserApps`). Also the store's own
  bookkeeping (`min_reader_version`, deferred migrations) and settings such as updates.

Outside the store: the app's code (its folder), data (`<data>/app-data/`), secrets (`<data>/app-secrets.json`),
an earlier build's import marks (`<data>/app-imports.json`, unread), kept versions (`<data>/app-versions/`), logs (`<data>/app-logs/`).

### 2.4 Layout, history and usage

| Concept | Meaning |
|---|---|
| Grid layout | Which panels the grid shows, in order: a session or an app, with an app panel's span |
| Workspace snapshot | The UI's state as one blob, written by the UI, read back at start |
| Commit attribution | Which session made a commit, picked up from the agent's `git commit` output; kept only here, never in the repository (#50) |
| Usage facts | A table for tokens and cost per day, tool, model and project that **nothing reads or writes**: no build ever wrote a row, and releases up to v0.1.0-beta.10 only deleted a deleted project's rows. The usage people see is the account's limits, read live (`UsageSnapshot`, [agent-host/usage.md](agent-host/usage.md)) |

Where it is stored:

- `grid_layout`: the grid's panels (sessions and apps, store v42; spans v43; a linked machine's session in a column
  of its own, v46; a linked machine's app in columns of their own, v47).
- `workspace`: the UI's snapshot, one row.
- `commit_sessions`: commit attribution.

### 2.5 The mailbox

The one durable channel for work and talk between sessions, apps and the person: plain mail, one at a time, with no
threads and nothing that tracks work ([agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Mail"; the plan and its
history: [plans/mailbox.md](plans/mailbox.md)). The mailbox (`mail/mailbox.ts`) holds the rules and stores, the delivery
(`mail/delivery.ts`) wakes the reader, and the reminder (`mail/reminders.ts`) tells a reader that rests owing a reply.

| Concept | Meaning |
|---|---|
| Mail | One message: a sender, its recipients, a body (the sender's words), whether it needs a reply, the one mail it answers (`reply_to`), the `choices` it offers, its kind, and `facts` (what Centralu knows about it, written only by Centralu). No subject or thread: the first line is the preview |
| Kind | What a mail asks of its reader, required on every `send` and `reply` (#2689, [plans/mail-kinds.md](plans/mail-kinds.md) §0): `ask` (its reader must answer it), `answer` (the answer or result to an ask the sender got; only an answer or `handled` ends an ask) or `note` (nobody owes anything). The store keeps it as `needsReply` (an ask) and, for an answer, the ask it ended (`answer_id` on that ask's recipient row); agents see only the kind |
| Open ask | An ask one recipient has not answered yet: a mark per recipient row. That recipient's answer, or `handled` by either side, ends it |
| Reply | A mail under one mail (`reply_to`), to the other side of it, of any kind: an answer ends the first open ask from that mail up the reply chain and may pick one of its choices by number; an ask or a note ends nothing |
| Handled | The needs-reply mark taken off without a reply: by the reader (its sender is told, W16), by the sender (withdrawn, no one told), by Centralu after two reminders (W18) or when the reader errs, hits a usage limit or is archived owing it (W19); a stop by the person or a session leaves it owed (owner 12-06). The person's Done on a mail is the same |
| Notice | Mail from Centralu (W16, W18, W19): stored, needs no reply, and refuses one |
| Recipient row | One recipient's progress with one mail: delivered, read, settled (`answered`, `done`, `withdrawn`), and its reminders |
| Address | A party's name in mail: `session:<hostId>/<sessionId>`, `app:<hostId>/<projectId>/<appId>`, `person`, and `centralu` (a sender only). Host ids are in every id and address from the start, so mail can cross a link later without rewriting any. Internal: an agent sees a session by its id instead (`<computer>.<id>` on another computer), which every tool takes (docs/plans/remote-hub.md §3.3) |
| Turn record | Who started each turn of a session (`mail_turns`), kept for the warning count per pair (`mail/rules.ts`). A turn belongs to no one (#1948) |

Where it is stored:

- `mail`: one row per mail (v65, written by `MailMessages` in `dev-services/store/mail-messages.ts`; the `MailStore` group in `dev-services/store/mailbox.ts` holds every repository of these tables). Written and read: `id`, `sender`,
  `sender_project`, `needs_reply`, `reply_to` (the one mail it answers), `root_id` (the first mail of its reply chain, which
  `read` and the person's Inbox follow), `body`, `facts` (Centralu's: the choice picked, why a mail was handled, …),
  `choices` (v70), `dedupe_key` (one notice per key) and `created_at`. `kind` is `message` or `notice`
  (owner 12-06, #2633: store step 83 made an earlier build's `task` a message that needs a reply and its `report` a reply
  that needs none). `origin` says how a mail came (`mail`, or an earlier build's task's origin). `subject` (v71) is written only when
  a mail across carries one and read only as the Inbox's first line of an older chain. Written as their defaults and
  never read, kept for the contract step (design §11): `cause_id` (null), `depth` (0), `urgent` (0), `legacy_thread` (null).
- `mail_recipients`: one recipient's row for a mail: due, attempted, delivered, read, settled (`answered`, `done`,
  `withdrawn`), the reply that answered it, its reminders
  (`reminded`, `reminded_at`) and why it was handled.
- `mail_turns`: who started each turn of a session (`message_id`, `starter_id`, `started_by`) and how it ended, read for
  the warning count per pair. `thread_id` is written null.
- `mail_numbers` (v67): no longer written or read; kept until a later contract step drops it
- `mail_watches`: no longer written or read; kept until a later contract step drops it
  (#2656).

An older build serving the same store during a swap never names these tables (steps v61, v65, v67 and v73 only add), and a session deleted for good
from the session archive takes its rows in the message tables and its turn records with it. Retention (a message nothing waits on after 30 days, any message after 180, read notices after 14, `MAILBOX_RETENTION`) is `MailMessages.sweep` (`dev-services/store/mail-messages.ts`), which the host runs with the delivery's 60 s sweep.

## 3. Session state

`packages/protocol/src/session-state.ts`, re-exported by `packages/core/src/session/state-machine.ts`. Every change of
state goes through this table; the UI never infers a state with its own conditions. The host keeps the same state for a
reconnecting window and the next host after a swap, and runs the same rules on its copy (`applySessionState`, which the
host's `applyStateHint` and the mock's list run), so a reconnect never hands back a state the window was not showing (#428).

```mermaid
stateDiagram-v2
  direction LR
  [*] --> idle
  idle --> working : output
  working --> waiting_approval : approval or question
  waiting_approval --> working : answered
  waiting_approval --> waiting_input : interrupted
  working --> waiting_input : turn_complete
  waiting_input --> working : next message
  working --> limited : limit_reached
  limited --> working : lifted
  working --> error : error
  error --> working : next message
  working --> idle : process ends
```

The diagram shows the usual moves; the table is the complete list (`ALLOWED`). Every state may also go to `error`
except `error` itself, and every state but `idle` may go to `idle` when the process ends.

| From | Allowed to |
|---|---|
| `idle` | `working`, `error` |
| `working` | `waiting_approval`, `waiting_input`, `limited`, `error`, `idle` |
| `waiting_approval` | `working`, `waiting_input`, `limited`, `error`, `idle` |
| `waiting_input` | `working`, `error`, `idle` |
| `limited` | `working`, `idle`, `error` |
| `error` | `working`, `idle` |

- `waiting_approval` covers both an approval and a question: both block the agent on the person. In a turn
  (`isInTurn`) means `working` or `waiting_approval`.
- `waiting_approval → limited`: a card the host raised between turns closes back into the rest it was raised in
  (`restAfterCard`, #673), and `limited` is one of them. Only that statement takes the edge: a `limit_reached` (Codex
  reports its limits at any time) records the limit but leaves a session on its card.
- A card an adapter raised while no turn ran closes back into the rest it was raised in too (`CardRests`,
  `agent-host/src/sessions/cards/card-rest.ts`); inside a turn, answering the last card means working again. The rest is
  written to the `card_rests` app setting, so a card that stands through a host swap (the keeper keeps the process,
  the next host adopts it) still closes into it; a start that adopts nothing drops it. Input the host delivers counts
  as a turn asked for until the tool next moves the state, at most `ASK_WINDOW_MS`, so a tool that raises a card
  before announcing its turn keeps that card in the turn. Closing into a rest lets mail waiting for the session go, as a turn's
  end does.
- A `tool_result` moves nothing: it closes a call and starts no turn. Results also arrive after a turn ended (a
  background agent released as its process closes), and read as work they left a session working with nothing to end
  it (#428).
- The host's own statements (a resume, a tool change, a failed re-attach, a card's rest) go out as `state_change` and
  are applied to its copy through the same rules (`settleState`), not written by hand.
- `waiting_input` means the turn ended. It counts as waiting (`isWaiting`), so it stands in the inbox. The inbox orders by
  when the wait began, not by state (owner, 2026-11-12, #2213); the counters tell the states apart.
- An `approval_request` or `question_request` is applied in **any** state: it is a fact the host received, not an
  inference, and a table that swallowed one would leave the agent blocked unseen. Only inferred moves are checked
  against the table; an illegal one is ignored and logged.
- An `approval_resolved` or `question_resolved` means "answered" only in `waiting_approval`, and only when it closes
  the last open card: with another approval or question still open the session stays `waiting_approval` and keeps
  that card (the reducer). In any other state it moves nothing (`transition`), because the host releases requests
  late: a disposed handle resolves every request it still held, after the turn may already have ended.
- The last state is stored on the session row (`sessions.state`); whether a process is alive (`live`) is not.
- A state at rest does not say whether the turn finished: `error`, `idle` and `waiting_input` look the same after a
  network failure, a quit or an interrupt. That is the interruption's job, beside the state (#698). A start that resets
  `working` or `waiting_approval` to `idle` sets it to `quit` and writes a line in the conversation.

## 4. Process topology

Who starts whom, and who talks to whom over what. The parent/child edges are solid; connections are dashed.

### 4.1 With a keeper (macOS release builds; a macOS debug build with `CC_USE_KEEPER=1`)

```mermaid
flowchart TD
  app["Window: Tauri shell<br/>(Centralu executable)"]
  web["Webview: React UI"]
  keeper["Keeper<br/>centralu-keeper, own session"]
  host["Host: system Node<br/>&lt;data&gt;/hosts/&lt;build&gt;/main.mjs"]
  claude["claude CLI"]
  codex["codex app-server"]
  bridge["Codex bridge (node)"]
  pty["Terminals, command runs<br/>(pty)"]
  appsrv["App MCP servers"]
  door(("Front door<br/>127.0.0.1:port"))

  app -- "launches detached (setsid)" --> keeper
  app --- web
  keeper -- "spawns, supervises<br/>stdin/stdout pipes, --watch-parent" --> host
  host -- "spawns, own group each" --> claude
  host -- "spawns" --> codex
  host -- "spawns, holds the pty master" --> pty
  host -- "spawns: stdio MCP, broker on fd 3" --> appsrv
  codex -- "spawns: stdio MCP" --> bridge
  keeper --- door

  app -. "keeper.sock: attach, stop" .-> keeper
  web -. "WebSocket, app view HTTP" .-> door
  bridge -. "WebSocket" .-> door
  door -. "bytes relayed" .-> host
```

- The keeper is an executable of its own beside the window's, launched detached so quitting the app sends it nothing. It
  starts the host from the per-build copy, with the front door's token on its stdin (#538), and restarts it on a crash. It runs one build for its life (#1895 step 4 PR 4).
  A host dies with its keeper (`--watch-parent` on the keeper's pipe).
- Agent CLIs, terminals, command runs and app MCP servers are the **host's** children, as without a keeper (§4.2),
  and end with it. An update stops them for an update: the next host continues the cut turns and opens the
  terminals and Run commands again. A crash ends them, and a turn in flight shows stopped with Continue
  ([architecture.md](architecture.md) §4.3).
- Claude's Centralu tools and app proxies run **inside the host** (in-process SDK MCP servers), reached over the
  CLI's own stdio. Codex has no in-process servers, so it starts a bridge per session that calls back over the front
  door.
- App views are served by the host over HTTP through the front door. An app that asks for its own origin
  (`view.origin: app`) gets a port of its own on the host, outside the front door (`apps/origin-ports.ts`).
- An update, or a window of another build, stops the keeper and its host, and the window starts a keeper of its own
  build.

### 4.2 Without a keeper (Windows, debug builds, `pnpm dev`, `centralu serve`)

```mermaid
flowchart TD
  app["Window: Tauri shell"]
  web["Webview or browser: React UI"]
  launcher["or: centralu serve launcher<br/>or: pnpm host"]
  host["Host: Node<br/>--watch-parent"]
  claude["claude CLI<br/>(spawned by the Agent SDK)"]
  codex["codex app-server"]
  bridge["Codex bridge (node)"]
  pty["Terminals, command runs<br/>(node-pty)"]
  appsrv["App MCP servers"]

  app -- "spawns, supervises" --> host
  launcher -- "spawns" --> host
  host -- "spawns" --> claude
  host -- "spawns" --> codex
  host -- "spawns, holds the pty master" --> pty
  host -- "spawns: stdio MCP, broker on fd 3" --> appsrv
  codex -- "spawns" --> bridge
  web -. "WebSocket to the host's own port" .-> host
  bridge -. "WebSocket" .-> host
```

- The Tauri shell is the host's parent (`sidecar/`, the same `host_proc` supervisor the keeper uses). In browser
  development (`pnpm host` and `pnpm dev`) the browser connects to the host directly with the token from the shell.
- Every child is the host's own, so a host restart ends them.
- `centralu serve` is this mode with no window at all, bound to loopback and reached over an SSH forward.

## 5. Main flows

### 5.1 A turn with an approval, answered "always for this project"

```mermaid
sequenceDiagram
  autonumber
  actor P as Person
  participant UI as Window
  participant M as Session manager
  participant A as Adapter
  participant CLI as Agent CLI
  participant S as Store
  P->>UI: types a message
  UI->>M: agents.send
  M->>S: user message
  M->>A: send
  A->>CLI: the turn
  CLI-->>A: events (deltas, tool calls)
  A-->>M: normalized events, state working
  M->>S: messages
  M-->>UI: events
  CLI->>A: wants to run a command
  A->>A: matches a remembered rule?
  alt rule allows
    A-->>CLI: allow
  else needs a person
    A-->>M: approval_request
    M->>S: approval message
    M-->>UI: approval_request, state waiting_approval
    UI->>P: card, sound, inbox
    P->>UI: Always, this project
    UI->>M: agents.respondApproval(always, project, matcher)
    M->>A: respond
    A-->>CLI: allow
    A-->>M: approval_resolved, state working
    M->>S: approval rule (only once the answer landed)
  end
  CLI-->>A: result
  A-->>M: turn_complete, state waiting_input
```

The rule is stored only after the adapter confirms the answer landed: an answer to a request that is already gone
(the process was replaced) removes the card and stores nothing.

### 5.2 Starting a session in another project (`sessions create`)

```mermaid
sequenceDiagram
  autonumber
  participant C as The Assistant
  participant M as Session manager
  actor P as Person
  participant D as New session in project B
  C->>M: sessions create {project: B, task}
  M->>M: the caller is the Assistant (any other session's create is its ask to the Assistant instead)
  M->>M: B is a trusted registered project, C under the agent depth
  M->>D: a new session at the top level of B, given the task as mail from C, C recorded as its starter
  M-->>C: "Started … The task went to it as m_…, which needs its reply", at once
  D-->>P: its own approvals stand in D, where the person sees them
  D-->>C: its reply to the task mail, which wakes C
```

The caller is recorded as the new session's starter (`starterOf`), so it may stop or archive it; mail to it is plain mail (#2633). The Assistant creates in any project at once; another session's `create` starts nothing and asks the Assistant (owner 2026-12-13, #2829), and `create_sub` takes no project (owner 12-05 B-21, 2026-12-11 #2677)
([agent-host/tool-profiles.md](agent-host/tool-profiles.md) "Roles"). How deep started sessions may start others is the
person's agent limits. A linked machine's session no longer asks this computer's projects (`hub.askProject` went with ask_project, #2633): it
mails a session here as any session does ([agent-host/delegation/mail-across-machines.md](agent-host/delegation/mail-across-machines.md)).

### 5.3 An app calling `run_agent`

```mermaid
sequenceDiagram
  autonumber
  participant V as Caller (view, session or app)
  participant R as App runtime
  participant App as App process
  participant B as Broker (fd 3)
  participant M as Session manager
  participant MB as Mailbox
  participant AG as App-agent session
  V->>R: call app tool (run row opened)
  R->>App: tools/call with the run id
  App->>B: run_agent(task, choices?)
  B->>B: open run id? declared in uses.agent? no deny the person remembered?
  B->>M: startAppAgent
  M->>AG: new session, appId set, preset held to the callers
  M->>MB: mail from the app to it, needing its reply
  B-->>App: sessionId, mailId (run row closed)
  MB->>AG: the mail (W7), as any mail
  AG->>MB: reply (or handled; or it stops)
  App->>B: answers(mailId), from a timer as well
  B-->>App: state and replies
```

Each `run_agent` stands up a new session; nothing is reused, nothing waits for its turn, and nothing removes it. The
broker's request gets its own run row under the tool call's (`parentRunId`), linked to the session it stood up.

### 5.4 Another build, with a keeper (a stop)

Since #1895 step 4 an update, and a window of another build, stop the keeper and the window starts a keeper of its own
build, whose host continues the turns. A keeper runs one build for its life: `switch` and `upgrade`, which an earlier
build's window may still send, answer `gone` (PR 4).

```mermaid
sequenceDiagram
  autonumber
  participant W as Window (build B)
  participant KA as Keeper (build A)
  participant HA as Host A
  participant KB as Keeper (build B)
  participant HB as Host B
  participant C as Agents, terminals, commands
  W->>KA: stop {forUpdate} (a plain stop, behind the loss confirmation, when it cannot)
  KA->>HA: stop line for an update
  HA->>C: list the turns, terminals and Run commands, end them
  HA-->>KA: exits
  KA-->>W: ok, exits
  W->>KB: start (through the shell on macOS release)
  KB->>HB: start from build B
  HB->>C: continue the listed turns, open the terminals and Run commands again
  W->>KB: attach; connect to its front door (a new port and token)
  HB-->>W: hello_ok, new stream epoch, window resyncs
```

Detail: [architecture.md](architecture.md) §4.4, §4.5, [agent-host/lifecycle/updates.md](agent-host/lifecycle/updates.md).

## 6. Machines

Remote mode as linked hosts ([plans/remote-hub.md](plans/remote-hub.md), phase 1) adds a **Machine**: a computer
running its own host with its own store, agents and sign-ins. The host a window is attached to is the **hub** for it:
the person links other machines to it, each reached over the person's own ssh, and the hub shows their sessions and
projects next to its own. Hosts talk only to hosts; each machine stays the one writer of its own store.

```mermaid
classDiagram
  class Hub["Hub (host)"]
  class Machine {
    id, name
    ssh target, shell
    status
  }
  class Header["Mirrored header"]
  Hub "1" o-- "*" Machine : links
  Machine "1" *-- "*" Header : last listed sessions and projects
  Machine "1" o-- "*" Session : runs, on its own host
```

- A machine's sessions, projects and terminals keep their ids on their own host; the hub qualifies them as
  `<machine>.<id>` and every row carries an explicit `machine` field, so the UI never parses an id. An approval rule
  id from a machine is folded into a negative number per machine (its `slot`).
- What the hub last heard from a machine is mirrored, so a machine that is away still lists its sessions (marked
  unreachable, last-known `live`, never woken). The remote's Assistant is not shown. A mirrored
  session's state follows every event that moves it (a turn's end, a card) by the same state rule as the machine's
  own (`applySessionState`, #2288), so a reader of the mirror never works the state out on its own.
- The link's state (`connecting`, `connected`, `unreachable`, `versions_differ`, ...) is live only and sent as
  `machine_status`; a (re)connect says `machine_resync`. Detail: [agent-host/remote/link-states.md](agent-host/remote/link-states.md),
  [protocol.md](protocol.md) §6.

Where it is stored:

- `linked_machines`: the machines the person linked: id, name, ssh target, remote shell, the slot for folding
  numbers, and the version pair accepted (store v46). Its `asks` column (store v60, #550) is unused since ask_project went
  (#2633); a later contract step drops it (#2656).
- `machine_headers`: the mirror: each machine's sessions and projects as it last listed them (store v46).
- `machine_ask_consents`: unused since ask_project went (#2633); a later contract step drops it (#2656).

Live only (hub memory): each link's status, its ssh processes and forward, the remote's cursor and epoch. Not stored
anywhere: the remote host's token, asked over ssh at every link start.
