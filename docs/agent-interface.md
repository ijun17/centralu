# The agent interface: what an agent is told, where, and how

The rules for every word Centralu puts in front of an agent: its system prompt, its tools' descriptions, `help`, the
results of its calls and the text Centralu inserts into its conversation. What the four tools are and who gets what is
in [agent-host/tool-profiles.md](agent-host/tool-profiles.md); what they cost per request is in [tool-cost.md](tool-cost.md).
Decided with the owner for #2633 (2026-12-04).

Grounds: SWE-agent's agent-computer interface (2024) and Anthropic's guidance on writing tools (few tools grouped by
action; results that name what happened and what to do next; a failure that says how to fix it); a study of 856 MCP tool
descriptions (richer descriptions raised success by 5.85 points but steps by 67%; short descriptions fixed only at their
core did about as well; the purpose sentence mattered most); Instruction Hierarchy and Spotlighting (marking where text
came from reduces injected instructions). No controlled study was found comparing which layer a rule is best kept in.

## Five layers

What goes where is decided by whether it survives compaction: the system prompt and tool descriptions do; `help`, results
and inserted text are part of the conversation and may be compacted away.

| Layer | After compaction | What goes there |
|---|---|---|
| 1. System prompt | kept | who the agent is; the world (the person, projects, sessions); rules that cross every tool |
| 2. Tool description | kept | what the tool can do (so the agent uses Centralu instead of its own subagents or work by hand) and the tool's rules that must not be lost. Action and argument names only, no types (`?` marks optional) |
| 3. `help` | may go | what is long or can be lost: each argument's meaning, form, type, values, default and an example |
| 4. A call's result | may go | what happened and the next step: what is better understood after the call |
| 5. Text Centralu inserts | may go | always starts `[Centralu]`, so it never reads as the person's typing. Mail: `[Centralu] Ask from agent "x" (…). …` (its kind: Ask, Answer or Note; `from agent`, `from the person` or `from the app`), others' words to judge. A notice: `[Centralu] Notice: …`, a fact Centralu checked, needing no reply |

One thing lives in one layer. The exceptions are where a mistake is costly or frequent: a mail's `kind`, and the mark that a
message's sender is not the person. That mark is one word before the sender's name (`agent`; owner 2026-12-13, #2842): the
person is always written `the person`, so the contrast is told in every frame at a sixth of the old clause's length.

The texts themselves (W1–W25) are the design's; the code holds them in `packages/agent-host/src/tools/`, and the
mailbox and session modules pass facts only (`MailTexts`, `SessionTexts`).

## Writing rules

- **One name per concept**, the same in every tool.
- **One shape**: every call shown in a description, `help`, a refusal or a result is generated from the spec (`call()`,
  `argLine`), never written by hand.
- **A result** says what happened and the next step. **A refusal** says what was not done, why, and the call to make
  instead (`answer.ts`).
- **Only what can be called is shown**, from the role table. The exception: a child at the last level still sees `create_sub`,
  and a call fails with why (owner, 2026-12-02), so it learns the limit from the description.
- **Every text says where it came from**: layer 5's `[Centralu]`, an app's result under `From the app "x":`.
- **No text invites a useless act**: no mail only to acknowledge, thank or report progress nobody asked for.
- **The start of the text is fixed**, for the prompt cache; what changes (times, counts) is in results.
- **Plain English, no internal words. No shouting**: "Use X when …" rather than "You MUST", and a rule carries its reason.
- **Mail that gives work reads on its own**: the goal, the result's shape, the bounds, and where the evidence is (a large
  body by file or id).

## Making mistakes hard

- **No value the code knows is asked for**: a reply's recipient comes from the mail it answers, the sender is filled in,
  `create_sub` is always in the caller's project, so it has no `project` to give.
- **A mistake is made loud, not impossible**: `kind` has no default, so the agent always decides it; an answer where
  none was meant names the ask it ended on both sides, and one `reply` of kind `"ask"` undoes it
  ([plans/mail-kinds.md](plans/mail-kinds.md) §0).
- **An unknown name runs nothing**: a project, session, app or command not found is answered with the names like it.
- **Wrong arguments** are answered with each refused argument and why (not an argument, missing, the type or values
  expected; `issuesText`), then that action's `help` (#2878). Nothing runs.
- **An id is taken only as a result showed it** (short or whole); a name or the start of an id is answered with
  candidates.
- **The same call twice is not an error**: a target already in that state answers "already …" (archive, handled, stop,
  star).

## Deciding what to build

1. **Few deterministic rules.** An agent's output varies from run to run; rigid frames in code around it caused the
   problems they were meant to prevent. Code enforces two things only: **security and permissions** (project trust, the
   card for what cannot be undone, who may read, stop and archive whom, the star, how deep agents start agents) and
   **delivery facts** (whether mail arrived, an ask's mark, the reminder when a reader rests owing an answer, telling a
   sender when its mail was handled without a reply or its reader stopped, whether a session works or rests). Everything
   else (when to ask, whom to give work to, whether to archive a finished child, what to base an answer on) is said to the
   agent in results and mail.
2. **Before adding, look for what exists**: an existing feature, then an option on one, and only then something new. No
   exception is added one case at a time.
3. **The owner decides what an agent sees or does**, however small (where a text goes, an argument, a result's words, a
   path, a default). Code structure alone is the implementer's choice.

## Measuring

Once the texts are settled, they are run once against about 15 cases mined from real transcripts: *bad* (mistakes seen:
an agent's own subagents, `kind` left out or wrong (a note, a question back, a correction, an app's task, a late answer, the person answering in the composer), progress mail, work given to a guessed project, a child starting
children, a reply to a notice), *guard* (right behaviour kept) and *control* (ordinary work). The run uses the real Claude
CLI against a fake MCP server whose descriptions are these texts and whose results are scripted, and touches no real
Centralu or project. Only failing cases change a text, and only they are run again. The transcripts are the evidence
against the old texts, so the old texts are not run.
