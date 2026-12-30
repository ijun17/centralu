# Scripts — seeing what automated tests do not

What is here is **verification against the real thing**. Unit tests face the fakes we built,
but a good share of this project's defects only showed up against a real CLI, a real PTY, a real packaged app.

The ones that actually call `claude` and `codex` **cost a small amount of money.** So they are
not wired into CI, and are run by hand when the related area changes.

## Wired into the build (automatic)

| Script | When it runs |
|---|---|
| `fix-pty-permissions.mjs` | `postinstall` — sets the execute permission on node-pty's spawn-helper |
| `locked-conpty.mjs` | `postinstall`, on Windows x64 — puts the `conpty.node` of `node-pty-locked` in place of node-pty's |
| `bundle.mjs` | `pnpm bundle:host` — builds the host bundle for distribution (esbuild, target node22); `CC_BUNDLE_OUT` names another (absolute) output folder |
| `codex-bindings.mjs` | `pnpm codex:bindings` — verifies the dependent contract against the installed codex, and writes the protocol types the adapter reads into `adapters/codex/generated/` (committed); `--check` compares them instead |

## Verification wired through npm scripts

```bash
pnpm smoke               # exercises the host end-to-end with a real Claude session
pnpm smoke:resume        # does resume actually continue
pnpm smoke:codex         # exercises the Codex adapter end-to-end
pnpm smoke:opencode:scripted  # OpenCode works without asking and keeps the person's deny: a stand-in model, no account
pnpm smoke:assistant  # assistant + MCP tools
pnpm smoke:schemas       # does the protocol schema match the real thing
pnpm smoke:question      # AskUserQuestion round trip
pnpm smoke:usage         # does usage have the same shape across both tools
pnpm smoke:context       # does the context gauge produce a sensible value
pnpm smoke:models        # do both tools give a model list
pnpm smoke:terminal      # exercises the terminal with a real PTY
pnpm smoke:orphan        # behavior when the session disappears on the tool's side
pnpm perf:idle           # idle performance (host process only, against the target of under 1% idle CPU)
pnpm measure:tools       # what Centralu's MCP tools cost (#513): dry by default, --live for real models
pnpm remote-dev <machine> --ref <commit> --repo <path there>  # a dev build of the host on a linked machine (#1036)
```

`smoke-delegation.mjs <start-agent|app-access|reader>` runs one case of what a real session can reach in another (`sessions create_sub`, another project's root mini app, `sessions find` and `read`), each on a host of its own on a temp folder; its header says what each case checks and which environment variables (`CHILD`, `WORKTREE`, `TRIALS`, `TOOL`) pick the tools.

The smokes that start a host share `host-client.mjs`: `startHost` and `connect`, or `openHost` for both, give the handshake, `hello`, RPC calls and the event log. It is plain JavaScript because the `.mjs` smokes run under bare `node`; `host-client.d.mts` types it for the `.mts` ones. The keeper integration scripts have their own, `hostClient` in `scripts/keeper-test-processes.mjs`.

`remote-dev.mts` builds the host on a linked machine from one commit of a working copy there and swaps to it;
Settings → Machines' "Roll back" returns to the release. It spends nothing.

`measure-tools.mts` is the one to run before and after a change to how tools are exposed: dry it
spends nothing (the real Claude CLI talks to a fake API), `--live` measures tokens, cache rebuilds,
tool selection and result growth, and `--compare a.json b.json` sets two runs side by side. How to
read it:
[docs/agent-interface.md](../../../docs/agent-interface.md#measuring).

## Probes — kept as the basis for a decision

These are **the record that code comments point to as their basis**, kept so that whoever asks "why was it built this way"
can run them again. A probe whose finding is written into a document and that nothing re-runs is removed once it has done
its job; the git history keeps it (`git log --diff-filter=D -- <path>` finds the commit).

`codex-probe-kit.mts` and `claude-probe-kit.mts` are what the probes below share (the throwaway folder, the frame log, the client or `query` set-up); they are not probes.

| Script | What it measured, and what it decided |
|---|---|
| `probe-askuserquestion.mts` | how AskUserQuestion is actually received, and which of four answers (`--mode A\|B\|C\|D\|all`) reaches the model → `adapters/claude/index.ts` answers with `updatedInput.answers` (mode D, #241) |
| `probe-codex-message-boundary.mts` | two Codex agent messages with nothing recorded between them: a `write_stdin` poll arrives as `item/commandExecution/terminalInteraction`, not an item (#212) → `adapters/codex/normalize.ts` names each chunk's message, and `sessions/manager.ts` starts a new row when it changes |
| `probe-subagent-stream.mts` | how a subagent's messages get mixed into the parent stream (#98) → `adapters/claude/normalize.ts` splits them by parent_tool_use_id, and closes the background agent card on task_notification |
| `probe-codex-subagent.mts` | what a Codex child agent sends on the parent's connection: its items with its own `threadId`, no `thread/started`, and the first of them before the `spawnAgent` `item/completed` that names it in `receiverThreadIds` (#222) → `adapters/codex/index.ts` holds a child's items until the link, then tags them with that card |
| `probe-codex-file-approval.mts` | what `item/fileChange/requestApproval` carries (only `itemId`, no change) and that the `fileChange` item with the diff starts 1ms before it (#169) → `adapters/codex/index.ts` remembers each item's changes by id for the card |
| `probe-background-tasks.mts` | `--mode interrupt\|stop`: what a Claude turn's interrupt and `stopTask` do to a background subagent and a backgrounded shell (#290) → interrupt stops the subagent (`task_notification` stopped) and leaves the shell running; `adapters/claude/background-tracker.ts` marks each task with `stopsWithTurn`, and the session's Stop says which stop and which continue |
| `probe-codex-mcp-instructions.mts` | whether a Codex model sees an MCP server's `initialize` `instructions` (no) or the thread's `developerInstructions` (yes), whether `thread/resume` takes new developer instructions (not at once: a compaction after it writes the ones the resume passed, none if it passed none, Codex 0.180.0, #2949), and that a thread cannot be resumed before its first turn (#524, #525) → the tool instructions ride in the thread's developer instructions at start and at resume (`agentTextOf`, `adapters/contract/agent-text.ts`), and `adapters/codex/index.ts` names a started thread only at its first turn |
| `probe-acp-mcp-instructions.mts` | whether an ACP tool (OpenCode, Antigravity) shows the model an MCP server's `initialize` `instructions`, before and after calling its tool, and whether the server started at all (#2479) → OpenCode does and is sent them by the stdio bridge (docs/agent-interface.md "One system prompt"). Run it on an OpenCode update: OpenCode's `instructionChannel: 'server'` rests on it |
| `probe-codex-background.mts` | `--mode interrupt\|stop`: what `turn/interrupt` on the parent, and on the child's own turn, does to a Codex child agent (#290) → the parent's interrupt leaves the child running; interrupting the child's turn stops it, which is the per-task stop `adapters/codex/index.ts` offers. `--inventory shell\|goal` (#2027): what a session holds once its turn ended: a command Codex keeps running past the turn (does its item stay `inProgress`, end later, die with the app-server), and turns an active goal starts by itself → whether a sleep can end running work |
| `probe-resume-cache.mts` | whether a Claude session the host put to sleep reads the prompt cache when a message wakes it (#568), through a real host with `CC_SLEEP_AFTER_MS` → `capabilities.sleep` on the Claude adapter rests on it. Run it on a Claude Code update, beside `pnpm drift:claude`; it exits 1 under 90% read |

## Fixtures

| Script | What it writes |
|---|---|
| `write-store-fixture.mts` | a store written through the `Store` API of an older checkout, printed as SQL, for `src/dev-services/store-older-builds.test.ts` (#845). The steps to run it against an older commit are in its header; it costs nothing and starts no model |
