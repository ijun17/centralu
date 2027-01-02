# Domain model

The one glossary: the words code, documents and screens use. A term's "not" words are the ones to avoid.

## 1. Glossary

### 1.1 Projects and sessions

- **Project**: a folder registered with Centralu, git or not (`ProjectInfo`; not workspace, repo).
- **Trusted project**: a project the person said yes to, so its mini apps run and its repository settings apply ([security.md](security.md) §1.3).
- **Session**: one conversation with one agent tool, with its own state, model and, when live, process (`SessionInfo`; not chat, thread, agent).
- **Agent tool**: the CLI a session runs, such as Claude Code or Codex (`ToolName`; not model, provider).
- **Project default tool**: the tool a new session in the project starts on when none is named: the project's own pick (`projects.default_tool`), else the last pick in any project (`last_picked_tool`), else none, and the person is asked. Only a pick by the person in a window moves either; `ToolRegistry.defaultToolFor` puts them in this order.
- **Adapter**: the module that wraps one agent tool in the common contract and turns its output into normalized events (`AgentAdapter`; not driver).
- **Session kind**: what a session is created as: `worker`, `assistant` or `coordinator`, which no session has any more (`SessionKind`).
- **Report**: one HTML file an agent writes for the person under `~/Centralu/reports/`, shown isolated (`ReportEntry`; not artifact).
- **Assistant**: the one session of the whole of Centralu, in no project, that sees and directs every session.
- **Ordinary session**: a `worker` in a project that is not a mini app's agent or an old builder (`isOrdinary`).
- **Worktree session**: a session working on a branch of its own: in a git worktree apart from its project's folder, or in its project's copy on a linked computer (`SessionInfo.worktree`; not branch session).
- **Session folder**: the folder a session was started in (`SessionInfo.folder`): its worktree, its caller's folder, or the project's. What a session did is looked up there, or in the project's folder once a folder other than the session's own worktree is gone; new work begins in the project's folder. A hand-off goes on in the worktree or clone the original works in while that is there, else it starts in the project's folder. One Centralu made (a worktree, or a project's copy on a linked computer) is deleted as its last session is archived, by one rule for every way a session leaves (`SessionFolders.end`): with what is unsaved when that was chosen, else only when nothing would be lost.
- **Old builder**: a session an earlier build made to build one mini app, read only so it is never taken for a mini app's agent (`wasBuilder`).
- **Mini app agent session**: a session a mini app started with `run_agent`, a role read off its `appId` and never stored (`isAppAgent`).
- **Delegated session**: a session another session gave a task by mail with `kind: "ask"`, with no mark of its own (not delegate).
- **Started agent**: a session another session started with `sessions create_sub`, marked with `askedBy`.
- **Level**: a session's height in its project's sidebar, fixed when it is made (not depth).
- **Star**: the person's mark that keeps a session on top of its project's list and out of the archive (not pin).
- **Role**: which of Centralu's own tools a session's agent gets and what it may do to which session, `assistant` or `session` (`roleOf`; not tool profile, seat).
- **Short id**: the first 8 characters of a session's UUID, `<machine>.<short id>` on another machine (`shortId`).
- **Live**: whether the session has a process now (`SessionInfo.live`; not hidden).
- **Asleep**: not live because the host ended an idle session's process or nothing has woken it since a restart (not dormant, suspended, hibernated).
- **Session archive**: where a finished or put-away session is kept until the person deletes it for good (not trash, recycle bin, bin).
- **Imported session**: a session continued from a conversation the tool started outside Centralu (`SessionInfo.importedFrom`). A tool's conversation has at most one session outside the archive: pulling it back again is refused with that session's name.
- **Handoff**: a fresh successor session taking over from a predecessor through a note.
- **Switch tool**: keeping the session and swapping the agent tool under it, which starts a new thread (`agents.switchTool`).
- **Goal**: an objective set on a session and judged by the tool, live only (`SessionGoal`).
- **Background task**: work the agent left running inside its own process, such as a subagent or a shell, live only (`BackgroundTask`).

### 1.2 The conversation

- **Turn**: one run of the agent, from a message to `turn_complete`, or from the start the agent makes itself when its background work ends.
- **Interruption**: why the last turn did not run to its end when nobody here chose to stop it, independent of state (`SessionInfo.interruption`; not stopped, stalled). It also marks a message of the person that the agent never got because its process closed (`undelivered`), after a finished turn too. It stands through turns others start, until the person has seen it or sends the session a message. Another stop meanwhile carries it: one Interruption then says both why the turn stopped and that the message was lost, and the next turn takes only the stop away.
- **Turn stop**: why the last turn stopped and what the person can do, derived from the state and the interruption and never stored (`turnStop`).
- **Normalized event**: what an adapter turns the tool's output into, the one stream the UI and the store read (`NormalizedEvent`).
- **Message**: one stored row of a conversation, numbered by `seq` within its session (`StoredMessage`).
- **Tool call / tool result**: the agent using a tool and what came back, paired by `callId` and drawn as one tool card. A call without a result still runs: the host closes the ones a turn or a process leaves open, except those a running background task names.
- **Subagent step**: a step of a subagent the agent launched, hung off the launching tool call and outside the conversation's numbering.
- **Approval**: a pending yes/no on something the agent wants to do, at most one per session (`pendingApproval`; not permission request).
- **Approval detail**: what an approval asks about (`ApprovalDetail`).
- **Question**: a choice the agent asks the person to make, of which any number may wait (`Question`; not prompt).
- **Seen**: said of an interruption once its session was on screen with the app in front, or the person pressed Done on it (`Interruption.seen`), so it leaves the Inbox of every window. Only a mail is unread. It is set by `sessions.markRead`, which names the stop by its time (`at`), so a newer one stays unseen. The stop is unseen again, at a new time, when an error comes at rest or Centralu gives up on continuing it.

### 1.3 Mini apps

- **Mini app**: a small MCP server with optional views, identified by project and id: a person uses its views, agents call its tools (not app, plugin, extension, mod). Names in code and in the store still say `app`.
- **Manifest**: `centralu.miniapp.json`, the file that makes a folder a mini app; the older `centralu.app.json` is still read.
- **Root mini app**: a project whose own folder has the manifest at its root, so the project is the mini app (not mini app project).
- **Project mini app**: a mini app in `<project>/.centralu/miniapps/<id>/`, or in the older `.centralu/apps/<id>/`, which runs only in a trusted project.
- **Off on this computer**: a mini app the person turned off on one computer, for example because another computer runs it (not disabled).
- **Used in**: the projects a mini app pushes into and reads, which the person picks; its own project until then; with an empty list the mini app still runs (`usedIn`; not scope, enabled for).
- **Hook**: a point where Centralu asks a mini app for a text to add to what it tells an agent: a session's start, a turn's start, a compaction (`uses.hooks`; not trigger, event).
- **Reaching a mini app**: a session uses any mini app `miniapp find` shows it, with no attach step (not attach, install).
- **Mini app status**: derived each time, never stored (`MiniappStatus`).
- **View**: a mini app's screen, an MCP Apps `ui://` resource; an open one is a **view instance** (not iframe).
- **Inline view**: a view opened under the tool card of the call that produced it.
- **Pinned view**: the view the manifest's `home` tool opens in the mini app's screen (not home page).
- **Mini app panel**: a mini app placed on the grid, with its own view instance and a span (not widget).
- **Span**: how many grid cells, columns by rows, a mini app panel takes (`GridSpan`; not size).
- **Mini app run**: one recorded call of a mini app's tool or of the broker, chained by `parentRunId` (`AppRun`; not invocation).
  A call from its own screen to a tool marked `readOnlyHint: true` that ends well is not recorded.
- **Broker**: the MCP server the host offers a mini app to ask Centralu for things, such as `run_agent`.
- **Capability**: what a mini app may ask the broker for, declared in the manifest's `uses` and granted by the person once per mini app (not permission).
- **Mini app secret**: a value a mini app's manifest names, kept on this machine and never in the store.
- **Mini app version**: a kept copy of a mini app outside git, or a project mini app's git history.
- **Mini app guide**: Centralu's guide to building a mini app (`miniapp guide`), not a guide to one mini app.

### 1.4 Screens

- **Focus view**: the main layout, the sidebar plus one session.
- **Inbox**: the box of mail to the person, across projects: mail from sessions, and what waits on the person, written as mail from Centralu. A finished turn is not in it.
- **Schedule**: a mail Centralu sends at a set time, once or again and again, to a session or to a new one each time, or a mini app's tool it calls then; the computer it runs on keeps it (`Schedule`; not automation, reminder).
- **Secret**: a value the person gives a session in a mail reply, kept in a file on that session's computer for 24 hours; the mail holds its name (not credential, password; a mini app's is a mini app secret).
- **Grid**: several session and mini app panels at once.
- **Project screen**: a project's page of panels the person added, plus git.
- **Workspace**: the UI's own state as one snapshot, saved on every change and restored at start.

### 1.5 Processes and builds

- **Window**: the Tauri shell and the webview showing the React UI (not client).
- **Host**: the Node process that owns sessions, the store and mini apps, one per data folder (not server, backend).
- **Store**: the host's SQLite database, which only the host writes.
- **Data folder**: `~/.centralu`, or the folder `CC_DATA_DIR` names (`chooseDataDir`).
- **Keeper**: the `centralu-keeper` executable of macOS release builds that starts and supervises the host and tells the windows where it is (not daemon).
- **Per-build copy**: `<data>/hosts/<build>/`, the copy of a build's host that a keeper runs.
- **Drain**: refusing new calls and giving running ones time to end before a stop.
- **Stop / stop for an update**: how a host leaves; a stop for an update also lists the work the next host continues.
- **Codex bridge**: a small Node MCP server that `codex app-server` starts for a session to reach Centralu's tools and mini apps.
- **`centralu serve`**: the npm launcher that runs a host headless, with no window and no keeper.
- **Stream epoch**: a random id per host life; a client that sees it change resyncs instead of replaying.
- **Machine**: a computer running its own host, linked to the others host to host (`MachineInfo`; not remote, server).
- **Program**: one of the person's own that they allowed by name to work with Centralu on this computer
  (`AllowedProgram`, [programs.md](programs.md)). What it sends is a script's message.
- **Agent of your own**: an agent the person added by a name and a command, which speaks the Agent Client Protocol
  (`OwnAgent`, [own-agents.md](own-agents.md)). Its id is made once and never used again; its name is a label.
- **Hub**: the host a window is attached to, which routes the window's calls to the machines it links.

### 1.6 Words that mean two things

- **Handoff**: a session handing its work to a successor; open views passed to the next host are the **view handover**.
- **Capability**: what an agent tool supports (`AdapterCapabilities`), or what a mini app may ask the broker for.
- **Commands**: the slash commands a tool offers, or a project's saved commands, run as **command runs**.
- **Reset**: a usage window that starts again by itself at its time. A **limit reset** is one the vendor gave the account to use when the person wants, until it expires (`LimitResets`). Centralu shows how many are left and never uses one.
- **Sidecar**: only a host the Tauri shell started directly; under a keeper the host is the keeper's child.
- **`@cc`, `CC_*`**: the package scope and environment prefix, from the project's earlier name.

## 3. Session state

Every change of state goes through the transition table in `packages/protocol/src/session-state.ts`, and the host runs the same rules on its copy (`core/session/state-parity.test.ts`).

- The UI never works out a session's state with conditions of its own. Every mark, list, count and button reads `packages/core/src/session/attention.ts`: what waits on the person, how the session looks, what Done does, and whether a hand-off suggests another tool.
- A stop with a known cause (network, usage limit, lost sign-in, quit) waits on the person until it is read, whatever state its turn ended in: its mark goes with its Inbox row, and the note in the session stays. An error with no known cause waits until Done.
- An approval or question request applies in any state: it is a fact the host received, not an inference. Its card stands beside the state. A card that opens in a turn sets it to `waiting_approval`, whoever asks; a session at rest stays at rest, so the state alone says whether a turn runs. What the person or an agent may do meanwhile asks for both (`cardOrTurn`). No state ends a card: it goes when it is answered or when the tool that asked withdraws it, and every process that ends withdraws its own. A further approval request waits behind the open one.
