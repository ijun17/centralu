import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Linter, type Rule } from 'eslint'
import tseslint from 'typescript-eslint'
import plugin, { loadedSpecifier } from './eslint-platform-checks.js'
import { baseCommit, renamesSince, type Rename } from './lint-allowlist.js'
import { EVERY_OS_TESTS, OS_ALLOWLIST, inOsLayer, isChecked, isRepoApp, parseOsAllowlist } from './os-layer.js'
import { DURATIONS, TIMED_OS, fallbackWeight, parseDurations, perOs, remoteNodeTests, shardOf, vitestFiles, writeTests, type Durations, type DurationsByOs, type TimedOs } from './test-shards.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const timedTests = (selected: readonly string[], all: readonly string[]): string[] => [...new Set([...selected, ...remoteNodeTests(all)])].sort()

export const MAC_TESTS = ['packages/agent-host', 'packages/protocol', 'packages/common', 'tooling/'] as const
export const macTests = (picked: readonly string[]): string[] => picked.filter((t) => MAC_TESTS.some((p) => t.startsWith(p)))

export const LINUX_LEFT_OUT = 'tooling/styles.test.ts'
export const linuxTests = (all: readonly string[]): string[] => all.filter((t) => t !== LINUX_LEFT_OUT)

export type Scan = {
  imports: string[]
  touchesOs: boolean
  asksOs: boolean
  usesTempFolder: boolean
}

let collected: string[] = []
const VI_LOADS = new Set(['mock', 'doMock', 'importActual', 'importMock'])
const collect: Rule.RuleModule = {
  create: () => {
    const add = (node: unknown) => {
      const spec = loadedSpecifier(node)
      if (spec !== null) collected.push(spec)
    }
    return {
      ImportDeclaration: add,
      ExportAllDeclaration: add,
      ExportNamedDeclaration: add,
      ImportExpression: add,
      TSExternalModuleReference: add,
      CallExpression: (n) => {
        add(n)
        const c = n.callee
        const [first] = n.arguments
        const viLoads = c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'vi' && c.property.type === 'Identifier' && VI_LOADS.has(c.property.name)
        if (viLoads && first?.type === 'Literal' && typeof first.value === 'string') collected.push(first.value)
      },
    }
  },
}

const TEMP_FOLDER_CALLS = /^(mkdtemp|mkdtempSync|realpath|realpathSync|tmpdir)$/
const TEMP_FOLDER_VARIABLES = /^(TMPDIR|TMP|TEMP)$/
const tempFolder: Rule.RuleModule = {
  create: (context) => ({
    CallExpression: (n) => {
      const c = n.callee
      let name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.property.type === 'Identifier' ? c.property.name : ''
      if (name === 'native' && c.type === 'MemberExpression' && c.object.type === 'MemberExpression' && c.object.property.type === 'Identifier') name = c.object.property.name
      else if (name === 'native' && c.type === 'MemberExpression' && c.object.type === 'Identifier') name = c.object.name
      if (TEMP_FOLDER_CALLS.test(name)) context.report({ node: n, message: 'temp folder' })
    },
    MemberExpression: (n) => {
      const o = n.object
      const env = o.type === 'MemberExpression' && o.property.type === 'Identifier' && o.property.name === 'env'
      if (env && n.property.type === 'Identifier' && !n.computed && TEMP_FOLDER_VARIABLES.test(n.property.name)) context.report({ node: n, message: 'temp folder' })
      if (env && n.computed && n.property.type === 'Literal' && typeof n.property.value === 'string' && TEMP_FOLDER_VARIABLES.test(n.property.value)) context.report({ node: n, message: 'temp folder' })
    },
  }),
}

const linter = new Linter({ cwd: ROOT, configType: 'flat' })
const CONFIG: Linter.Config[] = [
  {
    files: ['**/*.{ts,tsx,mts,cts,mjs,cjs,js,jsx}'],
    languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
    plugins: { local: plugin, scan: { rules: { imports: collect, 'temp-folder': tempFolder } } },
    rules: { 'local/os-imports': ['error', { everywhere: true }], 'local/platform-checks': 'error', 'scan/imports': 'error', 'scan/temp-folder': 'error' },
  },
]

const CODE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/

export type Tree = { read: (file: string) => string; isFile: (file: string) => boolean }

const workingTree = (root: string): Tree => ({
  read: (file) => readFileSync(`${root}${file}`, 'utf8'),
  isFile: (file) => existsSync(`${root}${file}`) && statSync(`${root}${file}`).isFile(),
})

const WORKING_TREE = workingTree(ROOT)

export function treeAt(commit: string, root = ROOT): Tree {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  const files = new Set(git('ls-tree', '-r', '-z', '--name-only', commit).split('\0'))
  return {
    read: (file) => {
      if (!files.has(file)) throw new Error(`${file} is not a file of ${commit}`)
      return git('show', `${commit}:${file}`)
    },
    isFile: (file) => files.has(file),
  }
}

type EveryOsTest = { file: string; why: string }

export function osSelector(virtual: ReadonlyMap<string, string> = new Map(), tree: Tree = WORKING_TREE, everyOs: readonly EveryOsTest[] = EVERY_OS_TESTS) {
  const scans = new Map<string, Scan>()
  const read = (file: string) => virtual.get(file) ?? tree.read(file)
  const isFile = (file: string) => virtual.has(file) || tree.isFile(file)

  function scanFile(file: string): Scan {
    const known = scans.get(file)
    if (known) return known
    collected = []
    const messages = linter.verify(read(file), CONFIG, { filename: `${ROOT}${file}` })
    const fatal = messages.find((m) => m.fatal)
    if (fatal) throw new Error(`${file}: could not be read to pick the tests (${fatal.message})`)
    const scan: Scan = {
      imports: collected,
      touchesOs: messages.some((m) => m.ruleId === 'local/os-imports'),
      asksOs: messages.some((m) => m.ruleId === 'local/platform-checks'),
      usesTempFolder: messages.some((m) => m.ruleId === 'scan/temp-folder'),
    }
    scans.set(file, scan)
    return scan
  }

  function resolveImport(from: string, specifier: string): string | null {
    const spec = specifier.replace(/\?.*$/, '')
    let base: string
    if (spec.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from), spec))
    else if (spec.startsWith('@cc/')) {
      const [pkg = '', ...sub] = spec.slice('@cc/'.length).split('/')
      base = ['packages', pkg, 'src', ...sub, 'index'].join('/')
    } else return null
    const stem = base.replace(/\.(m?js|jsx)$/, '')
    const candidates = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.mjs`, `${stem}.js`, `${base}/index.ts`, `${base}/index.tsx`, `${base}.ts`, `${base}.tsx`, `${base.replace(/[/]index$/, '')}.ts`]
    const found = candidates.find(isFile)
    if (!found) throw new Error(`${from}: '${specifier}' names no file; the tests that run on every OS are picked by following imports`)
    return CODE.test(found) ? found : null
  }

  const touches = (file: string) => {
    if (inOsLayer(file)) return true
    if (!isChecked(file) && !isRepoApp(file)) return false
    const s = scanFile(file)
    return s.touchesOs || s.asksOs
  }

  function whyEveryOs(test: string): string | null {
    const named = everyOs.find((t) => t.file === test)
    if (named) return `named in EVERY_OS_TESTS: ${named.why}`
    if (inOsLayer(test)) return 'in the OS layer'
    const own = scanFile(test)
    if (own.asksOs) return 'asks which OS this is'
    if (isChecked(test) && own.touchesOs) return 'imports an OS module (on the allowlist)'
    const seen = new Set<string>([test])
    const queue: Array<{ file: string; via: string[] }> = [{ file: test, via: [] }]
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { file, via } = next
      for (const spec of scanFile(file).imports) {
        const target = resolveImport(file, spec)
        if (!target || seen.has(target)) continue
        seen.add(target)
        const path = [...via, target]
        if (touches(target)) return `imports ${path.join(' → ')}`
        queue.push({ file: target, via: path })
      }
    }
    return null
  }

  async function filterYielding(files: readonly string[], keep: (f: string) => boolean): Promise<string[]> {
    const out: string[] = []
    for (const f of files) {
      if (keep(f)) out.push(f)
      await new Promise((done) => setImmediate(done))
    }
    return out
  }

  const selectTests = (tests: readonly string[]): Promise<string[]> => filterYielding(tests, (t) => whyEveryOs(t) !== null)

  function reachesTempFolder(test: string): boolean {
    const seen = new Set<string>([test])
    const queue = [test]
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (scanFile(file).usesTempFolder) return true
      for (const spec of scanFile(file).imports) {
        const target = resolveImport(file, spec)
        if (target && !seen.has(target)) {
          seen.add(target)
          queue.push(target)
        }
      }
    }
    return false
  }

  const selectMacTests = (tests: readonly string[]): Promise<string[]> => filterYielding(tests, (t) => whyEveryOs(t) !== null || reachesTempFolder(t))

  const offenders = async (files: readonly string[]): Promise<string[]> =>
    (await filterYielding(files, (f) => isChecked(f) && CODE.test(f) && !inOsLayer(f) && scanFile(f).touchesOs)).sort()

  return { scanFile, resolveImport, whyEveryOs, selectTests, selectMacTests, offenders, isFile }
}

const repo = osSelector()

export function repoFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return out.split('\0').filter((f) => f !== '' && repo.isFile(f))
}

function repoPathOf(name: string): string {
  const p = name.replace(/\\/g, '/')
  const at = ['/packages/', '/tooling/', '/apps/'].map((d) => p.indexOf(d)).filter((i) => i >= 0)
  return at.length > 0 ? p.slice(Math.min(...at) + 1) : p
}

export function durationsFromReports(reports: readonly unknown[]): Durations {
  const out: Durations = {}
  for (const report of reports) {
    const results: unknown = typeof report === 'object' && report !== null && 'testResults' in report ? report.testResults : null
    if (!Array.isArray(results)) throw new Error('not a vitest JSON report: no testResults')
    for (const r of results as unknown[]) {
      if (typeof r !== 'object' || r === null || !('name' in r) || !('startTime' in r) || !('endTime' in r)) continue
      const { name, startTime, endTime } = r
      if (typeof name !== 'string' || typeof startTime !== 'number' || typeof endTime !== 'number') continue
      const file = repoPathOf(name)
      out[file] = Math.max(out[file] ?? 0, Math.round((endTime - startTime) / 100) / 10)
    }
  }
  return out
}

export function refreshDurations(current: Durations, run: Durations, tests: readonly string[]): Durations {
  const timed: Durations = {}
  for (const t of tests) {
    const secs = run[t] ?? current[t]
    if (secs !== undefined) timed[t] = secs
  }
  const fallback = fallbackWeight(tests, timed)
  return Object.fromEntries(tests.map((t) => [t, timed[t] ?? fallback]))
}

export function refreshDurationsFile(file: string, reportFiles: Readonly<Record<TimedOs, readonly string[]>>, tests: Readonly<Record<TimedOs, readonly string[]>>, today = new Date()): string {
  const current = parseDurations(readFileSync(file, 'utf8'))
  const said: string[] = []
  const next = perOs((os) => {
    const run = durationsFromReports(reportFiles[os].map((f) => JSON.parse(readFileSync(f, 'utf8')) as unknown))
    const mine = tests[os]
    const timed = mine.filter((t) => t in run).length
    if (reportFiles[os].length > 0 && timed * 2 < mine.length) {
      throw new Error(`the ${os} reports time ${timed} of the ${mine.length} tests this checkout runs there: fewer than half, so they are not the ${os} shards' reports of a run of this repository`)
    }
    const kept = mine.filter((t) => !(t in run) && t in current[os]).length
    const dropped = Object.keys(current[os]).filter((t) => !mine.includes(t)).length
    said.push(`${os}: ${mine.length} files, ${timed} timed by the run, ${kept} kept, ${mine.length - timed - kept} new (the median), ${dropped} dropped (gone, or not run on ${os})`)
    return refreshDurations(current[os], run, mine)
  })
  const same = TIMED_OS.every((os) => Object.keys(next[os]).length === Object.keys(current[os]).length && Object.entries(next[os]).every(([t, secs]) => current[os][t] === secs))
  if (same) return `${DURATIONS}: unchanged\n${said.join('\n')}`
  writeFileSync(file, formatDurations(next, `the shards' vitest JSON reports, refreshed ${today.toISOString().slice(0, 10)}`))
  return `${DURATIONS}: refreshed\n${said.join('\n')}`
}

export function formatDurations(durations: DurationsByOs, source: string): string {
  const section = (os: TimedOs) => {
    const files = Object.keys(durations[os])
      .sort()
      .map((f) => `    ${JSON.stringify(f)}: ${durations[os][f]}`)
    return `  "${os}": {\n${files.join(',\n')}\n  }`
  }
  return `{\n  "source": ${JSON.stringify(source)},\n${TIMED_OS.map(section).join(',\n')}\n}\n`
}

export type SplitFiles = { base: (file: string) => string | null; now: (file: string) => string | null; atBase?: (file: string) => boolean }

const atBase = (files: SplitFiles, file: string) => (files.atBase ? files.atBase(file) : files.base(file) !== null)

export const SPLIT_MAX_PIECES = 5
export const SPLIT_LINES = 50
export const SPLIT_LINES_PER_PIECE = 20

const TEST_FILE = /\.(test|test-helpers)\.(ts|tsx|mts|mjs)$/
const isTestFile = (file: string) => TEST_FILE.test(file)
const isTest = (file: string) => TEST_FILE.exec(file)?.[1] === 'test'

function mayBePieceOf(whole: string, piece: string, files: SplitFiles): boolean {
  const dir = whole.slice(0, whole.lastIndexOf('/') + 1)
  const stem = whole.slice(dir.length).split('.')[0] ?? ''
  const name = piece.slice(dir.length)
  return piece.startsWith(dir) && !name.includes('/') && (name.startsWith(`${stem}-`) || name.startsWith(`${stem}.`)) && isTestFile(piece) === isTestFile(whole) && !atBase(files, piece)
}

export function piecesOf(wholes: readonly string[], candidates: readonly string[], files: SplitFiles): Map<string, string[]> {
  const lines = (text: string | null) => (text === null ? 0 : text.split('\n').length)
  const out = new Map<string, string[]>()
  const taken = new Set<string>()
  for (const whole of wholes) {
    const pieces = candidates.filter((f) => !taken.has(f) && mayBePieceOf(whole, f, files))
    if (pieces.length === 0 || pieces.length > SPLIT_MAX_PIECES) continue
    const now = files.now(whole)
    const lost = lines(files.base(whole)) - lines(now)
    const size = pieces.reduce((sum, f) => sum + lines(files.now(f)), 0)
    if ((now !== null && lost <= 0) || size > lost + (now === null ? SPLIT_LINES : 0) + SPLIT_LINES_PER_PIECE * pieces.length) continue
    for (const f of pieces) taken.add(f)
    out.set(whole, pieces)
  }
  return out
}

export const splitPieces = (main: readonly string[], current: readonly string[], candidates: readonly string[], files: SplitFiles): Map<string, string[]> =>
  piecesOf(main.filter((f) => !current.includes(f) && files.now(f) === null), candidates, files)

export function droppedPieces(tests: readonly string[], picked: ReadonlySet<string>, changed: readonly string[], files: SplitFiles, pickedAtBase: (test: string) => boolean): Map<string, string[]> {
  const unpicked = tests.filter((t) => !picked.has(t))
  const wholes = changed.filter((w) => unpicked.some((t) => mayBePieceOf(w, t, files)) && pickedAtBase(w))
  return piecesOf(wholes, unpicked, files)
}

export function droppedPiecesSince(base: string, tests: readonly string[], picked: ReadonlySet<string>, root = ROOT): Map<string, string[]> {
  const changed = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=DM', base, '--'], { cwd: root, encoding: 'utf8' }).split('\0').filter(isTest)
  const before = treeAt(base, root)
  const atBase = osSelector(new Map(), before, everyOsTestsIn(before, root))
  return droppedPieces(tests, picked, changed, splitFiles(before, workingTree(root)), (t) => atBase.whyEveryOs(t) !== null)
}

const OS_LAYER_MODULE = 'tooling/os-layer.js'

export function everyOsTestsIn(tree: Tree = WORKING_TREE, root = ROOT): EveryOsTest[] {
  if (!tree.isFile(OS_LAYER_MODULE)) return []
  const script = `${tree.read(OS_LAYER_MODULE)}\nprocess.stdout.write(JSON.stringify(EVERY_OS_TESTS))\n`
  const list: unknown = JSON.parse(execFileSync(process.execPath, ['--input-type=module'], { cwd: root, input: script, encoding: 'utf8' }))
  const isEntry = (t: unknown): t is EveryOsTest => typeof t === 'object' && t !== null && 'file' in t && typeof t.file === 'string' && 'why' in t && typeof t.why === 'string'
  if (!Array.isArray(list) || !list.every(isEntry)) throw new Error(`${OS_LAYER_MODULE}: EVERY_OS_TESTS is not a list of { file, why }`)
  return list
}

function splitFiles(before: Tree | null, now: Tree): SplitFiles {
  const text = (tree: Tree | null, file: string) => (tree?.isFile(file) ? tree.read(file) : null)
  return { base: (f) => text(before, f), now: (f) => text(now, f), atBase: (f) => before?.isFile(f) ?? false }
}

export const splitFilesAt = (base: string | null): SplitFiles => splitFiles(base === null ? null : treeAt(base), WORKING_TREE)

export function tightened(text: string, offenders: ReadonlySet<string>, renames: readonly Rename[] = [], files?: SplitFiles): string {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const isPath = (l: string) => l.trim() !== '' && !l.trim().startsWith('#')
  const moved = new Map(renames.map(({ from, to }) => [from, to]))
  const listed = [...new Set(lines.filter(isPath).map((l) => moved.get(l.trim()) ?? l.trim()))]
  const added = files ? [...offenders].filter((o) => !listed.includes(o)) : []
  const pieces = files ? [...splitPieces(listed, listed.filter((f) => files.now(f) !== null), added, files).values()].flat() : []
  const paths = [...listed, ...pieces].filter((p) => offenders.has(p)).sort()
  let next = 0
  const kept = lines.flatMap((l) => {
    if (!isPath(l)) return [l]
    const path = paths[next]
    if (path === undefined) return []
    next++
    return [path]
  })
  return [...kept, ...paths.slice(next)].join('\n') + '\n'
}

function renamesSinceMain(): Rename[] {
  const base = baseCommit(ROOT, process.env.CC_LINT_BASE ?? 'origin/main')
  return (base && renamesSince(ROOT, base)) || []
}

async function main(argv: string[]) {
  if (argv.includes('--tighten')) {
    const file = `${ROOT}${OS_ALLOWLIST}`
    const before = readFileSync(file, 'utf8')
    const base = baseCommit(ROOT, process.env.CC_LINT_BASE ?? 'origin/main')
    const after = tightened(before, new Set(await repo.offenders(repoFiles())), renamesSinceMain(), splitFilesAt(base))
    if (after !== before) writeFileSync(file, after)
    const count = (t: string) => parseOsAllowlist(t).length
    console.error(`${OS_ALLOWLIST}: ${count(before)} -> ${count(after)} lines`)
    return
  }
  if (argv.includes('--offenders')) {
    process.stdout.write((await repo.offenders(repoFiles())).join('\n') + '\n')
    return
  }
  if (argv.includes('--refresh-durations')) {
    const args = argv.filter((x) => !x.startsWith('--'))
    for (const a of args) {
      if (!TIMED_OS.some((os) => a.startsWith(`${os}=`) && a.length > os.length + 1)) throw new Error(`--refresh-durations ${a}: expected <${TIMED_OS.join('|')}>=<vitest JSON report>`)
    }
    const reports = perOs((os) => args.filter((a) => a.startsWith(`${os}=`)).map((a) => a.slice(os.length + 1)))
    if (TIMED_OS.every((os) => reports[os].length === 0)) throw new Error(`usage: tsx tooling/os-tests.ts --refresh-durations <${TIMED_OS.join('|')}>=<vitest JSON report>...`)
    const all = await vitestFiles()
    const tests = { windows: timedTests(await repo.selectTests(all), all), macos: macTests(await repo.selectMacTests(all)), linux: linuxTests(all) }
    console.error(refreshDurationsFile(`${ROOT}${DURATIONS}`, reports, tests))
    return
  }
  const out = argv[argv.indexOf('--out') + 1]
  if (!argv.includes('--out') || !out) throw new Error('usage: tsx tooling/os-tests.ts --out <file> [--shard i/n] [--macos | --linux] | --offenders | --tighten | --refresh-durations <os>=<report>...')
  const shard = shardOf(argv)
  const all = await vitestFiles()
  const os: TimedOs = argv.includes('--macos') ? 'macos' : argv.includes('--linux') ? 'linux' : 'windows'
  const picked = os === 'linux' ? linuxTests(all) : os === 'macos' ? macTests(await repo.selectMacTests(all)) : await repo.selectTests(all)
  const why = argv.includes('--why') && os !== 'linux'
  writeTests(out, picked, os, shard)
  if (why) for (const t of picked) console.error(`${t}: ${repo.whyEveryOs(t)}`)
  const byPackage = new Map<string, [number, number]>()
  for (const t of all) {
    const [top = '', name = ''] = t.split('/')
    const key = top === 'packages' ? `${top}/${name}` : top
    const [n, of] = byPackage.get(key) ?? [0, 0]
    byPackage.set(key, [n + (picked.includes(t) ? 1 : 0), of + 1])
  }
  console.error(`tests picked: ${picked.length} of ${all.length} (${[...byPackage].map(([k, [n, of]]) => `${k} ${n}/${of}`).join(', ')})`)
  console.error(`written to ${out}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2))
}
