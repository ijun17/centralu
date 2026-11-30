# Usage and limits (FR-9)

**We ask the tool, we do not read its files** (two exceptions: Cursor and OpenCode's providers, below). `agents.usage` → `ToolQueries.usageFor(tool)`
→ the adapter's optional `listUsage()`, which calls the tool's own API (the Claude SDK for one,
`app-server` for the other). An adapter that cannot answer throws, and the manager degrades
with the reason attached rather than showing a confident wrong number. `usageFor` keeps an answer (limits, or no limits for
the plan) for a minute and shares one read among asks that come together; a failure is not kept, so the next ask reads again,
unless the adapter's `listUsage` keeps it (Cursor's and OpenCode's, below).

**A tool that cannot report limits (#1616).** A tool whose adapter has no `listUsage()` at all is answered
`supported: false, notReported: true` with a plain reason ("<tool> does not report usage limits"). The mark is positive on
purpose: a read that failed (not logged in, a timeout) is also `supported: false`, and so is every answer of a host that
predates the mark, so only the mark tells "never" from "not now"; without it the window draws the dashed, unknown ring. The
window keeps the last answer through a call that fails (a host swap, a busy tool) and only learns why the ask failed.

**Cursor's limits, read with its own sign-in (#2459).** Cursor has no public usage API and no command that prints usage outside
its interactive screen (#1623). The owner decided on 2026-11-22 to read cursor-agent's own login token and ask Cursor's
dashboard service what the CLI's `/usage` asks, on one condition: nothing Cursor changes may break the panel or a session. The
reasoning: widely used usage readers do the same, their recorded breakages (token encryption, a cookie rename, a 403) are all
failures a reason can stand in for, and the plan alone told the person nothing they could use. What is read, when, and what never
happens with the token: [security-boundaries/credentials.md](../security-boundaries/credentials.md#cursors-sign-in-read-for-its-usage).
- *The read.* `listUsage()` (`adapters/cursor-agent/plan-usage.ts`) reads the token (`sign-in-token.ts`), then asks
  `GetCurrentPeriodUsage` and `GetPlanInfo` at once (`dashboard.ts`; about 0.7 s each, measured). The windows are the CLI's:
  Included (the total), Auto and API, each resetting at the billing cycle's end; a bucket the answer does not carry is left out,
  never drawn as 0. The plan is `planInfo.planName`, or none when only that call fails.
- *No limit, no percent.* Measured on a Free plan in the same minute: a prompt refused "You've hit your usage limit", the answer
  `totalPercentUsed: 0` with no `limit` (proto3 leaves out a 0), `GetSandUsageStatus.includedLimitZero: true`. The percent is of a
  limit of 0; whatever refused the prompt is not in this answer. So a `limit` of 0, or no `planUsage`, is `NO_LIMITS`: said as
  a tool that reports no limits (below), with its plan, never 0% nor a failure (owner, #2459). A paid plan's answer is not measured
  yet (its test input is made by hand, and says so).
- *Every failure is a reason.* Token not found or unreadable, expired (its JWT `exp`) or answered 401, another 4xx, a 5xx or
  timeout, an answer of another shape: each is one kind with one reason (`usage-failure.ts`; the kinds, the request and the
  log line are the shared reader's, `adapters/token-limits/`, which OpenCode's providers use too) and one host.log line the first time
  in a process, with the status or exit code and never the token or the answer. A failed read keeps the last good answer when
  there is one, else the plan `agent about` says (`localUsage`, below), so the plan stays on screen; the reason shows under
  kept numbers too, as they may no longer hold. The Keychain read is bounded at 3 s (one that runs out is not asked again in
  the process: credentials.md) and each call at 5 s, under `usageFor`'s 15 s. `usageFor` keeps an answer, limits or none, for a minute; Cursor's reader keeps a failure for a minute itself
  (`token-limits/failure.ts`), so a Free plan or a read that keeps failing is not asked on every poll. A 429 is unreachable,
  not refused: a rate limit passes. An expired token is its own kind, with the same reason as a 401.
- *Drift.* `pnpm drift:cursor-usage` (the weekly drift run) goes red when the installed CLI's bundle no longer carries the
  token's naming and paths, the two methods, or the answers' descriptors (`usage-contract.ts`), searching every file of the
  version, since names move between chunks. A test holds the fields the parser reads to those descriptors.

**OpenCode's providers' limits, read with its own sign-ins (#2462, stage 1).** OpenCode sets no limit of its own; the providers
it signs in to do. The owner decided to read OpenCode's sign-ins file and ask each provider what a plan has used, on the same
condition as Cursor's: nothing a provider changes may break the panel or a session. What is read and where it goes:
[security-boundaries/credentials.md](../security-boundaries/credentials.md#opencodes-sign-ins-read-for-its-providers-limits).
- *The read.* `listUsage()` (`adapters/opencode/provider-limits.ts`) reads `auth.json` for each request (`sign-ins.ts`), then
  asks each supported provider at once: ChatGPT (`openai`, `chatgpt-limits.ts`: `GET chatgpt.com/backend-api/wham/usage`, the
  primary and secondary windows each optional, named by length as Codex's are, `plan_type` the plan) and GitHub Copilot
  (`github-copilot`, `copilot-limits.ts`: `GET api.github.com/copilot_internal/user`, `premium_interactions` as Premium
  requests at 100 − `percent_remaining`, reset `quota_reset_date_utc`, as `quota_reset_at` is 0 in the recording). A bucket
  `unlimited: true` (the recording's chat and completions, entitlement 0, 100% remaining) is left out, never 0% (owner's
  answer on #2462: a bucket with no limit says nothing about what is left).
  A limited bucket that does not say what remains is left out. A Copilot entry with `enterpriseUrl` is a GitHub Enterprise
  sign-in, whose token is for its own server: it is never read nor sent, and its row says its limits are not shown.
- *The answer.* `listUsage` answers `NO_LIMITS` with the providers on its `providers` (`adapters/contract.ts`). "No limits of
  its own" is the answer's host-only `noLimitsOfItsOwn`, never read from an empty window list, which a failed or empty read
  of a tool that has limits also gives. The providers are one row per signed-in provider with its label, plan, limited windows, and its own `reason` when its read failed, so one
  failing never hides another. A provider with no limited window and no reason (every bucket unlimited) has no row. `usageFor` says it as any tool with no limits (`supported: false, notReported: true`,
  the plan and totals of `localUsage`, `opencode stats`), with `providers` on that `usage`: a window or a hub that does not
  know the field sees exactly the tool with no limits. No file, no supported entry (an API key is not one), or a file that
  cannot be read: `NO_LIMITS`, never a throw. A failure's kind and detail go to host.log only, one line per provider and
  kind; the reason is per kind and per provider. The providers' readings are not stored for the usage history.
- *Expired.* OpenCode renews ChatGPT's token only when it uses it (measured), and the service answers an old one 401
  `invalid_jwt` without saying it expired, so a token past `expires` asks nothing and says it expired; a 401 is signed out.
  Copilot's `expires` is 0 (measured); one above 0 that has passed is expired the same way.
- *On screen.* The top bar draws the tool's own bar window, else the most constraining provider's: the highest percent among
  each provider's bar window, named with the provider (owner, Q1; design-system.md §10). With no provider window (a token
  past `expires`, or no provider row), the ring is the calm one of a tool with no limits and a provider's reason is a
  faint tooltip line. The panel shows OpenCode as a tool with no limits, with its totals, and leaves out its "does not
  report usage limits" line when a provider has a window. Above the totals, an open section per provider in the host's order
  (owner's answer on #2462): its label and plan, then a donut per window as a tool's own are drawn, or its reason.
  `agent_status` (MCP) says "Limits: not available" and then a line per provider: every window, or its reason.
- *Not measured.* No ChatGPT answer to a live token was recorded (the one recorded token had expired), so its test input is
  made by hand with the fields as Codex's own client reads them (openai/codex's backend models, the commit named in the
  test), as is the `chatgpt-account-id` header and a window length of 0 read as unknown. `pnpm drift:opencode-usage --read`
  prints a redacted live answer for a reviewer to record one (vendor-drift-checks.md). Whether an OpenCode ChatGPT sign-in
  shares the Codex windows is a deep-review case. The Windows path of `auth.json` is read from the binary, not checked against a real sign-in.
- *Drift.* `pnpm drift:opencode-usage` goes red when the installed binary no longer carries the sign-ins file's place, the
  OAuth entry's fields or the provider ids (`opencode/usage-contract.ts`, patterns over its minified code). The providers'
  addresses are not in OpenCode's binary, so no drift check watches them: a changed answer is a reason, not a wrong number.
  Nor is the token's shape: a sign-in plugin installed apart from the binary may write it (vendor-drift-checks.md).

**What a tool with no limits still says (#1623).** "Reports no limits" has one definition: the adapter has no `listUsage()`, or
it answers `NO_LIMITS` for the plan (`usageFor` derives `notReported` from that and nowhere else). OpenCode has no usage API of its own, but its adapter has an optional
`localUsage()`, read from the tool's own command and never its credential or state files, as Cursor's has for its plan:
Cursor's plan from `agent about --format json` (`subscriptionTier`; the account's email in that output is never read out), what
stands when its limits cannot be read; OpenCode's local totals
from `opencode stats` (boxed tables read by their labels: sessions, messages, tokens, cost; no JSON form). `usageFor` answers
`supported: false, notReported: true` with a plain reason ("<tool> does not report usage limits") and a `usage` that carries
`plan` and `totals { scope, asOf, rows }` (additive); the donut is the dimmed one (design-system.md §10). A failed read also answers
`supported: false` but without `notReported`, which stays the unknown it is.
- *Logged out.* `agent about` prints `subscriptionTier: null` with exit 0 for an account that is not logged in; the answer is then
  the failed read every tool gives ("Cursor is not logged in on this computer", no `notReported`), and is kept ten seconds only,
  so a login a moment ago is seen.
- *Counts.* OpenCode writes the sessions and messages counts with `toLocaleString()` in the computer's language (Windows' regional
  setting; `LANG` is ignored): `1,204`, `1.204`, `1 204` (no-break or narrow no-break space), `1'204`, `12,04,567`. A count is a
  whole number, so only digit groups of exactly three behind one separator used throughout (or two and then three for the Indian
  grouping) are read; anything else is a row with a null value, shown as a dash and never as a number that may be wrong. Tokens and
  cost are `toFixed` with a suffix, not localized. The panel writes the two counts exactly, with the thousands separators of the
  person's language (`1,204`), and the token rows abbreviated (owner, 2026-10-27).
- *Cost of a read.* Each read is a process run, so the adapter's reader keeps it (`adapters/usage-read.ts`: Cursor's plan five
  minutes; OpenCode's totals a minute, or ten times as long as the last run took, so a run of twelve seconds is not started each
  minute), shares one run between askers, returns the last good answer at once while it reads again behind it (also for as long as
  a slow run takes), and does not run a failed command again for a minute. The totals carry `asOf`, the time the read ended, so a
  stale answer says how old it is (the panel writes "As of 3:42 PM", with the date for an earlier day). The readers keep the answer
  in memory; the host also keeps the last good totals in its store (`usage_local_totals`, v64: one row per tool, replaced by each
  newer read, counts only), writes them when a read ends, and hands them to the reader once after a restart (`localUsage({ seed })`).
  The reader stands on them as on a stale answer, so the panel shows them at once with their `asOf` while a fresh read goes on; a
  restart no longer needs a first slow run to show anything. Cursor's plan is not kept (a few seconds to read; it can change).
  An answer that is returned stale (after a restart, or past its freshness) is marked `provisional`: it stands in for the read going
  on behind it, so the open panel asks once more with `settle` and receives the new totals and their `asOf` when the read lands, in place
  and without polling (a `settle` waits twenty seconds at most; past that the stale answer stands and the next open finds the new one).
- *A slow command.* With no answer yet the asker waits three seconds, then gets an answer marked `provisional` (nothing known yet, or the last answer while it is read again)
  while the run goes on; a provisional answer is never kept. The open panel then asks once more with `settle: true`, which waits for
  the run in flight (twenty seconds at most) and answers what it read, so the plan or totals arrive on the
  panel without polling. `opencode stats` reads every session it has: measured on Windows with a temporary data
  folder filled with synthetic sessions (opencode 1.19.4, about 3 s for an empty database, 3.4 s for 200 sessions and 10,000
  messages, 4.4 s for 1,000 and 50,000 (190 MB), 11.3 s for 5,000 and 250,000 (1 GB)), roughly 1.7 s more per thousand sessions,
  so a database of some seven thousand sessions or more passes 15 s. The run is therefore not ended at 15 s: it has a ceiling of
  five minutes, the asker never waits for it (a `settle` waits twenty seconds at most and then answers provisionally again, the run
  going on), and a run that ends later is kept for the next ask. A run that reaches the ceiling is a failure, not started again for
  a minute.
- Measured on Windows (agent 2026.10.22, opencode 1.19.4): `agent about` 1.6 to 2.3 s, `opencode stats` 0.8 to 1.3 s; the recorded
  outputs (email replaced) are the parsers' test input.

**Antigravity's limits (#2442).** The one ACP tool with `listUsage()`: a profile gives it (`AcpProfile.listUsage`) when its
agent says the account's limits, and Cursor's and OpenCode's do not. Antigravity's agent answers "/usage" with one markdown
message and no model turn (measured on 1.4.3, macOS: no tool call, no thought, `end_turn`, and the quota still 100% after). Its
"Quota Limits" section lists model groups, each with its weekly and five-hour limits as "<n>% remaining (resets <date> UTC)";
each limit is a window scoped to its group, labelled without "Limit Remaining" ("Weekly", "Five Hour"). The parser
(`adapters/antigravity/usage.ts`) refuses the whole answer on any line of a form not measured, saying which kind of line,
never its text; the plan is the one the sign-in said, not read again.
- *Where it runs.* A process of its own, never a session's: "/usage" in a session would be a turn in the person's conversation.
  It runs in the tool's `usage/` folder, so what the agent writes at `session/new` (#2320) stays out of projects and its
  conversation out of every project's `session/list`. Its sign-in is the agent's, under Centralu's `GEMINI_HOME`; one that is
  gone turns the line signed out, as a session's does. One read at a time, bounded at 12 s, which ends the process it started.
- *What it leaves.* The read keeps its conversation (`usage-session.json`) and opens it again with `session/resume`; a resume
  that fails falls back to `session/new` in the same process and keeps the new one. Measured on 1.4.3 (macOS, twelve reads over
  six processes, 0.4 to 0.9 s each): resume needs no `authenticate`, replays nothing, and the conversation's files did not grow,
  so "/usage" is not kept as a turn. A conversation is four files under `GEMINI_HOME`; a new one is left only when a resume
  fails. The host asks at most once a minute (`ToolQueries.usageFor` keeps an answer 60 s), and only while a window shows the usage.
- *Which account.* No `account()`: Antigravity's sign-in is the machine's own Centralu's (plan §0), so a linked machine's usage
  is read there.

Usage is an **account** property, not a session or directory one, which is why `listUsage()`
takes no arguments — the answer is the same whichever folder you ask from. Only subscription
limits are in scope; metered credits are not.

**With no session running (#726).** The Claude SDK puts the usage call only on a running session's query, so a host
nobody had a session on (typically a linked machine) used to answer "A running session is required to read usage" and
its meter stayed blank. `listUsage()` now starts a **probe session** for the read when none is live: a Claude process in
a temporary folder that is sent no message (nothing is billed), read until it answers (about 1.5 s measured; bounded at
20 s (a loaded machine took 3 to 8 s; the manager gives up at 15 s but the probe goes on and its answer is kept for the next ask); an SDK without the call is final at once) and stopped right after. It reads no settings files, starts no code
intelligence and, with `strictMcpConfig`, none of the person's MCP servers, and it is never lent to a model-list ask.
Its folder goes once the process has left (on Windows it holds the folder until then), and a leftover
(`centralu-usage-probe-*` in the temp folder, older than ten minutes) is swept at the first probe. An answer, and equally
a failure, stands for five minutes, so the meter's 5-minute polls start one process each at most and a broken CLI is not
retried on every poll. The meter does not poll while the window is hidden (it asks at once when it is shown again after
a skipped tick) and asks only the tools `agents.detect` reports usable on that machine. Not logged in: no probe, the
reason says so. Codex already reads usage with a short-lived client
and has no such gap.

**Same account on the hub and a linked machine (#726).** Each host answers `agents.account { tool }` with a fingerprint
of the login it sees (`claude auth status --json`: a hash of the organisation id and the lower-cased email; the
organisation alone would equate a team's members, who each have limits of their own). Only the hash leaves a host, never
the email. When the hub's and the machine's fingerprints are equal, the hub answers `agents.usage { machine }` with its
own limits and `sameAccountAsHub: true`, and asks the machine only for its prompt cache figures (`limits: false`), since
those count the machine's own requests. Otherwise, or when the machine's host predates `agents.account`, the machine is
asked as usual and probes if it has no session. The screen says "Same account as this computer", or the one-line reason
when no reading could be made, in place of a blank meter.

This section used to describe something else entirely: a chokidar watcher parsing
`~/.claude/projects/**` and `~/.codex/sessions/**` incrementally, writing `usage_facts` rows
that a `usage.weekly` RPC would read, with aggregation in `core/usage`. **None of it exists** —
chokidar is not a dependency, `core/usage` holds only the cache arithmetic of [prompt-cache.md](prompt-cache.md), there is no `usage.weekly`
method, and no build ever wrote a row to `usage_facts`. The table is gone from `schema.sql`, and store step 56
drops it from an existing store (#423; a contract step, [store-migrations.md](store-migrations.md#migration-steps-expand-then-contract-292) rule 2, one release after the last that deleted a
project's rows from it). It was
also the *opposite* of the rule [importing-sessions.md](importing-sessions.md#principle-use-only-official-apis) states, and the two sections sat in one document
contradicting each other. Reading a tool's private JSONL is exactly what [importing-sessions.md](importing-sessions.md#principle-use-only-official-apis) forbids, for
the reason given there: an undocumented format breaks silently on upgrade, and a silent break
in a number is worse than a missing number.

## Usage over time (#1452)

Two records, both from what the host is told or asks the tool itself (the rule at the top of [Usage and limits](#usage-and-limits-fr-9), never the tools'
files), kept in `store.db` (v62) and **local to this computer: never synced, and a linked machine keeps its own**.
Counts, percentages and names only: no content.

- **Limit readings** (`usage_readings`: `at`, tool, account, window, percent, `resets_at`). A reading is every fresh
  answer `agents.usage` gets from a tool (`ToolQueries.usageFor`), whoever asked: the gauge, a turn end or the timer. Besides the
  gauge's own polls, a turn end asks (at most every 2 minutes per tool) and a timer asks every 10 minutes for each tool that has a
  live session here; a tool with no session is not started up just to be looked at. A window that reads as it did last time writes no row: the same percent and a reset time within a minute (Claude derives the reset
  time from a relative one, so it moves by a few hundred ms on every read of an unchanged window). `account` is the `agents.account` fingerprint (looked up at most every 10 minutes), empty
  when the tool does not say; a model-scoped window keeps its `scope`. Claude's `rate_limit_event` carries no percentage (only a
  rejection), which is why a turn end asks instead of reading it.
- **Tokens per hour** (`usage_buckets`): the requests `CacheLedger` already counts ([prompt-cache.md](prompt-cache.md)), added up by `UsageRecorder`
  (`sessions/usage-recorder.ts`) into one bucket per hour, session, project, tool, model and machine (`''` for this host's own
  requests): requests, uncached input, cache read, cache write (and the part of it the API said stays cached 5 minutes or an hour,
  `cacheTtl`, and since #1492 the API's own split of the writes into one hour and five minutes), output, the rebuilds by cause and what the rebuilds wrote (`rebuild_tokens`, v63). Buckets are written once a minute and at drain (`disposeAll`), one
  upsert each that **adds** to the row, so a restart or a swap midway through an hour only adds. A write that fails keeps the buckets
  for the next minute. The model comes from the request when the tool says which served it (Claude's `message.model`, so a subagent or a fallback on
  another model is counted under its own), else from the session's setting (Codex: `by: model` is then the session's configured model, a known limit).
  Output comes from the request's own usage where the tool reports it per request (`RequestInput.outputTokens`: Codex's `last.outputTokens`).
  **Claude's comes from the stream's `message_delta`** (#2135): an assistant message carries only the count the stream started with (a few tokens), so the
  normalizer holds a streamed response's request until its `message_delta` brings the final count (`heldRequest`), and lets it go without output when the
  next response starts, the turn ends (a stopped stream) or the process ends first. The request's time is then the end of its stream, not its first
  message, so the idle gap the ledger measures ([prompt-cache.md](prompt-cache.md)) shifts by the difference of two responses' lengths, as it already did by their thinking. A subagent's responses are not streamed, so its requests still have no output, and a
  response that arrives whole (no `message_start`) is carried at once without one. Buckets before the fix have `output` 0 for Claude; `usage_history`
  prints `out n/a` for a row with no output rather than `out 0`, which an agent would take as fact.

| Decision | Reasoning |
|---|---|
| Keep 90 days, pruned when the host starts and once a day | An hourly row is small (a few hundred bytes; a busy day is a few hundred rows), and weeks are what "did a change save tokens" needs. Prune deletes buckets whose hour began, and readings taken, more than 90 days ago |
| A purged session's buckets go with it (in the purge's last transaction, `TrashRecords.purgeSession`); a trashed or archived session's stay | Purging is the only deletion that is for good: a session in the trash can come back, and an archived one is still the person's. What is not yet written for it is dropped too (`UsageRecorder.forget`), so a later flush cannot bring the rows back. A deleted *project* leaves its rows, named by id |
| Local only, never synced; a linked machine records its own | Per-session counts say what the person worked on and when. Nothing here goes anywhere but to the person's own window; the hub asks a machine through the existing routing (`usage.history { machine }`, route `machine`, the session and project ids in the answer qualified like any other) |
| Hourly buckets, summed to days in the host's local time at the question | One shape serves the day and the hour axis. A range that begins inside an hour takes that hour whole. In a time zone that is not a whole number of hours from UTC (India, +5:30) a bucket straddles local midnight and goes to the day it began in |
| At most 50 keys per answer, the rest folded into `*` ("Others") | A range of many sessions stays one small answer, and the biggest are never folded. The sessions of no project are `none` ("Assistant") |
| No alert line yet ("the weekly window will run out before its reset at this pace") | The issue asked it as a question. The readings are what such a line needs; the rule for the pace is a decision of its own, a named follow-up |
| A purged session leaves nothing | At start the host also deletes buckets whose session no longer exists (`UsageRecords.sweepOrphans`): a build older than this one that purged a session during a swap leaves them. A trashed session still has its row, so its buckets stay. A purge also takes the session out of the in-memory cache figures (`CacheLedger.forget`), so no window names it with an empty name |
| A linked machine on the hub's account (`sameAccountAsHub`) | The hub's limits stand for it, so the hub's readings are its readings; the machine still has its own token buckets, which the hub reads with `machine`. One list merging several machines' rows is a named follow-up: the dropdown asks one machine at a time, as the gauge does |

**Asking.** `usage.history { from, to, groupBy: 'day' | 'hour', by: 'session' | 'project' | 'model' | 'tool', tool?, machine? }`
is read-only (routed as `machine`, like `agents.usage`) and answers `{ by, readings, rows, recordedSince? }`: the readings in the
range (and for each series the last one before it, since a reading is stored only when it changes) as one series per tool, account and window, and rows of tokens per period and key (`UsageHistoryRow`: the sums above and
`rebuildCauses`). `recordedSince` is the oldest hour kept, so a screen can say that earlier days are not known. The same answer
reaches the Assistant as the command `usage_history { days?, by? }` of its `centralu` tool (one tool for all its rare commands, so
this one costs nothing in every request; it answers the top 15 keys and each window's movement in a few lines), which is how an agent
checks what its work cost. An ordinary session does not get it: its resident tools are budgeted per request ([tool-profiles.md "The centralu tool"](tool-profiles.md)).

**The screen.** The usage dropdown ends with "Last 7 days" (`features/usage/HistorySection.tsx`): the weekly window's percent as a
step line (drawn from a day of readings on; less is a dot at the edge, so only the figure shows) from the readings (the window `weeklyWindow` would draw, of the account read last) and the five sessions or projects (a
switch) that used the most tokens, each with its cache hit rate (`topUsage` in `@cc/core`). A host that predates the question
leaves the section out.
