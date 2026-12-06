/** Forbids circular dependencies, plus a second line of defense for the layer rules (docs/architecture.md §6). */
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'no-orphans',
      comment: 'A file nobody uses gets deleted. The only exception is something used in a way other than an import.',
      severity: 'error',
      from: {
        orphan: true,
        pathNot: [
          '\\.d\\.[cm]?ts$',
          'index\\.ts$',
          'main\\.tsx?$',
          // The bridge codex launches **directly** with `node <path>`. Having no import is
          // normal — the path is found at runtime by bridge-path.ts and copied into the bundle
          // by bundle.mjs.
          'adapters/codex/centralu-bridge\\.mjs$',
          // The screen-side entry point of the app runtime — esbuild bundles it out to the app
          // template's runtime/mcp-app.js (build-app-runtime.mjs).
          'agent-host/app-runtime/src/view\\.mjs$',
          // Files in the app template are used **by being copied into an app folder**
          // (app-template.test-helpers.ts in tests). Nothing imports them from inside the template itself.
          'agent-host/app-template/',
          // Shared by test files only, which this cruise leaves out (doNotFollow below); one with no imports of its own
          // looks unused from here
          '\\.test-helpers\\.ts$',
        ],
      },
      to: {},
    },
    /*
     * The app layer (#81): isolation here means not "complete" but **one-directional**, and that
     * direction is enforced here rather than left to convention. The UI half of these rules went
     * with the built-in app framework (`packages/ui/src/apps/`, removed in #97); what stays is the
     * host's: the contract and the external app runtime do not lean on the layers that call them.
     */
    {
      name: 'host-app-guest-pass',
      comment: 'The host app contract does not lean on the layers that call it (#81, #97).',
      severity: 'error',
      // The exception where contract.ts borrowed types from the Assistant disappeared in
      // #97 — those types are now defined by contract.ts, and the Assistant takes them from
      // there instead. The built-in apps this rule was written for (control) are gone too; the
      // contract it still guards is the one the adapters and the runtime share.
      from: { path: '^packages/agent-host/src/apps/', pathNot: ['^packages/agent-host/src/apps/external/'] },
      to: { path: '^packages/agent-host/src/(sessions|dev-services|adapters)/' },
    },
    /*
     * The external app runtime (M4 A) is not a guest but **the layer that carries guests**, so
     * one rule differs. Since external apps are folders and processes, the runtime has to keep
     * a few of the same OS promises the terminal and the command runner already keep: watching
     * a folder (watch), a path that never leaks outside its root (path-guard), and a shutdown
     * that finishes off descendants too (kill-tree), and a child started as the root of such a
     * tree with what it leaves swept (grouped-child, shared with the agent CLIs, #428), and removing
     * a folder that a Windows process may still hold for a moment (data-folder: retries, and
     * logs instead of throwing, #975).
     * Building two copies of those would repeat the same accident as having two versions of
     * "how do we kill a tree".
     *
     * So what is allowed is **narrowed by name** — only physical modules with no product
     * meaning. Sessions and adapters are still forbidden (a session is one caller of the
     * runtime, #97). The store is forbidden too: the runtime declares what it needs as
     * `ExternalAppsDeps` and the host fills it in.
     */
    {
      name: 'host-app-runtime-physics-only',
      comment: 'All the external app runtime can take from the core is the named physical modules (M4 A).',
      severity: 'error',
      from: { path: '^packages/agent-host/src/apps/external/' },
      to: {
        path: '^packages/agent-host/src/(sessions|dev-services|adapters)/',
        pathNot: ['^packages/agent-host/src/dev-services/(watch|path-guard|kill-tree|grouped-child|data-folder)\\.ts$'],
      },
    },
    {
      name: 'host-core-blind-to-apps',
      comment: 'All the host core can take from apps is the contract and the external app runtime\'s door (#81, M4 A).',
      severity: 'error',
      from: { path: '^packages/agent-host/src', pathNot: ['^packages/agent-host/src/apps/'] },
      // external/runtime.ts is the **one and only door** the external app runtime opens into
      // the core — discovery, processes and brokering behind it are unknown to the core.
      to: {
        path: '^packages/agent-host/src/apps/',
        pathNot: ['^packages/agent-host/src/apps/contract\\.ts$', '^packages/agent-host/src/apps/external/runtime\\.ts$'],
      },
    },
    {
      name: 'core-no-io',
      comment: 'core is a pure domain — no IO.',
      severity: 'error',
      from: { path: '^packages/core/src' },
      to: { path: '^(packages/(agent-host|ui|platform)/src|node_modules/(ws|better-sqlite3|react))' },
    },
    {
      name: 'ui-no-platform-impl',
      comment: 'ui takes only ports — no implementations.',
      severity: 'error',
      from: { path: '^packages/ui/src' },
      to: { path: '^packages/platform/src/(web|tauri|mock)' },
    },
    {
      name: 'host-no-frontend',
      comment: 'agent-host shares only protocol and common.',
      severity: 'error',
      from: { path: '^packages/agent-host/src' },
      to: { path: '^packages/(ui|core|platform)/src' },
    },
    /*
     * What the screen bundles reaches the protocol through packages/protocol/src/client.ts alone (#1648): every schema in a module
     * it reaches is in the JS bundle, so the whole entry, a module that only the host reads, or a relative path into the package
     * puts them back. Here the specifier is resolved, so an alias, a relative path and a re-export are all the file they name.
     * guard/import-boundary says the same in lint, with its message; the built bundle is checked for it as well (tooling/styles.test.ts).
     * A new host-only method stays out by being in a <concept>.params.ts, which client.ts does not reach (client.test.ts).
     */
    {
      name: 'screen-takes-protocol-through-client',
      comment: "ui, platform, core and the apps import the protocol only through '@cc/protocol/client' (packages/protocol/src/client.ts), which leaves out the host-only schemas (#1648).",
      severity: 'error',
      from: { path: '^(packages/(ui|platform|core)|apps/[^/]+)/src/', pathNot: ['\.test-helpers\.tsx?$'] },
      to: { path: '^packages/protocol/src/', pathNot: ['^packages/protocol/src/client\.ts$'] },
    },
    {
      name: 'no-test-helpers-in-shipped-code',
      comment: 'A *.test-helpers file is for tests; shipped code that imports one carries its imports (the whole protocol, for one) into the bundle (#1648).',
      severity: 'error',
      from: { path: '^(packages|apps)/', pathNot: ['\.test-helpers\.tsx?$'] },
      to: { path: '\.test-helpers\.tsx?$' },
    },
    {
      name: 'design-gallery-stays-out',
      comment: 'The design gallery (/design.html: apps/web/src/design and the *.gallery.tsx entries beside the components) is dev only: the product imports none of it, so none of it reaches a build.',
      severity: 'error',
      from: { path: '^(packages|apps)/', pathNot: ['^apps/web/src/design/', '\\.gallery\\.tsx$'] },
      to: { path: ['^apps/web/src/design/', '\\.gallery\\.tsx$'] },
    },
    {
      name: 'gallery-entries-take-the-gallery-only',
      comment: 'A *.gallery.tsx entry takes its component and the gallery (apps/web/src/design) and nothing else of an app.',
      severity: 'error',
      from: { path: '\\.gallery\\.tsx$' },
      to: { path: '^apps/', pathNot: ['^apps/web/src/design/'] },
    },
    {
      name: 'inbox-shows-a-conversation-through-session-pane',
      comment: 'The Inbox shows a conversation through SessionPane (features/session/SessionView.tsx) only: taking the stream, its rows or the composer directly would grow a second copy of the conversation screen.',
      severity: 'error',
      from: { path: '^packages/ui/src/features/inbox/' },
      to: { path: '^packages/ui/src/features/session/(chat-stream/|chat-rows/|Composer)' },
    },
    {
      name: 'common-is-leaf',
      comment: 'common holds the pure helpers both sides of the process run: it depends on no other package, so the host, the screen and core can all take it without a cycle.',
      severity: 'error',
      from: { path: '^packages/common/src' },
      to: { path: '^packages/(?!common)' },
    },
    {
      name: 'protocol-is-leaf',
      comment: 'protocol has zero dependencies (except zod).',
      severity: 'error',
      from: { path: '^packages/protocol/src' },
      to: { path: '^packages/(?!protocol)' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // src-tauri/target and resources are Rust and bundle build output, so they are not parsed
    // (introduced in M2).
    exclude: {
      // app-template/runtime: a minified build artifact with nothing worth reading
      // (scripts/build-app-runtime.mjs). content-verify: a Rust crate whose only scripts are
      // signed test fixtures, read as bytes.
      path: '(spike|dist|node_modules|src-tauri/(target|gen|resources)|desktop/content-verify|adapters/codex/generated|app-template/runtime|\\.test\\.tsx?$)',
    },
    tsConfig: { fileName: 'tsconfig.json' },
    /*
     * A type-only import (`import type`) counts as a dependency too.
     * Without this, a file that only exports types (adapters/contract.ts) gets flagged as "a
     * file nobody uses" — when in reality six places use it. Once false warnings mix in, the
     * warnings stop being read.
     */
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
}
