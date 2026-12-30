# The agent interface: what an agent is told, where, and how

The rules for every word Centralu puts in front of an agent: its system prompt, its tools' descriptions, `help`, the
results of its calls and the text Centralu inserts into its conversation. What the tools are and who gets what is in
the code (`ROLES`, `packages/agent-host/src/tools/roles.ts`). Every word of a tool definition or of the system prompt
rides in every request, so each one has to prevent a mistake.

## Five layers

What goes where is decided by whether it survives compaction: the system prompt and tool descriptions do; `help`,
results and inserted text are part of the conversation and may be compacted away.

| Layer | After compaction | What goes there |
|---|---|---|
| 1. System prompt | kept | who the agent is; the world (the person, projects, sessions); rules that cross every tool |
| 2. Tool description | kept | what the tool can do (so the agent uses Centralu instead of its own subagents or work by hand) and the tool's rules that must not be lost. Action and argument names only, no types (`?` marks optional) |
| 3. `help` | may go | what is long or can be lost: each argument's meaning, form, type, values, default and an example |
| 4. A call's result | may go | what happened and the next step: what is better understood after the call |
| 5. Text Centralu inserts | may go | always starts `[Centralu]`, so it never reads as the person's typing. Mail: `[Centralu] Ask from agent "x" (…). …`, others' words to judge. A notice: `[Centralu] Notice: …`, a fact Centralu checked, needing no reply |

One thing lives in one layer. The exceptions are where a mistake is costly or frequent: a mail's `kind`, and the mark
that a message's sender is not the person (one word before the sender's name, `agent`; the person is always written
`the person`). The texts live in `packages/agent-host/src/tools/`; the mailbox and session modules pass facts only
(`MailTexts`, `SessionTexts`).

## The tools and the prompt

- **At most four tools, each `{action, args}`**: a tool's envelope costs more than its words, so a new operation is an
  action, never a new tool. A description names each action and its required arguments; the rest is read through
  `help`. Guard: `RESIDENT_BUDGET_CHARS` in `tools/runner.test.ts`.
- **One text, once, in the agent's system channel**: the system prompt or developer instructions where the CLI takes
  them, and the MCP server's instructions stay empty there. OpenCode takes a text only as a server's instructions, so for
  it they hold the text; no agent gets it in a message. How to use a tool is in its description and answers, never in
  this text. Guard: `adapters/contract/agent-text.test.ts`, `adapters/acp/session.test.ts`, and the Claude replay
  (`adapters/claude/replay.test.ts`), which checks the instructions are empty.
- **No listed aliases**: an old name fails as an unknown tool, with the tools the role has; a listed alias would ride in
  every request. The old names still taken, unlisted, are those that said "app" for a mini app: the tool `app`, the
  `centralu` commands such as `restart_app`, and the argument `app` with an old or a new name, which old conversations
  show. Claude Code refuses a tool its list does not have before Centralu sees the call, so there only the commands and
  the argument are taken.
  Guard: `tools/runner.test.ts`, `tools/centralu-tool.test.ts`.
- **A resumed launch never passes less prompt**: a resumed Claude conversation
  sends the prompt it recorded on its first request until it compacts, then the one its current launch passed, and a
  resumed Codex thread keeps after a compaction only what its resume passed. Guard: `codex/thread-open.test.ts`,
  `adapters/acp/session.test.ts`; Claude Code UNGUARDED.

## Writing rules

- **One name per concept**, the same in every tool. A mini app is "Centralu mini app" at its first mention in a text, so
  no agent takes it for its own vendor's plugin, and "mini app" after that; a named one is `the mini app "Memory"`.
- **One shape**: every call shown in a description, `help`, a refusal or a result is generated from the spec (`call()`,
  `argLine`), never written by hand.
- **A result** says what happened and the next step. **A refusal** says what was not done, why, and the call to make
  instead (`answer.ts`).
- **Only what can be called is shown**, from the role table. The exception: a child at the last level still sees
  `create_sub`, and a call fails with why, so it learns the limit from the description.
- **Every text says where it came from**: layer 5's `[Centralu]`, a mini app's result under `From the mini app "x":`.
- **No text invites a useless act**: no mail only to acknowledge, thank or report progress nobody asked for.
- **The start of the text is fixed**, for the prompt cache; what changes (times, counts) is in results.
- **Plain English, no internal words. No shouting**: "Use X when …" rather than "You MUST", and a rule carries its reason.
- **Mail that gives work reads on its own**: the goal, the result's shape, the bounds, and where the evidence is (a large
  body by file or id).
- **A rule is said once per request, where it belongs**: about one action, in its summary, its argument's description or
  its answer; about choosing between tools, in the system prompt; who the session is, in its role's lines. Detail needed
  only once an action is chosen goes in `help` and in a wrong call's answer.

## Making mistakes hard

- **No value the code knows is asked for**: a reply's recipient comes from the mail it answers, the sender is filled in,
  `create_sub` is always in the caller's project, so it has no `project` to give.
- **A mistake is made loud, not impossible**: `kind` has no default, so the agent always decides it; an answer where
  none was meant names the ask it ended on both sides, and one `reply` of kind `"ask"` undoes it.
- **An unknown name runs nothing**: a project, session, mini app or command not found is answered with the names like it.
- **Wrong arguments** are answered with each refused argument and why (`issuesText`), then that action's `help`.
  Nothing runs.
- **An id is taken only as a result showed it** (short or whole); a name or the start of an id is answered with
  candidates.
- **The same call twice is not an error**: a target already in that state answers "already …".

## Deciding what to build

1. **Few deterministic rules.** Code enforces two things only: **security and permissions** (project trust, the card
   for what cannot be undone, who may read, stop and archive whom, the star, how deep agents start agents) and
   **delivery facts** (whether mail arrived, an ask's mark, the reminder when a reader rests owing an answer, telling a
   sender when its mail was handled without a reply or its reader stopped, whether a session works or rests).
   Everything else is said to the agent in results and mail: rigid frames in code around an agent's varying output
   caused the problems they were meant to prevent.
2. **Before adding, look for what exists**: an existing feature, then an option on one, and only then something new. No
   exception is added one case at a time.
3. **The owner decides what an agent sees or does**, however small (where a text goes, an argument, a result's words, a
   path, a default). Code structure alone is the implementer's choice.

## Budgets

- One ceiling per role, `RESIDENT_BUDGET_CHARS` in `packages/agent-host/src/tools/tool-cost.ts`, holds that role's
  generated definitions plus its system prompt lines, in characters. `tools/runner.test.ts` fails when a role passes
  it, measuring every standing of a session and holding the longest.
- **Raising a `*_BUDGET_CHARS` ceiling is the owner's decision**, made on the issue with the measured numbers. Lowering
  one is anyone's change.
- The served list does not change with the mini apps a session can reach (`adapters/claude/tool-prefix.test.ts`,
  `sessions/assistant-app-cost.test.ts`), and the counted text is the text each tool's transport sends
  (`adapters/contract/agent-text.test.ts`).

## Measuring

Before and after a change to how tools are exposed:

1. Run `pnpm measure:tools` (dry: the real Claude CLI against a fake API, no model calls) on the base and on the
   change, or `--live` for tokens, cache rebuilds, tool selection and result growth.
2. Compare with `pnpm measure:tools --compare <before.json> <after.json>`. Two runs compare only with the same prompt
   file and the same CLI versions (both in the JSON's `meta`), and only with runs made through the same recorder.

A run starts its own host on a temporary data folder, never `~/.centralu`; a live run uses the person's own CLI logins.

To check a changed text against a model, run it once against about 15 cases mined from real transcripts: *bad*
(mistakes seen), *guard* (right behavior kept) and *control* (ordinary work), with the real Claude CLI against a fake
MCP server whose descriptions are these texts and whose results are scripted, touching no real Centralu or project.
Only failing cases change a text, and only they are run again. No line of a text is dropped or moved without such a
run with the line and without it.
