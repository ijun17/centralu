/**
 * Moves host modules home (docs/architecture.md §2): `tsx tooling/module-move.ts <module id>...` git-moves each module's files
 * into its home and fixes every path to them, or stops and names what it cannot fix; `--check [<commit>]` rebuilds a move commit
 * from its parent with its `Move:` trailers and compares the trees, so a reviewer reads this script instead of the moved lines.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { RULES_FILE, globMatches, tierChanges } from './module-move-tier.mjs'
import { MAP_RULES } from './module-graph.js'
import { formatDurations } from './os-tests.js'
import { DURATIONS, parseDurations } from './test-shards.js'
import type { ModuleMap } from './modules.js'

const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })

export const SHARD_FILE = '.github/workflows/build.yml'
const SORTED_LISTS = /^tooling\/(?:os-allowlist\.txt|lint-allowlist\/[^/]+\.txt)$/
const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const SPECIFIER = /(['"`])(\.\.?\/[^'"`\n$]*?)\1/g
/** What a specifier's extension names in the source tree: `./x.js` is `x.ts` */
const SOURCE_OF: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }

/**
 * `covered`: a moved file a rule's `to` side now matches and did not, which nothing its `from` side imports, so no verdict changes;
 * and a moved file that leaves a PLATFORM_MODULES glob, which only takes a permission away (local/platform-checks judges it where it lands)
 */
export type MovePlan = { renames: Map<string, string>; writes: Map<string, string>; problems: string[]; covered: string[] }

const isModuleList = (x: unknown): x is { MAP: ModuleMap; HOST: string } => typeof x === 'object' && x !== null && 'MAP' in x && 'HOST' in x && typeof x.HOST === 'string'
/** An object's own fields, or none */
const fields = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null ? { ...x } : {})
const strings = (x: unknown): string[] => [x].flat().filter((p): p is string => typeof p === 'string')

/** The module list of the tree at `root` (its tooling/modules.js) */
export async function moduleMapAt(root: string): Promise<{ map: ModuleMap; host: string }> {
  const loaded: unknown = await import(pathToFileURL(join(root, 'tooling/modules.js')).href)
  if (!isModuleList(loaded)) throw new Error(`${root}/tooling/modules.js exports no MAP and HOST`)
  return { map: loaded.MAP, host: loaded.HOST }
}

/** Where each moved file goes: a module's files outside its folders, into its home under the same name */
export function movesOf(map: ModuleMap, host: string, tracked: readonly string[], ids: readonly string[]): { renames: Map<string, string>; problems: string[] } {
  const renames = new Map<string, string>()
  const problems: string[] = []
  for (const id of ids) {
    const m = map.byId.get(id)
    if (!m?.home) {
      problems.push(`${id}: no such module with a home in tooling/modules.js`)
      continue
    }
    const folders = [m.home, ...(m.also ?? [])].map((f) => host + f)
    for (const f of tracked) if (map.moduleOf(f) === id && !folders.some((d) => f.startsWith(d))) renames.set(f, host + m.home + posix.basename(f))
  }
  // A name two files would take stays with neither: the move leaves them where they are and names it
  const staying = new Set(tracked.filter((f) => !renames.has(f)))
  const targets = [...renames.values()]
  const taken = new Set(targets.filter((t, i) => staying.has(t) || targets.indexOf(t) !== i))
  for (const t of taken) problems.push(`${t}: two files would have this name`)
  for (const [o, n] of renames) if (taken.has(n)) renames.delete(o)
  return { renames, problems }
}

/** The tracked file a relative specifier in `from` names (`./x.js` is `x.ts`), if any */
function fileOf(from: string, spec: string, files: ReadonlySet<string>): string | undefined {
  const target = posix.normalize(posix.join(posix.dirname(from), spec))
  const ext = posix.extname(target)
  const named = [target, ...(SOURCE_OF[ext] ?? []).map((e) => target.slice(0, -ext.length) + e), ...(ext === '' ? ['.ts', '.tsx', '.mts', '.js', '.mjs'].map((e) => target + e) : [])]
  return named.find((n) => files.has(n))
}

/** A relative specifier in `from` that names a moved file, or is written in a moved file, rewritten for the new places */
export function respecify(from: string, spec: string, renames: ReadonlyMap<string, string>, files: ReadonlySet<string>, folders: ReadonlySet<string>): string | null {
  const target = posix.normalize(posix.join(posix.dirname(from), spec))
  const ext = posix.extname(target)
  const file = fileOf(from, spec, files)
  const folder = file === undefined && folders.has(target.replace(/\/$/, '')) ? target.replace(/\/$/, '') : undefined
  const newFrom = renames.get(from) ?? from
  const relative = (to: string) => {
    const rel = posix.relative(posix.dirname(newFrom), to)
    return rel.startsWith('.') ? rel : `./${rel}`
  }
  if (file !== undefined) {
    if (!renames.has(file) && !renames.has(from)) return null
    // Written as the specifier was: the same extension, or none
    const stem = relative(renames.get(file) ?? file).slice(0, -posix.extname(file).length)
    return ext === '' ? stem : stem + ext
  }
  if (folder === undefined || !renames.has(from)) return null
  return spec.endsWith('/') ? `${relative(folder)}/` : relative(folder)
}

/**
 * What changes each moved file's full path in a text to its new one: `agent-host/src/x/y.ts`, with `.js` or no extension, and
 * `${NAME}/x/y.ts` in a file that names the host's source folder `const NAME = 'packages/agent-host/src'`.
 */
export function repath(host: string, renames: ReadonlyMap<string, string>): (text: string) => string {
  const src = `${host}src/`
  const stems = new Map([...renames].filter(([o]) => o.startsWith(src)).map(([o, n]) => [o.slice(src.length).replace(CODE, ''), n.slice(src.length).replace(CODE, '')]))
  if (stems.size === 0) return (text) => text
  const alternatives = [...stems.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')
  const tail = '(\\.(?:ts|tsx|mts|cts|js|mjs|cjs)(?![\\w.-])|(?![\\w./-]))'
  const named = new RegExp(`(?:const|let)\\s+(\\w+)\\s*=\\s*['"\`]${escape(src.slice(0, -1))}/?['"\`]`, 'g')
  const patterns = new Map<string, RegExp>()
  return (text) => {
    const names = [...text.matchAll(named)].map((m) => `\\$\\{${escape(m[1] ?? '')}\\}/`)
    const prefix = [`(?<![\\w-])${escape(src.slice(host.length - 'agent-host/'.length))}`, ...names].join('|')
    const pattern = patterns.get(prefix) ?? new RegExp(`(${prefix})(${alternatives})${tail}`, 'g')
    patterns.set(prefix, pattern)
    return text.replace(pattern, (_, before: string, stem: string, rest: string) => `${before}${stems.get(stem)}${rest}`)
  }
}

/** A tiers.json glob's `{a,b}` names that matched a moved file and no longer do: the name leaves the list and the new path joins */
function splitBraces(text: string, renames: ReadonlyMap<string, string>): string {
  return text.replace(/"([^"\n]*\{[^}"\n]*\}[^"\n]*)"/g, (whole, glob: string) => {
    if (!/^[\w./-]*\{[\w.,-]+\}[\w./-]*$/.test(glob)) return whole
    const leaving = [...renames].filter(([o, n]) => globMatches(glob, o) && !globMatches(glob, n))
    if (leaving.length === 0) return whole
    const [, head = '', list = '', tail = ''] = /^(.*)\{(.*)\}(.*)$/.exec(glob) ?? []
    const stay = list.split(',').filter((name) => !leaving.some(([o]) => o === `${head}${name}${tail}`))
    const kept = stay.length === 0 ? [] : [stay.length === 1 ? `${head}${stay[0]}${tail}` : `${head}{${stay.join(',')}}${tail}`]
    return [...kept, ...leaving.map(([, n]) => n)].map((g) => `"${g}"`).join(', ')
  })
}

/** The paths the macOS OS-test shard of build.yml names, each a part of a test file's path (vitest's filters) */
export function shardFilters(workflow: string): { filters: string[]; last: number; indent: string } {
  const lines = workflow.split('\n')
  const start = lines.findIndex((l) => l.includes('vitest run --shard=') && l.trim().startsWith('pnpm exec'))
  const filters: string[] = []
  let last = start
  const indent = /^\s*/.exec(lines[start] ?? '')?.[0] ?? ''
  for (let i = start + 1, line = lines[i] ?? ''; start >= 0 && line.startsWith(indent) && /^[\w./-]+$/.test(line.trim()); line = lines[++i] ?? '') {
    filters.push(line.trim())
    last = i
  }
  return { filters, last, indent }
}

const picked = (tests: readonly string[], filters: readonly string[]) => tests.filter((t) => filters.some((f) => t.includes(f)))
const isTestFile = (f: string) => /\.test\.[cm]?tsx?$/.test(f)

/** What moving `ids` at `root` would change: the renames, the files' new texts, and what it could not fix */
/** tooling/test-durations.json as its writer leaves it: sorted by file (os-tests.ts `formatDurations`) */
function durationsText(text: string): string {
  const source = fields(JSON.parse(text)).source
  return formatDurations(parseDurations(text), typeof source === 'string' ? source : '')
}

const GUARDS_FILE = 'tooling/eslint-guards.js'
const quoted = (list: string) => [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '')

/**
 * The host folders guard/comments reads (`COMMENTS_SWEPT_HOST_FOLDERS`, `COMMENTS_UNSWEPT_HOST_FOLDERS`) follow the move: one it
 * makes joins the swept ones, as the ones it came from are, and one it empties leaves its list, as the folder leaves the disk
 */
function sweepNewFolders(text: string, host: string, renames: ReadonlyMap<string, string>, tracked: readonly string[]): string {
  const swept = /(export const COMMENTS_SWEPT_HOST_FOLDERS = \[)([^\]]*)\]/.exec(text)
  const unswept = /(export const COMMENTS_UNSWEPT_HOST_FOLDERS = \[)([^\]]*)\]/.exec(text)
  if (!swept || !unswept) return text
  const src = `${host}src/`
  const foldersOf = (paths: readonly string[]) => new Set(paths.filter((p) => p.startsWith(src)).map((p) => p.slice(src.length).split('/')).filter((parts) => parts.length > 1).map((parts) => parts[0] ?? ''))
  const was = foldersOf(tracked)
  const now = foldersOf(tracked.map((f) => renames.get(f) ?? f))
  const known = new Set([...quoted(swept[2] ?? ''), ...quoted(unswept[2] ?? '')])
  const kept = (list: string) => quoted(list).filter((f) => now.has(f) || !was.has(f))
  const sweptNow = [...new Set([...kept(swept[2] ?? ''), ...[...now].filter((f) => !known.has(f))])].sort()
  const unsweptNow = kept(unswept[2] ?? '')
  const listed = (head: string, list: string[]) => `${head}${list.map((f) => `'${f}'`).join(', ')}]`
  return text.replace(swept[0], listed(swept[1] ?? '', sweptNow)).replace(unswept[0], listed(unswept[1] ?? '', unsweptNow))
}

export async function planMove(root: string, ids: readonly string[]): Promise<MovePlan> {
  const { map, host } = await moduleMapAt(root)
  const tracked = git(root, 'ls-files', '-z').split('\0').filter(Boolean)
  const files = new Set(tracked)
  const folders = new Set(tracked.flatMap((f) => f.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))
  const { renames, problems } = movesOf(map, host, tracked, ids)
  const moved = (f: string) => renames.get(f) ?? f
  const rewritePaths = repath(host, renames)
  const writes = new Map<string, string>()
  const before = new Map<string, string>()
  for (const f of tracked) {
    const raw = readFileSync(join(root, f))
    if (raw.includes(0) || raw.length > 4_000_000) continue
    const text = raw.toString('utf8')
    before.set(f, text)
    let next = CODE.test(f) ? text.replace(SPECIFIER, (whole, q: string, spec: string) => {
      const fixed = respecify(f, spec, renames, files, folders)
      return fixed === null ? whole : `${q}${fixed}${q}`
    }) : text
    next = rewritePaths(next)
    if (f === RULES_FILE) next = splitBraces(next, renames)
    if (SORTED_LISTS.test(f) && next !== text) {
      const lines = next.replace(/\n$/, '').split('\n')
      next = [...lines.filter((l) => l.startsWith('#')), ...lines.filter((l) => !l.startsWith('#')).sort()].join('\n') + '\n'
    }
    if (f === DURATIONS && next !== text) next = durationsText(next)
    if (f === GUARDS_FILE) next = sweepNewFolders(next, host, renames, tracked)
    if (f === 'tooling/modules.js') for (const id of ids) next = next.replace(new RegExp(`(\\{ id: '${id}',[^\\n]*?), files: \\[[^\\]]*\\]`), '$1')
    if (next !== text || renames.has(f)) writes.set(moved(f), next)
  }
  const after = (f: string) => writes.get(f) ?? before.get(f) ?? ''

  // The OS-test shard picks the same test files: a moved test it picked by its folder is named by its new path
  const shard = shardFilters(after(SHARD_FILE))
  const oldPicked = picked(tracked.filter(isTestFile), shardFilters(before.get(SHARD_FILE) ?? '').filters).map(moved).sort()
  const dropped = oldPicked.filter((t) => !picked([t], shard.filters).length)
  if (dropped.length > 0) {
    const lines = after(SHARD_FILE).split('\n')
    lines.splice(shard.last + 1, 0, ...dropped.map((t) => `${shard.indent}${t.replace(/\.[cm]?tsx?$/, '')}`))
    writes.set(SHARD_FILE, lines.join('\n'))
  }
  const newPicked = picked(tracked.filter(isTestFile).map(moved), shardFilters(after(SHARD_FILE)).filters).sort()
  for (const t of newPicked.filter((x) => !oldPicked.includes(x))) problems.push(`${SHARD_FILE}: the OS-test shard would also pick ${t}`)

  // Each file keeps the review tier .centralu/tiers.json gives it
  for (const { file, was, is } of tierChanges(before.get(RULES_FILE) ?? '', after(RULES_FILE), tracked, moved)) problems.push(`${RULES_FILE}: ${file} would be ${is}, not ${was}`)

  // A folder pattern that matched a moved file and no longer does, or the other way, which a path written out cannot fix
  const osLayer: unknown = await import(pathToFileURL(join(root, 'tooling/os-layer.js')).href)
  const globs = Object.entries(fields(osLayer)).flatMap(([name, v]) =>
    (Array.isArray(v) ? strings(v) : []).filter((g) => /[*{]/.test(g)).map((g) => ({ where: `tooling/os-layer.js ${name}: ${g}`, test: (p: string) => globMatches(g, p), permission: name === 'PLATFORM_MODULES' })),
  )
  const cruiser: unknown = createRequire(join(root, 'tooling/'))('./dependency-cruiser.cjs')
  const regexes = (Array.isArray(fields(cruiser).forbidden) ? [fields(cruiser).forbidden].flat() : []).flatMap((rule: unknown) => {
    const r = fields(rule)
    if (typeof r.name !== 'string' || MAP_RULES.has(r.name)) return []
    const sides = { from: fields(r.from), to: fields(r.to) }
    return [sides.from, sides.to].flatMap((side) =>
      [...strings(side.path), ...strings(side.pathNot)].map((p) => ({ where: `tooling/dependency-cruiser.cjs ${String(r.name)}: ${p}`, test: (x: string) => new RegExp(p).test(x), rule: side === sides.to ? sides : undefined })),
    )
  })
  // The files that import `file`, by their paths after the move: the import graph of the moved commit
  const importersOf = (file: string) => [...before].filter(([f, text]) => CODE.test(f) && [...text.matchAll(SPECIFIER)].some((m) => fileOf(f, m[2] ?? '', files) === file)).map(([f]) => moved(f))
  const covered = new Set<string>()
  for (const { where, test, rule, permission } of [...globs.map((g) => ({ ...g, rule: undefined })), ...regexes.map((r) => ({ ...r, permission: false }))]) {
    for (const [o, n] of renames) {
      if (test(o) === test(n)) continue
      if (permission && test(o)) {
        covered.add(`${where} no longer matches ${n}: it leaves the permission, which local/platform-checks judges there`)
        continue
      }
      // A rule's `to` side that now matches a moved file changes no verdict while nothing its `from` side matches imports the file;
      // judged only for a rule this script reads whole (`readWhole`), else it stops as for any other pattern
      if (rule && readWhole(rule) && !sideMatches(rule.to, o) && sideMatches(rule.to, n)) {
        const by = importersOf(o).filter((f) => sideMatches(rule.from, f))
        if (by.length === 0) covered.add(`${where} now matches ${n}, which nothing its from side matches imports`)
        else problems.push(`${where} did not match ${o}, and matches ${n}, which ${by.join(', ')} imports`)
        continue
      }
      problems.push(`${where} ${test(o) ? 'matched' : 'did not match'} ${o}, and ${test(n) ? 'matches' : 'does not match'} ${n}`)
    }
  }
  return { renames, writes, problems, covered: [...covered] }
}

/**
 * Whether `sideMatches` reads all a rule says: each side names files by `path` and `pathNot` alone, with no group of the `from` side
 * (`$1`) in them. Another key (`reachable`, `dependencyTypes`, `circular`...) narrows the rule in a way it does not judge
 */
function readWhole(rule: { from: Record<string, unknown>; to: Record<string, unknown> }): boolean {
  return [rule.from, rule.to].every((side) => Object.keys(side).every((k) => k === 'path' || k === 'pathNot') && ![...strings(side.path), ...strings(side.pathNot)].some((p) => /\$\d/.test(p)))
}

/** Whether a rule's side takes `file`, as dependency-cruiser reads it: any of its `path` (none: every file) and none of its `pathNot` */
function sideMatches(side: Record<string, unknown>, file: string): boolean {
  const paths = strings(side.path)
  return (paths.length === 0 || paths.some((p) => new RegExp(p).test(file))) && !strings(side.pathNot).some((p) => new RegExp(p).test(file))
}

/** Makes the move in the working tree and stages it */
export function applyMove(root: string, plan: MovePlan): void {
  for (const [o, n] of plan.renames) {
    mkdirSync(join(root, posix.dirname(n)), { recursive: true })
    git(root, 'mv', o, n)
  }
  for (const [f, text] of plan.writes) writeFileSync(join(root, f), text)
  if (plan.writes.size > 0) git(root, 'add', '--', ...plan.writes.keys())
}

/** The modules a move commit names in its `Move:` trailers */
export const movedIn = (root: string, rev: string) => git(root, 'log', '-1', '--format=%(trailers:key=Move,valueonly)', rev).split('\n').map((l) => l.trim()).filter(Boolean)

/**
 * Whether `rev` is exactly what this script makes from its parent: the parent checked out in a temporary worktree, the move of
 * its `Move:` modules made there, and the two trees compared. Returns the differing paths (none when it is the script's).
 */
export async function checkMove(root: string, rev = 'HEAD'): Promise<{ ids: string[]; differ: string[]; problems: string[]; covered: string[] }> {
  const ids = movedIn(root, rev)
  if (ids.length === 0) return { ids, differ: [], problems: [`${rev} has no Move: trailer`], covered: [] }
  const dir = mkdtempSync(join(tmpdir(), 'module-move-'))
  const tree = join(dir, 'tree')
  git(root, 'worktree', 'add', '--detach', '--quiet', tree, `${rev}^`)
  try {
    const plan = await planMove(tree, ids)
    applyMove(tree, plan)
    const made = git(tree, 'write-tree').trim()
    const differ = git(root, 'diff', '--name-only', made, `${rev}^{tree}`).split('\n').filter(Boolean)
    return { ids, differ, problems: plan.problems, covered: plan.covered }
  } finally {
    git(root, 'worktree', 'remove', '--force', tree)
    rmSync(dir, { recursive: true, force: true })
  }
}

async function main(args: string[]): Promise<number> {
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel').trim()
  if (args[0] === '--check') {
    const { ids, differ, problems, covered } = await checkMove(root, args[1])
    // What the move let a rule newly cover, said again at every check of it: the move's record of them
    for (const c of covered) console.log(c)
    for (const p of [...problems, ...differ.map((d) => `differs from the script's move: ${d}`)]) console.error(p)
    if (problems.length === 0 && differ.length === 0) console.log(`${args[1] ?? 'HEAD'} is the move of ${ids.join(', ')}, exactly`)
    return problems.length === 0 && differ.length === 0 ? 0 : 1
  }
  const anyway = args.includes('--anyway')
  const ids = args.filter((a) => a !== '--anyway')
  if (ids.length === 0) {
    console.error('usage: tsx tooling/module-move.ts <module id>... [--anyway] | --check [<commit>]')
    return 2
  }
  const plan = await planMove(root, ids)
  for (const c of plan.covered) console.log(c)
  for (const p of plan.problems) console.error(p)
  if (plan.problems.length > 0 && !anyway) return 1
  applyMove(root, plan)
  console.log(`Moved ${plan.renames.size} files and fixed ${plan.writes.size}; commit with ${ids.map((id) => `"Move: ${id}"`).join(' and ')} in the message's trailers`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
