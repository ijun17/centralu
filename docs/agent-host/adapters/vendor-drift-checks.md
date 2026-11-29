# Vendor-surface drift checks (run these before any SDK/CLI upgrade)

Everything we know about a vendor's protocol was learned by measuring, and a vendor
upgrade can un-learn it without an error anywhere. Each adapter therefore keeps an
explicit list of every vendor name it touches, and a script that re-verifies the list:

| Tool | Contract | Check | What it catches |
|---|---|---|---|
| Codex | `adapters/codex/protocol-contract.json` — every RPC method and notification we send or read, plus approval enum values; and `adapters/codex/generated/`, the types the host imports from it and what those import, which the adapter is compiled against (#1339) | `pnpm codex:bindings --check` (regenerates bindings from the installed CLI, greps for our names, and compares generated/ with what it makes) | a method/notification leaving the protocol (change axis C4), and a type the adapter reads changing |
| Claude | name lists inside `scripts/claude-sdk-drift.mjs` — SDK exports, option keys, response fields — plus a runtime argument probe: every explicit `permissionMode` must reach the CLI unchanged, accepting both `--permission-mode value` and `--permission-mode=value`; spawn is intercepted so no CLI runs (#578) | `pnpm drift:claude [version]` (installs `@latest`, or the given version, into a temp dir, never the workspace) | a name leaving the `.d.ts`, or the SDK dropping, rewriting or bypassing an explicit mode, **before** an upgrade lands it on us |
| Cursor (usage, #2459) | `adapters/cursor-agent/usage-contract.ts` — the token's store (its credential module's naming: the Keychain service and account, the `auth.json` paths per OS), the two dashboard methods, and the descriptors of their answers (field names, numbers, types); a test holds the fields `plan-usage.ts` parses to those descriptors | `pnpm drift:cursor-usage` (reads every `.js` file of the installed version's bundle, as names move between chunk files; no login, no request) | the token moving or its naming changing, a method renamed, or an answer field renamed or retyped, in the weekly run rather than on the person's panel. Not caught: a field kept but given another meaning (the Free plan's 0% of a limit of 0 was found by measuring), or the service refusing a token it took before |
| OpenCode (providers' limits, #2462) | `adapters/opencode/usage-contract.ts` — where the sign-ins file is (xdg-basedir's data folder, `opencode/auth.json` under it), the OAuth entry's fields in its class's order, and the provider ids `openai` and `github-copilot`, as patterns over the binary's minified code; tests hold the reader's fields and ids to them | `pnpm drift:opencode-usage` (reads the installed binary as text, the npm package's `bin/opencode.exe` on every OS; no sign-in, no request). `pnpm drift:opencode-usage --read` is how a reviewer with a signed-in OpenCode records the providers' answers for the fixtures: it also reads each provider once through the product's own path (the sign-ins reader, each provider's reader, the shared `askFixed`) and prints the status, the answer with the fields the reader reads at their values and every other field's name with its type only (`usage-contract.ts` `redactAnswer`: no id, login, email or token reaches the output), and what the reader made of it; a provider with no sign-in is said and skipped. Never in CI | the file moving, an entry's field renamed, or a provider renamed, in the weekly run rather than on the person's panel. Not caught: ChatGPT's and GitHub's answers, as their addresses are not in OpenCode's binary (a changed answer is a reason, not a wrong number); a field kept but given another meaning; and the token's shape itself, which a sign-in plugin installed apart from the binary may write (1.19.4 names `opencode-copilot-auth` and `opencode-openai-codex-auth`), so the binary check cannot see it: `--read` is how a change in it is caught |
| ACP tools (Cursor, OpenCode, Antigravity; #2480) | `adapters/acp/schema-contract.ts` — every method the ACP adapter sends or answers, every update kind it reads (`known-updates.ts`), and the fields its past-conversation lookups read (`ACP_FIELDS`, #2479: `session/list`'s `cwd` and `cursor`, each listed conversation's `sessionId`, `cwd`, `title` and `updatedAt`, the `list` and `fork` capabilities, `session/fork`'s request and its answer's `sessionId`); a test holds the list to the method names `acp/*.ts` writes and the kinds `wire.ts` parses | `pnpm drift:acp-schema` (installs the latest `@agentclientprotocol/sdk` into a temp dir and reads `schema/v1/schema.unstable.json`; no tool is started) | a method, update kind or listed field leaving the protocol schema before a tool that follows it stops sending it. Not caught: a field of another frame changing shape, or a tool's own extensions (`cursor/*`), which no schema holds (the surface check below watches what each tool offers) |
| Every tool that sleeps (resume) | that a resumed process reads the prompt cache as a live one (#568, #2027, [../lifecycle/agent-cli-updates.md](../lifecycle/agent-cli-updates.md#putting-idle-sessions-to-sleep-568)): what makes putting idle sessions to sleep free | `pnpm exec tsx packages/agent-host/scripts/probe-resume-cache.mts` (live, haiku, a temporary data folder; exits 1 when the woken turn reads under 90% from cache); for Codex add `--tool codex --model gpt-5.6-luna` with a `CODEX_HOME` of its own | a CLI whose resume rebuilds the request differently: sessions would still wake, only slower and dearer, and nothing else would say so |
| OpenCode in untrusted projects (#2592) | that `OPENCODE_DISABLE_PROJECT_CONFIG` still lets a project's plugins load: the one file of the project's own its switches leave in, and why OpenCode runs in trusted projects only ([../../security-boundaries/project-trust.md](../../security-boundaries/project-trust.md)) | `pnpm exec tsx packages/agent-host/scripts/probe-opencode-project-plugins.mts` (live, its free model, a temporary project; exits 1 when no plugin loads) | a release that keeps plugins out under the switch, after which untrusted projects can be offered (#2592) |
| Antigravity's "/usage" | the answer's grammar, `readAgyQuota` in `adapters/antigravity/usage.ts`: the "Quota Limits" section's group, note and limit lines and the reset date's form, as antigravity-acp 1.4.3 answered (docs/agent-host/usage.md) | `antigravity/usage.test.ts`, which replays `recordings/antigravity-1.4.3/usage.jsonl`; at run time a line of another form refuses the whole answer, so the usage line says why and host.log has one `[usage] antigravity:` line | a release that rewords the answer or adds a line of a new kind (no limit is then shown wrong, only none) |
| Every adapter (the other direction, #270) | the contract's `surface` (`adapters/contract/surface.ts`): a reader of what the installed tool offers (Claude: the SDK's stdout message union, its `Options` keys and `Query` methods, and the CLI's `--help`; Codex: the generated client request, notification and server request methods, and its `--help`), the adapter's `limitations` (what it blocks, drops or works around, each with its measurement), and `adapters/<tool>/surface-baseline.ts` (what was last reviewed) | `pnpm drift:surface` (reads the latest published tools without a session or a turn; `--record` rewrites the baselines, `--file-issue` is the weekly job) | a command, message type or capability the tool now offers that nobody reviewed, a limitation whose reason may be gone (`/goal` stayed refused for weeks after the CLI ran it headless), or one on a name the tool dropped. Filed as one issue per tool; the job stays green |

The surface check is news, not a break, so it files an issue instead of going red. What was reviewed is
accounted for by test: every message type in an adapter's baseline is mapped, ignored on purpose, or a
limitation (`claude/surface.test.ts`, `codex/surface.test.ts`), and a `dropped` one stays out of the known
set so `UnmappedTypes` still logs its first instance. Claude's slash commands are listed only by a running
CLI, so they are compared at run time instead: the init message's `slash_commands` against the command
limitations, one host.log line each (`initSurfaceLines`); a limitation the adapter already follows by
itself (`followsOffer`, `/goal`) says nothing.

Claude's `normal` preset resolves `permissions.defaultMode` with the SDK's `resolveSettings` and
`filterEscalatingDefaultMode`, using the same settings sources as the session, then sends it explicitly.
With no valid mode, or a failed read, it sends `default` so tool calls needing permission still reach
`canUseTool`. A session reading no settings files carries only the person's user-tier mode (#382).
A configured bypass still bypasses the callback; neither an absent mode nor an escalating mode in a
committed project file selects bypass. Normal's launch fingerprint is now v2: after a keeper handoff,
the host refresh restarts retained v1 processes, immediately when idle or after the current turn finishes
(#589). The resumed process receives the explicit mode. Safe's derived flags did not change, so its
fingerprint stays at v1. Auto's is v3 since the cross-session controls reached it (the mailbox plan's slice 0): a kept `auto`
process from before them is restarted the same way, once.

Released betas since beta.1 sent no `--permission-mode` under `normal`. With the person's Claude Code
CLI >= 2.1.285 and a third-party provider or telemetry off, headless sessions start in auto mode when
no configured settings mode overrides that default: a classifier, rather than Centralu's approval,
decided tool use. The exposure depends on the person's installed CLI, not just the pinned SDK.

The [SDK changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md)
records two separate changes: 0.3.286 leaves an omitted mode to the CLI, which can choose its automatic
classifier without a configured mode; 0.3.295 encodes named options as `--flag=value`. The latter broke
our old minified-source regex in 0.3.296. Both 0.3.263 (the lockfile pin) and 0.3.296 preserve explicit
modes in the spawn probe. This verifies argument building, not live CLI approval decisions.

Both are name checks (Claude's argument probe aside), run in both directions: the vendor must still carry every name
we use, and our source must still use every name listed (so the contract cannot
outlive the code). They cannot catch a field that still exists but changed meaning —
that class is guarded by runtime plausibility checks in the adapters (the
`149,084%` context-gauge lesson). Nor can they catch a notification that keeps its name but
stops arriving: the Codex compaction marker came only from `thread/compacted`, which stays in
the bindings (marked deprecated in favour of the `contextCompaction` item) while no measured
CLI sends it, so no Codex compaction left a marker ([#303](https://github.com/ijun17/centralu/issues/303)).
A probe against the real binary (`scripts/probe-codex-*.mts`) is the check for that class.

**The rule that keeps them honest:** when adapter code starts depending on a new
vendor name — a new notification, a config key, a field — add it to the contract
**in the same PR**. A new tool (step 4 of [adding-a-tool.md](adding-a-tool.md)) starts by creating its own equivalent
of one of these.

**The other direction, at runtime: unmapped types** ([#58](https://github.com/ijun17/centralu/issues/58),
[#270](https://github.com/ijun17/centralu/issues/270)). The checks above notice a name we use leaving the vendor's
surface. They cannot notice a type we do not use *arriving*, and protocol.md §4 makes an adapter drop what it does not
know. So each adapter keeps a second list, of every type it maps or leaves out on purpose
(`CLAUDE_KNOWN_TYPES` and `CODEX_KNOWN_NOTIFICATIONS`, grouped as in the #58 survey). The first time a session
receives a type outside that list, `adapters/unmapped.ts` writes one host.log line:
`[claude] 1a2b3c4d unmapped message type: system/memory_recall`. Nothing on screen changes. Types the survey wants shown
but nobody has wired yet stay off the list on purpose, so their first real instance is a grep away. When you wire one,
or decide it is noise, move it onto the list in the same PR, with what carries its content instead (#2291: Claude's
`system/commands_changed`, `command_lifecycle` and `system/permission_denied` went there, each shown by a recording to say
nothing another message does not: the SDK keeps the command list, a turn's result names the inputs it took, and a denied
call's tool result carries the denial's words, measured for a denial by don't-ask mode only: a classifier's or a subagent's is not recorded). Server *requests* need no list: the Codex adapter already
logs every request it answers with `{}`. The weekly counterpart, which hears of a type before any session receives
it, is the surface check in the table above: a `dropped` limitation there is exactly a type kept off this list.
