# Architecture

> There is one goal: **when an expected change arrives, make there be one place to fix.**

## 1. Axes of change — the changes this design has to survive

Large changes were **expected** in this project from the start. The architecture was designed against this list, and a new decision that makes any of these axes harder is a wrong decision.

| # | Expected change | When | Isolating device |
|---|---|---|---|
| C1 | Runtime environment: **browser (web development) → Tauri** | after M1 | Platform ports (→ [platform-abstraction.md](platform-abstraction.md)) |
| C2 | Service implementations move: git/store etc. **Node (dev) → Rust (prod)** | at the Tauri migration, gradually per service | Port interfaces fixed, only implementations swapped |
| C3 | New agent tools: Gemini CLI etc. | v2 | AgentAdapter + capability (→ [agent-host/adapters/contract.md](agent-host/adapters/contract.md)) |
| C4 | Codex protocol version changes | any time | Isolation inside the adapter + anti-corruption layer |
| C5 | Screen structure changes (inbox evolving, the v2 grid etc.) | any time | Pure domain core + derived-state selectors |
| C6 | Protocol evolution (new events) | any time | Schema version rules (→ [protocol.md](protocol.md)) |

## 2. Layers and dependency rules

```
┌────────────────────────────────────────────────────────┐
│  apps  (assembly: web / desktop entry points,          │
│         the only place an implementation is chosen)    │
├────────────────────────────────────────────────────────┤
│  ui        React screens, components, hooks            │
├──────────────┬─────────────────────────────────────────┤
│  core        │  platform (port interfaces + impls)     │
│  pure domain │   ports/ ← what ui sees                 │
│  (no IO)     │   web/ tauri/ mock/ ← only apps know    │
├──────────────┴─────────────────────────────────────────┤
│  common     pure helpers both sides run (no domain)    │
│  protocol   message and event schemas (zod)            │
│             — everyone's shared language               │
└────────────────────────────────────────────────────────┘
   agent-host (separate Node process) ──→ shares protocol and common only
```

**Dependency rules (a violation is a lint error, not a review comment):**

| Package | May depend on | Absolutely forbidden |
|---|---|---|
| `ui` | core, common, platform**/ports**, protocol, React | platform/web, platform/tauri, `@tauri-apps/*`, using fetch/WebSocket directly |
| `core` | common, protocol | React, DOM, all IO (pure TS only) |
| `common` | nothing (a leaf) | every other package, React, DOM, all IO |
| `platform/ports` | protocol | implementation code |
| `platform/web` `platform/tauri` | ports, common, protocol | ui, core |
| `agent-host` | common, protocol, external SDKs | ui, core, platform |
| `apps/*` | everything (it does the assembly) | — |

The heart of it: **the only place that knows an implementation is the apps entry point.** Everything else knows only interfaces and schemas.

The table is `boundaries/element-types` in `eslint.config.js`, which judges an import by the path it resolves to:
`tooling/eslint-import-resolver-cc` reads the `@cc/*` aliases from `tsconfig.json` `paths` (an `@cc/` specifier not there
is a lint error, #1847). A ui test may take `platform/mock` (the `ui-test` element). `tooling/boundaries.test.ts` holds a
refused and an allowed import per row.

**A pure helper both sides of the process run lives in `packages/common`** (`@cc/common`, #1143): no IO, no React, no
domain, and no dependency on another package, so the host, core, the screen and the platform can all take it without a
cycle. It holds what is written once so that a fix reaches every caller: `createListeners` (a set of subscribers, each
isolated from the others' failures) and `PendingRequests` (requests sent and not yet answered, each with its own timeout).
`common-is-leaf` in dependency-cruiser fails an import of another package; `core`'s purity lint applies to it too.
A helper with a domain meaning (a session, a path as the wire spells it) is not common's: the next paragraph says where it goes.
Protocol does not take it: it has zero dependencies but zod (`protocol-is-leaf`).

**A pure rule both sides of the process run lives in protocol**, not in core: the host may not import core. How a
path is spelled on the wire (`protocol/paths.ts`) and the session state machine (`protocol/session-state.ts`: the
transition table, `isWaiting`, `isInTurn`, `stepSessionState`) are such rules; core re-exports the state machine
under its old names. A copy kept on one side drifts (#428), so `core/session/state-parity.test.ts` feeds the same
events to core's reducer and the host's copy and compares what a reconnect hands back.

**The screen reaches protocol through `@cc/protocol/client`**, not `@cc/protocol` (#1648). The client entry (`protocol/client.ts`)
leaves out the schemas only the host parses at run time (each method's params, the frames a client sends, the
calls a machine makes to its hub), so they stay out of the UI's JS bundle; the types of them still come through. A schema
the UI needs to parse (events, entities, each method's results through `parseRpcResult`) stays in the client entry. `guard/import-boundary` fails a
bare `@cc/protocol` in ui, platform and core (tests excepted), and a relative path into `protocol/src/` other than `client`;
dependency-cruiser resolves every specifier and fails any file of ui, platform, core or the apps that reaches `protocol/src/` other than
`client.ts` (`screen-takes-protocol-through-client`), and shipped code that imports a `*.test-helpers` file
(`no-test-helpers-in-shipped-code`). `tooling/styles.test.ts` also fails when the built bundle holds a marker of a host-only schema.
A new host-only method stays out by having its params in `<concept>.params.ts`, which `client.ts` never reaches; its result schema
is small and joins `<concept>.results.ts`. The host imports the whole protocol.

**Which OS this is is asked in platform modules only** (`local/platform-checks`, `tooling/eslint-platform-checks.js`).
In the packages, the apps and the npm launcher, reading `process.platform` (or `os.platform()`) and comparing
anything with an OS name (`=== 'win32'`, `case 'darwin':`) is a lint error outside `PLATFORM_MODULES` in
`tooling/os-layer.js`: `os.ts` (the host's questions named for what differs: `hasPs`, `clonesFiles`,
`traitsFor`, `pathsOf`, `installedCopyPath`, `systemTool`), `env-path.ts` and `tool-launch.ts` (finding and starting a
tool), `os/kill-tree.ts` (ending a process tree; `hasProcessGroups`), `terminal/terminal.ts` (the
shell), `adapters/claude/exe-link.ts` (Claude Code's Windows start; `windowsStart`), `projects/project-folder.ts` (a new
project's default location, `~/Centralu/projects`, and folder-name rules, #515) and the launcher's `platform.mjs`.
Code elsewhere asks one of those a question named for what differs, so each OS's answer is written once and a new
OS is a change to those files. Tests and build scripts are not checked. The Rust side's equivalent for how the host
starts is `start_plan` ([agent-host/lifecycle/start.md](agent-host/lifecycle/start.md)).

**The OS is touched only in the OS layer** (`local/os-imports`, the same file; #1599,
[plans/os-layer.md](plans/os-layer.md)). In the same code and its tests, importing `fs`, `fs/promises`,
`child_process`, `os`, `path`, `net`, `http`, `https`, `dgram` or `worker_threads` (bare or `node:`), or the installed
`node-pty`, `better-sqlite3` and `ws`, is a lint error outside the layer (`OS_LAYER` in
`tooling/os-layer.js`: the platform modules above but `links/**` and the launcher's `centralu.mjs`) and its tests, and
so are `process.kill`, `process.cwd()`, `process.chdir()`, `process.execPath`, `process.env.PATH` and `node:url`'s
`fileURLToPath` and `pathToFileURL`.
The files that did so before the rule are listed in `tooling/os-allowlist.txt`, which may only shrink
(`tooling/os-layer.test.ts`). The Windows unit job runs only the tests that touch the OS by the same judgement
(`tooling/os-tests.ts`); Linux runs every test. Code moved behind the layer is given an `Os`
(`packages/agent-host/src/os/port.ts`): `realOs()` (`os/real.ts`, in the layer), or in its tests `memoryOs({ as })`
(`os/memory.ts`), which follows Windows' or POSIX rules on any OS; both follow `os/rules.ts`.

**Which agent CLI this is is asked in its adapter only** (`agent/agent-adapter-checks`,
`tooling/eslint-agent-adapter-checks.js`). In shipped code, an exact CLI name in a string literal, expression-free template, object key or
exact-name regexp is a lint error outside
`packages/agent-host/src/adapters/` (including its registry) and tests. The host instead asks adapter capabilities
named for the differing behaviour — tool deferral, instruction channel, sleep, process model, built-in subagents and
peer messaging. The lint rule reads the CLI names from the registry's adapter declarations. Fixtures that
must depict a named CLI are left out of the rule by a named block of eslint.config.js. A live process's launch settings are likewise an adapter fingerprint, not a host branch. This makes a
third adapter an enrollment in the registry and an implementation under `adapters/`, rather than an edit across
session policy, links, costs and UI mocks.

**Data from outside the process is checked, never asserted** (#1339). These all reach the code as `unknown` until
something checks them:
- an agent CLI's stream, a Codex app-server's messages, a remote host's or an app's frames;
- `JSON.parse` of anything, a file, a socket, an environment variable;
- a JSON column read back from the store.

The check is one of two kinds. A zod schema (`schema.safeParse`, with a path for when it fails) checks a shape with
several fields. A narrowing guard (`typeof`, `Array.isArray`, `isObj`/`asObj`/`str` in `agent-host/src/kernel/json-value.ts`,
or a `v is T` function that checks all it claims) checks a value read field by field. `x as T` on such a value is a
claim nothing checks, and the type-aware lint refuses it (`no-unsafe-type-assertion`, the `no-unsafe-*` rules for
the `any` that `JSON.parse` returns; [CONTRIBUTING.md](../CONTRIBUTING.md)). The same goes for a caught value: `errorMessage(e)`
from protocol, not `(e as Error).message`.

Where a library parses the stream and declares its type, the adapter reads by that type and the build checks every
field name against it: the Claude Agent SDK's `SDKMessage`, and Codex's generated protocol types. The values are
still read carefully (`adapters/claude/json.ts` `ContentBlock`), since the other process may be another version than
the one the types describe. The same message read back from a file another build wrote is not that type: it goes
through a guard first (`history.ts` `readableMessage`).

`parseTolerant` (protocol) is the one reader that keeps a value its schema rejects. It is meant for our own protocol
between two builds of Centralu (docs/protocol.md §4), and is not a check of outside data.

**In the runtime's Rust the same holds, enforced by a test** (`keeper/src/platform_checks.rs`): an OS predicate in
`cfg(…)`, `cfg!(…)` or a `cfg_attr` condition (`unix`, `windows`, `target_os`, …) and `std::env::consts::OS` fail
`cargo test` in the keeper crate's `src/` and the window's `src/` outside the OS layer (`keeper/src/os/`),
`start_plan.rs` (`Os::current`) and the window's own OS integration (`src/ide.rs`). The sites that predate the rule
are listed in `NOT_YET` with their count; the list may only shrink, and each step of
[plans/runtime-unification.md](plans/runtime-unification.md) removes its rows. Tests and the macOS-only shell crate
are not checked.

**Inside agent-host, every code file is in one module** (`tooling/modules.js`; `tooling/modules.test.ts` fails on a file
in none, so a file added to an old folder gets its line there). A module's home is its folder; a file still outside it is
listed by name until the module's step moves it with `pnpm module-move <id>`, which also fixes every path that names the file
(imports, URL strings, the path lists, tiers.json, the OS-test shard, documents) or stops and names what it cannot fix.
`pnpm module-move --check` rebuilds a move commit from its parent and compares the trees, so a move is reviewed by reading the script.

| Layer | Modules |
|---|---|
| Outer | `window` (the window's RPC and the rights each method declares), `mcp` (the agents' tools), `assembly` (`assembly.ts`, the one place the modules are wired; `main.ts`, the start and stop order; `test-host.ts`, its test builder) |
| Domain | `sessions` with its sub-modules `context`, `archive`, `handoff`, `children`, `cards`, `worktree`, `assistant`, `remote`; `projects` with `workspace`; `mail`; `apps`; `machines`; `preferences`; `updates`; `usage`; `terminal` |
| Base | `base/agents` (the CLI adapters), `base/store`, `base/os`, `base/transport` (with the judging of the limited credential's rights, `transport/method-rights.ts`), `base/lifecycle`, `base/link` (connection, mirror and reach: `links/`), `base/kernel` (small files every layer uses) |

The module rules are made from that map in `tooling/dependency-cruiser.cjs`. Each is a warning until its module's step puts it
on the map's `STRICT` list (a base layer's reach up: the `BLIND` list, whole or into the modules its entry names), and then an error:
- `module-front-door`: another module takes a module through its front door only, its home's `port.ts` (the types two
  modules pass each other) and `index.ts` (those types, `wire()` and the module's RPC declarations, `DECLARATIONS`, which
  `rpc.ts` gathers; lint refuses `export *` and anything else there). A test outside the module keeps to it too; a test that
  starts the whole host takes the assembly's test builder, `testHost()` (`test-host.ts`), and one outside a module may take the
  test helpers the module names (`testDoor`: the session core's five, the linked machines' reader of sessions/remote, the projects' helpers, mail's test helpers, apps' test helpers, machines' test helpers, preferences' test helpers, updates' test helpers, usage's test helpers, terminal's test helpers). The assembly (`assembly.ts`) takes every module through its door too: each step of it is a module's `wire()` or a function a wire offers (lint), and each `wire()` takes a type its `port.ts` names (`tooling/modules.test.ts`). The base layers have no
  front door: what they hold is shared small types and helpers.
- `sub-module-siblings`: a sub-module uses its parent freely; its siblings reach it only through the parent.
- `store-through-repositories`: a module takes the store's types, the interfaces it is handed, never its code; the assembly
  makes the store, and a test may.
- `base-blind-to-modules` (for the store, `store-blind-to-modules`): a base layer takes no module above it.

A cycle between modules counts each module's `port.ts` as a node of its own, so two modules using each other's port (a
session sends mail, mail wakes a session) is no cycle; a sub-module counts as its parent. The file rule `no-circular` skips a
cycle through a module's `port.ts` that has a type-only import, and refuses one whose imports are all values, which runs when
its files load. `docs/generated/module-graph.md`
(`pnpm docs:modules`) lists the imports between modules, the rules' findings and the cycles: a test fails while it is stale,
on an import or cycle row between two modules main has none of (a new dependency, a new cycle or a module joining one), and
on a finding that is new or grown past main's. More imports along a pair main already has pass: every feature adds some (a
new adapter file using the OS layer). The base layers' own cycle is #2713.

**Each RPC method is declared once, by the module that owns it** (`declare(method, { rights, route, handler })`,
`agent-host/src/rpc/declare.ts`): what the limited credential may do with it (judged by `transport/method-rights.ts`), how it
reaches a linked machine (the kinds in `links/routes.ts`), and its handler. `rpc.ts` gathers the declarations into the rights
and routes tables, which the window's door (`rpc/host-runtime.ts`) gives the transport and the router, so neither base layer takes a module. A test holds the
declarations to the protocol's methods, one each, and `guard/rpc-declarations` refuses rights, or a function kept under a
method's name, anywhere else. Each declaration names the part of the host its handlers reach (`HostContext`, `ToolsContext`, `WindowContext`, a module's own), and `rpc.test.ts` holds that none takes the whole host (`WholeHostContext`). The two tables are written out in
`docs/generated/method-rights.md` and `docs/generated/routes.md`, so a changed right or route shows in a review as a change
of those documents.

## 3. The design patterns used — where, and why

Patterns are not decoration, they are defences against the axes of change (C1~C6). Which axis each pattern blocks is stated.

| Pattern | Where it applies | Axis it blocks |
|---|---|---|
| **Ports and adapters (hexagonal)** | `platform/ports` is the UI's only outside world. Implementations are web/tauri | C1, C2 |
| **Facade** | One `Platform` object provides the bundle of ports (`platform.git`, `platform.agents` …) | C1 |
| **Dependency injection** | Platform created at bootstrap → injected through one React Context. No global singletons | C1, testing |
| **Adapter** | `ClaudeAdapter`/`CodexAdapter` convert per-tool differences into `NormalizedEvent` | C3, C4 |
| **Anti-corruption layer** | External SDK types **may not take one step** outside the adapter. Converted immediately into protocol types | C4 |
| **Explicit state machine** | Session state (FR-12) is a pure function defined by a transition table. Inferring state with if statements in the UI is forbidden | C5, correctness |
| **Event-driven (pub-sub)** | The adapter → app direction is a one-way event stream. No polling (product spec §7.1) | C6, performance |
| **CQRS-lite** | Separate the path of commands (calling a port method) from state updates (receiving an event → reducer). Minimise optimistic reflection of commands | C5, C6 |
| **Repository** | Persistence sits behind the host's `Store` (`agent-host/src/dev-services/store.ts`) and its per-concept modules (`dev-services/store/`). The UI gets what it needs over RPC through ports (`WorkspacePort`, the ports in `history.ts`, …); only those modules know the SQLite schema | C2 |
| **Derived state (selectors)** | The inbox, counters and ordering are not stored but **computed** from session state. Storing them is the root of synchronisation bugs | C5 |
| **Strategy** | Policy branches — the card collapse policy, judging in-place banner approval (per tool kind) — are data (a settings table) | C5 |

Forbidden anti-patterns: global mutable singletons, IO directly in UI components, business logic inside event handlers (→ move it to core), stored derived state.

## 4. Process topology — minimise the difference between dev and prod

**Decision: communication with the Agent Host is a localhost WebSocket in both dev and prod.**

```
[dev machine: browser]                   [production: Tauri]

Vite dev server                        Tauri app (Rust): the window, OS integration
   │                                      │ keeper: spawn·watch·restart the host (§4.1)
Browser (ui)                              │
   │  WebSocket ws://127.0.0.1:PORT    Webview (ui)
   ▼                                      │  WebSocket ws://127.0.0.1:PORT (identical!)
agent-host (node, run standalone)         ▼
   ├─ adapters (claude, codex)         agent-host (node, run by the keeper)
   ├─ dev-services (git/fs/store)         ├─ adapters (claude, codex), usage readers, MCP server
   └─ usage readers · MCP server          └─ dev-services (git/fs/store): the same Node code
```

- **The AgentPort implementation stays single** — dev and prod use the same WS client. Tauri's role is not communication but **process supervision** (spawn, crash detection, restart) — in the packaged app through the keeper (§4.1). We do not build a stdio relay (double serialisation via Rust).
- Security: an arbitrary port + a handshake with a token generated at startup, bound to loopback only. Browser/WebView clients must also come from the explicit dev/Tauri origin allowlist; native clients without an `Origin` header still need the token, and literal `Origin: null` is rejected.
- In dev and prod alike, git/fs/store are provided by the `dev-services` module inside agent-host (implemented in Node); despite the name it is the prod path. Moving them to Rust (invoke) is on hold until a measurement shows a bottleneck ([agent-host/store-migrations.md](agent-host/store-migrations.md)), and if it happens **the ports stay the same** (C2). How that move would go is in [platform-abstraction.md](platform-abstraction.md) §5.
- This structure is what lets M0~M1 be developed in a browser with hot reload and no Rust toolchain, and run E2E with Playwright.

### 4.1 The keeper: the host outlives the window (#280, option C step 1)

In the packaged app the Tauri app is no longer the host's parent. The host is held by the **keeper**: its own
executable, `centralu-keeper`, shipped next to the window's in the macOS bundle (`Contents/MacOS/`; the AppImage carried
one in `usr/bin/` until #1895 step 4 PR 7) and started detached from the app into its own session.

```
Tauri app (window)  ──attach──▶  keeper (centralu-keeper, own session)
   │                 unix socket     │ launch · watch · restart
   │                 <data>/keeper.sock, 0600
   │                                 │
   └── WebSocket ──▶ front door ─────┼─ bytes ─▶ agent-host (node, from <data>/hosts/<build>/)
       ws://127.0.0.1:DOOR           │               │
       (one port and token per                       │ spawns and stops (§4.3)
        keeper)                                      ▼
                                                 claude · codex app-server · terminals · commands
                                                 (the host's own children)
```

| Decision | Why |
|---|---|
| The keeper is its own executable, `centralu-keeper`, linking no Tauri and no webview (#440) | Until 0.1.0-beta.11 it was the window's executable in a mode (`centralu --keeper`), chosen so macOS would attribute privacy permissions to Centralu. Measured since: macOS judges a process by the app that started its tree (the responsible process, [spikes/2026-10-thin-shell-tcc.md](spikes/2026-10-thin-shell-tcc.md)), not by the file it runs, so a keeper the window starts is the window's either way. A separate executable is what lets a later step start the keeper from verified content outside the bundle ([plans/thin-shell.md](plans/thin-shell.md) §5). Its code is the crate `apps/desktop/src-tauri/keeper` (`centralu-keeper-core`, no Tauri dependency), and the binary is a target of the app package, so `tauri build` bundles it next to the window's with no extra step. Measured in a release bundle (macOS arm64, 2026-10-08): `centralu-keeper` is 0.8 MB and links only `libSystem` and `libiconv`; the window's `centralu` is 5.4 MB and links WebKit and AppKit. Tauri signs it ad hoc like the window, and `codesign --verify --deep --strict` on the bundle covers it. |
| The window's executable refuses `--keeper` at once, without a window, unless a debug window asked (#461) | Until 0.1.0-beta.16 it `exec`ed the keeper next to it, for keepers of 0.1.0-beta.11 and earlier, which hand over by starting the new build's *window* executable as `centralu --keeper --take-over-fd 3 ...`, and for windows from before #440, which started their keeper that way. Removed four releases after the first with the pinned shell. Such a keeper now never hears `ready`, the handoff's commit point, so it rolls back and serves on; the window offers "Restart completely". Checked against a real 0.1.0-beta.11 keeper (`keeper-handoff-integration.mjs --old-keeper`, removed with the handoff in #1895 step 4 PR 4). Ignoring the flag instead would open a second window from a background keeper, so the branch in `main()` stays and exits with 64. A bundle with no `centralu-keeper` beside the window no longer runs the keeper in the window's executable either: it fails to start one, and says so. |
| Not on Windows | The keeper is built on unix sockets, descriptor passing and `flock`. Tauri leaves a binary out of the bundle when its required feature (`keeper-exe`) is not among the build's features, and `tauri.windows.conf.json` names none. |
| A debug window runs the keeper in its own executable | `tauri dev` and `cargo run` build only the binary they run, so a `centralu-keeper` in `target/debug` may be older code than the window, and two binaries of one build are linked in no fixed order, so file times cannot tell. A macOS debug window that opts into the keeper (`CC_USE_KEEPER=1`) starts itself with `--keeper` and `CC_KEEPER_IN_PROCESS=1`, as before #440. |
| The app launches it detached (`setsid`, stdin `/dev/null`) | Quitting, crashing or replacing the app sends it nothing. launchd and `SMAppService` are later options, not step 1. |
| The host is tied to the keeper (`--watch-parent` on the keeper's pipe) | A keeper that dies, however it dies, still takes its host with it: there is never an unowned host. |
| Every host runs from a per-build copy, `<data>/hosts/<commit>/` | A rebuild or update rewrites the bundle; a host running from it read the Codex bridge, `schema.sql` and `app-template/` on demand and could mix two builds (2026-10-03). Once a host is up, the copies it does not run from are removed, except one a launch is still making or about to start: it is claimed until a host runs from it, and the cleanup reads which copy the host runs from, and will run next, when it runs, not when the ready line set it off (a cleanup once deleted the copy a swap had just made, #368; the swap went in #1895 step 4 PR 4, the claim stays for every launch). |
| Background mode is a setting, off by default | Off: the last window detaching stops the keeper and host, as quitting always did. On: they keep running, and a relaunched app re-attaches. The quit question follows it: off, its main button is "Quit completely" (quitting stops everything anyway), and with a turn running "Quit and keep running" beside it turns the setting on and then quits (#1512; the keeper has no one-time keep, so the setting stays on); on, "Quit" closes the window and "Quit completely" stops the keeper, the host and every agent, terminal and running command. A Windows window on the `centralu serve` host reads as on, its "Quit completely" being `serve --stop` (#1466). The label read "Quit and stop agents" until #387, which undersold what stops. |
| An unwatched keeper in background mode exits after 30 minutes with no window and no activity | Something has to end a host nobody is watching. Activity (a working or waiting session, a terminal, a command run) is the host's own report on its stdout; the keeper parses nothing else. A running turn or a waiting approval keeps it alive however long that takes. |
| A keeper runs one build for its life; a window of another build attaches and offers to restart into its own (§4.4, §4.5) | Since #1895 step 4 PR 4. Until then switching moved the keeper to the window's build (§4.4) and ran the blue-green swap of §4.2. Since the host's children became its own (§4.3), an update stops them either way, so the swap and the handoff kept only the front door's address across builds. |
| Debug builds (`pnpm app:dev`) keep the direct path | The app is the host's parent there, exactly as before. `CC_USE_KEEPER=1` opts a macOS debug build in. Windows and Linux have no keeper (Linux since #1895 step 4 PR 7). Every case, per platform, is in [agent-host/lifecycle/start.md](agent-host/lifecycle/start.md), decided in one place (`start_plan`). |

The host's long-lived children are its own (§4.3): a host restart ends them, and an update stops them for
an update, which the next host continues. The control socket, its protocol and its trust rule are in [agent-host/lifecycle/keeper.md](agent-host/lifecycle/keeper.md) and
[security-boundaries/keeper.md](security-boundaries/keeper.md).

### 4.2 The front door (#280, option C step 3)

Clients never learn a host's own port. The keeper listens on one loopback port for its whole life, the **front
door**, and relays every connection byte for byte to whichever host is current. The webview, a browser and every
Codex Centralu tools bridge connect there.

| Decision | Why |
|---|---|
| A byte relay, not a WebSocket proxy | The keeper parses no protocol (#280): a relay of bytes cannot be broken by a change to the host's frames, and the HTTP door for app views rides it unchanged. |
| The keeper owns the token and hands it to every host (on its stdin, #538) | The host keeps checking `hello` and the browser's `Origin` itself; the token and the port stay the same across the host's restarts for the keeper's whole life, so a client never has to be told again. Measured hazard it removes: a Codex bridge gets its address and token once, when its thread starts, and a running codex keeps that bridge, so a host on a new port or token silently cut every bridge. |
| While no host is ready, a new connection is held (up to 45 s), not refused | A client that reconnects at once lands on the next host as soon as it is up, instead of failing and backing off. Measured: a client cut by a swap was greeted by the new host 84–86 ms later. |
| A relay whose peer refuses its bytes for 30 s ends (#392) | Writes are blocking. A peer that stopped reading (a stopped bridge, a hung client) held its relay thread and descriptors until the next swap, and blocked every keeper handoff, since a freeze waited for each relay to finish its copy (both gone since #1895 step 4 PR 4; the bound stays). A live client reads within that; the bridge reconnects on its next call. |
| The Codex bridge is given the front door | Its environment is read once; only an address that outlives the host survives its restart (`keeper-integration.mjs`, `front-door` scenario). The bridge fails the calls waiting on a socket that closed and reconnects on the next call. |
| App views are addressed through the front door too, with an HTTP secret derived from the keeper's token | The iframe keeps its address; the next host behind the door must accept it. Open view instances are handed to the next host by a stop for an update (a swap's drain did it until #1895 step 4 PR 5; [agent-host/lifecycle/front-door.md](agent-host/lifecycle/front-door.md)), and the window asks for a view's address again after a resync, reloading it only if the address changed. |

The drain's 10 s bound (`host.stop {ifIdle}`) came from a real store: assistant tools took at most 0.2 s and app tools at most 5.6 s, while draining every
tool was never an option (p99 78 s, max 4.5 h).

Every view-opening path subscribes before its RPC and waits for a reconnect or resync before retrying a dropped
answer, up to three retries and 30 seconds per reconnect wait. Subscribing first also covers a new-host greeting
that arrives before the dropped call's rejection. Reads use a quiet reconnect state; uncertainty wording belongs
to tool calls and messages with side effects.

| Path | RPC and recovery |
|---|---|
| Sidebar app, project app panel, grid app panel, restored workspace | The store's `startPinnedView` calls `apps.openView` with a fresh client `openKey` for each logical open. After a dropped answer, `apps.recoverView` queries/reclaims that key; it never calls home again. The host shares concurrent opens and hands the original home outcome and instance to the next host. |
| New `AppFrame`, including a conversation's tool-created view | `apps.viewFrame` reads an existing instance's address; it is safe to ask again. |
| Already-loaded frame after a host resync | `apps.viewFrame` reads the replacement host's address and reloads only if it changed. |
| Parked conversation view | `apps.inlineReopen` reuses the session/call's instance and kept outcome; it never repeats the tool. |
| Reconnect lease claims and conversation-view discovery | `apps.holdViews` and `apps.inlineViews` are idempotent and wait/retry too. A missing leased instance returns its slot to idle for a fresh keyed open. |

A keyed home open reserves its instance **before** running the home tool. If a stop cuts that tool while it is
still running, the reservation is handed over and recovery reports the uncertain tool outcome instead of calling
it twice. Keys/outcomes live with their bounded view instances and disappear when those instances close. Failure reservations release the app immediately and expire under the lease grace period. If an
unplanned crash lost the reservation, recovery reports uncertainty and never reruns the home tool. An older linked
host that lacks `apps.recoverView` reports the same uncertainty instead of an unknown-method error.

### 4.3 The host owns its agents, terminals and commands (#280 step 2, #1895)

The host spawns its long-lived children itself on every machine, under a keeper too: claude, codex app-server,
terminals and project commands (dev servers), and app MCP processes (owner decision 2). On macOS they run inside the
tree the shell started, so macOS permissions still follow the shell (§4.1). Every ending stops them. An update stops
them for an update: the host lists the turns, terminals and Run commands it ends, and the next host continues the
turns with Centralu's note and opens the terminals and Run commands again ("Apply now" asks the keeper to stop the
host for an update and exit, and the relaunched window starts the new build's keeper through the shell). A crash
ends them with the host, and a turn in flight shows stopped with Continue. Supervision, background mode, credential
issuance and the front door stay with the keeper. The details are in [agent-host/lifecycle/children.md](agent-host/lifecycle/children.md) and [agent-host/lifecycle/updates.md](agent-host/lifecycle/updates.md).

**Leaving has one mode.** Every ending is a stop: sessions, terminals and commands stop with the host. The keeper
asks for it by a line on the host's stdin, plain when it is stopping for good ("Quit completely", "Restart
completely", the last window closing with background mode off, idle exit) and with `forUpdate` for an update.

### 4.4 A keeper runs one build (#1895 step 4 PR 4)

A keeper runs the build it was started as, with its hosts, for its whole life. An update, or a window of another
build, stops it (for an update when its host can, §4.5), and the window starts a keeper of its own build through the
shell. `switch` and `upgrade` answer `gone`, telling the person to quit Centralu completely and open it again (a window of an earlier build shows that text and has no "Restart completely" for this case). A `centralu-keeper` started with
`--take-over-fd`, as a keeper of an earlier build starts the next one when a window switches it, logs a line and exits
with code 7 before it binds anything.

| Decision | Why |
|---|---|
| A keeper's update is a stop, not a handoff | The handoff let a keeper's update cut nothing. Since #1895 step 3 the host's children are its own and an update stops them for an update anyway, so the handoff kept only the front door's port and token and saved a reconnect of about 85 ms, for about 3,000 lines of descriptor passing, freezing and snapshots on two OSes, and a second verify-and-copy path beside the shell's ([plans/keeper-removal.md](plans/keeper-removal.md) §1, §4 row 4). A script holding the limited credential reads `keeper.sock` again after an update, as after any keeper restart. |
| The take-over flag exits with code 7, not ignored with a log line | 7 is what a sending keeper of an earlier build reads as its handoff aborted (its `EXIT_ABORTED`): it rolls back and serves on with its host, and the window shows the refusal. A keeper that ignored the flag would go on as a second keeper on a lock its sender holds. |
| "Restart completely" stops the keeper and the window starts one of its own build | It is the keeper's `stop`, the one "Quit completely" uses, so it stops what that stops (the host, every agent process, terminal and running command, said in its confirmation), but the window stays: its attach loop sees the keeper exit and launches a keeper from its own executable with its own host, then reattaches. Conversations resume through the store. The alternative, waiting for the keeper's next idle exit or quit, leaves the fixed keeper unused for days in background mode. |

### 4.5 Applying an update: one click, or by itself when idle (#352)

Applying an update took three steps: install, quit and reopen the window, and move the running host to the new build.
"Apply now" does all of it from the update line. Since #1895 step 3 an update is a stop for an update, not a swap, and
since step 4 PR 3 the window never asks a keeper to switch builds:

```
window (old build)                  keeper (old)                        window (new build)
 1 host installed the update:
   npm i -g centralu@<v>, centralu install (the bundle is replaced on disk)
 2 relaunch_info: the bundle on disk holds another build, and the keeper's
   view says stopsForUpdate → "Apply now"
 3 stop {forUpdate}  ────────────▶  writes the host's stop line for an update,
                                    waits for it (up to 15 s), answers, exits
 4 request_restart: the old window exits; Tauri runs the same executable path again
                                                                       5 starts the new build's keeper,
                                                                         whose host continues the turns
```

| Decision | Why |
|---|---|
| The relaunch is Tauri's `request_restart` of the same executable path | `centralu install` replaces the bundle (`ditto` beside it, then a rename swap), so the path the running process was started from now names the new build's executable; `tauri::process::restart` (2.11.5) reads the executable's name from the bundle's new `Info.plist` and runs it. `request_restart` rather than `restart`, because a command runs on the main thread, where `restart` skips the exit events and with them the detach. |
| "Apply now" is offered only when the build on disk differs from the window's (`relaunch_info`) | Under `pnpm app:open` the window runs the build output, which the update does not touch, and a relaunch would start the same build: the line keeps saying "restart", with the reason in its tooltip. `pnpm app:dev` and the other direct-mode builds stop their host for the update themselves before relaunching (`Supervisor::stop_host_for_update`). |
| "Apply now" is offered only by a keeper whose view says `stopsForUpdate` | Such a keeper holds its host's stdin and can ask it to stop for an update, after which the next host continues the turns. One of an earlier build, or one that took its host over from one (a handoff did not pass on whether its host can), cannot: the update line says to restart it from the build bar first, or to quit Centralu completely (`KEEPER_TOO_OLD_TO_UPDATE`). Until step 4 PR 3 such a keeper was told `relaunching` (a grace of up to 300 s with no window) and the relaunched window switched it (handoff and swap); both went. |
| A keeper of another build is restarted, not switched: "Restart into this build" (or "Go back to this build" when the keeper is newer) | One path for every build pair. A keeper that can stop for an update gets `stop {forUpdate}`, so turns continue on this build; any other gets a plain `stop`, which ends them as a quit does. The window keeps attaching, and its run loop starts a keeper of its own build. The confirmation names what the stop loses and is asked when the keeper does not report itself idle (`restartPlan`, `platform/src/tauri/switch-plan.ts`): with nothing busy nothing is lost. A plain stop always asks: a keeper whose host is down reports idle, and one of beta.48 or older still holds agents and terminals then. "Switch to this build" (handoff and swap, with its progress and failure states) went with step 4 PR 3. |
| "Automatic updates" (on unless the person turned it off, owner decision 2026-10-20; off by default only in a build run from source): the host installs as soon as a check finds a newer version; the window relaunches when idle | Installing is safe while agents work (the keeper and every host run from their own copies). Applying waits for the host's one idle rule (`hostBusy`, `agent-host/src/idle.ts`, reported to the keeper and from it to the window): no session working, waiting for an approval or a question, or running background work, no terminal, no command. A session whose turn has finished (`waiting_input`) is idle; it counted as busy until 2026-10-05, which kept every session that had ever answered in the way. Unknown counts as busy. And no keystroke in a text field for 20 s: a relaunch under someone's fingers reads as a crash. |
| A window restarts a keeper of another build by itself only when automatic updates are on, the keeper reports itself idle and can stop for an update, and the window is newer (`autoRestart`, `isNewerBuild`, `switch-plan.ts`) | Before, "another build" was enough, so opening an older build's window (a backed-up app, an older local build) with the automatic mode on would quietly downgrade the keeper and the host. Newer means a higher app version (semver, prereleases included), and on equal versions a later `builtAt`. What cannot be ordered (no version on either side, equal versions without both build times, a host run from source) is not newer, so nothing happens by itself. Going back stays a button press: the bar says "This window is an older build (…) than the one running (…)" and offers "Go back to this build". Once per window, and not after the person dismissed the bar. |
| Never from a window that already runs the installed version, and once per window | The relaunched window still sees the old host's `restart_required`; without the check it would relaunch into itself forever. A failure stays on the line or the bar, never retried in a loop. |

Not exercised: a real update in the packaged app; which identity macOS holds responsible for a window relaunched by a
window (Tauri spawns the executable directly, not through LaunchServices); an open terminal counts as busy even when its
shell sits at a prompt, so the automatic mode waits for every terminal to close.

## 5. Data flow (summary — detail in [state-management.md](state-management.md))

```
user input ──→ port method (command)
                    │
agent-host / tauri ─┴─→ NormalizedEvent stream
                            │ (protocol zod validation)
                    core reducer (pure function)
                            │
                    zustand store (session and project state)
                            │
                    selectors (inbox, counters, unread — all derived)
                            │
                    React views (only the focus view fully renders)
```

## 6. Test strategy (different per layer)

| Target | Method | Why |
|---|---|---|
| core (state machine, inbox ordering, read rules) | Vitest unit tests, coverage first priority | Pure functions, so they are cheap, and this is the product's brain |
| protocol | Schema golden tests (sample messages per version, frozen) | Prevents C6 regressions |
| adapters | Contract tests: replay recorded SDK/protocol responses → verify NormalizedEvent | C4. Possible in CI without a real CLI |
| ui | Playwright on the core flows only (web dev mode + mock platform) | The bonus of developing in a browser |
| dependency rules | eslint-plugin-boundaries + dependency-cruiser in CI | Enforce §2 by machine, not by document |
| types | `tsc` strict, and typescript-eslint's type-aware rules in `pnpm lint`; what predates them is listed per file in `tooling/lint-allowlist/` and only shrinks (`tooling/type-aware-lint.test.ts`, #1339) | A cast on a CLI's message hid a crash the compiler would have refused (`/compact`, #1339) |
| keeper (§4.1–4.4) | The real binary and host, driven by `scripts/keeper-*integration.mjs`; in CI on macOS without models ([agent-host/lifecycle/keeper.md](agent-host/lifecycle/keeper.md)) | Startup order, adoption and handoff only fail with real processes: #329's crash on every restart that held a terminal passed every unit and e2e test (#348) |

## 7. The connection to M0

The M0 spike (product spec §8) is **one vertical slice** through this structure: `agent-host` (1 ClaudeAdapter, WS transport) + `protocol` (a minimal event schema) + a single-page UI connecting from the browser. It confirms that §4's topology and the permission override premise actually hold, and then the rest is filled in.


## Appendix. The three-lane layout (M2.5 rearrangement)

The tabs (conversation/files/git/viewer) were stripped out and replaced by three lanes.

```
┌──────┬────────────────────────┬─────────┐
│ obs. │ operate                │ evidence│
│ 240  │ variable               │ 340     │
│ sess.│ conversation           │ changed │
│ list │                        │ filetree│
└──────┴────────────────────────┴─────────┘
              ↑ clicking a file overlays the conversation
```

### Why not tabs

Tabs are a device for grouping **things that substitute for one another**. But git status is not a
screen that replaces the conversation, it is the **evidence** for what the conversation claims.
When an agent says "I changed three files", this is where you check that, so it has to sit alongside.
Grouping non-substitutes under tabs is what produced dogfooding's "where do I look at git, files, the viewer?"

### Inside the right-hand panel: tabs

The panel holds four tabs, `git`, `history`, `files` and `terminal` (`PANEL_TABS`); history became a tab of its own in #21. The figure is the first design, with history under the git list.

```
┌─ alpha   main        › ─┐   ← press the branch for the switch screen
│ [git] files            │
├────────────────────────┤
│ changed 3        wide  │
│ M src/a.ts             │
│ A src/b.ts             │   ← press for a diff in the overlay
│ ─ push 2               │
│ [commit message ] c  p │
├────────────────────────┤
│ history                │
│ ● fixed inbox ordering │   ← press for the commit in the overlay
│ ○ add session delete ·m│
└────────────────────────┘
```

The git tab puts **two different questions** above and below: above is "what has changed now",
below is "how did we get here". Commit and push have to work in a narrow space too —
if the flow of checking and immediately finishing gets broken, you end up leaving for the terminal.

No graph lines are drawn in the history. Drawing lines at 340px leaves no room for the title,
and what you actually want to know is 'what landed when'. Only merges are marked.

### When collapsed: it does not disappear, a strip remains

Collapse the panel and a 32px vertical strip remains. Closing it without knowing `⌘B`
still has to leave a visible way back, and the strip is the expand button alone, with no count or label: the
sidebar's changes capsule already says what changed. Gone and collapsed are different things.

### The viewer is a wide overlay

The viewer's main use in this app is effectively 'checking the diff an agent made', and a diff cannot
be read at 340px. But taking the conversation's place means having to find your way back afterwards.
Reading code is a deep but **short** act, so covering and then sweeping it away with esc is the right
mechanism — sweep it away and the conversation is exactly where it was, scroll position included.

The overlay covers **only the conversation lane** (#15). The sidebar stays visible, so another session calling for me is not missed while I
read code, and the evidence panel stays too, since the next file is opened from its tree. Covering either would be covering the instruments
in a control tower.

### Shortcut changes

| Before | After |
|---|---|
| (none) | `⌘B` collapse/expand the evidence panel |
| (none) | `⌘⇧1~4` pick a panel tab by its identity, not its seat (#20) |
| (none) | `esc` sweep the overlay away |

`⌘1~9` jump project, `⌘I` inbox, `⌘K` palette, `⌘⇧A` next waiting item are unchanged.
