# Attaching apps to sessions

## Which session gets which apps (decision 4)

| Session | Apps |
|---|---|
| Assistant | User-folder apps. The root apps of trusted projects it attaches when it needs one ([other-projects-apps.md](other-projects-apps.md), #1205); an untrusted project's root app reaches it under no preset. Two of one id are named apart, and a name once seen stays with its app (below) |
| A project's sessions, worktree sessions included | That project's apps, if the project is trusted |
| A builder | The above, and its own app (a user-folder app's builder has no project) |
| Any other | None |

Beyond this table, a project's session reaches an app **itself** when it needs one: an app another project shares, a
user-folder app, or another project's root app; and so does the Assistant, a trusted project's root app
([other-projects-apps.md](other-projects-apps.md)). `app find` lists them beside the session's own, and the first
`app find {app}` or `app call` on one attaches it, with the consent card where other-projects-apps.md asks one: there is
no attach or detach step. Apps that are `invalid`, `untrusted` or `failed` are not attached. The rule is checked again
**at every call**, not only when attaching: the `app` tool counts the session's apps at each call, so an app untrusted or
broken is refused at once.

Each app has a name in the session, `<id>`, which the `app` tool takes (below). A name a session has seen stays bound to
its app for the session's life (#1141, `session_app_names:<session>`, purged with the session): a later app with the
same id (the root app of another project, say) gets a name qualified by its project, `<id>-<project>`, never a name
another app held, one gone for the moment (its manifest broken mid-edit) included; an app reached on demand keeps to the
same book, and a name taken twice gets a number. **An untrusted project's apps attach nowhere**, its own project's
sessions included and under `auto` too (owner, #1141): the runtime refuses them for every caller.

**A session's tool list does not grow with the projects the person trusts** (#1205), nor with the apps it has (#2231):
no app's tools ride in a request; `app find {app}` lists them when the session asks. A server per app made every
request carry every attached app (Claude deferred them behind tool search, so their names still cost; Codex loaded
them), and giving the Assistant every trusted project's root app (#1141) meant ten servers it mostly never called for
ten projects that are apps. A rule that gives a session apps by a count that grows on its own (projects, shares) is not
added to decision 4; such apps are reached on demand ([other-projects-apps.md](other-projects-apps.md)). What it is
given is bounded by things the person set up for that session: its own project's apps, its own app as a builder, and
for the Assistant the user folder, where an MCP server the person approved for it lands (A-7). Measured with the app
`create_app` makes (two agent tools and the host's `run_status`), with 0, 3 and 10 trusted root apps: given to the
Assistant as servers, Codex 6,800 / 9,179 / 14,733 characters and 11 / 20 / 41 tools, Claude 6,800 / 7,004 / 7,483 (the
names alone); reached on demand, the same 6,800 in every case (`sessions/assistant-app-cost.test.ts`,
[tool-cost.md](../tool-cost.md) §12).
An app's tool list is the last one read, so starting a session does not start every app. If none has been read yet,
`app find {app}` for that app starts it and waits up to 15 s, then answers with what it has (`TOOL_LIST_WAIT_MS` in
`sessions/app-call-bounds.ts`, through `withTimeout`, #428).

## Apps through one Centralu tool (#2231)

Owner decision (2026-11-12, option B; #512's apps row): a session reaches its apps through Centralu's own server, never
through one MCP server per app. A server per app changes the session's tool list with its apps: a Codex thread fixes its
servers at `thread/start` and ignores `tools/list_changed`, so it never sees an app that arrives mid-thread, and each
attached app grows every request. Through one tool, the session's tool list is the same whatever apps come, go or change
their tools, on every CLI that has Centralu's tools, ACP agents included
([security-boundaries/app-servers.md](../security-boundaries/app-servers.md)).

**The tool**, `app`, is served to both roles ([agent-host/tool-profiles.md](../agent-host/tool-profiles.md) "Roles")
and takes `{action, args}` as Centralu's other tools do: one tool with actions, since a second tool would carry its own
name and schema envelope in every request.

| Call | Does | Answer |
|---|---|---|
| `app find {words?}` | The session's own apps (decision 4's and those it reached) and those it can reach (another project's, a user-folder app, a linked machine's), one per line with where it is, its name and the first line of its description; the words narrow the list | Names `app find {app}` for the first; `app guide` when nothing matches |
| `app find {app}` | That app's tools, with the read-only mark and the input schema; one app at a time. Reaches the app first if the session has not (the consent card where one is asked), and starts it if its list was never read (15 s bound, `TOOL_LIST_WAIT_MS`) | Names `app call`, on the app's `help` tool where it has one |
| `app call {app, tool, input?}` | Runs one tool of an app the session can use, reaching it first as `find` does | The app's own result under `From the app "<name>":` (`content` and `structuredContent` as the app gave them); a mismatch answers with the tool's schema and runs nothing |
| `app guide {topic?}` | How to build an app ([build-loop.md](build-loop.md)); for an app's builder, it first says which app it builds | The guide's text |
| `app check {app?}` | Restarts an app the session can edit (in its folder, or one it made) and reports its problems; the app it builds when left out | The report, or a refusal naming a session in the app's project |

An app made or reached mid-session is callable on the next call, the same turn included, on every CLI: the call counts
the session's apps at the call, and nothing is restarted.

**Names.** `app` takes the app's name in this session (`board`, `board-centralu`, `board-2`), from the same book
(`session_app_names:<session>`, #1141), so a name a session has seen never comes to mean another app. `app-board` is
read as `board`, the name an MCP server of the app would have. No app name is part of a tool name, so nothing cuts a
name to fit the 64 characters of `mcp__<server>__<tool>`.

**The one call path.** An `app` call reaches the hub's attachment of the session's live handle (`SessionAppsHub.liveFor`,
`Attachment.call`), which counts decision 4 and the attachment again and goes through `ExternalApps.call` (caller
`session`) ([trust-lifecycle-calls.md](trust-lifecycle-calls.md#one-call-path)). The host checks `input` against
the tool's `inputSchema` first (zod's JSON Schema reader, as Centralu's own tools are checked; a schema it cannot read is
not checked, as neither CLI checks one), so a wrong call costs no card and no run. A tool the session's list does not
hold (an app-only tool, a guess) goes to `ExternalApps.call` all the same, unasked and marked `notListed`: the runtime
refuses it and keeps the `rejected` row, so the app's runs show what an agent tried; and where the runtime's own checks
would let it run after all (a list that was stale or could not be read), `notListed` still refuses it, so it never runs
without the person's say.

**Approval is the host's, at the call, with the real arguments**, the same on every CLI (`SessionAppsHub.approveCall`; an inline view's call and a call in a chain the session started go through it on the one call path, `madeFor` (apps/external/chain-start.ts)). In order:

1. Only `call` runs an app's tool; `find` only reads and never asks. A turn a session's request started is the
   Assistant's own turn here (#2411).
2. A tool that runs unasked (`readOnlyHint`, `centralu/risk` `local`, or `routine` in the session's own project's app,
   `tool-risk.ts`): no card. `askWhen`/`askUnless` are read with the call's arguments on Codex too.
3. Otherwise the session's preset, read at the call (`PRESET_ASKS.appTool`, [presets.md](../security-boundaries/presets.md)):
   `ask` cards it on every CLI, whatever the person's own CLI mode (owner 2026-12-06); `auto` runs it with no card.

The card is the host's (`HostCards.askHost`) in the session's approval slot: an `other` card reading
`<app>: <tool> {arguments}`. Allow runs the call, Deny answers "The person denied this call. Nothing ran.", and Always
allows this call only (an app tool's card has no rule key). Codex never asks about Centralu's tools itself
(`default_tools_approval_mode: approve`), so nothing of Codex's stands in front of the card. On Claude, an `ask`
session's own permission rules that name `mcp__app-…` tools do not apply, since the CLI never sees an app tool; a Claude
mode other than `bypassPermissions` (`dontAsk`, `plan`, `auto`) gets the card as `default` does. Counted on one real
setup (2026-11-13): no rule named an `mcp__app-` tool, so no notice tells the person about it.

**Waiting, and stopping.** On Claude the card stands until the person answers, as the CLI's own does. A call through the
stdio bridge (Codex, ACP) answers within `BRIDGE_ANSWER_MS` (240 s), before the bridge (280 s) and Codex (300 s,
`tool_timeout_sec`) cut it: a card still unanswered then is withdrawn and the agent told to ask the person and call
again, and an app's run still going answers "still running" with its run id, followed with
`app call {app, tool: "run_status", input: {run_id}}`. Stopping or closing the session withdraws a standing card
and cancels the call (`cancelAll`), as it cancels a run. Codex's own ceiling for Centralu's tools stays 300 s.

**Cards and history.** A call's card shows the app and its tool: the adapters mark an `app call` with
`centralu: { app, tool }` and title it with its arguments (`centraluMark`, `appCallOf` in `adapters/tool-titles.ts`), so
the screen draws it as an app tool's call; the other actions read "Looked for apps", "Read the app guide", "Checked an
app" (`ACTION_LABELS`). A record of an `mcp__app-<id>__<tool>` call keeps its name and mark and renders as one. A live
`mcp__app-…` call is never marked: such a server is the repository's or the person's own. The inline view (B-1) joins a
call to its card: Claude passes the card id (`claudecode/toolUseId`) on the Centralu call; the Codex adapter notes an
`app call` item's app, tool and input (`SessionApps.noteCall`).

**Instructions.** The one system prompt every session with Centralu's tools gets says that apps are reached through
`app` ([agent-host/tool-profiles.md](../agent-host/tool-profiles.md) "One system prompt"); the tool's description and
its `help` action carry the rest, and `app find {app}` names an app's own `help` tool.

**Older window and host** (protocol.md §4, additions only). No shape a window reads changes. A record of an `app` call
carries the same `centralu` mark an app server's call had, so an older window draws it the same way (`centraluCallOf`
reads the mark first). `apps.reach` answers neither `restart` nor `bridge-failed` (nothing produces them). The bridge's
`assistant.tool` result has optional `content` and `structuredContent`. The bridge methods `apps.sessionTools` and
`apps.sessionCall` are removed (protocol.md §3.2): only an app bridge of an older host's Codex thread called them, and that
thread's process goes with the host that started it.

**Recordings and replay.** The Claude recordings `mcp-app.jsonl` (2.1.296, 2.1.316) are live runs of a session calling
`weather.forecast` through `mcp__centralu__app`; the replay checks the card's mark and that no `mcp__app-…` call is
left. No Codex recording of an `app` call exists yet: it needs a live run on a machine with Codex.

**What is deleted.** The Claude app proxy (`app-proxy.ts`) and the server sync for apps (`setMcpServers` on every
attach, detach and app change); the Codex app bridge (`CC_APP_SERVER` in `centralu-bridge.mjs`), the app part of
`thread-servers.ts` (per-tool `approval_mode`, `appApprovalModeFor`, `checkAppMode`, `appAttachment`), the elicitation
path for app servers in `server-requests.ts`, the thread restart after an attach (`appsRestartAfterTurn`), the adapters'
approval branches for app tools (`appToolUnasked`, the request hook's app branch, `appToolOf`), `SERVER_NAME_MAX`, and the
bridge RPCs `apps.sessionTools`/`apps.sessionCall`. Apps' own MCP servers stay: they are the host's backend.

**Measured** ([tool-cost.md](../tool-cost.md) §16): each role's tool list is the same size with 0, 3 or 10 apps on both
CLIs.

## Approval (decision 5) and what an app may declare

A tool the app annotates `readOnlyHint: true` is never asked about. Other app tools follow the session's preset, as the
table in [the section above](#apps-through-one-centralu-tool-2231) says, decided by the host at the call on every CLI.
The decision is made from the session's app's tool list, not from a name.

**A write can declare how risky it is** (`apps/external/tool-risk.ts`). Everything that is not read-only asks,
from a note in the app's own data folder to a merge, and the app call card asks every time and offers no
"always", so a session that works through an app is asked again for each call that is not declared below. A tool may say, in its `_meta`:

| `_meta["centralu/risk"]` | Means | No card when |
|---|---|---|
| `"local"` | Writes only this app's own data on this computer, and can be undone | Always, under every preset and in any app the session reaches. Only next to `annotations.destructiveHint: false` (the MCP default is `true`), so a tool that is silent about it still asks |
| `"routine"` | An ordinary write its own project would do anyway (a comment, a pull request). Not one that merges or releases: leave those undeclared, so a card stays the check on them | The app belongs to the session's own project (a trusted project: an untrusted project's apps do not attach). Not for a user-folder app, an app attached from another project, the Assistant, or `safe` |
| absent | Anything else | Never: it asks |

`_meta["centralu/askWhen"]`, an object such as `{ "push": true, "path": "*" }`, makes a `routine` tool ask when any
named argument holds the value named (`"*"`: is set at all). `_meta["centralu/askUnless"]`, such as
`{ "skipPrePr": "*", "dryRun": true }`, is the other way round: the call asks unless some named argument holds that
value, for a tool that is routine in one form only. The values are `true`, `false`, a string, a number or `"*"`; a
declaration the host cannot read (not an object, empty, a value that is a list or an object, which no argument could
equal) asks always. The host decides with the call's arguments on every CLI (#2231): an approval fixed when a Codex
thread starts could not read the arguments, so there a tool with either would always ask. A declaration
is a claim in the same way `readOnlyHint` is: it is read from the tool list of an attached app, never from a name; the
project's trust decides only `routine`, which is honoured for no app but the session's own project's. `app check` warns
about a declaration the host ignores or cannot read, and about an `askWhen` or `askUnless` on a tool that is not `routine`.

A call from a view is never asked about: the view is the control surface the app offers the
person. It is recorded as `view`.

### What the model reads from a result

A tool result can carry both `content` (text) and
`structuredContent` (JSON). The MCP specification treats the two as the same data: "For backwards
compatibility, a tool that returns structured content SHOULD also return the serialized JSON in a
TextContent block" (2025-06-18, Tools, Structured Content). The two agents differ in which one the
model reads. Measured on 2026-10-04 with a probe tool whose text said `TEXT-7381` and whose
structured part said `STRUCT-4402`:

- **Claude Code** (2.1.282, and 2.1.287 from the VS Code extension) replaces the text with the
  JSON of `structuredContent` before the model sees it, with or without an `outputSchema`. The
  model answered only `STRUCT-4402`.
- **Codex** (0.160.0, `gpt-5.6-luna`) calls MCP tools from a script the model writes, and the
  script receives the whole result. Without an `outputSchema`, the model's script printed the
  text (`TEXT-7381`); with one, it read `structuredContent` (`STRUCT-4402`). The `app` tool declares no
  `outputSchema` (one tool for every app's results), so Codex's script reads the whole result.

So keep the text and the structured part saying the same thing, and put any sentence the model must
read, such as "Status: On hold → Ready", inside `structuredContent` too (the project board app
leads with a `summary` field).

## Long calls and cancellation

- Codex ends an MCP call at 300 s (set explicitly, `tool_timeout_sec`), and the stdio bridge at 280 s. An `app` call
  through the bridge (Codex, ACP) answers within 240 s (`BRIDGE_ANSWER_MS`): a run still going then returns early with
  "still running" and its run id. The call carries on, its result reaches the view and the run record, and the agent
  follows it with the app's `run_status` (`app call {app, tool: "run_status", input: {run_id}}`): read-only,
  limited to this session's runs of this app, results kept for 1 hour and 50 per session. A card the person has not
  answered by then is withdrawn. Claude sessions simply wait.
- A view's own call is held by the view's SDK for 60 s (the MCP TS SDK's request timeout), unless
  progress arrives: ext-apps' `callServerTool` resets that clock on each progress notification.
  While a view's call is pending, the UI sends `notifications/progress` for the request's progress
  token every 20 s, and stops when the call settles or the view goes away. So a slow tool, or a
  wait for approval, does not make the view give up on a call the app is still running. A request
  sent without a progress token gets none (its SDK would not listen).
- Stopping or closing a session cancels every app call it started, including those that returned
  early, and withdraws a card that stands for one. The app receives `notifications/cancelled`, and, through the run id, whatever the app had
  asked the broker for is cancelled too, down the chain: another app's call it made, and an agent
  session it started, which is interrupted.
