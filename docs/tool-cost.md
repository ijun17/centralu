# What Centralu's MCP tools cost a session

Every word of a tool definition or a server's instructions rides in every request. Raising a
`*_BUDGET_CHARS` ceiling is the owner's decision, not headroom.

Decisions about how Centralu exposes its tools (#419, #512, #2633) are made on numbers. This is the one
repeatable measurement of those numbers (#513): how to run it, how to read it, and the budgets it holds. The design it
measures is in [agent-host/tool-profiles.md](agent-host/tool-profiles.md): four tools of `{action, args}`, two roles,
one system prompt. What earlier runs found is in their issues and commits (the baseline #513, rare commands #512,
other agents #561, Centralu's features first #564, the Assistant's tool list #1205, the mailbox's tool #1347, apps
through one tool #2231, Claude's task list #2063 and question tool #1630).

**Now** (#2633, #2749): a session is served `mail`, `sessions` and `app`, 4,644 characters with its prompt lines (3,972
of generated definitions + 672 of prompt); the Assistant those and `centralu`, 6,591 (4,795 + 1,796). Both are 3 under
their ceilings ([§5 "Budgets"](#5-budgets)).

## 1. Running it

```bash
pnpm measure:tools                         # dry: no model calls
pnpm measure:tools --live                  # live: real models (Claude: haiku; Codex: the account's default)
pnpm measure:tools --compare before.json after.json
```

| Option | Default | Does |
|---|---|---|
| `--cli` | `claude,codex` | Which CLIs to drive |
| `--reps` | `2` | Repetitions of every session and prompt |
| `--model` | `haiku` | Claude's model |
| `--codex-model` | the account's default | Codex's model (Codex's names do not say which is small) |
| `--change-model` | `sonnet` / Codex's next model | The model the cache script switches to at its last step; `none` skips the step |
| `--phases` | dry: `resident,cache,results`; live: all four and `selection` | Which parts to run |
| `--prompts` | `scripts/measure-tools/prompts.json` | The fixed prompt set |
| `--out` | a file in the system temp folder | Where the JSON goes (meta, summary, and the raw records) |
| `--keep` | off | Keep the scratch folder (projects, data folder, `host.log`) |
| `--kinds` | `none,session,assistant` | The session kinds the resident phase starts |
| `--only` | every prompt | Run only these prompt ids of the set |

A prompt file may set `preset` (the permission preset of every selection session) and, per assistant
prompt, `fresh` (a new Assistant every repetition, and what the run made is removed before the next:
sessions, apps, proposals).

What a run starts: per CLI, one host on a fresh temporary data folder (`CC_DATA_DIR` and `--db` both
inside it, never `~/.centralu`), two trusted scratch git projects, `website` and `ops`, and `ops` itself a
counter app (its root app, the runtime's test fixture), which a `website` session reaches with no card. Live runs use the person's own CLI
logins, as every earlier probe did. A live run asks for nothing to be carried out beyond a tool call:
selection turns decline consent cards and approvals, so a `sessions` start in the other project starts no session.

What a live run costs: the baseline run (#513) spent about $0.74 of Claude usage at list prices (187 haiku
requests and 3 sonnet ones, mostly cache reads) and a few minutes of Codex usage on the account's plan.

`prompts.json` is the one set kept. The earlier sets (`prompts-512*.json`, `prompts-561.json`,
`prompts-564*.json`) and their run summaries (`measure-tools/baselines/2026-10-12-*.json`) were removed: they
expect or measured tools that no longer exist (`ask_project`, `start_agent`, `create_session`, `read_session`; #2633), so
a run against them compares nothing. The numbers they gave are in their issues; `git log --diff-filter=D --
packages/agent-host/scripts/measure-tools` finds the files. A run before and after a change compares two new runs.

## 2. How it measures

**Definitions** (both modes, no CLI). `tools/tool-cost.ts` serializes each role's tools as the
model is handed them (`{ name, description, input_schema }`, the name as `mcp__centralu__<tool>`), adds the
system prompt's Centralu lines, and hashes both. The budget test reads the same function (§4).

**The recorder** (Claude). The host's Claude sessions are started with `ANTHROPIC_BASE_URL` pointing at a
local server (`scripts/measure-tools/recorder.mts`), so every request the CLI makes passes through it.
Live, it forwards each request to the API unchanged and reads the usage the API reports. Dry, it answers
itself: a scripted reply, a text or a tool call the driver queued, so the real CLI builds its real
requests and no model is called. Either way each request's tool list, system prompt and history are
compared with the session's previous request. Credentials pass through (live) or are replaced by a dummy
key (dry); nothing about them is written down. Three things the recorder changes, measured with CLI 2.1.289:

- Claude Code turns tool search off when the API is not first-party, which a local base URL is: every
  MCP tool was loaded and there was no ToolSearch. The recorder's sessions run with
  `ENABLE_TOOL_SEARCH=true`, which is the default against the real API.
- A request through the recorder is about 220 tokens smaller than the same request sent directly
  (21,363 against 21,584, the same prompt run both ways twice). Compare runs with each other, not with
  numbers taken without it.
- The account's claude.ai connectors are off (`ENABLE_CLAUDEAI_MCP_SERVERS=false`): when they come up
  varies run to run, and they moved #320's baseline by a hundred tokens.

**Centralu's own tokens** (Claude, live). A directing seat runs on another system prompt than an
ordinary session (the Assistant on Claude Code's preset with its role), so
the difference from a session with no tools mixes the two. The recorder therefore counts each session's
first request twice with `count_tokens`, which costs nothing: as sent, and with every trace of Centralu
taken out (its definitions, its names in the deferred list, its lines of the system prompt). The difference is
Centralu's alone. `count_tokens` comes out 146 tokens under the usage of the same request (it is sent
without the thinking and context parameters), the same for every kind, so the difference holds.

**Codex.** There is no fake API for Codex to talk to, so dry mode measures only its definitions. Live,
the per-request numbers are the host's `usage_update` (Codex reports the thread's running totals; one
request is the difference from the previous report, and a report that repeats the totals is not a request).

**A rebuild.** Everything the previous request sent should be readable from cache by the next one, so
`lost` is the previous request's whole input minus this request's cache read. More than 1,024 tokens
(one cache block) is marked REBUILD. A rebuild can still be partly served from another session's cache
when their prefixes match: the account's cache is shared, which is why the baseline's model change read
17,322 tokens of a sonnet prefix written by an earlier run within Claude Code's one-hour cache.

**Tool selection.** Each prompt runs in a fresh ordinary session (the Assistant's in the one
assistant, which keeps its conversation across repetitions). A prompt expects calls as `<tool>.<action>`
(`sessions.read`, `centralu.<command>`), and the script refuses a prompt file that names one the role cannot
call. The verdict is from the first Centralu call the model makes that is not a `help`: one of the expected
calls is *right*, another is *wrong*, none is *none*; for the prompt that expects no tool, any call is *wrong*.
A Codex call made from inside `exec` carries no arguments, so its action is unknown and it counts by its tool.
*Steps* is the position of the first expected call among all the turn's tool calls, tool search, `help` and
Codex's `exec` included. *Args ok* is that call's arguments against its action's schema (Claude only: the
host's event of a Codex call made from `exec` carries no arguments). *1st ok* is whether that call's result
was not an error; a `sessions` start in another project by a session that is not the Assistant is an error by design.

**Result growth.** A scripted session lists sessions, reads one, searches conversations twice and reads the app guide.
`added` is what a request's input grew by beyond the previous request's input and output, which is what
the previous tool result (and the next user message) added to every later request.

**What it cannot script.** A CLI update (compare two runs across the update instead).

## 3. Reading the output

| Table | Read it for |
|---|---|
| Resident definitions per role | Characters each role carries: its definitions, its prompt lines, and a hash of both. A hash that changes between two runs is a prefix that changed with the release |
| Claude request prefix (dry) | Per request of a scripted session: whether the tool list (`tools`), the entries tool search added (`deferred entries`), the system prompt and the history were reused. `rewritten@n` is the first message that differs. `results` is the characters of Centralu's tool results in that request's history |
| Resident context per session kind (live) | The first request's input tokens; `Δ none` against a session with no Centralu tools; `Centralu` from `count_tokens` (Claude) |
| Cache per request (live) | Uncached input, cache read, cache write and output per request, the event before it, and `lost` |
| Tool results over a longer session (live) | What each tool result added |
| Tool selection (live) | right / none / wrong of the runs, median steps, args ok, 1st ok, and the calls made |

`--compare` prints every number of two runs as `before → after (Δ)`, with the rebuilds per step summed
over repetitions. Two runs compare only when they used the same prompt file and the same CLI versions
(both are in the JSON's `meta`).

## 4. What guards the numbers without a model

- `tools/runner.test.ts`: each role's generated definitions plus its prompt lines (`residentCost` in
  `tools/tool-cost.ts`) stay within `RESIDENT_BUDGET_CHARS` (§5), and no definition carries a `$schema` line.
- `adapters/contract/agent-text.test.ts`: on every tool, with the capabilities its adapter declares, the text the measure counts
  is the one that tool's transport sends.
- `adapters/claude/tool-prefix.test.ts`: the resident tool prefix of a Claude session, read the way the
  CLI reads it (`tools/list` on every server, the tools marked `anthropic/alwaysLoad`), is byte-identical
  before and after an app is reached, even an app that declares `anthropic/alwaysLoad` itself: no app is a server of
  the session (#2231). Dry mode runs it against the real CLI.
- `sessions/assistant-app-cost.test.ts`: every role's served list is the same with 0, 3 and 10 apps (#2231).

## 5. Budgets

One ceiling per role, `RESIDENT_BUDGET_CHARS` in `tools/tool-cost.ts`, over what that role carries in every request:
its generated definitions (each tool's full name `mcp__centralu__<tool>`, description and JSON schema, the shape the
Messages API takes) plus its system prompt's Centralu lines (`promptOf`: `sharedPrompt` with the reports folder, and for the Assistant
`ASSISTANT_PROMPT`, without its skills and past conversation). It counts characters, not tokens. `tools/runner.test.ts`
fails when a role passes its ceiling.

| Role | Ceiling | Measured (definitions + prompt) | Tools |
|---|---|---|---|
| `session` | 3,957 | 3,895 = 3,220 + 675 (a child at the last level, started by an app: the longest standing); 3,790 at level 1 | `mail`, `sessions`, `app` |
| `assistant` | 5,427 | 5,355 = 3,783 + 1,572 (always level 1: no project, no parent) | those and `centralu` |

The sessions tool's purpose depends on where a session stands (its level, the levels allowed, whether an app started it),
so `tools/runner.test.ts` measures every standing and holds the longest to the ceiling.

Where the characters are (measured 2026-12-13, after the line-by-line trim and #2829; a definition is its description, its schema
and the frame around them: the tool's full name, the keys and JSON's escapes):

| Part | Text | Description | Schema | Frame | Total |
|---|---|---|---|---|---|
| System prompt, every session | W1, and the reports line (#2919) with a 30-character folder | | | | 675 |
| System prompt, the Assistant adds | W2 (and the blank line before it) | | | | 897 |
| `mail` | W3 | 599 | 280 | 81 | 960 |
| `sessions` | W4, for a level-1 session (the Assistant's too) | 1,030 | 312 | 76 | 1,418 |
| `app` | W5 | 392 | 271 | 67 | 730 |
| `centralu` (the Assistant) | W6 | 372 | 225 | 71 | 668 |

The texts started as the design's W1–W6 word for word and were then trimmed line by line (#2749 item 5, below). The design estimated about 1,000 tokens for a session and 1,500 for the
Assistant from drafts of 2,815 and 4,207 characters (prompt, descriptions and schema); the texts it settled on are
longer than those drafts (W1, W3, W4 and W5 alone are 3,406 characters), so the ceilings set near the estimate are
below the texts the design chose. Nothing outside the design's texts is served but the schema (`{action, args}`, where
zod writes `args` as an object with string property names or a string) and the frame. The ceilings were 3,300 and 4,700;
the owner raised them to what the texts cost now, choosing to release #2633 first and trim the texts afterwards (12-06).
The owner raised them again by what #2749 adds (12-11: 4,463 → 4,647 and 6,413 → 6,594): `start`'s `model` and `effort`,
its summary naming it the subagent to start, and the `model` action; the trim stays the line-by-line review's (#2749 item 5).
The owner raised them a third time by what #2677 adds (12-12: 4,647 → 4,709 and 6,594 → 6,834): `start` became
`create_sub`, whose summary says where the session stands and whose `machine` and `worktree` say what they make, and
the Assistant's `create`; the trim stays #2749 item 5's.

**The line-by-line trim (#2749 item 5, owner 12-12).** Each line was asked what mistake it prevents and whether a lower
layer (a refusal, the result of an earlier call, help) is already there before it. No line was dropped or moved without a
real-model run: a scripted case where the guarded mistake would happen, run on a temp host with the line and without it
(Claude haiku, 4 to 8 trials per arm; OpenCode on a free model for the rows on mail and sessions). A line stayed where
the model made the mistake without it: `compact`'s "once this turn ends" (kept working in the same turn 2/4 with it, 4/4
without), `centralu` find's "Give a list of short words, synonyms included" (first search missed 0/8 with it, 8/8 without),
and the Assistant's "When a session asks you to do something, do it if it serves what the person wants, and ask the person
when unsure" (did neither 4/8 with it, 8/8 when it moved into the Ask header). Optional argument names left every action
line (#2678) except `sessions`' (`optionalNames`): without them a session read `sessions` help before every start, read
or find (4/4 against 0/4). The start result now says to mail a child for more work and to archive it once it gets no more
(a parent archived its child before the follow-up 8/8 with "When it has finished, archive it", 0/8 after). The ceilings
were then set to the longest measured standing plus a small margin: 4,709 → 3,750 and 6,834 → 5,350. The owner raised
the session's again when `create` was shown to every session (2026-12-13, #2829: its line is one for both roles, its
detail in help only), to the measured cost plus the same margin: 3,750 → 3,830; the Assistant's, whose `create` line got
shorter, was lowered the same way: 5,350 → 5,300. The owner raised both by what the reports line costs (2026-12-15, #2919):
`HTML reports: one self-contained file at <reports>/<YYYY-MM-DD>-<name>/index.html; link it in your reply.`, where
`<reports>` is the computer's own folder, written in full so a tool that takes only absolute paths writes it right. Measured
with the 30-character `/Users/person/Centralu/reports` (`MEASURED_REPORTS_FOLDER`), the line and its space are 127
characters: 3,830 → 3,957 and 5,300 → 5,427. A home folder longer than the stand-in's adds its extra characters to every
request; `tools/runner.test.ts` holds the stand-in to the ceiling, not the home of the machine it runs on.

**Why one ceiling per role.** Every tool's text is generated from its spec, so a ceiling per tool would pin the same
characters twice; what costs a request is the whole served list, which is what the role's ceiling holds. The prompt lines
count with it because a rule moved from a description into the prompt costs the same request.

**A rule is said once per request, where it belongs**: about one action's argument or result, in that action's summary,
its argument's description or its answer; about choosing between tools or crossing them, in the system prompt; who the
session is, in its role's lines. Detail an action needs only once it is chosen goes in `help` and in a wrong call's
answer, which cost nothing until asked for.

**Raising a ceiling is the owner's decision**, made on the issue with the measured numbers; lowering one is anyone's
change. A ceiling within a few dozen characters of what it holds means the next word added needs a cut elsewhere.

