# App servers

An app's server is code running as the user, with the user's files, network and processes. The
sandbox described under "App views" covers only its screens, and there is no process sandbox for
the server (out of scope for M4). So for a server the boundary is **whether it runs at all**, and
then who may call it:

- A project's apps start only in a trusted project (previous section). A cloned repository's
  `.centralu/apps/` does nothing until the user trusts the project, and an app that arrives later
  with `git pull` is governed by that same trust: there is no second gate for it. User-folder apps,
  approved MCP servers included, are trusted because the user put them there, an app an earlier
  build imported included ([imported-apps.md](imported-apps.md)), and so is the project such an app
  becomes when the host adopts it ([what-an-app-is.md](../apps/what-an-app-is.md#where-apps-live)).
- The host withholds its own environment: every `CC_*` and `CENTRALU_*` variable is removed (the
  WebSocket token is one; with it an app could call every RPC). The app receives its declared
  secrets, `CENTRALU_APP_ID` and `CENTRALU_APP_DATA` (`app-start-env.ts` `spawnSpec`; test "receives its
  data folder (created for it) and only its declared secrets, never the host's own variables").
- Secret values live in `app-secrets.json` (0600) and are replaced by their names in the app's log,
  run records (arguments, errors, kept failures), error bundles and the text of a failed start, which the list, a check
  and a caller's refusal carry, and the app's own error text a check report or a failed resource read quotes (`#1142`:
  `app-check.ts`, `app-resources.ts` `maskedError`; tests "a check report quotes …", "a resource read that fails …") (`secrets.ts` `redactor`, `app-process.ts` `AppLog` and `AppProcess.start`; tests "stderr
  goes to the app's own log, with secret values masked by name", "an app that fails to start with the value in its
  error leaves only the name in the list, the bundles, the check and the refusal"). Each value is also replaced in its JSON-escaped form (#838), since run records keep
  arguments as JSON, where a multi-line key or one with quotes is spelled differently, and each line of a
  multi-line value of 16 characters or more on its own, since the app's log is masked a line at a time. A run record's
  arguments and kept result are masked string by string before they become JSON, then as JSON (`runs.ts`
  `maskedJson`): a value holding the secret already JSON-escaped (JSON passed as text) was escaped a second time,
  a spelling neither form matched (`redactor.test.ts`). Arguments are hashed only after redaction. The person enters values through
  `apps.setSecret`, which accepts only names the manifest declares and never returns a value: the
  app list carries only whether each declared name is set, and refusals never quote the value. A
  test looks for the value, as a string, in the app log, run records, kept failures, error bundles,
  the list, broadcasts, the host console and the RPC replies, with an app that leaks it on purpose
  (`app-secrets.test.ts` "even when the app leaks the value into stderr, a failure message, or an
  argument, only the name remains in the log, run record, error bundles, list, broadcasts,
  console, and RPC answer"). In the UI the field is a
  password field that is emptied once sent (`e2e/app-share.spec.ts`).
- Every call goes through the host, which enforces tool visibility in both directions: views reach
  only `app` tools, agents only `model` tools, and a refused call never reaches the app
  (`runtime.ts` `call`; `mediation.test.ts` "a screen cannot call a model-only tool, and a session
  cannot call an app-only tool — the call never even reaches the app"; with third-party apps,
  `e2e/public-apps.spec.ts`). The
  session side re-checks decision 4 at every call, so a detached app cannot be reached by a stale
  tool name.
- A session reaches its apps through one Centralu tool, `app` (#2231, [apps/attaching.md](../apps/attaching.md#apps-through-one-centralu-tool-2231)),
  never through an MCP server of the app's: the CLI sees no app tool, so no rule or mode of the CLI's decides one. The
  host decides at the call, with the call's arguments: `list` only reads and never asks; `call` checks the arguments
  against the tool's schema, then runs a tool that only reads (or is declared `local`, or `routine` in the session's
  own project) unasked, and otherwise asks per the session's preset (`ask` always, whatever the person's own CLI
  settings; `auto` never: `PRESET_ASKS.appTool`, [presets.md](presets.md)) with the host's card
  (`SessionAppsHub.approveCall`, `sessions/session-apps.ts`; the rows in [approvals.md](approvals.md)). The same check
  runs on the one call path for an inline view in the session's conversation and for a call an app makes in a chain the
  session started (`madeFor` (apps/external/chain-start.ts)). **ACP agents get apps** with this change, a
  trust change: until #2231 an ACP session had none (`appAttachment` answered `failed`). They get the same host gate
  and the same presets as Claude and Codex, through the same bridge credential as Centralu's other tools (it names the
  session, and the host counts that session's apps). An ACP agent's own permission requests
  (`session/request_permission`) cover its own tools only, so under `ask` every app tool that does not only read asks
  (`bridge-apps.test.ts` "under ask, its write raises the host card and runs only on Allow; a Deny runs nothing").
  Its Stop cancels the session's app calls and withdraws a card standing for
  one, with or without a turn running, and closing the session closes its apps, as on Claude and Codex
  (`acp/session.test.ts` "the Stop cancels the session's app calls…").
- A project's session reaches another project's app only by attaching it (#371 part A, apps/other-projects-apps.md),
  and another project's inner app only on a linked machine, when three things hold, each read again
  at every count of the session's apps and so at every call: the person shares that app there (off
  by default, per app), the person allowed it on the project's card in the calling session (every
  time: "once" lasts for that attachment, nothing is kept), and both projects are trusted. Another
  project's inner app on this computer attaches to no session, shared or not. A session
  in an untrusted project attaches nothing, so a planted AGENTS.md cannot pull another project's
  tools into it. User-folder apps attach without a card, as they are the person's own, and so does
  another trusted project's root app (#1141), which its project's trust covers (the trust card lists
  each app with what it can do, and the inbox says once when a trusted project gains
  one); that does not widen what the session could already run, since the calls follow the session's
  preset. An untrusted project's apps attach to no session, under any preset. The app
  still runs in its own folder with its own data, and its calls are recorded with the calling
  session (`app-access.test.ts`, `app-access-manager.test.ts`).
- The broker pipe (fd 3) is handed only to that process, so there is no token to steal. A broker
  call must carry the run id of a call the same app is handling on the same pipe; no id, an
  invented id, a finished run's id and another app's live id are all refused, logged and recorded
  without a parent, so an app cannot put rows into another app's chain (`broker.ts`;
  `mediation.test.ts` "a broker call with no run id is refused (an app waking itself up on its
  own)", "a made-up id, a finished run's id, and another app's live id are all refused";
  `broker-records.test.ts`). Broker work is
  cancelled with the call it serves, down to an agent session it started. The one exception is
  `busy` (#1236): an app says it is busy with background work, or no longer, without a run id. It
  asks for nothing outside the app: it only keeps the app's own process from the idle rule, and only
  when the manifest declares `uses.background` (in `uses`, so the trust card lists it). The hold shows on the app's sidebar row as its Stop icon button,
  whose tooltip and label carry the reason ("Running: <reason>. Stop it; …"; the row writes no busy
  text, #1928). It ends with the process, and the person stops it from that button, its row in Settings or its view
  (`app-lifecycle.ts` `setBusy`; `busy.test.ts`, `e2e/apps.spec.ts`). A host that starts again
  starts the apps that held busy when the last one stopped (`app-busy.json`), but only one still
  allowed to run (trusted, enabled, not failed) and still declaring `uses.background`; the person's
  Stop and a crash remove its record (`busy-book.ts`, `ExternalApps.resumeBusy`).
  The other is `notify` (#1161 item 1): an app that declares `uses.notices` posts a
  notice into a session that called it, from a timer, without a run id. It can reach only those
  sessions: a call a session's chain started carries an address for that session, the session id
  with a MAC over (app, session) under a key kept in the data folder (0600), so a session id read
  from `sessions.list`, another app's address or a made-up one opens nothing. The text reaches the
  agent as mail from the app that needs no reply, every line quoted ("Text an app sends"; design §12);
  every notice, sent or refused, is a run record naming the session (`notices.ts`, `desk.ts` `notice`;
  `notices.test.ts`, `app-mail.test.ts`).
- What an app may ask the broker for is declared in its manifest's `uses`, and what is declared is
  the consent (#2237): the person decided to run the app with its `uses` shown (the project's trust,
  the user folder), so a declared request (an agent tool, another app, a host
  data name) runs with no card and nothing remembered, under every preset (#2633, owner 2026-12-06 Q4). Undeclared
  requests never run. `BrokerDesk.permit` refuses only a deny the person remembered (on an older build's card), at any
  `uses`, and so does a stored word this build does not know (#384), until they forget it in Runs → Permissions
  (`desk.ts`; `capabilities.test.ts`, `app-capabilities.test.ts`, `host-data.test.ts`, `call-app.test.ts`). The reasoning:
  [Design (#2237, #2633)](#design-2237-2633-a-trusted-projects-declared-uses-is-the-consent).
- An agent an app asks for runs in a new session the person can see, under `auto`, the default
  every new session gets, never above any session with a call open into the app (owner decision
  2026-11-05; the rule and its residual under "An agent an app started" in [approvals.md](approvals.md)), with no apps attached, and receives the task as mail from the app ("Text an app sends", design §7;
  `app-mail.test.ts` "starts the session at once under auto and answers with its id and the mail"). Its text may carry what the app fetched from elsewhere, and
  under `auto` nothing it does waits for the person (the residual under "An agent an app started" in [approvals.md](approvals.md)). Its settings files
  follow the project's trust like a worker's; a user-folder app's agent, which runs in the
  Assistant's folder, reads only the person's own settings, never that folder's files
  (`settingFilesFor`; `setting-files.test.ts`).
- Runaway limits: a chain holds at most 3 app calls and never calls the same app tool again on its
  own path (design §7 keeps it). Sessions an app starts have no cap: the warnings of design §5.7 only. Every request, refusals
  included, is a run record under the call that caused it (`limits.test.ts`,
  `broker-records.test.ts`, `app-chain.test.ts`).
- Stopping an app closes stdin and fd 3 together. An app still running after the grace has its
  whole process tree ended, SIGTERM then SIGKILL, descendants that outlive their parent included
  (`app-process.ts` `stop`, `kill-tree.ts`, #149). An app that exits by itself has its own process
  group ended the same way, SIGTERM then SIGKILL after the grace (`stopGroup`), and disposing the
  runtime stops every process it started, including ones a restart replaced
  (`lifecycle.test.ts`).

Limits:

- Nothing confines what a running app server does with the user's privileges. Trust is a decision
  about code, not a sandbox.
- A session that called an app with `uses.notices` once can be told by it for as long as the session
  exists: an address does not expire, and nothing but the rate limit bounds how often the app speaks.
  The text is the app's, framed as such, and grants nothing; the person reads it in the conversation.
- An app that declares `uses.background` decides when it is busy: one that never releases keeps
  running until the person stops it or Centralu quits. The row shows the hold the whole time; nothing
  limits how long it lasts.
- The data folder is outside the repository so that runtime files are never committed. It is not
  an isolation boundary between apps: they all run as the same user.
- Redaction is literal string replacement. Values shorter than 4 characters, and values the app
  transforms (encodes, splits), are not caught. Neither are JSON spellings other than the raw value, its
  `JSON.stringify` form and one more level of escaping: a value escaped with `\uXXXX` where JSON.stringify writes
  the character itself (.NET writes `+` as `+`), or JSON nested two levels deep in text, keeps the secret in a
  run record.
- Visibility decides who may call a tool, not what the tool does.
- Sharing an app and allowing a linked machine's project are about which sessions may call it, not what it
  does with what they send: an attached app receives whatever the calling session's agent passes it,
  which can include that project's files or conversation.
- A permission is per capability, not per request, and in a trusted project it is the app's declaration: an app
  that declares an agent runs agents whenever it decides, with no card, and the app decides what to ask them (#2237,
  #2633). The agent runs under `auto` held to every session with a call open into the app (owner decision 2026-11-05: an
  `ask` session's call keeps it at `ask`), and what it may read is whatever its session can read.
  What bounds it: each is a visible session and a run record, and the warnings of design §5.7 (no cap, design §7).
- A changed `uses` applies with the pull that brings it, as the app's code does: nothing tells the person, and nothing
  asks (#2237, #2633). To stop an app using something, turn the
  project's trust off, remove the app or its `uses` line, stop it, or keep a remembered deny.
- `sessions.list` gives session names, and an automatically named session is named after the first
  words of its first message. It never lists a session in the session archive (FR-22), and no app capability or
  agent tool restores or deletes one for good — only the person, in Settings.
- fd 3 on Windows is an overlapped pipe (apps/broker-and-rpcs.md "The broker: agents, other apps, host data"). The broker suites pass in the Windows CI
  job with Node apps; nobody has run a Python app or the packaged app on Windows.

## Design (#2237, #2633): a trusted project's declared `uses` is the consent

An app's first use of a capability raised a card (`BrokerDesk.permit`) whatever the project's trust or the caller's
preset, until #2237 made a trusted project's declared `uses` the consent: the person decided to run the app with its
`uses` shown, as #673 made a trusted project a session's consent to start agents. #2237 kept the card for one case, a
caller under `safe`, so that a `safe` session could not start through an app's read-only tool an agent it could not start
itself (#606). With `safe` gone (#2633, owner 2026-12-06 Q4) that card goes, with the screen's question over a pinned
view (`apps.questions`, `apps.answerQuestion`, `external_app_questions_changed`, the `capability` card kind): no preset
asks before an app uses what it declares.

- **What stays.** A deny the person remembered refuses at any `uses`, and so does a stored word this build does not
  know (#384), until they forget it in Runs → Permissions. A remembered allow decides nothing; the panel shows it as
  outdated. An undeclared request never runs.
- **What the person has instead.** The agent an app starts runs at the lowest preset among the calls open into the
  app (`appAgentPreset` over `AppCalls.agentCallers`), so an `ask` session's call keeps it at `ask`. A session's own
  call of an app tool, an inline view's call in its conversation and a call in a chain it started are carded by its
  preset ([presets.md](presets.md), `PRESET_ASKS.appTool`).
- **To stop an app using something:** turn the project's trust off, remove the app or its `uses` line, stop it, or keep
  a remembered deny.
- **Residual.** A declared `run_agent` from a screen the person opened, with no session's call open into the app,
  starts an `auto` agent with no card (owner 2026-11-05: the frame relays the app's own calls, so a screen's call is no
  proof of a person's gesture). A linked host on an older build still asks over its own card.
