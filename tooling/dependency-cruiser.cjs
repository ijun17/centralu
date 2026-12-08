/** Forbids circular dependencies, plus a second line of defense for the layer rules (docs/architecture.md §6). */
const { readdirSync } = require('node:fs')
const { join } = require('node:path')
const { HOST, MAP, isHostCode, isTest } = require('./modules.js')

const TEST = '\\.test(-helpers)?\\.[cm]?tsx?$'
/**
 * The app rules below are keyed to where the files are going (M11 moves the session side of apps into apps/): the contract,
 * the external app runtime's folder, and the layers that call them, among them the session side of apps by its file names
 * at its home in apps/, so a file keeps its verdict before and after its move
 */
const APP_CONTRACT = '^packages/agent-host/src/apps/contract(\\.test)?\\.ts$'
const APP_RUNTIME = '^packages/agent-host/src/apps/external/'
// One pattern, not a list: tooling/module-move.ts judges each pattern of a rule on its own
const APP_CALLERS =
  '^packages/agent-host/src/((rpc/)?(sessions|dev-services|adapters|projects|mail)/|apps/(app-access|app-call-bounds|app-lookup|app-results|app-sessions|app-upkeep-flow|linked-session-apps|session-apps)(\\.test|\\.test-helpers)?\\.ts$)'
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** One pattern for exactly these paths, grouped by folder (one long alternation makes the cruise three times slower) */
function exactly(paths) {
  const byFolder = new Map()
  for (const p of paths) {
    const cut = p.lastIndexOf('/') + 1
    byFolder.set(p.slice(0, cut), [...(byFolder.get(p.slice(0, cut)) ?? []), p.slice(cut)])
  }
  return `^(?:${[...byFolder].map(([folder, names]) => `${escape(folder)}(?:${names.map(escape).join('|')})`).join('|')})$`
}

/** The host's code files, from the repository root, as dependency-cruiser names them */
function hostFiles() {
  const root = join(__dirname, '..')
  return ['src', 'app-runtime/src'].flatMap((dir) =>
    readdirSync(join(root, HOST, dir), { recursive: true }).map((f) => `${HOST}${dir}/${String(f).replaceAll('\\', '/')}`).filter(isHostCode),
  )
}

/**
 * The module rules (docs/architecture.md §2), made from a module map and the files it places. Each is a warning until its
 * module is on the map's `strict` list (front door, siblings, store) or `blind` list (a base module's reach up).
 */
function moduleRules(map, files) {
  const own = new Map()
  for (const f of files) {
    const id = map.moduleOf(f)
    if (id) own.set(id, [...(own.get(id) ?? []), f])
  }
  const filesOf = (id) => own.get(id) ?? []
  const within = (id) => map.modules.filter((m) => m.id === id || m.id.startsWith(`${id}/`)).flatMap((m) => filesOf(m.id))
  const severity = (listed) => (listed ? 'error' : 'warn')
  const up = map.modules.filter((m) => !m.base).flatMap((m) => filesOf(m.id).filter((f) => !isTest(f)))
  const rules = []
  for (const m of map.modules.filter((x) => filesOf(x.id).length > 0)) {
    const strict = severity(map.strict.includes(m.id))
    if (!m.open) {
      const inside = exactly([...within(m.id), ...(m.builtBy ?? []).map((p) => HOST + p)])
      const doors = m.testDoor ? [[map.doorOf(m.id), { pathNot: [inside, TEST] }], [map.doorOf(m.id, true), { path: TEST, pathNot: inside }]] : [[map.doorOf(m.id), { pathNot: inside }]]
      for (const [door, from] of doors) {
        rules.push({
          name: 'module-front-door',
          comment: `Another module takes ${m.id} through its front door only: its port.ts and index.ts.`,
          severity: strict,
          from,
          to: { path: exactly(filesOf(m.id)), ...(door.length > 0 ? { pathNot: exactly(door) } : {}) },
        })
      }
    }
    const parent = map.parentOf(m.id)
    const siblings = map.modules.filter((x) => x.id !== m.id && parent !== null && map.parentOf(x.id) === parent).flatMap((x) => within(x.id))
    if (siblings.length > 0) {
      rules.push({ name: 'sub-module-siblings', comment: `A sibling reaches ${m.id} through ${parent} only.`, severity: strict, from: { path: exactly(siblings) }, to: { path: exactly(filesOf(m.id)) } })
    }
    if (!m.base && m.id !== 'assembly') {
      rules.push({
        name: 'store-through-repositories',
        comment: `${m.id} takes the store as the interfaces it is handed (types), never its code.`,
        severity: strict,
        from: { path: exactly(within(m.id)), pathNot: TEST },
        to: { path: exactly(filesOf('base/store')), dependencyTypesNot: ['type-only'] },
      })
    }
    if (m.base) {
      const rule = { name: m.id === 'base/store' ? 'store-blind-to-modules' : 'base-blind-to-modules', comment: `${m.id} is a base layer: it takes no module above it.`, from: { path: exactly(filesOf(m.id)), pathNot: TEST } }
      const blind = map.blind.find((b) => (typeof b === 'string' ? b : b.id) === m.id)
      if (typeof blind !== 'object') rules.push({ ...rule, severity: severity(blind !== undefined), to: { path: exactly(up) } })
      else {
        const into = map.modules.filter((x) => blind.to.some((t) => x.id === t || x.id.startsWith(`${t}/`))).flatMap((x) => filesOf(x.id).filter((f) => !isTest(f)))
        rules.push({ ...rule, severity: 'error', to: { path: exactly(into) } }, { ...rule, severity: 'warn', to: { path: exactly(up), pathNot: exactly(into) } })
      }
    }
  }
  return rules
}

/**
 * Cycles between files. Each module's port.ts is a node of its own (docs/architecture.md §2), so a cycle through one is
 * skipped; one whose imports are all values runs when its files load, and is refused through a port too. The cruiser judges a
 * cycle's steps one condition at a time, so the skip cannot ask that the step into the port be the type-only one: a cycle
 * through a port with any type-only step is skipped (dependency-cruiser.test.ts holds the three cases)
 */
function noCircular(map) {
  const ports = exactly(map.modules.filter((m) => m.home && !m.open).map((m) => map.doorOf(m.id)[0]))
  return [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true, viaOnly: { pathNot: ports } } },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true, via: { path: ports }, viaOnly: { dependencyTypesNot: ['type-only'] } } },
  ]
}

/**
 * sessions/remote reaches the links through their port only (links/link-port.ts): an act through the router's rewrite, a read
 * in a machine's terms. Its declaration names a route (links/routes.ts), as every module's does
 */
function remoteThroughLinkPort(map, files) {
  const of = (id) => files.filter((f) => map.moduleOf(f) === id)
  return {
    name: 'remote-through-link-port',
    comment: 'sessions/remote takes the links through links/link-port.ts only.',
    severity: 'error',
    from: { path: exactly(of('sessions/remote')), pathNot: TEST },
    to: { path: exactly(of('base/link')), pathNot: exactly([`${HOST}src/links/link-port.ts`, `${HOST}src/links/routes.ts`]) },
  }
}

module.exports = {
  forbidden: [
    ...moduleRules(MAP, hostFiles()),
    remoteThroughLinkPort(MAP, hostFiles()),
    ...noCircular(MAP),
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
      // A layer's RPC declarations are that layer's, in rpc/ or at its module's home. Except the tool contract, which the adapters own
      // and the app contract names (adapters/contract/tool-contract.ts)
      from: { path: APP_CONTRACT },
      to: { path: APP_CALLERS, pathNot: '^packages/agent-host/src/adapters/contract/tool-contract\\.ts$' },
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
      from: { path: APP_RUNTIME },
      to: {
        path: APP_CALLERS,
        pathNot: ['^packages/agent-host/src/dev-services/(watch|path-guard|kill-tree|grouped-child|data-folder)\\.ts$'],
      },
    },
    {
      name: 'host-core-blind-to-apps',
      comment: 'All the host core can take from the external app runtime is its door (#81, M4 A).',
      severity: 'error',
      from: { path: '^packages/agent-host/src', pathNot: [APP_RUNTIME, APP_CONTRACT, TEST] },
      // external/runtime.ts is the **one and only door** the external app runtime opens into
      // the core — discovery, processes and brokering behind it are unknown to the core. The contract is the core's to take;
      // the rest of apps is reached through its module's front door (module-front-door)
      to: { path: APP_RUNTIME, pathNot: ['^packages/agent-host/src/apps/external/runtime\\.ts$'] },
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
      from: { path: '^(packages|apps)/', pathNot: [TEST] },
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
      // signed test fixtures, read as bytes. The host's tests are read: they keep to the module rules as its code does.
      path: '(spike|dist|node_modules|src-tauri/(target|gen|resources)|desktop/content-verify|adapters/codex/generated|app-template/runtime|(?<!^packages/agent-host/.*)\\.test\\.tsx?$)',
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
// For the rules' tests, out of the copy dependency-cruiser clones (a function cannot be cloned)
Object.defineProperty(module.exports, 'moduleRules', { value: moduleRules, enumerable: false })
Object.defineProperty(module.exports, 'remoteThroughLinkPort', { value: remoteThroughLinkPort, enumerable: false })
Object.defineProperty(module.exports, 'noCircular', { value: noCircular, enumerable: false })
