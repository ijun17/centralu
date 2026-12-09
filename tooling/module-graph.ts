/**
 * docs/generated/module-graph.md: the imports between the host's modules, the module rules' findings and the cycles between
 * modules (docs/architecture.md §2). Written by `pnpm docs:modules`; a test fails while it is stale or on a row past main's
 * (`rowsPastMain`).
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cruise, type ICruiseResult } from 'dependency-cruiser'
import config from './dependency-cruiser.cjs'
import { baseCommit } from './lint-allowlist.js'
import { HOST, MAP, isTest, type ModuleMap } from './modules.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const DOC = 'docs/generated/module-graph.md'

export type Import = { from: string; to: string }
export type Finding = { rule: string; from: string; to: string }

/**
 * The node of the module graph a file is: its module, a sub-module folded into its parent, and each module's port.ts a node
 * of its own. A port takes only the protocol and the base, so two modules using each other's port is no cycle; a cycle is
 * between the insides of modules.
 */
export function nodeOf(map: ModuleMap, path: string): string | null {
  const id = map.moduleOf(path)
  if (id === null) return null
  if (!map.byId.get(id)?.open && map.doorOf(id)[0] === path) return `${id} port`
  let top = id
  for (let up = map.parentOf(top); up !== null; up = map.parentOf(top)) top = up
  return top
}

/** The shipped code's imports between two nodes */
function nodeImports(map: ModuleMap, imports: readonly Import[]): [string, string][] {
  return imports.flatMap(({ from, to }) => {
    const [a, b] = [nodeOf(map, from), nodeOf(map, to)]
    return a === null || b === null || a === b || isTest(from) ? [] : [[a, b] as [string, string]]
  })
}

/** The cycles between modules: each group of nodes that reach one another, two or more, by the code's imports (Tarjan) */
export function moduleCycles(map: ModuleMap, imports: readonly Import[]): string[][] {
  const next = new Map<string, Set<string>>()
  for (const [a, b] of nodeImports(map, imports)) next.set(a, (next.get(a) ?? new Set()).add(b))
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const cycles: string[][] = []
  const visit = (v: string) => {
    const at = index.size
    let lowest = at
    index.set(v, at)
    stack.push(v)
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) visit(w)
      if (stack.includes(w)) lowest = Math.min(lowest, low.get(w) ?? index.get(w) ?? at)
    }
    low.set(v, lowest)
    if (lowest !== at) return
    const group = stack.splice(stack.indexOf(v))
    if (group.length > 1) cycles.push(group.sort())
  }
  for (const v of [...next.keys()].sort()) if (!index.has(v)) visit(v)
  return cycles.sort((a, b) => a.join().localeCompare(b.join()))
}

/** The host's imports and the module rules' findings, as `pnpm depcruise` cruises them */
export async function cruiseHost(): Promise<{ imports: Import[]; findings: Finding[] }> {
  const { output } = await cruise([HOST], { ...config.options, baseDir: ROOT, ruleSet: { forbidden: config.forbidden }, validate: true })
  if (typeof output === 'string') throw new Error('dependency-cruiser gave text, not a result')
  return readCruise(output)
}

/** The module rules tooling/dependency-cruiser.cjs makes from tooling/modules.js */
export const MODULE_RULES = new Set(['module-front-door', 'sub-module-siblings', 'store-through-repositories', 'store-blind-to-modules', 'base-blind-to-modules'])
/** The rules tooling/dependency-cruiser.cjs makes from the module map, which a move keeps true by itself */
export const MAP_RULES = new Set([...MODULE_RULES, 'remote-through-link-port'])

export function readCruise(result: ICruiseResult): { imports: Import[]; findings: Finding[] } {
  const imports = result.modules.flatMap((m) => m.dependencies.map((d) => ({ from: m.source, to: d.resolved })))
  const findings = result.summary.violations.filter((v) => MODULE_RULES.has(v.rule.name)).map((v) => ({ rule: v.rule.name, from: v.from, to: v.to }))
  return { imports, findings }
}

type Row = { key: string; cells: string[]; count: number }

function counted(keys: string[][]): Row[] {
  const rows = new Map<string, Row>()
  for (const cells of keys) {
    const key = cells.join(' | ')
    rows.set(key, { key, cells, count: (rows.get(key)?.count ?? 0) + 1 })
  }
  return [...rows.values()].sort((a, b) => a.key.localeCompare(b.key))
}

/** The document: shipped code's imports from one module into another, each rule's findings by module, and the cycles */
export function renderModuleGraph(map: ModuleMap, { imports, findings }: { imports: readonly Import[]; findings: readonly Finding[] }): string {
  const across = counted(
    imports.flatMap(({ from, to }) => {
      const [a, b] = [map.moduleOf(from), map.moduleOf(to)]
      return a !== null && b !== null && a !== b && !isTest(from) ? [[a, b]] : []
    }),
  )
  const found = counted(findings.map(({ rule, from, to }) => [rule, map.moduleOf(from) ?? '(none)', map.moduleOf(to) ?? '(none)']))
  const groupOf = new Map(moduleCycles(map, imports).flatMap((group, i) => group.map((node) => [node, i] as const)))
  const cycles = counted(nodeImports(map, imports).filter(([a, b]) => groupOf.has(a) && groupOf.get(a) === groupOf.get(b)))
  const table = (head: string[], rows: Row[]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.cells.join(' | ')} | ${r.count} |`)]
  return [
    '# Imports between the host\'s modules',
    '',
    'Generated from `tooling/modules.js` by `pnpm docs:modules`; do not edit by hand. The module rules are in',
    '[architecture.md](../architecture.md) §2. A test fails while this file is stale, on an import or cycle row between two',
    'modules main has none of, and on a finding new or grown past main\'s.',
    'The window layer owns each method\'s declared rights; the judging is the transport\'s.',
    '',
    '## Imports',
    '',
    ...table(['From', 'To', 'Imports'], across),
    '',
    '## Findings',
    '',
    ...(found.length > 0 ? table(['Rule', 'From', 'To', 'Imports'], found) : ['None.']),
    '',
    '## Cycles',
    '',
    'The imports between modules that reach one another. Each module\'s port.ts is a node of its own: two modules using each',
    'other\'s port is no cycle.',
    '',
    ...(cycles.length > 0 ? table(['From', 'To', 'Imports'], cycles) : ['None.']),
    '',
  ].join('\n')
}

/**
 * The rows of `doc` past main's `base`, each named by its section: an import or cycle row between two modules main's does not
 * have, and a finding it does not have or has fewer of. More imports along a pair main already has is ordinary work (a new
 * adapter file using the OS layer, which is in the base layers' cycle, #2713), so only a new pair counts there
 */
export function rowsPastMain(base: string, doc: string): string[] {
  const rows = (text: string) => {
    let section = ''
    return new Map<string, number>(
      text.split('\n').flatMap((line) => {
        if (line.startsWith('## ')) section = line.slice(3)
        const row = /^\| (.+) \| (\d+) \|$/.exec(line)
        return row ? [[`${section}: ${row[1]}`, Number(row[2])] as const] : []
      }),
    )
  }
  const before = rows(base)
  const past = ([key, count]: readonly [string, number]) => (key.startsWith('Findings: ') ? count > (before.get(key) ?? 0) : !before.has(key))
  return [...rows(doc)].filter(past).map(([key, count]) => `${key}: ${count} (main: ${before.get(key) ?? 0})`)
}

/** Main's copy of the document where this branch left it, or null when main has none or this checkout cannot tell */
export function mainDoc(root = ROOT, ref = 'origin/main'): string | null {
  const base = baseCommit(root, ref)
  if (base === null) return null
  try {
    return execFileSync('git', ['show', `${base}:${DOC}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(resolve(ROOT, DOC), renderModuleGraph(MAP, await cruiseHost()))
}
