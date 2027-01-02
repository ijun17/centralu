# Architecture

When an expected change arrives (a new OS, a new agent tool, a new event, a new screen), there is one place to fix.
What two builds owe each other is in [compatibility.md](compatibility.md).

## 1. Where code goes

| To | Touch | Never touch |
|---|---|---|
| Add an agent tool | `agent-host/src/adapters/<tool>/` and its capabilities | ui, core: events arrive normalized |
| Add a kind of event | `protocol` events, then the core reducer, then the feature that shows it | other features |
| Add a screen | `ui/src/features/<name>/` | platform, agent-host |
| Change how OS notifications work | the `SystemPort` implementation in `platform/src/{web,tauri}/`; when to notify is core's | ui |
| Change session state rules | `core/session/` and its transition table tests | ui: a screen never works out a state with conditions of its own |

- A feature folder holds its screens and what only they use. A feature imports another feature's file directly; no
  barrel files. Logic two features want moves down into core, components, `app` or the lower of the two.
- **Features import one way**: only those before them in `FEATURES_LOW_TO_HIGH` (`tooling/dependency-cruiser.cjs`), where
  a new folder takes its place. The store, `components` and the helpers in `app` import none.
  Guard: `features-one-way`, `below-the-features`.
- Only an app's entry point picks the platform's implementation; nothing detects its environment
  (`window.__TAURI__`). ui gets the platform only through `PlatformProvider`; a component prefers store actions and
  selectors to `usePlatform()`. No global mutable singletons; logic in an event handler moves to core.
- A ui test takes `platform/mock`, never the web platform and never a port mocked ad hoc with a mocking library. Guard:
  eslint.config.js "ui tests run on the mock platform" (the imports; an ad hoc mock is UNGUARDED).
- **Forbidden libraries**: the Electron family, Monaco, moment, dayjs and date-fns, axios, Redux and its middleware,
  CSS-in-JS runtimes, ORMs. Taking one needs its reasoning written here in the same pull request; any new dependency is
  `pnpm tier` deep.

### 1.1 Front-end state

- State attached to the screen is in the store; `useState` is for component-local state only (text being typed).
- **Derived values are selectors, never stored fields**: the inbox list and its order, counts, badges, the
  number of sessions in one folder. They are pure functions in core, memoized for the screen. UNGUARDED.
- What is always on screen reads only what it draws (a project's sidebar block reads its own sessions, rows are
  memoized), and a draft's only reader is the box that edits it. Guard: `SessionListRow-renders.test.tsx`,
  `CommandPalette-renders.test.tsx`, `e2e/inbox-pane.spec.ts`.
- A policy (shortcuts, notifications, card collapse, banner approval) is data in settings; the function that judges it
  lives in core and the screen uses its answer. Changing a policy is a data change, not a component edit.

## 2. Layers and dependency rules

**Dependency rules (a violation is a lint error, not a review comment):**

| Package | May depend on | Never |
|---|---|---|
| `ui` | core, common, platform/ports, protocol (through `@cc/protocol/client`; the sidebar also `@cc/protocol/sidebar-layout`, the named elements `@cc/protocol/page-names`), React | platform/web, platform/tauri, `@tauri-apps/*`, fetch or WebSocket directly |
| `core` | common, protocol | React, DOM, any IO |
| `common` | nothing | every other package, React, DOM, any IO |
| `platform/ports` | protocol | implementation code |
| `platform/web`, `platform/tauri` | ports, common, protocol | ui, core |
| `agent-host` | common, protocol, outside SDKs | ui, core, platform |
| `apps/*` | everything: it assembles | — |

Guard: `boundaries/element-types` in `eslint.config.js` and dependency-cruiser (`tooling/dependency-cruiser.cjs`);
`tooling/boundaries.test.ts` holds a refused and an allowed import per row.

- **A pure helper both sides run lives in `packages/common`**: no IO, no React, no domain, no other package. Guard:
  `common-is-leaf`. Protocol depends on zod alone (`protocol-is-leaf`).
- **A pure rule both sides run lives in protocol**, since the host may not import core: how a path is spelled on the
  wire, the session state machine. Guard: `core/session/state-parity.test.ts`.
- **The screen reaches protocol through `@cc/protocol/client`.** A host-only schema stays out of the UI's bundle: a new
  host-only method's params go in `<concept>.params.ts`, its result in `<concept>.results.ts`. Guard:
  `guard/import-boundary`, `screen-takes-protocol-through-client`, `no-test-helpers-in-shipped-code`,
  `tooling/styles.test.ts`.
- **A screen calls the host by the protocol's names**: `platform.sessions.rename({ sessionId, name })` is the method
  `sessions.rename` with its params, typed and sent from the protocol's table (`HostCalls`, `hostCalls`), so a new method
  needs nothing in `platform` but its answer in the mock. Only `appViews` and `desktopFiles`, which do more than one
  call, name methods by hand. Guard: `guard/one-call-to-the-host`.
- **ui never knows its OS**: an OS difference belongs in a platform port or on the Rust side. Guard: `guard/ui-no-os`.
- **Which OS this is is asked in a platform module only** (`PLATFORM_MODULES`, `tooling/os-layer.js`). Elsewhere,
  code asks one a question named for what differs (`hasProcessGroups`, `clonesFiles`), so each OS's answer is written
  once. Guard: `local/platform-checks`; in the runtime's Rust, `keeper/src/platform_checks.rs`, whose `NOT_YET` only
  shrinks.
- **The OS is touched only in the OS layer** (`OS_LAYER`, the same file): Node's OS modules, `node-pty`,
  `better-sqlite3`, `ws`, and `process.kill`, `cwd`, `chdir`, `execPath`, `env.PATH`. Guard: `local/os-imports`;
  `tooling/os-allowlist.txt` only shrinks (`tooling/os-layer.test.ts`).
- **The OS is a parameter.** Code moved behind the layer takes an `Os` (`agent-host/src/os/port.ts`) with `realOs()` as
  its default, so a test passes `memoryOs({ as })`. A function that calls `realOs()` in its body cannot be faked.
  UNGUARDED.
- **Which agent CLI this is is asked in its adapter only** (`agent-host/src/adapters/`, its registry included). The host
  asks a capability named for what differs. An SDK's or CLI's own types never leave the adapter: it converts them to
  protocol types at once. Guard: `agent/agent-adapter-checks`.
- **Data from outside the process is checked, never asserted.** A CLI's stream, another process's frames, `JSON.parse`
  of anything, a JSON column read back: each is `unknown` until a zod schema (`safeParse`) or a narrowing guard
  (`typeof`, `Array.isArray`, `agent-host/src/kernel/json-value.ts`, a `v is T` that checks all it claims) checks it.
  Never `x as T`. A caught value's text is `errorMessage(e)` from protocol. A message read back from a file another
  build wrote goes through a guard, even where a library declares its type. Guard: type-aware lint
  (`no-unsafe-type-assertion`, `no-unsafe-*`), `guard/type-assertions`, `tooling/type-aware-lint.test.ts`.
- **Inside agent-host, every code file is in one module** (`tooling/modules.js`). A file moves with
  `pnpm module-move <id>`, which fixes every path naming it; `--check` rebuilds the move to compare. Guard:
  `tooling/modules.test.ts`.
- **A module is taken through its front door only**: its `port.ts` (the types two modules pass) and `index.ts` (those
  types, `wire()` and its RPC declarations). The assembly takes every module through its door; a test outside a module
  takes `testHost()` or the helpers the module names. A sub-module's siblings reach it through its parent. A module
  takes the store's interfaces, never its code. A base layer takes no module above it. Guard: `module-front-door`,
  `sub-module-siblings`, `store-through-repositories`, `base-blind-to-modules` (dependency-cruiser, an error once the
  module is on `STRICT` or `BLIND`); `no-circular`; [generated/module-graph.md](generated/module-graph.md) fails while
  stale or on a new import or cycle between two modules.
- **Inside the sessions module, a class calls another directly.** It takes the core values, `own()` (the finished
  sessions module) and `modules()` (the others), and declares its own `Pick` of each: never `SessionsModule` as a whole.
  A call that needs no logic gets no arrow in `sessions/wire.ts`; one that needs some is a method of its owner. A type
  of a sibling folder comes through `sessions/sub-modules.ts`. Guard: `tooling/sessions-wire.test.ts`, `sub-module-siblings`;
  `SessionCore`'s size: `sessions/session-core.test.ts`; the narrow `Pick` UNGUARDED.
- **Each RPC method is declared once, by the module that owns it** (`declare()`, `agent-host/src/rpc/declare.ts`): its
  rights, its route and its handler, which takes only the part of the host it reaches. Guard: `guard/rpc-declarations`,
  `rpc.test.ts`; [generated/method-rights.md](generated/method-rights.md).

## 3. Rules across the host

- **A tool is read only through its official API** (SDK, app-server, ACP): its conversations and usage, never its
  transcript or state files. UNGUARDED.
- **A check is keyed on a rule, never on a name.** Permissions read the role table (`tools/roles.ts`); no check is keyed
  on a tool's, a profile's or a session kind's name. UNGUARDED.
- **An agent of the person's own is what the protocol says it is, no more.** It runs on the shared ACP core
  (`adapters/acp/`) with no profile of its own (`adapters/own/`): what the core cannot read from the protocol, such an
  agent does not have. Guard: `adapters/own/check.test.ts`.
- **A capability is declared from a recording of a real run.** An adapter's flags and the frames its tests replay come
  from real runs; a value copied into a fake without a recording is not evidence
  ([CONTRIBUTING.md](../CONTRIBUTING.md#adapters)). A flag or measured field not
  measured is absent or false, and an adapter that cannot see something sends nothing rather than guess. Guard: the
  adapters' replay tests, `tooling/mock-capability-parity.test.ts`; the measurement itself UNGUARDED.
- **A tool's capability is never in `ToolDescriptor`**, which is presentation only. A new tool changes no ui, core,
  platform or protocol code; if it would, the protocol concept is extended first. A removed tool's name stays nowhere
  in code. UNGUARDED.
- **One call path for mini apps.** Every call to a mini app tool, from a view, a session, another mini app or a linked hub,
  goes through `Miniapps.call`; there is no second path. UNGUARDED.
- **A turn that stopped on its own is classified and shown, and continues by itself only for the causes listed** in
  `sessions/turn-continue.ts`, a bounded number of tries each, always through Centralu's own channel; nothing the person
  wrote is sent again. A resent turn can repeat its side effects (a push, a comment). Guard: `turn-continue.test.ts`,
  `auto-continue.test.ts` (the behavior); a new cause UNGUARDED.
- **`askedBy` is not `parentSessionId`.** `askedBy` is the session that started this one, in any folder;
  `parentSessionId` is worktree ancestry only. Never use one for the other. UNGUARDED.

## 4. Process topology

The window reaches the host over a loopback WebSocket in development and in the packaged Centralu alike: one client, no
relay through Rust. The host binds loopback only and checks a token made at its start; a browser or webview client must
also come from an allowed origin, and `Origin: null` is refused. git, files and the store are the host's (Node) in both.

### 4.1 The keeper

- In the packaged macOS app the host is held by the keeper, `centralu-keeper`: its own executable, linking no Tauri,
  started detached from the window. Every case per platform is decided once, in `start_plan`.
- The host is tied to its keeper (`--watch-parent`): there is never a host nobody owns.
- A host runs from a per-build copy, `<data>/hosts/<commit>/`, never from the bundle. The cleanup never removes a copy
  a host runs from or a launch has claimed.
- Background mode is off by default: the last window leaving stops the keeper and the host. On, an unwatched keeper
  exits after `DEFAULT_IDLE` with no window and no activity, as the host reports it; the keeper parses nothing else.
- The window's executable refuses `--keeper` unless a debug window asked.

The socket's trust rule: [security.md](security.md) §4.1, §4.3.

### 4.2 How a window finds its host

- A window talks to the host's own loopback port. The keeper tells it the port and the token, and relays nothing.
- Every host start makes its own port and token, handed to the host and told to the windows. A window told that the
  host is down dials nothing until it is told the next one.
- Every path that opens a view subscribes before its call and waits for a reconnect before retrying a dropped answer. A
  keyed open never runs the mini app's home tool twice: recovery reports the outcome as uncertain instead.

### 4.3 The host owns its agents, terminals and commands

The host starts its long-lived children itself, on every machine, and every ending stops them. Leaving has one mode: a
stop, plain or for an update. A stop for an update lists the turns, terminals and Run commands it ends, and the next host
continues and reopens them.

### 4.4 A keeper runs one build

A keeper runs the build it was started as for its whole life. An update, or a window of another build, stops it, and
the window starts a keeper of its own build.

### 4.5 Applying an update

- "Apply now" stops the keeper for an update and relaunches the same executable path. It is offered only when the build
  on disk differs from the window's and the keeper can stop for an update.
- With automatic updates on, the host installs as soon as a check finds a newer version, and the window relaunches only
  when the host is idle (`hostBusy`; unknown counts as busy) and nothing was typed in a text field for
  `TYPING_QUIET_MS`.
- A window restarts a keeper of another build by itself only when automatic updates are on, the keeper is idle and can
  stop for an update, and the window is newer. Never from a window that already runs the installed version; once per
  window; a failure is never retried in a loop.
