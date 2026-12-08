# Folder structure and package split

A pnpm workspaces monorepo. Package boundary = dependency rule boundary = the unit lint enforces.

## 1. The whole structure

```
centralu/
├─ README.md                    # introduction (for users)
├─ CONTRIBUTING.md              # how to run development, verification, CLA
├─ docs/                        # the spec (product-spec.md) + design documents (this folder)
│  └─ README.md                 # documentation map
├─ package.json                 # workspace root (script hub)
├─ pnpm-workspace.yaml
│
├─ apps/
│  ├─ web/                      # web entry point for development (Vite)
│  │  ├─ index.html
│  │  └─ src/main.tsx           # injects createWebPlatform() — the only place ① that knows an implementation
│  └─ desktop/                  # Tauri entry point
│     ├─ src/main.tsx           # injects createTauriPlatform() — the only place ②
│     ├─ content-verify/        # Rust, no Tauri: verifies and copies signed content (thin shell, #440)
│     └─ src-tauri/             # Rust: supervisor, OS integration
│        ├─ Cargo.toml          # the workspace: this app package, keeper/ and shell/
│        ├─ src/                # the window (Tauri); src/bin/centralu-keeper.rs is the keeper's main;
│        │                      #   src/shell/ installs the shell and starts the keeper through it (macOS)
│        ├─ keeper/             # crate centralu-keeper-core: keeper and host supervisor, no Tauri (#440)
│        │                      #   src/keeper/server/: the control socket (start, host, windows, switch);
│        │                      #   src/keeper/accept.rs: what both accept loops share
│        └─ shell/              # crate centralu-shell: the macOS shell that holds permissions; verifies
│                               #   content, copies it, starts the keeper, exits. Built once per shell
│                               #   version and pinned in packaging/shell/shell.lock (plans/thin-shell.md).
│                               #   A macOS release carries it in Contents/Resources/shell/ and the signed
│                               #   content in Contents/Resources/content/ (scripts/bundle-stage.mts)
│
├─ packages/
│  ├─ protocol/                 # the shared language: event and command schemas (zod, its only dependency), and the small
│  │                            #   helpers both sides use on them (errorMessage, oneLineText, parseCliVersion)
│  │  └─ src/
│  │     ├─ events.ts           # the NormalizedEvent family
│  │     ├─ commands.ts         # request/response RPC (RpcMethods), spread from commands/methods/; re-exports commands/
│  │     ├─ commands/           # the shapes its methods carry: sessions (SessionInfo), projects, files; methods/
│  │     │                      #   holds the methods by concept: sessions, assistant, projects, terminal, apps,
│  │     │                      #   host, settings, mail. Each concept's schemas the host alone parses are in
│  │     │                      #   <concept>.params.ts, the answers a window reads in .results.ts (methodsOf joins
│  │     │                      #   them in <concept>.ts)
│  │     ├─ client.ts           # the entry the UI's bundle takes ('@cc/protocol/client'): index.ts without the schemas only
│  │     │                      #   the host reads (the params of every method, client-frames.ts,
│  │     │                      #   machines-hub.ts). Types of them come through; lint forbids '@cc/protocol' in ui,
│  │     │                      #   platform and core (#1648)
│  │     ├─ entities.ts         # shared types such as SessionState, ApprovalDetail, UpdateStatus: re-exports entities/
│  │     ├─ entities/           # one module per concept: ids, sessions, grid, apps, tools, approvals, usage,
│  │     │                      #   git, errors, updates, preferences
│  │     ├─ envelope.ts         # the WS frames, PROTOCOL_VERSION
│  │     ├─ tolerant.ts         # parseTolerant: how a client reads another build's answer (protocol.md §4)
│  │     ├─ session-state.ts    # the session state machine's rules, run by both core and the host
│  │     ├─ theme.ts  machines.ts  handoff.ts  paths.ts  semver.ts  always-allow.ts  app-*.ts …
│  │     └─ schema/schema.sql   # the store's DDL, in one place (agent-host/store-migrations.md)
│  │
│  ├─ common/                   # pure helpers both the host and the screen run: no IO, no React, no domain, no dependency
│  │  └─ src/                   #   (@cc/common; docs/architecture.md §2)
│  │     ├─ listeners.ts        # createListeners: a set of subscribers, each isolated from the others' failures
│  │     └─ pending-requests.ts # PendingRequests: requests sent and not yet answered, each with its own timeout
│  │
│  ├─ core/                     # pure domain. No IO, no React
│  │  └─ src/
│  │     ├─ session/            # session reducer (the transition rules are protocol's session-state.ts)
│  │     ├─ inbox/              # ordering rules, a mail party's name (all pure functions)
│  │     ├─ grid/               # grid panels, spans and layout
│  │     ├─ git/                # the commit graph's lanes
│  │     ├─ notify/             # which events raise an OS notification
│  │     ├─ clock/              # the clock the label ages read
│  │     ├─ unread/             # read rules (FR-16)
│  │     ├─ approval/           # always-allow rule matching, in-place approval policy
│  │     ├─ machines/           # linked machines: away rows, link errors in words, the version prompt
│  │     └─ usage/              # prompt cache arithmetic: hit rate, a window's name (agent-host/prompt-cache.md)
│  │
│  ├─ platform/                 # the firewall for C1/C2
│  │  └─ src/
│  │     ├─ ports/              # interfaces only, one file per concept (#874). The only subpath ui may import
│  │     │  ├─ agents.ts  projects.ts  fs.ts  git.ts  history.ts  preferences.ts  terminal.ts
│  │     │  ├─ apps.ts  lifecycle.ts  machines.ts  system.ts (+ PlatformCapabilities)  common.ts
│  │     │  └─ index.ts         # the Platform facade
│  │     ├─ engine.ts           # facts about the web engine, so ui never asks (frame drag coordinates)
│  │     ├─ web/                # browser implementation (WS → agent-host; rpc-client.ts)
│  │     ├─ tauri/              # desktop implementation: the web one over the keeper's front door, plus the
│  │     │                      #   shell's invoke/event (notifications, the build bar, switching hosts)
│  │     └─ mock/               # in-memory implementation for tests and stories
│  │                            #   index.ts: MockPlatform composes one module per concept (sessions.ts, apps.ts,
│  │                            #   projects.ts, updates.ts…) and keeps every field tests reach; demo.ts seeds a scene
│  │
│  ├─ ui/                       # the whole React app (except the entry point)
│  │  └─ src/
│  │     ├─ app/                # root component, routing (view switching), PlatformProvider
│  │     ├─ features/           # vertical split by feature (§2 below)
│  │     │  ├─ inbox/  session/  approval/  notices/  sidebar/  grid/  palette/
│  │     │  ├─ git/  files/  viewer/  evidence/  project/
│  │     │  ├─ assistant/     # the Assistant's screen and proposals
│  │     │  ├─ app-frame/  pinned-app/  app-share/   # external apps' views and their sharing
│  │     │  ├─ machines/         # machine tags, adding a folder on a linked machine
│  │     │  └─ usage/  settings/  onboarding/
│  │     ├─ components/         # feature-agnostic shared (Button, Kbd, VirtualList…)
│  │     ├─ store/              # zustand store + selectors (reducers are imported from core)
│  │     │                      #   store.ts builds the one store out of these parts (#428):
│  │     │  └─ state.ts (the types: `AppState` is the intersection of the per-concept types in state/)
│  │     │     state/ (one type per concept: connection, projects, sessions, conversation, layout, grid, layers, notifications, machines, preferences, apps, appViews, navigation, assistant)
│  │     │     historyPages.ts (history pages merged with the screen)
│  │     │     screens.ts (which screen is on)  appKeys.ts (how an app and its views are named)
│  │     │     sessionList.ts (the sessions it holds: host lists merged in, events held for one not yet listed)
│  │     │     apps.ts (external apps: the list, pinned and in-conversation views, their actions)
│  │     │     events/ (`dispatchEvent` in index.ts, one handler file per event family)
│  │     │     projects.ts (projects, their git summary and commands)  patch.ts (helpers for writing state)
│  │     │     sessions/ (a session's actions: focus, send, answers, process, lifecycle, handoff)
│  │     │     connection.ts (attaching to the host, reconnect recovery, the workspace snapshot)
│  │     │     history.ts (reading a conversation's history pages and a launch card's steps)
│  │     │     updates.ts (Centralu's update and the agent CLIs' versions)  machines.ts (linked machines)
│  │     │     assistant.ts (the Assistant and its proposals)
│  │     │     layout.ts (how the window is arranged)  navigation.ts (which screen, back and forward)
│  │     │     selectors.ts (derived state)  inbox.ts (what waits on the person)  names.ts (names the screen shows)
│  │     │     transcript.ts (a conversation's rows)  layers.ts (open layers)  single-flight.ts (one re-read at a time)
│  │     │     retry.ts (the retry ladder)
│  │     │     navHistory.ts  panelLayout.ts  foldGroups.ts  reloadBudget.ts  viewReconnect.ts  app-catalog.ts
│  │     └─ styles/
│  │
│  └─ agent-host/               # the Node process (no browser code)
│     └─ src/                   # each file is in one module (tooling/modules.js, architecture.md §2): a module's home
│        │                      #   folder holds port.ts (the types other modules take), index.ts (those and wire())
│        │                      #   and its inner files; a file not home yet is listed by name until `pnpm module-move`
│        ├─ main.ts             # CLI entry (--port, --token, --db; --standby is refused, #1895), and the start and stop order
│        ├─ assembly.ts         # the one assembly: the modules' wires, called in order
│        ├─ test-host.ts        # the assembly's test builder (testHost())
│        ├─ lifecycle/          # a start's steps, the readiness gate, shutdown and endings
│        ├─ transport/          # WS server, session handshake, the event log
│        ├─ adapters/           # claude/, codex/ + the common adapter contract (contract.ts); each tool's usage
│        │                      #   reader (usage.ts) and the Assistant's MCP server (claude/centralu-mcp.ts,
│        │                      #   codex/centralu-bridge.mjs)
│        │                      #   each tool's index.ts is the adapter, session.ts its session, with the session's
│        │                      #   parts beside it (#850): claude/ session-cards, session-servers, permissions, sdk-query,
│        │                      #   refresh-race, tracked-input, schedule-look;
│        │                      #   codex/ server-requests, thread-servers, child-threads, slash-commands,
│        │                      #   launch-config, thread-open, turns, background-resume. codex/normalize.ts maps notifications, with what it reads beside
│        │                      #   it: items, approvals, thread-settings, token-readings, child-tracker,
│        │                      #   known-notifications. claude/normalize.ts maps messages, one family per file:
│        │                      #   cli-messages, model-messages, turn-ending. contract.ts re-exports contract/: assistant,
│        │                      #   session-apps, process, surface. Shared by both: tool-result, file-changes, images, plan,
│        │                      #   token-usage, tool-titles, retry-activity, session-kit, subagent-steps,
│        │                      #   history-events, background-events (#843); surface-read and surface-drift read and
│        │                      #   compare what a tool offers (#270): each tool's surface.ts fills the contract in, with
│        │                      #   its surface-baseline.ts beside it, and surface-fixtures/ holds the recorded inputs
│        ├─ kernel/             # what every module stands on and none owns, with no state: ids, uuid, json, quoting, session-ref (short ids,
│        │                      #   labels, resolving), find, notice, rpc-error, later (a value made after its reader), time-constants, zip
│        ├─ os/                 # the OS layer the host is given (port.ts `Os`; real.ts on the machine, memory.ts in tests, rules.ts pure):
│        │                      #   processes, kill-tree, process-table, copy, write-file-whole (platform-abstraction.md)
│        ├─ rpc/                # the RPC methods the base layers cannot declare, as a base layer takes no module: declare.ts (one
│        │                      #   method: its rights, route and handler), the window's (window.ts), the host's own (host.ts), the agent
│        │                      #   CLIs' (tools.ts); whole-host.ts the services a host has; a module declares its own in its rpc.ts
│        ├─ sessions/           # the sessions module, built by wire.ts (#428): its ports (port, ports, local-ports), the core (session-core,
│        │                      #   session-processes, session-start, session-events, session-record, session-reads, session-settings,
│        │                      #   session-layout, session-facts), a start (start-agent, agent-start-gates, start-facts, launch-inputs,
│        │                      #   launch-records, levels), turns (turn-wait, turn-answer, turn-inputs, turn-continue, interruptions, sleep),
│        │                      #   host-tenure (restore and stop), merge-checks, tool-registry, session-app-wiring, and what it is handed of
│        │                      #   the other modules (other-modules, module-hosts); its sub-modules, each with port.ts and index.ts: archive/,
│        │                      #   assistant/, cards/, children/, context/, handoff/, remote/ (the linked machines' sessions), worktree/
│        ├─ projects/           # the projects: registry, creation, lookup, find, match, clone, deletion, folder, trust-flow; workspace/ is a
│        │                      #   project's git panel, file tree and file operations (project-files, git-pr)
│        ├─ tools/              # the tools every session's agent is served (agent-host/tool-profiles.md): action-tool (one spec per tool:
│        │                      #   description, schema, help, wrong calls), answer (done, refuse, quote, asked, call), roles (the role
│        │                      #   table), context, runner (the one door), session-tools (what a session's calls run with), start-texts;
│        │                      #   mail-tool, sessions-tool, app-tool, centralu-tool; centralu/ the Assistant's commands, by module
│        ├─ mail/               # the mailbox (#1347, plans/mailbox.md): mailbox.ts (send, read, settle, hold, drain, sweep) over the
│        │                      #   message tables; host-mail.ts wires it with reach, turns, delivery and the tool; person.ts is the
│        │                      #   person's window; frame.ts is the wake frame; mail-sessions and mail-accept what it reads of the sessions;
│        │                      #   across, remote-mail and hub-sender mail between machines
│        ├─ apps/               # the apps: views (view-host, csp, proxy-page, inline-views), the session apps (session-apps, app-access,
│        │                      #   app-sessions, linked-session-apps), a linked machine's apps (linked-apps, apps-across), user-app-adoption
│        │  └─ external/       # external apps (apps/README.md): runtime.ts is the one door (ExternalApps); the parts moved out of it (#850): runtime-types, app-entry, app-lifecycle, app-calls, change-reflector, app-check, app-folders, error-log, app-start-env (an app's start environment and secrets), app-resources (its resources and home view); and placement, folder-walk, discovery, manifest, desk/broker, capabilities, runs, handover, versions
│        ├─ links/              # linked machines' connections (#82): links.ts is the door; one machine's connection, the registry of links,
│        │                      #   the remote client, the router and routes, the tunnel
│        ├─ machines/           # the linked machines as the person manages them: links-registry, linked-machine-life and -ops, machine-flow
│        │                      #   (the Assistant's commands), install and update over ssh (remote-install.mjs runs there), autostart, hub-auto
│        ├─ preferences/        # the person's preferences: ui-preferences, hub-settings, themes, opened-settings, preferences-flow
│        ├─ updates/            # Centralu's update and the agent CLIs' versions: updates, update-apply, update-switches, updates-asked,
│        │                      #   agent-versions, keeper-link
│        ├─ usage/              # token usage: usage-recorder, usage-history, cache-ledger, cache-cost
│        ├─ terminal/           # the terminals and the frequently used commands (#60): terminal, commands, pty-broker, strays
│        ├─ dev-services/       # despite the name, the prod path (agent-host/store-migrations.md): git, fs, store (sqlite),
│        │                      #   the watcher, file search, attachments
│        │  └─ store/           # what `Store` (store.ts) is made of; it opens the file, runs migrations and passes each call on
│        │     ├─ migrations/   # the step list, in files by version range; index.ts holds the rule a new step follows
│        │     ├─ migrate-runner.ts  reader-gate.ts   # what `Store` extends: the runner, the min-reader gate
│        │     ├─ store-keys.ts  # the bookkeeping keys the runner, the gate and vacuum.ts keep in app_settings
│        │     ├─ projects.ts  sessions.ts  grid.ts  messages.ts  handoff-markers.ts  trash.ts (the session archive)
│        │     ├─ settings.ts  permissions.ts  app-runs.ts  child-ownership.ts  linked-machines.ts
│        │     └─ search-index.ts  vacuum.ts   # shared by the steps and the tables above; vacuum.ts also runs an owed VACUUM
│        └─ keeper/             # children-client.ts: asks a beta.48 keeper what it still holds (lifecycle/keeper-held.ts)
│
├─ e2e/                         # Playwright (apps/web + platform/mock combination); perf-memory.mts and seed-store.mts
│                               #   measure against a seeded heavy store (fixtures/heavy-store.ts)
│  └─ ux/                       # task cost in keyboard and mouse operations: `pnpm ux` (ux-metrics.md)
├─ .centralu/apps/              # project apps committed with this repository (apps/what-an-app-is.md "Where apps live"): project-board
└─ tooling/                     # eslint config, dependency-cruiser rules, shared tsconfig
```

## 2. Rules inside ui/features (the vertical split)

Each feature folder holds its screens and what only they use:

```
features/inbox/
├─ Inbox.tsx            # the screen
└─ inboxKeys.ts         # what only this feature uses (here: its keys), tested beside it
```

- A feature imports another feature's file directly (`../grid/drop.js`). There are no barrel files and no lint rule
  on paths between features; what the lint enforces is the layer rule (ui reaches the outside only through
  `@cc/platform`'s ports, [architecture.md](architecture.md) §2).
- If two features want the same logic, that logic **moves down** into core or components. Horizontal dependencies between features are not increased.
- State attached to the screen goes in the store; only component-local state (text being typed etc.) uses useState.

## 3. "Where the code goes", per extension scenario

| What you want to do | What you touch | What you must not touch |
|---|---|---|
| Add an agent tool (Gemini etc.) | `agent-host/adapters/gemini/` + a capability declaration | ui, core (because events are normalised) |
| Add a new kind of event | `protocol/events.ts` → core reducer → the consuming feature | other features |
| Move git from Node to Rust (C2, on hold: [agent-host/store-migrations.md](agent-host/store-migrations.md)) | a git implementation in `platform/tauri/` + `src-tauri` | ports/git.ts (the interface is unchanged), ui |
| Add a new screen | `ui/features/<new>/` | platform, agent-host |
| Change how OS notifications work | the `SystemPort` implementation in `platform/{web,tauri}/index.ts` (when to notify is `core/notify/`; that one window of a machine raises each event is `ui/src/app/notice-claim.ts`, #2168) | ui (it is behind SystemPort) |
| Change session state rules | `core/session/` (+ transition table tests) | if statements in ui — there should not have been any |

## 4. Why a monorepo (and why this size)

- ui and agent-host have to share protocol **as the same types** — in separate repos version drift starts immediately.
- 5 packages is not too much for solo development: each boundary gets build isolation through tsconfig `references` and becomes the unit for lint rules. Split the same thing into folders under one src/ instead and the boundaries become convention, and convention collapses in front of a deadline.
- A build assistant like Turborepo is **not added now** — pnpm scripts are enough at this scale. Add it when the build gets slow (YAGNI).
