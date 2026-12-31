import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { cruise, type ICruiseResult, type IForbiddenRuleType } from 'dependency-cruiser'
import { afterEach, describe, expect, it } from 'vitest'
import config from './dependency-cruiser.cjs'
import { HOST, MAP, moduleMap, type Module } from './modules.js'
import { moduleCycles, readCruise } from './module-graph.js'
import { virtualFileLinter } from './eslint-virtual.test-helpers.js'

const { moduleRules, noCircular, remoteThroughLinkPort }: typeof config = createRequire(import.meta.url)('./dependency-cruiser.cjs')
let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function cruiseTree(files: Record<string, string>, forbidden: (paths: string[]) => IForbiddenRuleType[]): Promise<ICruiseResult> {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'cruise-')))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  const { output } = await cruise([Object.keys(files)[0]!.split('/')[0]!], { ruleSet: { forbidden: forbidden(Object.keys(files)) }, baseDir: dir, validate: true, tsPreCompilationDeps: true })
  if (typeof output === 'string') throw new Error('expected a result object')
  return output
}

async function orphans(files: Record<string, string>): Promise<{ from: string; severity: string }[]> {
  const output = await cruiseTree(Object.fromEntries(Object.entries(files).map(([name, text]) => [`src/${name}`, text])), () => config.forbidden.filter((r) => r.name === 'no-orphans'))
  return output.summary.violations.map((v) => ({ from: v.from, severity: v.rule.severity }))
}

describe('no-orphans', () => {
  it('lets declaration files of every module kind stand beside their source', async () => {
    expect(await orphans({ 'a.d.ts': 'export {}', 'b.d.mts': 'export {}', 'c.d.cts': 'export {}' })).toEqual([])
  })

  it('still names a real orphan, as an error', async () => {
    expect(await orphans({ 'lonely.mts': 'export const x = 1', 'b.d.mts': 'export {}' })).toEqual([{ from: 'src/lonely.mts', severity: 'error' }])
  })
})

describe('the features of the window', () => {
  const ui = 'packages/ui/src/'
  async function refused(from: string, to: string): Promise<string[]> {
    const target = posix.relative(posix.dirname(from), to)
    const files = { [`${ui}${from}.ts`]: `import { v } from '${target.startsWith('.') ? target : `./${target}`}'\nexport const w = v\n`, [`${ui}${to}.ts`]: 'export const v = 1\n' }
    const output = await cruiseTree(files, () => config.forbidden.filter((r) => r.name === 'features-one-way' || r.name === 'below-the-features'))
    return output.summary.violations.map((v) => v.rule.name)
  }

  it.each([
    ['sidebar', 'session'],
    ['project-view', 'project'],
    ['evidence', 'approval'],
  ])('lets %s import %s, and not the other way', async (high, low) => {
    expect(await refused(`features/${high}/a`, `features/${low}/b`)).toEqual([])
    expect(await refused(`features/${low}/b`, `features/${high}/a`)).toEqual(['features-one-way'])
  })

  it('refuses a folder missing from the list as soon as it and another feature meet, and leaves its own files alone', async () => {
    expect(await refused('features/new-one/a', 'features/approval/b')).toEqual(['features-one-way'])
    expect(await refused('features/evidence/a', 'features/new-one/b')).toEqual(['features-one-way'])
    expect(await refused('features/new-one/a', 'features/new-one/rows/b')).toEqual([])
  })

  it.each(['store', 'components', 'app'])('lets a feature import %s, and not the other way', async (below) => {
    expect(await refused('features/approval/a', `${below}/b`)).toEqual([])
    expect(await refused(`${below}/b`, 'features/approval/a')).toEqual(['below-the-features'])
  })
})

const MODULES: Module[] = [
  { id: 'base/store', base: true, open: true, home: 'src/store/' },
  { id: 'base/os', base: true, open: true, home: 'src/os/' },
  { id: 'a', home: 'src/a/' },
  { id: 'a/x', home: 'src/a/x/' },
  { id: 'a/y', home: 'src/a/y/' },
  { id: 'b', home: 'src/b/', files: ['src/b-loose.ts'] },
  { id: 'assembly', testDoor: ['src/builder.ts'], files: ['src/builder.ts', 'src/main.ts'] },
]
const h = (path: string) => `${HOST}${path}`
const leaf = 'export const v = 1\n'

async function findings(importer: string, imports: string[], { strict = [] as string[], blind = [] as string[], typeOnly = false } = {}): Promise<string[]> {
  const targets = ['src/a/inner.ts', 'src/a/port.ts', 'src/a/index.ts', 'src/a/x/f.ts', 'src/a/y/g.ts', 'src/a/y/port.ts', 'src/b/inner.ts', 'src/store/s.ts', 'src/os/o.ts', 'src/builder.ts', 'src/main.ts']
  const files: Record<string, string> = Object.fromEntries(targets.map((t) => [h(t), leaf]))
  const rel = (to: string) => {
    const r = posix.relative(posix.dirname(importer), to).replace(/\.ts$/, '')
    return r.startsWith('.') ? r : `./${r}`
  }
  files[h(importer)] = imports.map((to, i) => (typeOnly ? `import type { v as v${i} } from '${rel(to)}'\n` : `import { v as v${i} } from '${rel(to)}'\n`)).join('') + leaf
  const map = moduleMap({ modules: MODULES, strict, blind })
  const output = await cruiseTree(files, (paths) => moduleRules(map, paths))
  return output.summary.violations.map((v) => `${v.rule.name} ${v.rule.severity} ${v.from.slice(HOST.length)} -> ${v.to.slice(HOST.length)}`)
}

describe('module-front-door', () => {
  it("refuses another module's inner file, as a warning until the module is strict", async () => {
    expect(await findings('src/b/inner2.ts', ['src/a/inner.ts'])).toEqual(['module-front-door warn src/b/inner2.ts -> src/a/inner.ts'])
    expect(await findings('src/b/inner2.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual(['module-front-door error src/b/inner2.ts -> src/a/inner.ts'])
  })

  it('lets another module through the port and the index, and a module and its sub-modules into its own files', async () => {
    expect(await findings('src/b-loose.ts', ['src/a/port.ts', 'src/a/index.ts'], { strict: ['a'] })).toEqual([])
    expect(await findings('src/a/x/g.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual([])
  })

  it("refuses a test outside the module the module's inside, and lets the module's own test in", async () => {
    expect(await findings('src/b/inner.test.ts', ['src/a/inner.ts'])).toEqual(['module-front-door warn src/b/inner.test.ts -> src/a/inner.ts'])
    expect(await findings('src/a/inner.test.ts', ['src/a/inner.ts'])).toEqual([])
  })

  it("lets a test take the assembly through its test builder only, and shipped code not even that", async () => {
    expect(await findings('src/b/whole.test.ts', ['src/builder.ts'])).toEqual([])
    expect(await findings('src/b/whole.test.ts', ['src/main.ts'])).toEqual(['module-front-door warn src/b/whole.test.ts -> src/main.ts'])
    expect(await findings('src/b/inner2.ts', ['src/builder.ts'])).toEqual(['module-front-door warn src/b/inner2.ts -> src/builder.ts'])
  })

  it('refuses the assembly a reach inside a module: it builds each through its door', async () => {
    expect(await findings('src/main.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual(['module-front-door error src/main.ts -> src/a/inner.ts'])
    expect(await findings('src/builder.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual(['module-front-door error src/builder.ts -> src/a/inner.ts'])
  })

  it("lets the dev tools take a module's inner file: they never ship", async () => {
    expect(await findings('scripts/tool.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual([])
    expect(await findings('scripts/tool.test.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual([])
    expect(await findings('src/b/inner2.ts', ['src/a/inner.ts'], { strict: ['a'] })).toEqual(['module-front-door error src/b/inner2.ts -> src/a/inner.ts'])
  })

  it('refuses the parent reaching into a sub-module past its port', async () => {
    expect(await findings('src/a/inner2.ts', ['src/a/y/g.ts', 'src/a/y/port.ts'])).toEqual(['module-front-door warn src/a/inner2.ts -> src/a/y/g.ts'])
  })
})

describe('sub-module-siblings', () => {
  it('refuses a sibling sub-module, its port too, and lets the sub-module use its parent', async () => {
    expect(await findings('src/a/x/h.ts', ['src/a/y/port.ts'], { strict: ['a/y'] })).toEqual(['sub-module-siblings error src/a/x/h.ts -> src/a/y/port.ts'])
    expect(await findings('src/a/x/h.ts', ['src/a/inner.ts', 'src/a/x/f.ts'], { strict: ['a', 'a/x', 'a/y'] })).toEqual([])
  })
})

describe('store-through-repositories', () => {
  it("refuses a module the store's code and lets it take the store's types", async () => {
    expect(await findings('src/a/inner2.ts', ['src/store/s.ts'], { strict: ['a'] })).toEqual(['store-through-repositories error src/a/inner2.ts -> src/store/s.ts'])
    expect(await findings('src/a/inner2.ts', ['src/store/s.ts'], { strict: ['a'], typeOnly: true })).toEqual([])
  })

  it('lets the assembly make the store, and a test make one', async () => {
    expect(await findings('src/main.ts', ['src/store/s.ts'])).toEqual([])
    expect(await findings('src/a/inner.test.ts', ['src/store/s.ts'])).toEqual([])
  })
})

describe('store-blind-to-modules and base-blind-to-modules', () => {
  it('refuses the store any module, its port too, and lets it take another base layer', async () => {
    expect(await findings('src/store/t.ts', ['src/a/port.ts'], { blind: ['base/store'] })).toEqual(['store-blind-to-modules error src/store/t.ts -> src/a/port.ts'])
    expect(await findings('src/store/t.ts', ['src/os/o.ts'], { blind: ['base/store'] })).toEqual([])
  })

  it('refuses a base layer any module, as a warning until it is on the blind list, and lets it take the store', async () => {
    expect(await findings('src/os/p.ts', ['src/a/port.ts'])).toEqual(['base-blind-to-modules warn src/os/p.ts -> src/a/port.ts'])
    expect(await findings('src/os/p.ts', ['src/a/port.ts'], { blind: ['base/os'] })).toEqual(['base-blind-to-modules error src/os/p.ts -> src/a/port.ts'])
    expect(await findings('src/os/p.ts', ['src/store/s.ts'], { blind: ['base/os'] })).toEqual([])
  })
})

describe('remote-through-link-port', () => {
  async function remoteFindings(imports: string[]): Promise<string[]> {
    const files: Record<string, string> = Object.fromEntries(imports.map((t) => [h(t), leaf]))
    files[h('src/sessions/remote/probe.ts')] = imports.map((to, i) => `import { v as v${i} } from '../../${to.slice('src/'.length).replace(/\.ts$/, '')}'\n`).join('') + leaf
    const output = await cruiseTree(files, (paths) => [remoteThroughLinkPort(MAP, paths)])
    return output.summary.violations.map((v) => `${v.rule.severity} ${v.from.slice(HOST.length)} -> ${v.to.slice(HOST.length)}`)
  }

  it('refuses sessions/remote a links file past the port, and lets it take the port and the routes', async () => {
    expect(await remoteFindings(['src/links/router.ts'])).toEqual(['error src/sessions/remote/probe.ts -> src/links/router.ts'])
    expect(await remoteFindings(['src/links/link-port.ts', 'src/links/routes.ts', 'src/rpc/declare.ts'])).toEqual([])
  })
})

describe('the app rules (#81), keyed to where the files go', () => {
  const APP_RULES = ['host-app-guest-pass', 'host-app-runtime-physics-only', 'host-core-blind-to-apps', 'miniapps-rules-take-no-part', 'miniapps-broker-is-served', 'miniapps-runtime-knows-no-user', 'miniapps-views-take-no-session']
  async function refusedBy(from: string, to: string): Promise<string[]> {
    const spec = posix.relative(posix.dirname(from), to).replace(/\.ts$/, '')
    const files = { [h(from)]: `import { v } from '${spec.startsWith('.') ? spec : `./${spec}`}'\n${leaf}`, [h(to)]: leaf }
    const output = await cruiseTree(files, () => config.forbidden.filter((r) => APP_RULES.includes(r.name ?? '')))
    return output.summary.violations.map((v) => v.rule.name)
  }

  it.each([
    ['src/miniapps/rules/contract.ts', 'src/sessions/x.ts', ['host-app-guest-pass']],
    ['src/miniapps/rules/contract.ts', 'src/miniapps/reach/session-miniapps.ts', ['host-app-guest-pass', 'miniapps-rules-take-no-part']],
    ['src/miniapps/rules/contract.ts', 'src/adapters/contract/tool-contract.ts', []],
    ['src/miniapps/reach/session-miniapps.ts', 'src/sessions/x.ts', []],
  ])('the contract leans on none of its callers, the session side of apps at its home among them: %s -> %s', async (from, to, rules) => {
    expect(await refusedBy(from, to)).toEqual(rules)
  })

  it.each([
    ['src/miniapps/runtime/a.ts', 'src/sessions/x.ts', ['host-app-runtime-physics-only']],
    ['src/miniapps/runtime/a.ts', 'src/miniapps/reach/miniapp-sessions.ts', ['host-app-runtime-physics-only', 'miniapps-runtime-knows-no-user']],
    ['src/miniapps/runtime/a.ts', 'src/dev-services/watch.ts', []],
  ])('the external app runtime takes only the physical modules: %s -> %s', async (from, to, rules) => {
    expect(await refusedBy(from, to)).toEqual(rules)
  })

  it.each([
    ['src/sessions/x.ts', 'src/miniapps/runtime/a.ts', ['host-core-blind-to-apps']],
    ['src/sessions/x.ts', 'src/miniapps/runtime/runtime.ts', ['host-core-blind-to-apps']],
    ['src/miniapps/reach/session-miniapps.ts', 'src/miniapps/runtime/a.ts', []],
    ['src/miniapps/port.ts', 'src/miniapps/runtime/runtime.ts', []],
    ['src/sessions/x.ts', 'src/miniapps/rules/contract.ts', []],
  ])('nothing outside apps reaches the external app runtime; apps itself does: %s -> %s', async (from, to, rules) => {
    expect(await refusedBy(from, to)).toEqual(rules)
  })

  it.each([
    ['src/miniapps/rules/a.ts', 'miniapps-rules-take-no-part', 'src/miniapps/resources/port.ts', []],
    ['src/miniapps/broker/a.ts', 'miniapps-broker-is-served', 'src/miniapps/runtime/a.ts', ['src/miniapps/resources/port.ts', 'src/miniapps/used-in/port.ts']],
    ['src/miniapps/runtime/a.ts', 'miniapps-runtime-knows-no-user', 'src/miniapps/views/view-document.ts', ['src/miniapps/broker/a.ts']],
    ['src/miniapps/views/a.ts', 'miniapps-views-take-no-session', 'src/miniapps/reach/session-miniapps.ts', ['src/miniapps/runtime/a.ts']],
  ])('the parts of the mini apps take each other in one direction: %s, %s', async (from, rule, refused, taken) => {
    expect(await refusedBy(from, refused)).toEqual([rule])
    for (const to of taken) expect(await refusedBy(from, to)).toEqual([])
  })
})

describe('no-circular', () => {
  const map = moduleMap({ modules: MODULES })
  async function refused(files: Record<string, string>): Promise<boolean> {
    const output = await cruiseTree(Object.fromEntries(Object.entries(files).map(([p, t]) => [h(p), t])), () => noCircular(map))
    return output.summary.violations.length > 0
  }

  it("skips a cycle through a module's port by a type-only import", async () => {
    expect(await refused({ 'src/a/inner.ts': "import type { P } from '../b/port'\nexport const v = 1\nexport type Q = P\n", 'src/b/port.ts': "import type { R } from './inner'\nexport type P = R\n", 'src/b/inner.ts': "import { v } from '../a/inner'\nexport type R = typeof v\n" })).toBe(false)
  })

  it('refuses a type-only cycle that passes no port', async () => {
    expect(await refused({ 'src/a/inner.ts': "import type { R } from '../b/inner'\nexport type Q = R\n", 'src/b/inner.ts': "import type { Q } from '../a/inner'\nexport type R = Q\n" })).toBe(true)
  })

  it('refuses a cycle through a port whose imports are all values: it runs when the files load', async () => {
    expect(await refused({ 'src/a/inner.ts': "import { p } from '../b/port'\nexport const v = p\n", 'src/b/port.ts': "import { v } from '../a/inner'\nexport const p = v\n" })).toBe(true)
  })
})

describe('the cycles between modules', () => {
  const map = moduleMap({ modules: MODULES })
  async function cycles(files: Record<string, string>): Promise<string[][]> {
    return moduleCycles(map, readCruise(await cruiseTree(Object.fromEntries(Object.entries(files).map(([p, t]) => [h(p), t])), () => [])).imports)
  }

  it("finds two modules' insides that take each other, and a sub-module counts as its parent", async () => {
    expect(await cycles({ 'src/a/x/f.ts': "import { v } from '../../b/index'\nexport const w = v\n", 'src/b/index.ts': "import { w } from '../a/index'\nexport const v = 1\n", 'src/a/index.ts': "import { w as u } from './x/f'\nexport const w = u\n" })).toEqual([['a', 'b']])
  })

  it("does not count two modules that use each other's port", async () => {
    expect(await cycles({ 'src/a/inner.ts': "import type { P } from '../b/port'\nexport type Q = P\n", 'src/a/port.ts': 'export type Q = 1\n', 'src/b/inner.ts': "import type { Q } from '../a/port'\nexport type R = Q\n", 'src/b/port.ts': 'export type P = 1\n' })).toEqual([])
  })
})

describe("a module's index.ts", () => {
  const lint = async (code: string, path = `${HOST}src/mail/index.ts`) =>
    (await virtualFileLinter().lintText(code, { filePath: path }))[0]!.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message)

  it('refuses export *, an inner file\'s value or type, and a type of its own', async () => {
    expect(await lint("export * from './inner.js'\n")).toEqual(["A module's index.ts names what it exports: its port's types and wire()"])
    expect(await lint("export { helper } from './inner.js'\n")).toHaveLength(1)
    expect(await lint("export type { X } from './inner.js'\n")).toHaveLength(1)
    expect(await lint('export const x = 1\n')).toHaveLength(1)
  })

  it("lets through its port's types and wire(), and leaves a base layer's index alone", async () => {
    expect(await lint("import type { P } from './port.js'\nexport type { P } from './port.js'\nexport function wire(): P {\n  return {} as P\n}\n")).toEqual([])
    expect(await lint("export * from './inner.js'\n", `${HOST}src/adapters/index.ts`)).toEqual([])
  })
})
