# The two presets, `ask` and `auto` (#2633, owner 2026-12-06)

A session runs under one of two presets (`PermissionPreset`, `packages/protocol/src/entities/presets.ts`):

| Preset | The agent's own tools | Centralu's own actions |
|---|---|---|
| `ask` ("Ask", "Your agent's own permission settings") | The CLI starts with the person's own permission settings, whatever they are (their bypass included). Centralu adds nothing to the CLI's tools | The cards `PRESET_ASKS.ask` names |
| `auto` ("Auto", "Rarely asks") | The CLI runs without asking (Claude's `bypassPermissions`, Codex's `never` with full access); whatever it still asks, the adapter answers (`core/grants.ts`) | The cards `PRESET_ASKS.auto` names |

Why two (owner 2026-12-06): `safe`, `normal` and `edits` each added a rule of Centralu's to the CLI's own, which the person
could not see in their settings and which differed per CLI. Under `ask` the person's own settings are the rules, as when
they run the CLI by hand; under `auto` there are none.

## What `ask` launches, per CLI

- **Claude.** The person's mode from their trusted settings, else an explicit `default` when no mode is set (#578: the SDK
  would otherwise not ask). An untrusted project's own settings are left out as before ([project-trust.md](project-trust.md)).
- **Codex.** Nothing set: the thread runs under the person's own `~/.codex/config.toml` (approval policy, sandbox, and
  whether the sandbox reaches the network).
- **OpenCode.** The person's own config. One rule stays, as it is not a permission but a hang: an ask under a subagent is
  a deny, since OpenCode never sends a subagent's ask over ACP and the turn would wait on it ([../plans/acp-adapter.md](../plans/acp-adapter.md) §0.7).
- **Antigravity and the generic ACP agents.** Each asks over ACP as its own settings say, and the person answers the card.

## Centralu's own cards: one table

Which of Centralu's own actions raise a card under each preset is one table, `PRESET_ASKS`, read through
`asksAbout(preset, action, risky)` by every card that depends on a preset (`HostCards.askHost`'s `action` and the app call
path). A card that is not in it stands under both presets (`askHost` with no `action`): an empty
folder made in a parent the model names or inside an untrusted project, `project_add`, a change card.

| Action | `ask` | `auto` | "risky" |
|---|---|---|---|
| `appTool`: an app tool call | when risky | never | the tool does not run unasked (`runsUnasked`: `readOnlyHint`, `local`, or `routine` in the session's own project's app) |
| `cloneProject`: `create_project` with `git` | always | never | — |
| `handoff`: `handoff_session` | when risky | never | the successor would be above the Assistant's own preset (`presetWithin`) |
| `updateApply`: `update_centralu` apply | always | never | — |

The app call is decided on the one call path (`ExternalApps.call`): a session's own `app` call, an inline view in its
conversation and a call an app makes in a chain the session started are all that session's, with the card in its
conversation. A screen the person opened, with no session behind it, runs as `auto` (owner 2026-11-05). A chain whose
start can no longer be followed is refused.

## Which preset a session gets

- **The window** names one when the person starts a session without choosing: `auto` (`NEW_SESSION_PRESET`), on this
  computer or a linked one. Only a trusted project starts sessions (#2643). A preset named in the start, the settings
  menu or a handoff always wins and is never raised.
- **A client that names none** (a script) gets `ask` (`HOST_DEFAULT_PRESET`). Naming anything but `ask` with the limited
  credential asks the person first, an unknown value included (`presetAbove`, `transport/method-rights.ts`; a session's
  settings through `settingsAbove`, which also asks for a hand only a hub names).
- **The Assistant** a slot makes gets `auto` (`NEW_SESSION_PRESET`, owner 2026-11-05, restated 2026-12-12, #2813); a reset keeps
  the one before's preset (#2784), and the person changes it in its settings. Under `auto` its CLI asks about nothing, as any
  `auto` session's: Claude runs `bypassPermissions`, Codex `approvalPolicy: never` with the `danger-full-access` sandbox, not
  bounded by the Assistant's home folder. **Residual:** the Assistant reads mail from every session, those of untrusted
  projects, app agents and linked machines included; under `ask` an instruction planted in that mail still met the CLI's
  approval before a command ran, and under `auto` nothing stands there.
- **A child** gets its caller's preset, never above it (`presetWithin`); a carded child runs at the card's preset. A child
  on a linked machine runs `ask` (`REMOTE_PRESET`), or `auto` for an `auto` caller where that machine's own switch takes it;
  its start raises no card under either preset (owner 2026-12-12, #2813: a linked machine is the person's own device).
- **A value this build does not know** reads as `ask` (`UNKNOWN_PRESET`, `readPreset`): a stored `safe`, `normal` or
  `edits` from an older build, a newer build's value, a caller that is gone, an app's agent with no session to trace.
  The store and the hub's records of children on linked machines are read this way. Rewriting the stored values and the
  column's `'normal'` default is a later contract step of the store (`store-migrations.md`), not built.

Changing a session's preset changes how its CLI starts, so it restarts the process at the end of the turn.

## Turning things off

A linked machine's root app is attached with no card under both presets, as a root app here (owner, 2026-12-07);
project trust closes it under both (#2643). An attachment an earlier build recorded under `auto` or "Allow once" is
not read. The session-tools switch is gone (always on, 2026-10-20).

| Change | `assistant` | `session` |
|---|---|---|
| "Let sessions look at other sessions" off (an older window sending it, or a record an earlier build stored) | No change | No change: sessions always read each other (owner decision 2026-10-20). The host reads the switch as on (`UiPreferencesCommands.uiPreferences`) and does not store an "off" (`setUiPreferences`); the role table ([tool-matrix.md](tool-matrix.md)) does not read it, so a session's calls and the apps it reaches are unaffected |
| Its project loses trust | No change (reads no project files) | Its sessions stop: an idle one at once, a busy one when its turn ends, and none starts again until the project is trusted ([project-trust.md](project-trust.md)). Its project's apps stop and leave at once, and `app find` and `app call` offer none. Until the turn ends, `sessions create_sub` is refused (#382); its mail out of the project is not held (#2654); its sessions' consent cards are withdrawn and their callers told (#673). |
| The other project loses trust | — | Apps reached from it leave at once; `sessions create` into it is refused, since no session starts there |
