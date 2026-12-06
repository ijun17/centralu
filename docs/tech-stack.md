# Tech stack — library choices and the reasoning

The selection criteria are the product spec §7.1 (lightness) and the architecture's axes of change: **small runtime overhead, sitting in a replaceable position, actively maintained.** No "add it and see" dependencies — adding one requires adding a row to this document.

## 1. Front end (packages/ui, apps/web)

| Area | Choice | Reasoning | Alternatives rejected |
|---|---|---|---|
| Framework | **React 19 + TypeScript** | Settled in spec v0.4. Friendly to agent-driven development | SolidJS/Svelte (closed out in v0.4) |
| Build | **Vite** | The key tool for web dev mode, compatible with the official Tauri template | — |
| State | **zustand** | ~1KB, no boilerplate, subscribable from outside React (essential for event stream → store), selector-based re-render control | Redux Toolkit (heavy, too much ceremony), Jotai (unsuited to applying an event stream) |
| List virtualisation | **@tanstack/react-virtual** | Needed by the conversation stream, file tree and inbox alike (§7.1 60fps) | react-window (weak support for dynamic heights) |
| Markdown | **react-markdown** (remark) | Safe partial parsing mid-stream, plugin ecosystem | Parsing it ourselves (out of scope) |
| Code highlighting | **Shiki** (lazy-loaded, web worker) | Best accuracy; loading deferred until a code block appears | highlight.js (quality), Prism (maintenance) |
| Code viewer/diff | **CodeMirror 6** (read-only + merge view) | 1/10 the size of Monaco, virtual scrolling for large files built in, diff view officially supported | Monaco (several MB, the whole editor comes along — we only need a viewer) |
| Styling | **Tailwind CSS v4** | 0 runtime, easy to tokenise a dark theme | The CSS-in-JS family (runtime cost) |
| Headless UI | **Radix UI** (dialog, dropdown, tooltip only) | Accessibility and focus management for free, install only the primitives needed | A full component kit (design lock-in) |
| Icons | **lucide-react** | Fully tree-shakeable | — |
| Date/time | **the Intl API directly** + a small helper written here | No library needed at the level of "waiting 3 minutes" | dayjs/date-fns (unnecessary dependency) |
| WS client | **native WebSocket** + a reconnection wrapper written here (~50 lines) | The requirement is simple (reconnect + backoff + token), fewer dependencies | socket.io (protocol overhead) |

**Colour tokens.** (Themes, which set these tokens, are in [themes.md](themes.md).) Every colour the UI paints is a token in the `@theme` block of
`packages/ui/src/styles/index.css`, named by its role rather than its look (#312): surfaces
(`surface-floor`, `surface-side`, `surface-raised`, `surface-selected`, `surface-hover`,
`surface-deck`, `surface-reading`), lines (`line`, `line-strong`), ink (`ink-signal`, `ink`,
`ink-muted`, `ink-faint`), `diff-*`, `danger`, and the effects (`focus`, `selection`, the scrollbar,
scrims, shadows, keycap, `term-*`). The old brightness names (`void`, `chalk`,
`beacon`…) would read backwards in a light theme. The block is plain `@theme`, not `inline`, so
utilities read `var(--color-…)` at run time and a theme can switch by changing variables alone; for
the same reason shadows are used as `shadow-(--shadow-modal)`, since Tailwind copies a theme
shadow's value into the `shadow-modal` utility. xterm takes its colours and font (the code font,
`--font-mono`) from the same variables when a terminal opens, and again on every theme or font change
(`components/terminalTheme.ts`). A restyling that must not move a
pixel is checked with `e2e/style-snapshot.spec.ts`, which records every element's computed colours
on the demo scenes before and after (`scripts/style-snapshot-diff.mjs` compares the two).

**Type, line height and radius scales.** The same block holds five text sizes (`text-2xs` 10px,
`text-xs` 11px, `text-sm` 12px, `text-md` 13px, `text-display` 19px), three line heights
(`leading-tight` 1.3, `leading-body` 1.65, `leading-code` 1.5) and six radii (`rounded-sm` 3px,
`rounded-md` 4px, `rounded-lg` 8px, `rounded-field` 10px, `rounded-bubble` 14px, `rounded-full`; what
takes which is in [design-system.md](design-system.md#2-shape-the-corner-scale)), with Tailwind's own scales cleared so nothing
else can be named. Sizes define no paired line height, so a size utility leaves the inherited line
height alone. Views with fixed rows (the code viewer, the diff, the commit graph) keep their row
heights in pixels next to the code that depends on them. the lint rules `guard/ui-type-scale` and `guard/ui-radius-scale` (`tooling/eslint-guards.js`) fail on an
arbitrary size or line height outside a short list of exceptions, and on a corner written as a number
outside the shared components, with a list of sites that can only shrink.

**Shared looks.** A framed button, a pick-one toggle, a small uppercase label, a capsule, a framed
text field, a menu, a popover and a card surface are components in `packages/ui/src/components/`: `Button` (primary, secondary, quiet,
subtle, danger, ghost; xs, sm, md), `Segmented` (a radio group with the arrow keys of one), `Badge`,
`Pill`, `TextInput` / `TextField`, `Menu`, `Popover` and `Surface`. They used to be class strings copied from screen to screen,
and the copies drifted in padding, hover and the disabled fade. the lint rule
`guard/hand-made-looks` fails when a component outside that folder draws one of these looks by hand (the patterns are in
`tooling/eslint-guards-ts.js`); its list of sites not moved yet can only shrink.

## 2. Schema and validation (packages/protocol)

| Area | Choice | Reasoning |
|---|---|---|
| Schema | **zod v4** | Type inference = runtime validation, single source. Validated only at the boundary (WS receipt, invoke response) to control the cost |

## 3. Agent Host (packages/agent-host — Node 22.14+)

| Area | Choice | Reasoning | Alternatives rejected |
|---|---|---|---|
| Claude integration | **@anthropic-ai/claude-agent-sdk** | Settled in the spec. Streaming, resume, canUseTool | PTY wrapping (rejected in the spec) |
| Codex integration | **a JSON-RPC client written here** (child_process + stdio) | `codex app-server` is thin JSON-RPC — easier to handle version changes (C4) than depending on an SDK | Third-party wrappers (unclear maintenance) |
| WS server | **ws** | The de facto standard, sufficient on its own | Fastify etc. (no HTTP server needed) |
| store | **better-sqlite3**, in dev and in the app alike (the bundle ships its native addon) | The synchronous API is the simplest and fastest at this scale; one store in the host means one implementation and one migration runner | node:sqlite (still experimental) |
| git | **a git CLI spawn wrapper written here** (parsing `--porcelain=v2`), started by the host through the OS layer (`dev-services/git-exec.ts`), in dev and in the app alike | The CLI is kept: a move to git2 would need a measurement showing git is a bottleneck first, so nothing plans it now | simple-git (a dependency for what a thin wrapper does) |
| File watcher | Node's **`fs.watch`**, through the OS layer (`os/real.ts`), in dev and in the app alike | No dependency; tests use the in-memory OS layer's watch | chokidar (a dependency for what `fs.watch` does) |
| MCP server | **@modelcontextprotocol/sdk** | The official SDK, for the Assistant (FR-11) | Writing one (the cost of tracking the spec) |

## 4. The Tauri side (apps/desktop/src-tauri — after M1)

| Area | Choice | Reasoning |
|---|---|---|
| Shell | **Tauri 2.x** | Settled in the spec |
| OS integration | tauri-plugin-notification / global-shortcut / dialog / opener | Official plugins first, write as little as possible |

## 5. Development tools

| Area | Choice | Reasoning |
|---|---|---|
| Monorepo | **pnpm workspaces** (alone) | Turbo/Nx unnecessary at this scale — when it gets slow, then |
| Testing | **Vitest** | Shares configuration with Vite; core/protocol/adapter contract tests |
| E2E | **Playwright** | Test web dev mode directly as the target |
| Lint | **ESLint (flat) + eslint-plugin-boundaries** | Enforce the layer rules by machine (architecture §2) — this is why it is ESLint and not Biome |
| Format | **Prettier** | To end the argument |
| Dependency graph verification | **dependency-cruiser** (CI) | A second line of defence on inter-package rules that boundaries cannot catch |

## 6. The forbidden list (to add one, you have to win on reasoning in this document)

- **Anything in the Electron family** — violates the premise of the spec
- **Monaco** — size. We do not put an editor in a viewer
- **moment/dayjs/date-fns** — Intl is enough
- **axios** — fetch is forbidden in the UI, let alone this
- **Redux + its middleware ecosystem** — zustand is enough, size and ceremony cost
- **CSS-in-JS runtimes** (emotion, styled-components) — violates §7.1
- **ORMs** (Prisma, Drizzle) — with 6 tables, a SQL file is enough for migrations
