const { readdirSync } = require('node:fs')
const { join } = require('node:path')
const { MINIAPP_CONTRACT, MINIAPP_RUNTIME, HOST, MAP, isHostCode, isTest } = require('./modules.js')

const TEST = '\\.test(-helpers)?\\.[cm]?tsx?$'
const APP_CONTRACT = `^${MINIAPP_CONTRACT}(\\.test)?\\.ts$`
const APP_RUNTIME = `^(?!${MINIAPP_CONTRACT}(\\.test)?\\.ts$)(${MINIAPP_RUNTIME.join('|')})`
const MINIAPPS = '^packages/agent-host/src/miniapps/'
const APP_CALLERS =
  '^packages/agent-host/src/((rpc/)?(sessions|dev-services|adapters|projects|mail|machines|preferences|updates|usage|terminal)/|miniapps/reach/|miniapps/linked/linked-session-miniapps\\.ts$)'
const DEV_TOOLS = '^packages/agent-host/scripts/'
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function exactly(paths) {
  const byFolder = new Map()
  for (const p of paths) {
    const cut = p.lastIndexOf('/') + 1
    byFolder.set(p.slice(0, cut), [...(byFolder.get(p.slice(0, cut)) ?? []), p.slice(cut)])
  }
  return `^(?:${[...byFolder].map(([folder, names]) => `${escape(folder)}(?:${names.map(escape).join('|')})`).join('|')})$`
}

function hostFiles() {
  const root = join(__dirname, '..')
  return ['src', 'app-runtime/src'].flatMap((dir) =>
    readdirSync(join(root, HOST, dir), { recursive: true }).map((f) => `${HOST}${dir}/${String(f).replaceAll('\\', '/')}`).filter(isHostCode),
  )
}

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
      const inside = exactly(within(m.id))
      const doors = m.testDoor
        ? [[map.doorOf(m.id), { pathNot: [inside, TEST, DEV_TOOLS] }], [map.doorOf(m.id, true), { path: TEST, pathNot: [inside, DEV_TOOLS] }]]
        : [[map.doorOf(m.id), { pathNot: [inside, DEV_TOOLS] }]]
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
      rules.push({
        name: m.id === 'base/store' ? 'store-blind-to-modules' : 'base-blind-to-modules',
        comment: `${m.id} is a base layer: it takes no module above it.`,
        severity: severity(map.blind.includes(m.id)),
        from: { path: exactly(filesOf(m.id)), pathNot: TEST },
        to: { path: exactly(up) },
      })
    }
  }
  return rules
}

function noCircular(map) {
  const ports = exactly(map.modules.filter((m) => m.home && !m.open).map((m) => map.doorOf(m.id)[0]))
  return [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true, viaOnly: { pathNot: ports } } },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true, via: { path: ports }, viaOnly: { dependencyTypesNot: ['type-only'] } } },
  ]
}

function remoteThroughLinkPort(map, files) {
  const of = (id) => files.filter((f) => map.moduleOf(f) === id)
  return {
    name: 'remote-through-link-port',
    comment: 'sessions/remote takes the links through links/link-port.ts, and declares its methods with a route.',
    severity: 'error',
    from: { path: exactly(of('sessions/remote')), pathNot: TEST },
    to: { path: exactly(of('base/link')), pathNot: exactly([`${HOST}src/links/link-port.ts`, `${HOST}src/links/routes.ts`, `${HOST}src/rpc/declare.ts`]) },
  }
}

const FEATURES = '^packages/ui/src/features/'
const FEATURES_LOW_TO_HIGH = [
  'approval', 'host-requests', 'machines', 'miniapp-frame', 'miniapp-share', 'tools',
  'files', 'onboarding', 'palette', 'project', 'reports', 'usage',
  'pinned-miniapp',
  'session',
  'grid', 'inbox', 'settings', 'viewer',
  'schedules',
  'git', 'project-view', 'sidebar',
  'assistant', 'evidence',
]

function featuresOneWay(order) {
  const anyOf = (names) => `${FEATURES}(?:${names.join('|')})/`
  const rule = (from, pathNot) => ({
    name: 'features-one-way',
    comment: 'A feature imports only features before it in FEATURES_LOW_TO_HIGH. What both need goes to components, app or the lower one; a new folder takes its place in the list.',
    severity: 'error',
    from,
    to: { path: FEATURES, pathNot },
  })
  return [
    ...order.map((name, i) => rule({ path: anyOf([name]) }, anyOf(order.slice(0, i + 1)))),
    rule({ path: `${FEATURES}([^/]+)/`, pathNot: anyOf(order) }, `${FEATURES}$1/`),
  ]
}

module.exports = {
  forbidden: [
    ...featuresOneWay(FEATURES_LOW_TO_HIGH),
    {
      name: 'below-the-features',
      comment: 'The store, the shared components and the helpers in app know no feature; only the files that put the window together do.',
      severity: 'error',
      from: { path: '^packages/ui/src/(app|components|store)/', pathNot: '^packages/ui/src/app/(App|RightPanel|TopBar|TopBarEnd|memoryProbe|windowListeners)\\.tsx?$' },
      to: { path: FEATURES },
    },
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
          'adapters/codex/centralu-bridge\\.mjs$',
          'adapters/opencode/plugin/index\\.mjs$',
          'agent-host/app-runtime/src/view\\.mjs$',
          'agent-host/app-template/',
          '\\.test-helpers\\.ts$',
        ],
      },
      to: {},
    },
    {
      name: 'host-app-guest-pass',
      comment: 'The host app contract does not lean on the layers that call it (#81, #97).',
      severity: 'error',
      from: { path: APP_CONTRACT },
      to: { path: APP_CALLERS, pathNot: '^packages/agent-host/src/adapters/contract/tool-contract\\.ts$' },
    },
    {
      name: 'host-app-runtime-physics-only',
      comment: 'All the mini app runtime can take from the core is the named physical modules.',
      severity: 'error',
      from: { path: APP_RUNTIME },
      to: {
        path: APP_CALLERS,
        pathNot: ['^packages/agent-host/src/dev-services/(watch|path-guard|kill-tree|grouped-child|data-folder|image-bytes)\\.ts$'],
      },
    },
    {
      name: 'host-core-blind-to-apps',
      comment: 'Nothing outside the mini apps reaches their runtime (#81).',
      severity: 'error',
      from: { path: '^packages/agent-host/src', pathNot: [MINIAPPS, TEST] },
      to: { path: APP_RUNTIME },
    },
    {
      name: 'sessions-blind-to-miniapps',
      comment: 'Session code knows the mini apps only through their front door (#2868).',
      severity: 'error',
      from: { path: '^packages/agent-host/src/(sessions|mail|tools|projects)/', pathNot: [TEST] },
      to: { path: MINIAPPS, pathNot: `${MINIAPPS}(index|port)\\.ts$` },
    },
    {
      name: 'miniapps-used-in-is-a-leaf',
      comment: 'The "Used in" list takes the store and the kernel, never another mini app module or the runtime (#2868).',
      severity: 'error',
      from: { path: `${MINIAPPS}used-in/`, pathNot: [TEST] },
      to: { path: `^packages/agent-host/src/(sessions|mail|tools|rpc|miniapps/(?!used-in/))` },
    },
    {
      name: 'miniapps-rules-take-no-part',
      comment: 'The mini app rules take no other part of the mini apps (#2868).',
      severity: 'error',
      from: { path: `${MINIAPPS}rules/`, pathNot: [TEST] },
      to: { path: `${MINIAPPS}(?!rules/)` },
    },
    {
      name: 'miniapps-broker-is-served',
      comment: 'The broker is created and served by the runtime, and takes the rules and the resources only (#3015).',
      severity: 'error',
      from: { path: `${MINIAPPS}broker/`, pathNot: [TEST] },
      to: { path: `${MINIAPPS}(?!broker/|rules/|resources/port\\.ts$|used-in/port\\.ts$)` },
    },
    {
      name: 'miniapps-runtime-knows-no-user',
      comment: 'The runtime knows neither the views nor who calls it (#3015).',
      severity: 'error',
      from: { path: `${MINIAPPS}runtime/`, pathNot: [TEST] },
      to: { path: `${MINIAPPS}(views|reach|linked|rpc|hooks)/` },
    },
    {
      name: 'miniapps-views-take-no-session',
      comment: 'The views declare the session calls they listen to, and take no session part (#3015).',
      severity: 'error',
      from: { path: `${MINIAPPS}views/`, pathNot: [TEST] },
      to: { path: `${MINIAPPS}(reach|linked|rpc|hooks)/` },
    },
    {
      name: 'miniapps-found-and-process-take-the-rules',
      comment: 'Finding a mini app and running its process take the mini app rules and no other part (#2868).',
      severity: 'error',
      from: { path: `${MINIAPPS}(found|process)/`, pathNot: [TEST] },
      to: { path: MINIAPPS, pathNot: `${MINIAPPS}(rules|$1)/` },
    },
    {
      name: 'miniapps-resources-is-a-leaf',
      comment: 'The readable resources take the kernel, the "Used in" list, and the sources they declare, never the runtime or the sessions (#2868).',
      severity: 'error',
      from: { path: `${MINIAPPS}resources/`, pathNot: [TEST] },
      to: { path: `^packages/agent-host/src/(sessions|projects|mail|tools|dev-services|miniapps/(?!resources/|used-in/))` },
    },
    {
      name: 'miniapps-hooks-reach',
      comment: 'The hooks take the runtime, the "Used in" list and the port the sessions declare, and only the assembly wires them (#2868).',
      severity: 'error',
      from: { path: `${MINIAPPS}hooks/`, pathNot: [TEST] },
      to: { path: `^packages/agent-host/src/(mail|tools|rpc|sessions/(?!port\\.ts$)|miniapps/(?!hooks/|(used-in/)?port\\.ts$))` },
    },
    {
      name: 'only-the-assembly-takes-miniapp-hooks',
      comment: 'Nothing but the assembly wires the hooks to the port (#2868).',
      severity: 'error',
      from: { path: '^packages/agent-host/src/', pathNot: [`${MINIAPPS}hooks/`, '/wire-host\\.ts$', TEST] },
      to: { path: `${MINIAPPS}hooks/` },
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
    {
      name: 'screen-takes-protocol-through-client',
      comment: "ui, platform, core and the apps import the protocol only through '@cc/protocol/client' (packages/protocol/src/client.ts), which leaves out the host-only schemas (#1648); the sidebar draws a layout file through '@cc/protocol/sidebar-layout', and types its named elements from '@cc/protocol/page-names'.",
      severity: 'error',
      from: { path: '^(packages/(ui|platform|core)|apps/[^/]+)/src/', pathNot: ['\.test-helpers\.tsx?$'] },
      to: { path: '^packages/protocol/src/', pathNot: ['^packages/protocol/src/(client|(sidebar-layout|page-names)/index)\.ts$'] },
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
      name: 'inbox-draws-conversations-through-session-components',
      comment: "The Inbox draws a conversation's pieces through the session feature's own components (LastAnswer, CompactHeader, ReplyBox), never the stream, its rows or the composer directly: that would grow a second copy of the conversation screen.",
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
    exclude: {
      path: '(spike|dist|node_modules|src-tauri/(target|gen|resources)|desktop/content-verify|adapters/codex/generated|app-template/runtime|(?<!^packages/agent-host/.*)\\.test\\.tsx?$)',
    },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
}
Object.defineProperty(module.exports, 'moduleRules', { value: moduleRules, enumerable: false })
Object.defineProperty(module.exports, 'remoteThroughLinkPort', { value: remoteThroughLinkPort, enumerable: false })
Object.defineProperty(module.exports, 'noCircular', { value: noCircular, enumerable: false })
