# The shared session core (#1654)

Proposed 2026-10-27. Part of #59 and #1599. Owner order (#59, 2026-10-26): the OS seam, then one session core that the
Claude, Codex and ACP adapters share, then Antigravity (`agy`) as the first new tool on it
(`antigravity-adapter.md`). Since 2026-10-27 Antigravity runs as Google's ACP agent on the ACP wire instead
([antigravity-acp.md](antigravity-acp.md)); §8 and the `agy` parts of §9 are kept as the reasoning of the time. A design to agree on before code: what
the three adapters do today, side by side (§1); where one concept is computed twice and which copy is right (§2); what
the core owns and what stays per tool (§3); the seam (§4); how the core reaches processes through `Os` (§5); how
recorded frames test it (§6); the pull requests (§7); Antigravity on it (§8). A record like the rest of `plans/`, so not
mirrored in Korean. This document lands in the first code pull request (owner rule); nothing on screen changes.

**Status (2026-11-06).** PRs 1, 2, 3 and 5–8 landed (frame tap #1665; recordings #1972, #2041, #2042; process seam #1668; ACP
ledger #1674; Codex #1733 and Claude #1838 on `MidTurnLedger`; decision order #1858), and so did Antigravity (#1680) and the
owner's Stop decisions of 2026-11-01 (#1849). Claude's own copy of the process start went with #2054 (its keeper spawn and
adopt stay as they are: the keeper is being removed, #1895); ACP's `pathsOf` and `editPaths` became one with #2052 (PR 9's
`core/events.ts` is not built: the hygiene helpers are already shared and each adapter calls them, so a wrapper would add
lines and no reuse); Q4's upper bound for Claude and ACP is #2057. **Open: PR 4** (`tool-process.ts` on `Os`). The host watch
(`HOST_WATCH`, `endsWithHost`) stays outside `Os` (§5), and every tool starts behind it on macOS and Linux, so `Os` would
cover only the Windows start; its worth is in the adapter tests moving onto `memoryOs`, which is a larger change than a move
and is a proposal, not a step yet. The `stopConfirmMs` setting stays: the adapters' tests set it (20 ms to see the notice,
60 s to keep it away).

Measured against main at `ef5bb172c` (2026-10-27), #1626 (`centralu/kp1618-resume`) and #1650
(`centralu/os-interface`), by reading the code; nothing was run. Paths are under `packages/agent-host/src/adapters/`
unless they say otherwise. Line numbers are main's.

## 1. What each adapter does today

Marks: **S** the same in all (shared code already), **I** the same idea in different code (the core's to own),
**T** truly per tool (stays with the tool).

| Concern | Claude | Codex | ACP (Cursor, OpenCode) | Mark |
|---|---|---|---|---|
| Process start | the Agent SDK's `query()` starts it through `spawnClaudeCodeProcess` (`claude/sdk-query.ts:146`), which calls `spawnLocalAgent` or the keeper (`claude/session.ts:213`, `spawnProcess:428`); args built by the SDK | `CodexClient` (`codex/client.ts:95`) `spawnLocalAgent(codexLaunch(...) + app-server)`; keeper: `launch-config.ts:spawnInKeeper:183` | `AcpAdapter.createSession` (`acp/adapter.ts:48`): `profile.launch` → `processSource.spawn` or `spawnLocalAgent({endsWithHost: true})` (`:58`) | **I**: one start path, three call sites; the launch spec is **T** |
| Ending with the host | not set: relies on stdin EOF and the SDK's TERM | not set: relies on stdin EOF (`client.ts:91`) | `endsWithHost: true` (`HOST_WATCH`, `local-process.ts:44`), `noteTree` every 2 s while a shell runs (`acp/session.ts:watchCommands:314`) | **I**, differs (§2.6) |
| Stop and kill | `query.close()` (SDK: EOF, then TERM; on Windows the SDK waits 2 + 5 s), `ClaudeAdapter.settle` waits `exitGraceMs` on Windows (`claude/index.ts:469`) | `CodexClient.dispose:247`: EOF, `waitForExit(2000)`, SIGKILL | `AcpConnection.dispose:259`: EOF, 2 s, SIGKILL; `session/close` first if advertised (`acp/session.ts:548`) | **I**; the tree kill under it is **S** (`LocalAgentProcess.kill:207`, `kill-tree.ts`) |
| Stream framing | the SDK parses stream-json; the adapter sees typed messages (`ClaudeSession.read:262`) | `lineSplitter` + JSON-RPC routing, random id prefix (`client.ts:128`, `onLine:154`, `request:216`) | `lineSplitter` + JSON-RPC routing, random id prefix (`acp/connection.ts:163`, `onLine:188`, `idPrefix:157`) | **T** (Claude), **I** (Codex and ACP: two JSON-RPC clients) |
| stderr | 8 KB tail (`LocalAgentProcess.stderrTail:190`), `withStderrTail` (2,000 chars) on a crash | the same, `withStderrTail` | console per line (500 chars), the last 5 lines inline on a crash (`acp/session.ts:onExit:512`) | **S** tail, **I** message (§2.5) |
| Turn start and end | `deliver:540` opens, a `result` closes (`:350`); a turn the CLI starts is seen by `user_message_uuid` | `turn/start` (`codex/session.ts:sendInput:522`), `turn/started` and `turn/completed`, `CodexTurns` (`codex/turns.ts`) | `enqueue:223` → `run:245` (`session/prompt`), its answer's `stopReason` ends it (`endTurn:278`) | **I** ledger, **T** wire |
| Input during a turn | mid-turn (the SDK's input generator), `turnInputs()` | merged into the running turn by Codex; queued behind a blocking `/compact` or `/review` (`pendingInputs`, `flushPending:591`) | queued by the host, one prompt at a time (`midTurnInput: false`) | **I**: a host queue exists twice (Codex blocking turns, ACP) |
| Interrupt | `query.interrupt({cancelQueued})` (`interrupt:653`), stop-confirm timer 10 s (`awaitStop:726`) | `turn/interrupt` (`interrupt:683`); refused → `stopNotConfirmed`; no timer | `session/cancel` (`interrupt:351`), timer 10 s, cancel re-sent once (`resendLostCancel:410`) | **I** (§2.4); the request is **T** |
| An interrupt nobody here asked for | not possible | `INTERRUPTED_BY_TOOL` (`codex/session.ts:467`) | `INTERRUPTED_BY_TOOL` (`acp/session.ts:289`) | **I** |
| Input receipts | `InputReceipts` (`create`, `accept`, `complete`, `failAll`) when the CLI has the receipt capabilities (`claude/tracked-input.ts:10`) | `InputReceipts` (`create`, `bind`, `endTurn`, `failAll`), `clientUserMessageId` | not used: drives `InputObserver` by hand (`run:249`, `:268`); a stopped input completes | **I**, differs (§2.3) |
| Undelivered input on exit or dispose | `undeliveredError` (`session-kit.ts:32`) | the same, plus `reportUnsentWhileWaking:778` | the same, `dropQueue:520` | **S** |
| Resume | SDK `resume` option (`sdk-query.ts:211`); id from `system/init` | `thread/resume` (`thread-open.ts:60`), `resumeFailure:129` (`conversation_locked`), lazy resume (`LAZY_RESUME_WAIT_MS` 3 s, `background-resume.ts`) | `session/load`, else `session/resume`, else `session_not_found` (`acp/session.ts:open:140`); replay dropped while loading | **T** |
| History read-back | SDK `getSessionMessages` (`claude/history.ts:123`) | `thread/turns/list` paged (`codex/history.ts:88`), fallback `thread/read` | none (`external-conversations.ts` skips ACP tools) | **T**; the output shape is **S** (`history-events.ts`) |
| Approvals: transport | in-process `canUseTool` callback (`claude/session-cards.ts:69`) | server requests (`codex/server-requests.ts:114`) | `session/request_permission` (`acp/session.ts:onRequest:428`) | **T** |
| Approvals: decision order | own tools, request-turn reads, `auto`, unasked app tools, granted reads, the `edits` grant, AskUserQuestion, always-allow, card | always-allow, the `edits` grant (`mayGrantEdit:224`), card; elicitations by server | `auto`, Centralu's tool (`profile.centraluToolOf`), the `edits` grant, always-allow, card (`grantedWithoutCard:452`) | **I** (§2.7); `PendingCards`, `CardIds`, `AlwaysAllowRules`, `insideFolder` are **S** |
| Presets → tool | `permissionOptionsFor` (`claude/permissions.ts:90`): permission mode, setting sources | `permissionOptionsFor` (`codex/launch-config.ts:25`): approval policy and sandbox | Cursor: `auto` only; OpenCode: inline config at launch (`opencode/config.ts:presetEnv:29`) | **T** |
| Compaction boundary | `system/compact_boundary`, trigger from the tool (`claude/cli-messages.ts:181`) | `contextCompaction` item and the old `thread/compacted`, deduplicated (`codex/normalize.ts:CompactionMarks:54`); manual when our compact turn runs (`codex/session.ts:425`) | `compaction_update` (`acp/normalize.ts:208`); manual when our compact turn runs (`acp/session.ts:285`); OpenCode infers it (`inferredCompaction:346`) | **I** (manual vs auto), **T** (signals) |
| Context reading | `getContextUsage()` after each result (`reportContext:605`): `window > 0 && used >= 0` | `thread/tokenUsage/updated` `last` over `modelContextWindow`; above the window dropped (`codex/token-readings.ts:42`, `:90`) | `usage_update` when `used > 0 && size > 0` (`acp/session.ts:384`) | **I**, differs (§2.2) |
| Token usage | process total, shared `token-usage.ts` (`tokenCount`, `addTokens`) | thread total, own `splitInput` and `finite` | one turn's, own `tokenUsage` (`acp/normalize.ts:220`) | **I**, differs (§2.1) |
| Files touched | `TouchedFiles` (after an ok result, #843) | at item completion (after it ran) | on the call, before any approval (`acp/normalize.ts:175`) | **I**, differs (§2.8) |
| Images | `inlineImageEvent` (8 MB cap) | `mcpImageEvents`, `imageEventFromDisk` | `inlineImageEvent`, as the others (built, #2479) | agree (§2.9) |
| Unknown frames | `UnmappedTypes` + `CLAUDE_KNOWN_TYPES` | surface drift (`codex/surface.ts`) | `UnmappedTypes` + `KNOWN_UPDATES` | **S** |
| Recorded frames (#1498) | none | none | `frameRecorder` wired in `acp/adapter.ts:52` through `AcpConnection`'s `onFrame` (now the process tap, §6.1); 19 recorded scenarios replayed (11 Cursor, 8 OpenCode) (`acp/replay.test.ts`) | **I**: only ACP records (PR 1 moved it to the process tap and added Codex, §6.1) |
| Crash vs asleep | stream ends while not closed or detaching → `adapter_crashed` (`read:294`) | idle → `session_live asleep`, else `adapter_crashed` (`codex/session.ts:168`) | idle and open → asleep, else `adapter_crashed` (`acp/session.ts:onExit:495`) | **I**, differs (§2.5) |
| Retries shown | `RetryActivity` via `system/api_retry`; sign-in race resend (`claude/refresh-race.ts`) | `RetryActivity` via `willRetry` | none | **S** helper, **T** signal |
| Host swap: detach | `detach:469`: `proc.detach()`, no signal | `detach:812`: `client.detach()`, no signal | none: no `detach` | **I** |
| Host swap: adopt | takes over the running turn; lost in-process calls interrupted (`releaseLostCalls:445`); tasks seeded | takes over: "Already initialized" accepted, running turn found (`thread-open.ts:220`), approvals re-sent by `thread/resume` | SIGKILL the adopted process, close its open calls as failed, reopen with `session/load` (`acp/adapter.ts:closeAdopted:88`), `takesOverTurn = false` | **T** (what the wire allows), **I** (open calls closed) |

What the table says: the wire (framing, requests, history, resume, presets) is per tool and stays so. The life around
it, a process, a ledger of turns and inputs, the stop, the cards and their decision order, the exit, the frames, and
the event hygiene, is the same idea written three times, with real differences in a dozen places (§2).

## 2. One concept, more than one copy

Each is a finding to decide, not a silent choice. "Right" below says which copy the core should take and why; where a
copy is wrong today the fix is its own small pull request (§7.3), never folded into a move, so a move stays a move.

### 2.1 Token usage: a running reading, or one turn's

`usage_update.tokens` is "a running reading" (`protocol/src/events.ts:443`, `entities/usage.ts`: Claude's result is
cumulative over the process, Codex's `total` over the thread), and the host keeps the last one as is
(`sessions/session-events.ts:441`, `m.usage = e.tokens`).

| | Sends | Sanitizing |
|---|---|---|
| Claude `turn-ending.ts:61`, `normalize.ts:withRequest:330` | the process total plus each request since; `costUsd` = `total_cost_usd`; a `request` per model request | `tokenCount` (rejects NaN, negatives, non-numbers) |
| Codex `token-readings.ts:42` | the thread's `total`; a `request` per change of `last` | `finite` (lets a negative through; input clamped by `splitInput:19`, output not) |
| ACP `acp/normalize.ts:tokenUsage:220`, `acp/session.ts:283` | **this turn's** `PromptResult.usage`; `costUsd` is this turn's delta (`turnCost:337`); no `request` | `?? 0` on schema numbers; `thoughtTokens` added to output |

**Right:** Claude's and Codex's (the contract). An ACP session's token figure is one turn's where the others show the
session's, and it feeds nothing to the prompt cache ledger (by reading; the screen effect not checked). The core's
`events.ts` keeps a running sum for a tool that reports per turn, through `tokenCount`. A fix with its own pull
request (§7.3); can start now.

### 2.2 The context reading's guard

Three guards for one `context_update`:

| | Emits when | Drops |
|---|---|---|
| Claude `reportContext:605` | `window > 0 && used >= 0` | nothing else; a `used` of 0 is shown |
| Codex `tokenUsageEvents:42` | a window is found | a reading above the window (logged once) |
| ACP `acp/session.ts:384` | `used > 0 && size > 0` | a 0 (measured: a cancelled turn reads 0 just before it ends) |

**Right:** Codex's upper bound for every tool (a share above 1 is a misread field, never a full context), and ACP's
zero rule for every tool whose 0 is a transient (ACP, measured); Claude's read happens after a result, where 0 is not
seen in practice (assumed, not measured). Proposed core rule: `window > 0 && used <= window`, with "0 means no reading"
a per-tool flag. Adding the upper bound to Claude and ACP is a behaviour change on an impossible input only: its own
pull request (§7.3).

### 2.3 Input receipts

Claude and Codex use `InputReceipts`; ACP calls `InputObserver` by hand and keeps its own `done` promise. They differ
in two places:

| | `accepted` | An input whose turn was stopped |
|---|---|---|
| Claude | the CLI echoes `user_message_uuid` (`claude/session.ts:346`) | fails (`failAll` on interrupt, `:665`) |
| Codex | the `turn/start` answer binds it (`codex/session.ts:640`) | fails (`failAll`, `:681`) |
| ACP | **before** `session/prompt` is written (`acp/session.ts:249`) | **completes**: a `cancelled` stop reason is a result, so `observer.complete()` and `done.resolve()` (`:272`) |

`InputObserver.accepted` means "the tool took the input" (`contract.ts:282`). **Right:** Claude's and Codex's: a
stopped input fails, so a stopped delegation is not reported as finished (by reading). ACP accepting at the write is
the nearest it can say (`session/prompt` has no earlier answer), so that one is per tool. ACP also does not mint ids
through `InputReceipts.create`, so after #1626 its inputs carry no Centralu mark (`centraluInputId`); nothing reads it
for ACP today (no history read-back). The ledger uses `InputReceipts` for all; ACP's "stopped completes" is a fix
with its own pull request (§7.3), before ACP moves onto the ledger, so the move stays a move.

### 2.4 Stop confirmation

Claude and ACP start a 10 s timer after a Stop and say `stopNotConfirmed` when no confirmation comes; ACP also re-sends
`session/cancel` once. Codex has no timer: it says `stopNotConfirmed` only when `turn/interrupt` is refused. The
constants are separate (`STOP_CONFIRM_MS` in `claude/index.ts:168` and `acp/adapter.ts:13`), and the notices say it
differently ("…after N s. The turn is still running." against "…; the turn may still be running."). What a Stop
releases differs too: Claude releases approvals and questions and cancels app calls; Codex denies this thread's
approvals and cancels app calls; ACP closes approvals and leaves app calls (`opts.apps` untouched). Claude's comment
says it waits "the way Codex waits for its `turn/completed`", which Codex does not bound. **Right:** the timer
(Claude and ACP): a Stop the tool accepted and never acted on is the case the timer exists for, and Codex's
`turn/interrupt` answer is an acceptance, not a confirmation that the turn ended. Codex gaining the timer is a visible
notice in a case that today shows nothing: a behaviour change, its own pull request, and an open question (§9.2).
Decided on #1654 after PR 7: one bound and ACP's words for every tool, and a Stop is confirmed only by the turn's end.

### 2.5 The exit: crash or asleep, and its message

| | Idle exit | Exit in a turn or while opening | Message |
|---|---|---|---|
| Claude | `adapter_crashed` (any exit not ours; asleep since the Q1 fix, §7.3) | `adapter_crashed` | the SDK's error + `withStderrTail` (last 2,000 chars) |
| Codex | `session_live asleep` (#1397) | `adapter_crashed` | `codex app-server exited (code N)` + `withStderrTail` |
| ACP | `session_live asleep` | `adapter_crashed` | `<label> exited (code N): <last 5 stderr lines>` |

**Right:** Codex's rule (#1397: a process that goes while nothing runs is asleep, not crashed), which ACP follows.
Whether Claude can see an idle exit at all is the open part: Claude Code exits on its own only on a crash or a kill
(assumed); a Mac logout kills an idle Claude session as well, so the #1397 reasoning applies. The message: one format,
`withStderrTail`'s, since `failureSentence` (`sessions/interruptions.ts:48`) cuts at `stderr:` and ACP's inline tail
has no such marker, so a word in Cursor's stderr can be read as the turn's network failure (by reading). Both changes
are their own pull requests (§7.3).

### 2.6 Ending with the host

Only ACP starts behind `HOST_WATCH`. Claude and Codex rely on stdin EOF when the host dies (#57). EOF ends the CLI,
and the CLI ends its MCP servers, unless the CLI is wedged; `HOST_WATCH` ends the group whatever the CLI does (#1562
review: Cursor with the bridge outlived a SIGKILLed host). **Right:** `endsWithHost` for every locally started CLI
(the stronger guarantee; Claude and Codex were never measured to outlive a host, assumed safe). It changes what runs
on macOS and Linux: its own pull request, after the process seam, with a real-OS test per tool (§9.3). Decided (#1654,
Q3): part of the process seam itself; done in PR 3 (§5.1).

### 2.7 The approval decision order

The steps are the same set, in three orders:

| Step | Claude | Codex | ACP |
|---|---|---|---|
| Centralu's own tools allowed | 1 | (elicitation by server) | 2 |
| `auto` | 3: **deny** (in `bypassPermissions` the callback is reached only when an `ask` rule matched, a hook answered `ask` or the CLI's own check asked; `claude/session-cards.ts` `autoRefusal` says which (#2134)) | (the tool's policy allows; no request comes) | 1: **allow** |
| `edits` grant inside the folder | 6 | 2 | 3 |
| always-allow rule | 8 | 1 | 4 |
| card | 9 | 3 | 5 |

The order matters only where two steps answer differently. The "allow" steps commute. The one "deny" step is Claude's
`auto`, and Claude puts Centralu's own tools before it on purpose (#382: an `ask` rule naming `mcp__centralu` used to
refuse them in `auto`); ACP's `auto` allows, so its place does not change an outcome. Claude's extra steps
(request-turn reads, unasked app tools, AskUserQuestion) are Claude features. **Right:** one ordered pipeline in the
core, `own tool → tool's pre-steps → auto → edits → always → card` (built as `… → always → edits → card`, §4.4), where `auto`'s answer is the tool's (Claude: deny,
ACP and `agy`: allow) and each tool supplies only the classification of a call (its kind, paths, server). This keeps
every current outcome (by reading): no behaviour change.

### 2.8 Files touched before the call went through

`TouchedFiles` (`file-changes.ts:55`) marks a file "edited by agent" only after an ok result (#843: a denied edit used to
mark the file). ACP emits `files_touched` when the call is first announced (`acp/normalize.ts:175`), before
`session/request_permission` is answered, so an edit the person denies in an OpenCode session still marks its files.
**Right:** `TouchedFiles`. A bug today (by reading; not reproduced): its own fix pull request, which can start now.
Codex differs on purpose and stays so: it marks a failed patch too, since a patch is applied file by file and the item
does not say which files were written before it failed, and marks nothing for a declined one
(`codex/normalize.ts:224`). The core's rule is therefore "never before the call went through; a failed call is marked
when the tool cannot say what it wrote", which `TouchedFiles.result` takes as a per-tool flag.

### 2.9 Images without the cap

`images.ts:inlineImageEvent` caps an inline image at 8 MB (the event travels over the socket to the UI). ACP emits
`message_image` through the same `inlineImageEvent` since #2479 (it passed the data as is before).

### 2.10 Smaller copies

| Concept | Copies | Agree? |
|---|---|---|
| Edit paths of a call | `acp/normalize.ts:pathsOf:240`, `acp/session.ts:editPaths:565`; Claude `tool-summary.ts:editedPaths:57`; Codex `items.ts:fileChangesOf:189` | ACP's two agree with each other; each reads its tool's shape (**T**), the two ACP copies become one |
| Approval card detail | `claude/tool-summary.ts:approvalDetail:139`, `codex/approvals.ts:approvalDetailFrom:30`, `acp/session.ts:detailOf:573` | per tool shape over the shared `fileEditDetail`; stays per tool |
| Tool titles | `claude/tool-summary.ts:toolSummary:19`, `codex/items.ts:itemSummary:86` (says it follows the same rule), `acp/normalize.ts:summaryOf:245` | per tool names over shared `tool-titles.ts`; stays per tool |
| Account usage snapshot | `claude/usage.ts:toSnapshot:40`, `codex/usage.ts:toSnapshot:40` | the same output shape from different sources; stays per tool |
| Manual vs auto compaction | Codex `session.ts:425`, ACP `session.ts:285` (our compact turn running); Claude from the tool's `trigger` | the same rule where the tool does not say; the core owns "our compact turn is running" |
| Duplicate compaction signals | `codex/normalize.ts:CompactionMarks:54` | one copy; the core takes it as the boundary filter for any tool with two signals |
| JSON-RPC client | `codex/client.ts`, `acp/connection.ts` | the same framing, id prefix and pending map; differ in Codex's missing `jsonrpc` field and its 120 s default timeout; a shared client is possible but not needed for the core (§3.3) |

### 2.11 More differences, each to decide

| Concept | Copies | Difference | Right |
|---|---|---|---|
| Refusal and turn-limit endings | Claude `normalize.ts:472`, `turn-ending.ts:85`; ACP `acp/session.ts`; Codex `model-rejected.ts:62` | Claude: a failed turn is a retryable `error`, `error_max_turns` too; ACP (since #2479, Q7 of #1654): `refusal`, `max_tokens` and `max_turn_requests` each a retryable `error` without `turn_complete` (`inputError` null); Codex: non-retryable only for a rejected model | owner decision Q7 (#1654): a retryable error the person sees, the same for every tool; ACP does it, the other two tools keep their mapping until moved; the ledger takes `turnEnded(how, detail)` and each tool keeps its mapping until moved |
| Diff preview on a card | Claude `tool-summary.ts:claudeFileChange:113` (`diffLines`); Codex the vendor's diff; ACP `acp/session.ts:detailOf` (a diff from `oldText` and `newText`, #2479) | the `other` card's raw text is cut at 300 characters in Claude (`tool-summary.ts:147`), 2,000 in Codex and ACP | a diff from `oldText` and `newText` for ACP (`file-changes.ts:11` means one preview rule); the 300 against 2,000 cut is a question for review |
| An emptied plan | `plan.ts:todoWritePlan:31` and ACP send it (clears the panel); Codex drops it (`codex/normalize.ts:135`, `plan.length > 0`) | a cleared Codex plan stays on screen (by reading) | `plan.ts`'s rule; a small Codex fix |
| Compaction `reason` | ACP puts the summary's first line in `reason` on success (`acp/normalize.ts:208`); the protocol and the UI read `reason` only on failure (`ui/src/store/transcript.ts:432`) | drift, nothing shown | the protocol's meaning; ACP drops it on success (no visible change) |
| The live usage limit | Claude acts only on `rejected` and sets `windowMins` only for `five_hour` (`turn-ending.ts:22`); Codex always reads the primary window (`codex/normalize.ts:281`), even when the weekly one was hit | the same window labelled "5 hours"/"Weekly" (Claude, `usage.ts:25`) or "5h"/"1w" (Codex, `usage.ts:17`) | per tool sources, one label rule: an open question (§9.8); not core |
| Closing the process | `CodexClient.dispose:247` and `AcpConnection.dispose:259`: the same code (EOF, 2,000 ms, SIGKILL); Claude through the SDK's `close()` | agree | the core's stop (PR 3), one copy |
| `safe` preset | Claude `default` (the person's allow rules still apply); Codex `untrusted` (asks about everything) | assumed different in effect, not measured | to check; presets stay per tool |
| stderr host-log line | `codex/client.ts:130`, `acp/connection.ts:80`: the same 500-character line | agree | the core's tap, one copy |

## 3. What the core owns

### 3.1 The core

`adapters/core/`, tool-neutral, no wire knowledge:

| Module | Owns | Today in |
|---|---|---|
| `tool-process.ts` | starting a tool's process (local, keeper, adopted, replayed), the tap that records its frames, its stderr tail, its exit, the stop (EOF, the stop bound, the tree), `detach` | `local-process.ts`, the three spawn sites, `frames/recorder.ts`, the three `dispose`s |
| `ledger.ts` | the session's phase (`opening`, `ready`, `closed`), the turn that runs, the input queue for a tool without mid-turn input or in a blocking turn, the `InputReceipts`, the Stop and its confirmation timer, "interrupted by the tool", undelivered input on exit and dispose, crash vs asleep | the three `session.ts` |
| `mid-turn-ledger.ts` (PR 6 and 7, §4.2, §4.3) | the same for a tool that takes input mid-turn and names its turns (Codex, Claude): inputs bound to the turn the tool says took them, the queue behind a blocking turn | `codex/session.ts`, `codex/turns.ts` |
| `grants.ts` | the decision order of §2.7 (with the tool's `auto` answer) over `AlwaysAllowRules`, `insideFolder`, the preset; the cards (`PendingCards`, `CardIds`) and releasing them on stop, exit and dispose | `claude/session-cards.ts`, `codex/server-requests.ts`, `acp/session.ts` |
| `events.ts` | the hygiene every tool's events pass: `TouchedFiles`, the image cap, token totals, the context guard (§2.2), compaction marks (dedupe, manual when our compact turn runs), `RetryActivity`, `UnmappedTypes` | the shared helpers plus their per-tool bypasses |

`session-kit.ts`, `input-receipts.ts`, `file-changes.ts`, `images.ts`, `token-usage.ts`, `retry-activity.ts` and
`unmapped.ts` stay where they are; the core uses them. The core is what *calls* them in the same place for every tool.

### 3.2 Per tool

The wire and the tool's own meaning: launch spec and detect; framing (the SDK for Claude, JSON-RPC for Codex and ACP,
stream-json lines for `agy`); requests for a turn, a steer, an interrupt, a card's answer; history and resume; the
mapping from frames to `NormalizedEvent`s (normalizers, `known-*.ts`); presets to flags or config; what a host swap can
take over (`takesOverTurn`); features one tool has (Claude's goals, sign-in race, AskUserQuestion; Codex's review,
fork and child threads; ACP's profiles).

### 3.3 Not in the core

- **The Agent SDK.** It owns Claude's stdin and stdout. The core gives it the process (`spawnClaudeCodeProcess`) and
  taps the pipes it returns, so Claude's frames are recorded like every other tool's, but the core never parses them.
- **A shared JSON-RPC client.** Codex's and ACP's clients are near copies, but merging them changes no behaviour and
  helps no other tool (`agy` and Claude are not JSON-RPC). Left for later.
- **Session-level host logic** (`sessions/`, `updates/update-resume.ts`, the restart policy): above the adapters,
  unchanged.

## 4. The seam

The core drives a tool through one small interface; the tool calls back through another. Types only, to be written in
`adapters/core/seam.ts` (names may change in review; the shape is the proposal):

```ts
/** What the core needs from a tool: its wire. One per session. */
export interface ToolWire {
  readonly label: string                      // "Claude Code", "Codex", "Grok Build": for messages
  readonly turns: {
    midTurnInput: boolean                     // false: the core queues (ACP, agy); true: sent at once (Claude, Codex)
    interruptEndsProcess: boolean             // agy: a Stop ends the process; the next input starts a new one
  }
  /** What `auto` answers for a call that reaches the decision order (§2.7): Claude deny, ACP and agy allow */
  readonly autoGrant: 'allow' | 'deny'
  /** The process to start for this conversation, asked again for every new process (`ToolLaunch`, §5.1): agy needs a
   *  new one with `--conversation <id>` after every Stop and every model or effort change. `null`: not installed */
  launch(resume: { externalId: string } | null): Promise<AgentSpawnSpec | null>
  /** Opens or resumes the conversation on a started process; the core has already tapped it */
  open(io: CoreIo, resume: { externalId: string } | null): Promise<{ externalId: string | null }>
  /** Writes one input; `blocking` turns (Codex /compact, /review) say so in the answer */
  startTurn(input: TurnInput): Promise<{ toolTurnId?: string; blocking?: boolean }>
  steer?(text: string): Promise<boolean>      // a nudge into the running turn (Codex `turn/steer`)
  interrupt(): Promise<void>                  // rejects when the tool refused
  answer(card: CardRef, decision: GrantDecision): void
  /** The conversation's end for this process; the core then stops the process with its bound */
  close(how: 'dispose' | 'detach'): Promise<void>
  /** A process a previous host left: take over its turn, or not (then the core stops it and reopens) */
  adopt?(adopted: AdoptedProcess): Promise<'continues' | 'reopen'>
}

/** What the tool gives back to the core */
export interface CoreIo {
  readonly process: ToolProcess               // its pipes, tapped; `stderrTail()`; `noteTree()`
  emit(event: NormalizedEvent): void          // through `events.ts` hygiene, then the host's sink
  turnStarted(info: { toolTurnId?: string; inputIds?: readonly string[] | null }): void
  turnEnded(how: 'complete' | 'interrupted' | 'failed', detail?: { error?: NormalizedError }): void
  inputAccepted(inputId: string): void        // the tool took it (receipts)
  externalId(id: string): void                // an id the tool said after `open` (agy: in `init`, after the first input)
  grant(call: GrantQuery): Promise<GrantDecision>  // §2.7's order; raises the card when it must
}

/** A call as the decision order reads it; built by the tool from its own frame */
export type GrantQuery = {
  callId: string
  kind: 'read' | 'edit' | 'execute' | 'mcp' | 'subagent' | 'other'
  paths?: readonly string[]
  server?: string                             // an MCP server: Centralu's own is allowed
  alwaysAllowKey: string                      // the tool's matcher text (`alwaysAllowKey`)
  card: () => ApprovalRequestEvent            // built only when a card is needed
}
```

`SessionHandle` (`contract.ts`) does not change: a `CoreSession` implements it once over a `ToolWire`, and each
adapter's `createSession` returns one. Optional `SessionHandle` methods a tool lacks stay absent (the capability rule:
presence means supported).

The Claude wire is the SDK: `startTurn` pushes to the SDK's input generator, `interrupt` is `query.interrupt`,
`answer` resolves the pending `canUseTool` promise, `open` is `query()`. Nothing the SDK does moves.

### 4.1 As built in PR 5

`core/seam.ts` and `core/ledger.ts` (`CoreSession`), with ACP the first tool on them (`acp/session.ts`: `AcpWire`, and
`AcpSession`, a `CoreSession` that adds ACP's card and command methods). What changed from the proposal above, and why:

| Proposal | As built | Why |
|---|---|---|
| `CoreIo.turnStarted`, `turnEnded(how, detail)` | the core starts every turn (`state_change working`, then `startTurn`) and hands the wire a `RunningTurn`: `stopAsked` to read, `end(ending, events?)` to end it | the turn the tool ends is always the one it was handed, so a late answer for a turn already over is dropped by identity, not by guessing; a tool that starts turns of its own (Codex's, PR 6) adds `turnStarted` then |
| `turnEnded('failed', { error })` | `TurnEnding`: `complete`, `interrupted`, or `failed` with the `error` event and `inputError` (null: the input completes) | ACP's refusal is an error whose input completes (§2.11); Q7's change makes the endings one, and then `inputError` goes |
| (none) | `events` on `end`: the tool's own end-of-turn events (usage, a limit's notice), emitted after the turn's open calls end and before the core's ending event, and only when the end is taken | keeps today's order of events exactly, and counts no cost for a turn the session no longer runs |
| (none) | `turnOver(why?)` and `releaseCards()`: the core says when, the wire still holds its open calls and cards | the cards move into the core with the decision order (PR 8); until then the core calls `releaseCards` on a Stop, at a turn's end, on an exit and on the close, and `turnOver` at a turn's end, on an exit and on the close (`why`: "Centralu stopped this session while the call ran") |
| `CoreIo.process`, `externalId(id)` | the same, one `CoreIo` per process | an id from a replaced process changes nothing (`noteExternalId(id, from)`) |
| `interrupt()` | optional; a tool whose Stop ends its process has none, and the core signals it (`SessionProcess.interrupt`) | `agy` has no Stop on its wire |
| `close(how)` | `close({ turnRunning })`, then the core stops the process (`SessionProcess.close`) | ACP sends `session/cancel` first when closed mid-turn; `detach` is no ACP feature (no `SessionHandle.detach`) |
| `autoGrant`, `answer`, `grant`, `steer`, `adopt`, `blocking` | not yet | the decision order is PR 8; `steer` and blocking turns are Codex's (PR 6); `adopt` is Codex's and Claude's |

What the ledger owns now, one copy for every tool on it:

- **The phase and the queue.** `opening`, `ready`, `closed`. A tool without mid-turn input (`midTurnInput: false`) gets one
  input at a time, the rest wait in order; with it, an input sent mid-turn joins the running turn, and the turn's end
  settles them all.
- **The receipts** (§2.3): every input has an `InputReceipts` receipt; the wire says when the tool took it
  (`CoreIo.inputAccepted`: ACP at the write); a turn our Stop ended fails its inputs; an exit fails the turn's inputs
  with "`<label>` exited (code N)", and the queued ones with the undelivered count and its `error` event; the close fails
  them with "the session closed". `turnInputs` names the inputs the last turn took by the host's names.
- **The Stop** (§2.4): `stopAsked` on the turn, the wire's own Stop, the cards released, and the 10 s timer
  (`STOP_CONFIRM_MS`, one constant for ACP and, since PR 7, Claude) for every tool on
  `CoreSession` (its `confirmsStop` setting went in PR 6, §4.2). The notice reads ACP's words ("`<label>` has not confirmed the stop; the turn may still be running.");
  Claude's differ ("…after N s. The turn is still running."), so PR 7 takes ACP's words or keeps its own as a visible
  change of its own, not inside the move.
- **"Interrupted by the tool"**: an `interrupted` ending without our Stop is `INTERRUPTED_BY_TOOL`, and its input completes.
  An ACP tool's `cancelled` after the person denied a card of that turn is a finished turn instead (#2715).
- **The exit** (§2.5): the core watches the process from its start (`SessionProcess`'s `onStart`, before the wire reads
  it), `exit` and a failed start (`error`) alike, once. In a turn or while opening it is `adapter_crashed` with
  `withStderrTail`'s message; idle, `session_live` asleep. ACP's `AcpConnection.onExit` no longer decides it: the
  connection only fails the requests it had open, and `close()` marks this side's own stop as expected.
- **A Stop that ends the process** (`interruptEndsProcess`, `agy`): the process is marked as ending by our hand, then SIGINT. Its exit is the Stop's confirmation and ends the turn as `interrupted` if the tool did
  not say so first. The next input asks `launch` again with the conversation's id (`relaunch`, or `start` once the old
  process is gone), opens it (the session is `opening` again, so an exit then is a crash), and goes on; nothing starts
  until an input comes. A new process that cannot start or open is a crash, like an exit while opening: the inputs
  waiting are undelivered, and the process is stopped, not left running. A tool found gone at that point (its `launch`
  answers null, or the program is not there or cannot be run: ENOENT, EACCES) is no crash: the error is
  `tool_not_installed` with the tool's install hint (`ToolWire.install`), from `toolNotInstalled`, the same function the
  ACP adapter answers with at the first open.
- **A wire that cannot write an input**: `startTurn` throwing ends that turn as `failed`, and the queue goes on.

The core tests (`core/ledger.test.ts`) run a scripted wire in memory against a small model of the above: 150 random
sequences each of inputs, Stops, the tool's endings, exits and the close, for an ACP-like tool, a tool with mid-turn
input, and an `agy`-like tool (`midTurnInput: false`, `interruptEndsProcess: true`, its id said at the first input), and
compare the ledger's events, what the wire was asked to write on which process, and how every input ended.

### 4.2 As built in PR 6

Codex runs on `core/mid-turn-ledger.ts` (`MidTurnLedger`), not on PR 5's `CoreSession`. `CodexSession` holds one and is its
wire (`MidTurnWire`, an object it builds over its own methods), and tells it what Codex said; the frames, the slash commands, the cards and the child
threads stay in `codex/`. Why a second ledger and not a branch in the first: the two kinds of tool differ in what a turn is,
not in a setting. ACP's turn is the one prompt the core wrote, begun by the core and ended by its answer. Codex merges an input
into the turn it runs or starts a turn for it, and says which only afterwards, by its turn id: in the `turn/start` answer, or
in the turn's first item (#1604), and the answer can come after that turn has already ended. An input is therefore bound to
the turn the tool names, and a turn can start that no input of ours began (a goal's next turn, a review, the turn an adopted
process was running). PR 5's path for mid-turn input (an input joins the turn running when it is written) fitted neither
Codex nor Claude (§9 Q9, Q10), had no tool on it, and is removed with its model in `ledger.test.ts`; so is `confirmsStop`,
whose only `false` was Codex's.

| Proposal (§4) | As built | Why |
|---|---|---|
| `CoreIo.turnStarted({ toolTurnId, inputIds })` | `MidTurnLedger.turnStarted(toolTurnId)` for a turn the tool started (`turn/started`); `taken(inputs, toolTurnId)` for the turn that took inputs (the answer, or the `userMessage` item's `clientId`) | the two come apart in Codex: an answer names the turn before or after `turn/started`, and a late answer never brings an ended turn back as the one a Stop targets |
| `startTurn(input): Promise<{ toolTurnId?, blocking? }>` | `write(inputs, queued): { answer, blocking? }`: several inputs only when they waited behind a blocking turn, sent then as one `turn/start` | Codex sends what waited behind a `/compact` or `/review` as one turn, each message its own input item (#1604 names them all) |
| `turnEnded(how)` | `turnEnded(toolTurnId, ending \| null)`: the core says the ending (`turn_complete`, `waiting_input`, `error`) and settles the inputs bound to it; null for a turn that ended with nothing more said (`turn/failed`) | the ending event and the inputs' completion stay in today's order: the queue behind a blocking turn is written first, then the event, then the receipts |
| the process through `SessionProcess` | the wire owns its connection (`CodexClient`: local, the keeper's, or adopted) and says its end (`exited(expected, crash)`) | Codex's tests drive the client itself; the keeper's adoption and `detach` stay where the client is |
| the Stop and its timer | no timer (Codex's `turn/interrupt` answer is the acceptance, §2.4); a refused interrupt is the notice "Could not stop: …" | §9.2 is still open |

What the mid-turn ledger owns, Codex's copies gone (`CodexTurns`, `WakingSends`, `pendingInputs`/`flushPending`,
`startsInFlight`/`idle()`, the exit's decision, the close's undelivered count, `InputReceipts`' own set of ended turns):

- **The phase and the queue.** What is sent while the conversation opens waits and is written in order once it is open;
  what is sent behind a blocking turn waits and goes as one message when that turn ends. Everything else is written on the
  tick after it was sent, as before: a Stop in the same tick keeps a tracked input from going.
- **The receipts and the turns.** A tracked input (`sendTracked`) is bound to the turn the tool names and completes after that
  turn's end is said; one bound to a turn that already ended completes at once. An untracked one (`send`) has no receipt, as
  before, and gives `turn/start` no client id.
- **The Stop.** Every tracked input fails at once (Claude does the same; ACP's fail when the stopped turn ends, §2.3), the
  turns they were bound to are stopped, the wire releases its cards and app calls, and the running turn is stopped. Before
  the tool has named the conversation (`hasConversation`), what was sent is dropped and the stop is said there (#168); once
  it has, while an adopted thread's running turn is still looked up, what waits goes when it opens. A turn ended `interrupted` is the person's
  Stop when our Stop was sent to it (by id, including one named after the Stop), otherwise `INTERRUPTED_BY_TOOL` (#698).
- **An error.** A turn that failed, or an error of the thread's own, fails the tracked inputs with its message before it is
  said; a write the tool refused is said with the wire's words (`turnError`), and stops the session when it carried a
  tracked input.
- **The exit** (#1397): asleep when nothing is in flight; a crash while opening, with a turn running, a write unanswered, a
  message not yet written, or a blocking turn. The tracked inputs fail with "The session process ended before the parent
  note finished", and the wire's words for the crash are kept (`codex app-server exited (code N)` with its stderr tail).
- **The close and `detach`.** The close fails the tracked inputs and says what never went, in the words of where it waited
  ("were sent while it was opening" or "were sent during compaction"), then closes the connection; a tracked input sent in
  the same tick is not written. `detach` says only what waited for the opening. A
  conversation that never opened fails the tracked inputs sent meanwhile with why, after the lazy resume's watchdog has
  spoken (`codex/background-resume.ts`).

The core tests (`core/mid-turn-ledger.test.ts`) play the tool on a scripted wire: the queue while opening and behind a
blocking turn, binding and late answers, the Stop and a turn named after it, a refused Stop, a failed turn, a refused write,
the exit in each state, and the close's words. The #1733 review's mutants of the ledger and of Codex's calls into it each fail
one of these or a Codex test. Codex's own tests (36 files, through its client's frames) pass unchanged. Codex
has no recorded replays yet (PR 2 recorded none), so those tests are the pin.

### 4.3 As built in PR 7

Claude runs on the same `MidTurnLedger` as Codex, not on `CoreSession`: Claude takes input mid-turn, and the CLI starts turns
of its own (a goal's next lap, the turn it runs for a quiet input, an adopted process's turn, a task notification), so the core
cannot be the one that begins every turn. The SDK stays the wire: `ClaudeSession` holds the ledger and builds its `MidTurnWire`
over its own methods. What now runs in one place for Codex and Claude:

- **The turn's open and close**, and so "every opened turn ends" (#1829): `turnStarted` when a message of ours starts one or the
  CLI starts its own, `turnEnded` at its end; `turnRunning` is what Claude's `turnOpen` was. Claude names no turns and runs one at
  a time, so its running turn has one fixed name.
- **The receipts**: `track` (Claude's `sendTracked`, and Codex's through `sendTracked`), `accept`, completion after the end's
  `turn_complete`, and failing them on a Stop, an exit and the close. Claude's own `InputReceipts` is gone.
- **The Stop and its confirmation**: the inputs fail, the wire releases, the running turn is asked to stop, a refusal is the
  notice "Could not stop: …. The turn is still running." (the same words already), and a Stop with no turn running is said at
  once. Claude's timer (`StopWait`, `awaitStop`, `confirmStop`) moved into the ledger as it was.
- **The exit** (§2.5, Q1): the ledger decides crash or asleep for both, from its own state and what the wire says is in flight.

Claude's differences are named values of the wire, not branches on the tool:

| Policy (`MidTurnWire`) | Codex | Claude | Why it differs |
|---|---|---|---|
| `stopConfirmMs` (tests only; `STOP_CONFIRM_MS`, 10 s, as ACP) | `turn/completed` confirms | the result confirms | the same rule and words for both since the owner's decision (§9.2): "<tool> has not confirmed the stop; the turn may still be running." |
| how a turn's end is said | `turnEnded(id, ending)`: the ledger says `turn_complete`, `waiting_input` or `error` | `endSaid(events, completes, took)`, one call per result: the turn closes, the normalizer's events go out as they are (among the goal's events and the closed cards, `turn_complete` with its `output`) with `took` readable as `endingInputs` (`turnInputs`), then a waiting Stop is confirmed; `said(events)` for other messages | moving Claude's endings into the ledger would reorder events |
| `open`, `hasConversation`, `write`, `refusal`, `close`, `detach` | the ledger's queue (while opening, behind a blocking turn) writes through them | none: the SDK's input stream is written by Claude (quiet inputs, a held `/goal`, the sign-in race go through it), and its conversation exists from the start | |
| `stopRefused`, `idleStop`; `tracked` on `interrupt`, `releaseCards`, `idleStop` | none (ignores `tracked`) | the normalizer gets the turn's own ending back; a Stop with no turn still asks the interrupt, and a refusal then is `couldNotStop`; `tracked` (a tracked input waited when the Stop came, read before they fail) is `cancel_queued` | |
| `inFlight`, `exitWords` | none: the ledger's own state | a tracked input, a card, a message queued or unanswered, background work, a CLI that has said nothing; inputs fail with "…before this agent reported back" | |

Left on Claude's side, as Claude's own rules on the core: quiet inputs and the result that answers only them, the turn the CLI
runs for a quiet input (`cliTurnRan`), `cancel_queued` and the person's inputs its answer names, a failed turn's parent notes
(`cancelAsyncMessage`), the goal gate, the sign-in race, an adopted process's lost calls, and the cards (PR 8).

Size: +252 −190 lines outside tests (+62): `claude/` −70, `core/` +132; tests +147 −1. The owner chose one copy of the turn logic over
fewer lines. The two Stop decisions came after (§9.2): one bound and ACP's words for every tool, and a Stop confirmed
only by the turn's end, removed `StopConfirmation` and the answer's confirmation in their own pull request.
None of Claude's existing tests changed, #1831's invariant tables and `interrupt.test.ts` included; the core tests
(`core/mid-turn-ledger.test.ts`) add a wire that writes its own inputs, with each policy.

### 4.4 As built in PR 8

`core/grants.ts` (`Grants`) holds the decision order of §2.7 and the person's saved rules (`AlwaysAllowRules`); each tool
builds a `GrantQuery` from its own request and still raises and answers its own cards (their answer shapes differ: an SDK
promise, a JSON-RPC answer, an ACP option). The order as built:

`own tool → the tool's steps before auto → auto → the tool's steps after auto → always → edits → ask`

| Proposal (§2.7, §4) | As built | Why |
|---|---|---|
| `edits → always` | `always → edits` | both allow, so the outcome is the same; the saved rule is a lookup and the grant reads the disk, so a call either allows is answered without the read, and an answer that needs no read is given at once (Codex's tests pin a synchronous answer; Codex already checked the rule first) |
| `ToolWire.autoGrant` | `new Grants(auto)`: `allow` (ACP), `deny` (Claude), null (Codex: its `approvalPolicy: never` sends no request under `auto`, so there is no step) | a constructor argument, not part of the seam: Codex and Claude are not on `ToolWire` |
| `GrantQuery.kind`, `server` | `edit: { folder, paths } \| null` and `ownTool`: the tool decides whether its call is an edit the grant may allow and whether it is Centralu's own | each tool's conditions for both differ (below); the core needs only the answer |
| `CoreIo.grant` raises the card | `decide(query)` answers `allow` or `deny` with the step (`by`), or `ask`; the tool raises its card | the cards' answers are per tool; `PendingCards` and `CardIds` are already shared |
| (none) | `answered(decision, matcher)`: "always" with a matcher is remembered | the one rule of `always-allow.ts`, once |

The tools differ today, by reading, and each keeps its difference (none is a behaviour change of this move):

| Step | ACP | Codex | Claude |
|---|---|---|---|
| reached when | the request offers `allow_once`; a question is a question card first | an approval request (`item/*/requestApproval`, `applyPatchApproval`); an elicitation is not an approval | every `canUseTool` call; `AskUserQuestion` is a question card first |
| own tool | `profile.centraluToolOf` | not in the order: an elicitation from Centralu's own server is accepted | a `mcp__centralu__` name, with the server given to this session |
| before auto | none | none | a read the request's turn asks about (may deny) |
| auto | allow | no step | deny, with Claude's words |
| after auto | none | none | an app tool nobody is asked about; a read another project granted |
| edits | live `edits`; kind `edit` shown as a file edit; every path | live `edits` launched as `normal`; a file-change or patch request without `grantRoot` or `reason`, every change an add or an update | launched `normal` or `edits`, live `edits`, no ask rule for an edit in the settings, none matched, a benign reason; `Edit`, `MultiEdit`, `Write`, `NotebookEdit` |
| a disk check that throws | would have failed the request; now asks (`insideFolder` catches its own disk errors; only `homedir()` could throw) | asks | would have failed the call; now asks (the same) |
| an empty rule key | matched a saved empty rule; now never (as Codex and Claude): unreachable, since `rulesFor` drops an empty matcher and `answered` keeps none | never matches | never matches |

ACP (PR 8a), Codex (PR 8b) and Claude (PR 8c) are on it. Codex's one difference in timing: under `edits`, a patch the
grant cannot allow (a delete, a move, no change) is a card at once, where it used to wait one disk-check tick first; the
same card, and Codex still ends it with its request. Claude's question (`AskUserQuestion`) is answered before the order,
as ACP's is: no step answered it before (not Centralu's tool, a read, an app tool or an edit, and `auto` let it through).
Claude's saved-rule key is read from the card's path without the disk (`newFile` changes what the card says, not the key),
and a card that needs no wait is still raised before the callback yields (its tests pin that).

## 5. Reaching processes through `Os` (#1650, OS layer step 3c)

The core reaches the OS only through `tool-process.ts`, which takes an `Os` (`os/port.ts` on `centralu/os-interface`,
frozen). What it uses, all in the interface as frozen:

| Need | `Os` |
|---|---|
| start a contained child with three pipes | `processes.start(cmd, args, { cwd, env, stdio: ['pipe','pipe','pipe'] })` |
| exit, error, `kill(signal)` (agy's SIGINT), `unref` | `OsChild` |
| stop the tree with a grace, then sweep | `processes.stop(child, graceMs)` |
| find and launch the tool (`.cmd` shims) | `tools.find`, `tools.resolve` |
| the stop bound, the confirmation timer, the 2 s `noteTree` cadence | `clock.setTimeout`, `clock.now` |
| the recorder's file (`CC_RECORD_FRAMES`) | `files.mkdirSync`, `existsSync`, `appendFileSync`; `env.get` |
| config files read at launch (Codex `config.toml`, Claude settings) | `files.readFileSync` |

Two things stay outside `Os`, as os-layer.md §7.2 already says for 3c: the POSIX host watch (`HOST_WATCH`: an extra fd
and an `sh` wrapper, `endsWithHost`) and the keeper-held processes. They stay in the layer's
`dev-services/grouped-child.ts` and `kill-tree.ts` behind `LocalAgentProcess` until 3f. `tool-process.ts` therefore has
three sources: `os.processes.start` (a local child without the host watch), `LocalAgentProcess` (a local child with it),
and the keeper's `ProcessSource` (spawn and adopt). Tests give a fourth: the replayer or a fake peer.

### 5.1 As built in PR 3

`core/tool-process.ts` is the one start and stop for every tool, with no change to `Os` (PR 4 moves this file onto it):

| Function | What it does | Called by |
|---|---|---|
| `startToolProcess(spec, { sessionId, source, spawn })` | the keeper's `source.spawn` (no host watch: the keeper's child outlives the host by design), or this host's `spawnLocalAgent` **always with `endsWithHost`**; tapped when there is a `sessionId` | ACP's `createSession`, `CodexClient` (session and short-lived), the Cursor and OpenCode surface probes |
| `adoptToolProcess(proc, sessionId)` | a process a previous host left, taken over as it is: tapped from the adoption on | `CodexClient` |
| `stopToolProcess(proc, { graceMs, exited })` | stdin's end, `STOP_GRACE_MS` (2 s), then the tree (`kill('SIGKILL')`) | `CodexClient.dispose`, `AcpConnection.dispose` |
| `endToolProcess(proc, boundMs)` | the tree at once, then a bounded wait | ACP's `closeAdopted` |
| `logToolStderr(proc, label)` | the 500-character host-log line (§2.11) | `CodexClient`, `AcpConnection` |
| `SessionProcess` | a session's process across its replacements (below): `start`, `relaunch`, `interrupt`, `stop`, `close`, run one at a time in the order asked, so a Stop or a close asked while a start awaits its launch ends what it starts (or starts nothing, once closed) | the ledger (PR 5, §4.1), for every tool on it |

Claude stays on the SDK (§3.3): `claudeQueryOptions`'s `spawnClaudeCodeProcess` adds `endsWithHost` to what the SDK asks
for (`claude/sdk-query.ts`), and `claude/session.ts` (#1626's) is untouched; its keeper spawn passes four fields and so
leaves the flag out. Codex's keeper spawn (`launch-config.ts:spawnInKeeper`) is gone: `CodexClient` takes the
`ProcessSource` and builds one spec for both. What changes on screen: nothing. What changes on macOS and Linux: Claude
Code and Codex's app-server start behind `HOST_WATCH`, as ACP's tools already did (§2.6, Q3), so a host killed outright
takes them along whatever they do with stdin's end; `ends-with-host.test.ts` holds it per tool on a real OS (skipped on
Windows, which has no watch). Behind the watch `sh` always starts, and its `exec` of a missing program exits 127, so a
removed `codex` read as a crash where it used to say it failed to start (found by `codex/client.test.ts` on Linux):
`local-process.ts` now looks the program up as `sh` would and reports a missing one as not started (ENOENT), as without
the watch. That also changes ACP on macOS and Linux, from "<label> exited (code 127)" to "<label> failed to start".

**What Antigravity needs of the seam** (#1654, measured on `agy` 1.4.7), in `SessionProcess`:

1. **`launch(resume)`** (`ToolLaunch`): asked again for every new process, with the conversation's id once known, since
   `agy` ends its process on every Stop and takes model and effort as flags. `relaunch()` stops the old process (4.)
   before it asks for the next.
2. **An id learned late** (`noteExternalId(id, from)`): `agy` says its id only in `init`, after the first input; every
   later launch goes on with it. A late line from a process already replaced is ignored.
3. **The gate's inbound path** (`GateInbound`, `GateChannel`, `GateRequest`): built as a front-door route under a
   gate-only key per session (§8.1), then removed with the hook path (#59). `GateAnswer` and `GateRequests`, the
   last of it, were removed too (#1679).
4. **A Stop denied every open gate request first** (`GateRequests.denyAll`, in `interrupt` and `stop`): SIGINT does not
   end `agy` while a gate hook waits. Removed with the hook path: nothing waits on a gate any more.

**No change to the frozen interface is needed** for the core or for Claude, Codex and ACP on it. One later need to
raise: `agy`'s interrupt is SIGINT (antigravity-adapter.md §1.5), and on Windows `OsChild.kill` ends a child whatever
the signal (`port.ts`); a Windows Ctrl-C to a console child is not in `Os`. That matters only for `agy` on Windows,
which its design already parks for a later pull request (its §13 step 3); not asked now (§9.5).

**How it fits 3c.** os-layer.md §7.4 lists 3c as "adapters' spawning: Claude, Codex, ACP", three spawn sites. With the
core, 3c is one: `tool-process.ts`. So the order is the core's process seam first (§7.2 PR 3, which moves the three
spawn sites behind `tool-process.ts` with no OS change), then 3c in that one file (PR 4: `tool-process.ts` on `Os`,
`LocalAgentProcess`'s OS calls behind it where `Os` has them, the adapter tests on `memoryOs` and the replayer, their
lines off the allowlist). 3c's 137 s and 35 test files leave the Windows job in that pull request, as the layer plans.

## 6. Recorded frames test the core once and each tool's mapping apart

### 6.1 One tap for every tool

Until PR 1 only ACP recorded, inside `AcpConnection` (`onFrame`). The core records at the process instead: `tool-process.ts`
wraps the child's stdin and stdout and writes each line both ways, and the exit, through `frames/recorder.ts`
(unchanged format: header, `{t, dir, line}`, `exit`). A tap at the pipes sees what any wire writes, so Claude (through
the SDK), Codex, ACP and `agy` record the same way with no wire code. The ACP connection's `onFrame` is gone; its
recordings stay valid (same lines, same file per process).

As built in PR 1: `core/tool-process.ts` holds `tapProcess(proc, recorder)` and `tapSessionProcess(proc, sessionId)` (the latter is off unless
`CC_RECORD_FRAMES` is set). The tap leaves the process as it is: it listens on stdout's `data` and wraps `stdin.write` on the
instance, each through the same `lineSplitter` the wires use, so a line is recorded once, whole, in the order it happened, and
nothing is held back or changed for the wire. It is attached before the wire's own reader, so every line of a chunk is recorded before the wire handles any of them: where a
handler answers at once, the file reads in1, in2, out1 where the old ACP recording read in1, out1, in2 (the order on the pipe; no ACP
answer is written synchronously today). A blank line is not a frame. It records `write(chunk)` with a string or bytes as UTF-8; an
`end(chunk)` or a non-UTF-8 encoding is not recorded (no wire uses them). ACP taps in
`createSession` (local or keeper process alike); Codex taps in `CodexClient` (`sessionId` option), also for a process the keeper
hands over or spawns, so an adopted process is recorded from the adoption on, as a file of its own. The app-server clients that are
not a conversation (`short-lived.ts`: model list, probes) pass no `sessionId` and record nothing.

### 6.2 Two kinds of test

| Tests | What drives them | What they prove |
|---|---|---|
| **The core, once** | a scripted `ToolWire` in memory (no process, no frames) on `memoryOs` | the ledger and its rules: queue and drain, receipts, Stop and its timer, interrupted by the tool, crash vs asleep, undelivered input, card release on stop and exit, detach and adopt; the decision order; the event hygiene |
| **Each tool's mapping, apart** | its recordings through `frames/replay.test-helpers.ts` (`replaySpawner` with the tool's `FrameCodec`) and the scenarios (`frames/scenarios.test-helpers.ts`), at `SessionHandle` level | the tool's frames become the events they did before; the tool's requests match what it was sent |

The codecs: `jsonRpcCodec` (ACP, and Codex with its id-less `jsonrpc`), a JSON-lines codec (`agy`; not written yet), and a Claude codec
matching stream-json lines by `type` and, for `control_request`/`control_response`, `request_id`. Recordings for
Claude and Codex do not exist yet; they are made with the tap on a logged-in machine, scrubbed by
`scripts/frames-scrub.mts`, and added to `frames/recordings-private.test.ts`'s `ROOTS`.

### 6.3 Why recordings come before the moves

A move must change nothing. For ACP, the 19 recorded scenarios already pin what it does. For Claude and Codex the existing unit
tests pin a lot, but against hand-written frames. So the recording pull request (§7.2 PR 2) comes before either moves:
it records today's behaviour, and every later move runs the same replays unchanged.

## 7. The pull requests

### 7.1 What waits on what

| | Touches | Can start |
|---|---|---|
| #1626 | `contract.ts` (`HistoryMessage.sent`), `claude/session.ts` (input ids), `claude/history.ts`, `codex/history.ts`, `input-receipts.ts` (`centraluInputId`), `contract/orchestrator.ts` | open, rebasing |
| #1650 | `os/` (the interface, real and memory OSes), `os.ts`, `env-path.ts`, `tool-launch.ts`, `kill-tree.ts` | open |

The core does not change `HistoryMessage`, history read-back or `contract/orchestrator.ts`. It does move what
`claude/session.ts` and `input-receipts.ts` do, which #1626 edits: designed against main plus #1626 (the core mints
input ids with `InputReceipts.create`, which after #1626 is `centraluInputId`; Claude's `send` default id moves with
it unchanged).

### 7.2 The moves (no behaviour change)

Each pull request moves code and keeps every existing test green unchanged; each adds the tests named. Sizes are
estimates of changed lines without fixtures.

| # | Pull request | Size | Proves nothing changed | Waits on |
|---|---|---|---|---|
| 1 | **The frame tap at the process**: `core/tool-process.ts` with the tap only; ACP records through it instead of `AcpConnection.onFrame`; Codex records through it (off unless `CC_RECORD_FRAMES`). This document | S, ~250 | ACP's 19 replays unchanged; a test that a tapped process records exactly the lines written and read, and the exit | nothing: **can start before #1626 and #1650** (touches `frames/`, `acp/adapter.ts`, `acp/connection.ts`, `codex/client.ts`, none in #1626) |
| 2 | **Claude and Codex recordings**: Claude taps its process (`claude/session.ts` spawn site); the Claude codec; scrubbed recordings of the shared scenarios for both; replay tests | M, ~400 + fixtures | the replays themselves pin today's events; recorded on a logged-in machine | 1; can be written before #1626 (its hunks in `claude/session.ts` are the input ids, lines 479–500; the spawn site is line 213), but Claude's recordings should be made with #1626's input ids, so they are recorded after it lands |
| 3 | **The process seam**: `tool-process.ts` starts every tool (local, host watch, keeper, adopt) and stops it (EOF, bound, tree); the spawn and dispose paths call it; `endsWithHost` for every tool (Q3); what `agy` needs (§5.1) | M, ~350 | all adapter tests and replays unchanged; core tests for stop order and bound; a real-OS test per tool that it ends with its host | 1 (built before 2: Claude's spawn flag is in `claude/sdk-query.ts`, not its spawn site) |
| 4 | **OS step 3c**: `tool-process.ts` on `Os`; adapter tests on `memoryOs` and the replayer; allowlist lines off | M, ~300 | the same tests on `memoryOs` as both families; a few real-process tests stay on every OS | 3, #1650 |
| 5 | **The ledger, ACP first**: `core/ledger.ts` and `seam.ts`; `AcpSession` becomes an ACP `ToolWire` on `CoreSession` (queue, receipts, Stop timer, exit) | L, ~500 | ACP's replays and `acp/session.test.ts` unchanged; core tests on a scripted wire | 3 (not 4) |
| 6 | **The ledger, Codex**: Codex's blocking-turn queue, receipts and exit onto the ledger; Codex keeps no Stop timer (§2.4). Done: `core/mid-turn-ledger.ts` (§4.2), and `confirmsStop` removed with PR 5's mid-turn path | L, ~450 | Codex's replays (PR 2: none recorded yet), `interrupt.test.ts`, `lazy-resume.test.ts`, `keeper.test.ts` unchanged | 5 |
| 7 | **The ledger, Claude**: Claude's receipts, Stop timer and crash onto the ledger; the SDK stays its wire. Done: on `MidTurnLedger` with named policies (§4.3), +62 lines | L, ~500 | Claude's replays, `session` tests unchanged | 5, #1626 |

| 8 | **The decision order**: `core/grants.ts`; ACP, then Codex, then Claude supply `GrantQuery` (three small pull requests, or one per tool if review prefers). Done (§4.4) | M each, ~200 | the approval tests of each tool unchanged; core tests for the order | 5 |
| 9 | **Event hygiene**: `core/events.ts` calling the shared helpers for each tool; the two ACP `pathsOf` copies become one | S, ~150 | replays unchanged (the bypasses of §2 stay bypasses: see 7.3) | 5 |

Row 7, measured against main at `4489459b8` by reading (code lines without blanks and comments): Claude's own copy is about 150 lines in `claude/session.ts` (the Stop and its timer 78, the exit 20, turn and receipt handling about 30, `sendTracked` 10, fields and `deliver`), but `MidTurnLedger` shares about 10 of them as they are (receipts failed on a Stop, the close and an exit; a Stop with no turn said at once; the refusal's words). The rest differs in behaviour pinned by tests: the Stop is confirmed by the interrupt's answer or the result, joins a Stop already waiting and starts its bound again once said (`interrupt.test.ts`); a turn's ending comes from the normalizer, among the goal's events and deferred card closures, with `turn_complete`'s `output`; receipts complete from the result's `user_message_uuids`, not from a turn id (Claude names none); `cancelQueued` empties the SDK's queue and counts what it held; a refused Stop with no turn is an error. Moved as it is, Claude's copy becomes Claude-only options of the ledger plus a wire of about 15 lines: about +55 lines, and never less than about +5. What would make it smaller, each a behaviour change of its own: one Stop wording and timer for Claude and ACP, a Stop confirmed only at the turn's end, and the ledger saying a turn's ending after the tool's own events. The idle exit (Q1) was the fourth; it is done. The owner chose to make the move all the same (2026-11-01), for one copy of the turn logic, within about +60 lines.

PRs 5–9 for one tool do not wait for the others, so `agy` (§8) needs only 1, 3, 5, 8 and 9 with ACP on them.

### 7.3 The fixes the measurement found (behaviour changes, each its own pull request)

| Fix | From | Can start |
|---|---|---|
| ACP marks files only after an ok result (`TouchedFiles`) | §2.8 | now (a file the move does not touch until PR 9) |
| ACP sends a running token reading, through `tokenCount` | §2.1 | now |
| ACP fails an input whose turn was stopped | §2.3 | now, before PR 5 |
| ACP's card shows a diff from `oldText` | §2.11 | built (#2479) |
| Codex sends an emptied plan | §2.11 | now |
| ACP caps inline images (`inlineImageEvent`) | §2.9 | built (#2479) |
| The context guard's upper bound for Claude and ACP | §2.2 | after 9 (then one line) |
| ACP's crash message in `withStderrTail`'s form | §2.5 | after 5 |
| Claude's idle exit is asleep, not crashed | §2.5 | done before 7 (Q1 decided 2026-10-27): `MidTurnLedger.exited` with Claude's `inFlight` since PR 7, asleep with no turn open, no tracked input or card, no message unread or unanswered, no background work, once the CLI has said anything (a CLI the keeper kept counts from adoption: it says nothing until its next turn, unless a call it runs is still open) |
| Codex gets the Stop confirmation timer | §2.4 | done after 7 (§9.2): one bound and words for every tool, confirmed by the turn's end |
| `endsWithHost` for Claude and Codex | §2.6 | done in 3 (Q3 decided it belongs there; §5.1) |

## 8. Antigravity on the core (superseded)

**Superseded (#59).** The `agy -p` adapter this section sketched on the core, with its hook gate, was built and then removed; Antigravity runs on Google's ACP agent through the ACP adapter. Read the section as a record of what the core was measured to need, not as a plan.

From antigravity-adapter.md's measurements (`agy` 1.4.7, macOS, 2026-10-26), what `agy` supplies and what it takes:

| Core part | `agy` | Its doc |
|---|---|---|
| `tool-process.ts` start | `agy --input-format stream-json --output-format stream-json … -p=`, one process per session, `endsWithHost` | §3.1 |
| The tap and replay | a JSON-lines codec (not written yet); plus a `gate` direction for hook requests (a recorder entry kind to add, not a format change) | §10.1–10.2 |
| `turns.midTurnInput` | false: the core queues (agy would too, but the person's `queuedMessages` can turn that into an interrupt) | §1.6, §4.2 |
| `turns.interruptEndsProcess` | true: SIGINT ends the process within 30 ms with a `result` `interrupted`; the next input starts a new one with `--conversation` | §1.5, §3.1 |
| Stop confirmation | the process exit is the confirmation; the timer bounds it with the existing stop bound | §3.3 |
| Crash vs asleep | the core's rule; an exit after our SIGINT is expected | §4.1 |
| `open` and resume | `--conversation <id>` from `launch(resume)` for every new process; the id from the first `init` through `noteExternalId`; the unknown-id check at the first `init` is the wire's | §4.4 |
| `grant` | the PreToolUse hook gate reaches the host through `GateInbound` (§8.1) and calls `CoreIo.grant` with a `GrantQuery` from `tool-kinds.ts` (an unknown name is a card); a Stop and a close deny what is open first | §5 |
| Event hygiene | `TouchedFiles` for edits, token totals from `agent_response` `DONE` frames, no context reading (no window), no compaction marks | §4.1, §6 |
| Not used | history read-back, `detach` takeover (`adopt` returns `reopen`, like ACP) | §8 |

So `agy`'s adapter is a wire (`stream.ts`, `normalize.ts`, `gate.ts`, `plugin-root.ts`, `tool-kinds.ts`,
`known-steps.ts`) on the core, without its own queue, Stop, exit or approval order. Its pull request follows PRs 1, 3, 5, 8 and 9
for ACP; it does not wait for Claude's or Codex's moves (PRs 2, 6, 7).

### 8.1 The gate's way back to the host (superseded)

**Superseded (#59).** This section designed how `agy -p`'s `PreToolUse` hook process reached the host: a route on the
front door (`POST /gate/<sessionId>`) under a per-session gate-only key (`ccg1:`), one method `gate.ask` in its own
rights class `gate`, tool-neutral environment names `CC_GATE_URL` and `CC_GATE_TOKEN`. It was built (#1675) and then
retired with the whole hook path, because Antigravity moves to Google's official ACP agent on the existing ACP adapter
(#59). The route, the key, the rights class, the method and the hook are gone from the host; the history has the
design and its security review. Nothing of it stays: `GateRequests` was removed too (#1679).

## 9. Open questions

1. **Claude's idle exit** (§2.5): asleep like Codex and ACP (#1397's reasoning), or does Claude have a reason to call
   it a crash? Decided (2026-10-27): asleep; done in its own pull request before PR 7 (§7.3).
2. **Codex and the Stop timer** (§2.4): add the 10 s notice where Codex accepted the interrupt and the turn goes on?
   Decided (#1654, after PR 7): yes, one bound for every tool, said in ACP's words ("<tool> has not confirmed the stop;
   the turn may still be running."); and a Stop is confirmed only by the turn's end, not by the interrupt's answer.
3. **`endsWithHost` for Claude and Codex** (§2.6): the stronger guarantee, at the cost of an `sh` wrapper per CLI on
   macOS and Linux and a real-OS test each.
4. **The context guard** (§2.2): the upper bound for every tool, and "0 means no reading" per tool?
5. **`agy` on Windows** (closed 2026-10-27: Antigravity runs as Google's ACP agent, whose Stop is `session/cancel` on
   every OS, [antigravity-acp.md](antigravity-acp.md)): its interrupt is SIGINT, which `Os` cannot send on Windows (`kill` ends the child). Raise an
   `Os` addition (a console interrupt) when `agy`'s Windows pull request comes, or treat a Stop on Windows as ending the
   process (it ends it anyway, its §1.5)?
6. **Recording Claude and Codex** (PR 2) spends real turns on a logged-in machine: which machine, and is the ACP
   scenario list the right set for them?
7. **Refusal and turn limits** (§2.11): decided (#1654, Q7): a retryable error the person sees, for every tool. ACP
   does it; Claude already did; Codex keeps its own mapping.
8. **Usage limits** (§2.11): Codex reads the primary window when the weekly one was hit, and the two tools label the
   same window differently. Out of the core, but worth an issue?
9. **Input after a Stop, for a tool with mid-turn input** (PR 6/7; from #1674's review). With `midTurnInput: true` the
   ledger lets an input sent after a Stop, before the tool has ended the stopped turn, join that turn; the turn then ends
   `interrupted` with the Stop asked, and that input fails as stopped though it was written after the Stop. Should an
   input sent after a Stop wait in the queue for the next turn instead? No tool on the core has mid-turn input yet (ACP
   and `agy` queue), so nothing reaches it today. PR 6 removed that path (§4.2): on the mid-turn ledger an input sent after a
   Stop goes to the tool, and is bound to whichever turn the tool says took it, as Codex did before.
10. **A mid-turn write that fails** (PR 6/7; from #1674's review). When `startTurn` throws on a later input that joins a
    running turn, the ledger ends the whole turn `failed`: the inputs already written and accepted fail too, and the
    session goes idle while the tool may still be working. Should only that input fail, the turn going on? Unreachable
    today: ACP has no mid-turn input, and `AcpWire.startTurn` does not throw. PR 6 removed that path (§4.2): on the mid-turn
    ledger a refused write is said as an error and the turn goes on, unless the write carried a tracked input: then the
    session is stopped as on a Stop, as Codex did before.
