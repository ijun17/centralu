# What each session's tools can do (#382)

One place for what each kind of session can call and when the person is asked. Each piece was
decided in its own issue; this is the whole matrix, checked against the code. The design is in
[agent-host/tool-profiles.md](../agent-host/tool-profiles.md#roles) "Roles".

## Which tools a session has

Every session has one of two roles, read from one table (`ROLES` in `tools/roles.ts`): the Assistant's, `assistant`,
and every other session's, `session` (a project's sessions, the Assistant's children, worktree children,
coordinators and the agents apps start). A role says which tools the session is shown and three rules its actions
check: `reads` (which sessions `sessions find` and `sessions read` reach, and what a report or stop notice may quote),
`acts` (which sessions `sessions stop` and `sessions archive` reach) and `refusesChange` (whose model `sessions model`
changes); where it starts sessions is its role too (only the Assistant's `create` starts; another session's asks the Assistant). No check anywhere is keyed on a tool's name or a session's kind
beyond this table; a future role is one more row.

What a role is shown is what it may call. Claude's in-process server and the Codex bridge are both built from the table
(`servedTools` in `tools/runner.ts`), and every call on every path comes in by one door (`runTool`), which reads the
table again: a tool the role is not shown is refused with the tools it has, even when the bridge asks for it by name.
Each tool takes `{action, args}`; an action's arguments are checked once, against that action's one schema, for both
paths. The bridge connects with a credential for its own session's bridge calls, not with the host's token (owner
question 4; "The front door" in [keeper.md](keeper.md#the-front-door)).

<!-- tool-matrix:start -->
| Tool | `assistant` | `session` |
|---|---|---|
| `mail` (`read`, `send`, `reply`, `handled`) | yes | yes |
| `sessions` (`find`, `read`, `create_sub`, `create`, `model`, `stop`, `archive`, `compact`) | yes | yes |
| `app` (`find`, `call`, `guide`, `check`) | yes | yes |
| `centralu` (the Assistant's commands) | yes | — |
<!-- tool-matrix:end -->

"yes" means the session sees the tool with every action and its calls run; "—" means the tool is not listed for it and
a call by name is refused. Every tool also has the action `help`.

## What each role may do with them

| Rule | `assistant` | `session` |
|---|---|---|
| `reads`: `sessions find` and `sessions read`, conversation search, what a report or stop notice quotes | Every session, live or archived, here and on the linked machines | Every session but an Assistant's, archived ones included: the Assistant's conversation is the person's own talk with it |
| `acts`: `sessions stop` and `sessions archive` | Any session, with no card; a starred one is refused until it is unstarred ([approvals.md](approvals.md)) | Only the sessions it started (`askedBy`, which a handoff moves to the heir); any other is refused, with mail as the way to reach it |
| Where it starts sessions: `sessions create_sub`, `sessions create` | `create`: at once, at the top level of any project; `create_sub`: its children outside any project | `create_sub` only: in its own project, under that start's own gates (consent, depth: [start-agent.md](start-agent.md)), and in a new place of it on a linked machine; it takes no project (owner 12-05 B-21, 2026-12-11, [cross-project-and-machines.md](cross-project-and-machines.md)). A session of no project (an Assistant's child) starts only children outside any project (provisional). Its `create` starts nothing: it asks the Assistant (owner 2026-12-13, #2829) |
| `app check` | An app it can edit | An app it can edit: one in its folder, or one it made |
| `centralu` | Every command, each behind its own card where [approvals.md](approvals.md) says so | Not shown |

**A name resolves only within the role's view (#2594).** Every action that takes a session (`sessions read`, `stop`,
`archive`, `mail send`'s `to`) names it by its id, whole or by its first 8 characters, or `<machine>.<short id>` for a
linked machine's ([agent-host/tool-profiles.md](../agent-host/tool-profiles.md#naming-a-session) "Naming a session").
It is looked up through one function, `resolve` in `session-ref.ts`, given the caller's `reads` rule: an id out
of that view answers exactly as one that names nothing, with no state and no list of the sessions that share it. A name
where an id goes runs nothing: it is answered with the sessions of that name the caller reads, so a guess never sends
work to the wrong session. `mail send`'s role words (`person`, `assistant`, `parent`) pass as they are; a handed-off
archived session is refused with its heir, an archived one with `sessions read` as the way to read what it did.

Text from a project the person has not trusted is marked as such wherever it is read: its rows say "(not trusted)" and
`sessions read` frames its lines as untrusted, so a planted line reads as data ([untrusted-text.md](untrusted-text.md)).

The worktree manager is an ordinary session (#561 part 3): a session starts worktree sessions itself with
`sessions create_sub` `worktree`, mails them as any session (plain mail, #2633), and archives a child with `sessions archive`, which
leaves its worktree and branch where they are.

`usage_history` ([agent-host/usage.md](../agent-host/usage.md#usage-over-time-1452)) is a command of the Assistant's
`centralu` tool, a rare one, and read-only: it returns token counts, cache hit rates and the limit windows' percentages
kept on this computer, with the names of sessions and projects and no conversation content.
