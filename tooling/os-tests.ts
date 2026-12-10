/**
 * The tests that run on every OS (#1599, docs/plans/os-layer.md §6): what the Windows unit job runs. Linux runs all.
 *
 * A test runs on every OS when it touches the OS, or anything it imports does, directly or through other modules.
 * "Touches the OS" is asked of each file with the lint rules themselves (tooling/eslint-platform-checks.js), so the
 * selection cannot disagree with the lint:
 * - `local/os-imports`, everywhere: it imports an OS module (`node:fs`, `node:child_process`, …), or reaches the OS
 *   through `process` (`process.kill`, `process.cwd()`, `process.env.PATH`, …) or `node:url`'s path conversions;
 * - `local/platform-checks`: it asks which OS this is (`process.platform`, `=== 'win32'`), as a test that skips a
 *   case on an OS does;
 * - or it is in the OS layer (tooling/os-layer.js `inOsLayer`), or named in `EVERY_OS_TESTS`.
 *
 * Only the checked code counts (tooling/os-layer.js `isChecked`: the packages, the apps, the npm launcher and their
 * tests). A test outside it (tooling/*.test.ts) does not count its own OS imports, nor those of the tooling and
 * scripts it imports: those read the repository as data (the repository-content guards), and run on Linux only
 * unless what they reach in the checked code touches the OS, or they ask which OS this is. A checked test that
 * touches the OS is on the allowlist, and runs.
 *
 *   tsx tooling/os-tests.ts --out <file> [--shard i/n]   the selected tests, one path per line (vitest.config.ts
 *                                                        `CC_TEST_FILES` reads it); with --shard, shard i of n,
 *                                                        balanced by the measured times (`balance`)
 *   tsx tooling/os-tests.ts --macos [--shard i/n] --out <file>
 *                                                        the same for the macOS job's full run: those, and the tests that
 *                                                        make folders in the OS temp folder (`selectMacTests`), within
 *                                                        `MAC_TESTS`; balanced by the Mac's times
 *   tsx tooling/os-tests.ts --linux [--shard i/n] --out <file>
 *                                                        every test `verify`'s shards run (`linuxTests`), balanced by
 *                                                        Linux's times
 *   tsx tooling/os-tests.ts --remote-node [--shard i/n] --out <file>
 *                                                        every test the host's tests on the remote's Node run
 *                                                        (`REMOTE_NODE_TESTS`), not only those that touch the OS; with
 *                                                        --shard, balanced as above (the Windows job runs two shards)
 *   … --reaching                                         with any of the above: only the tests a change can affect
 *                                                        (`reachingTests`), the files in CC_CHANGED_FILES (a JSON list);
 *                                                        the count is `tests` on $GITHUB_OUTPUT
 *   tsx tooling/os-tests.ts --offenders                  the checked files that touch the OS outside the layer
 *   tsx tooling/os-tests.ts --tighten                    takes off the allowlist every line the code no longer needs
 *                                                        (`pnpm os:tighten`); never adds one
 *   tsx tooling/os-tests.ts --refresh-durations <windows|macos|linux>=<vitest JSON report>...
 *                                                        rewrites tooling/test-durations.json from each OS's reports, for
 *                                                        the tests this checkout runs there (`timedTests`, `macTests`,
 *                                                        `linuxTests`, `refreshDurations`)
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Linter, type Rule } from 'eslint'
import tseslint from 'typescript-eslint'
import { CODE_FILE as CODE, changedFilesOf, namingFiles, repositoryFiles } from './e2e-affected.js'
import { startsTests, tsStarts } from './ts-starts.js'
import plugin, { loadedSpecifier } from './eslint-platform-checks.js'
import { baseCommit, renamesSince, type Rename } from './lint-allowlist.js'
import { EVERY_OS_TESTS, OS_ALLOWLIST, TS_STARTS_BY_HAND, inOsLayer, isChecked, isRepoApp, parseOsAllowlist } from './os-layer.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * The tests of the job `host tests, remote Node` (build.yml): the host, its protocol and shared helpers, and the npm
 * launcher's tests and the key-pairing vector's. A path prefix each, as the Linux job passes them to vitest, which
 * tooling/build-workflow.test.ts holds equal to this list. The Windows job runs them in shards (`--remote-node --shard`).
 */
export const REMOTE_NODE_TESTS = ['packages/agent-host', 'packages/protocol', 'packages/common', 'tooling/launcher-', 'tooling/key-pairing-vector'] as const

/** The tests of `all` that the remote Node's job runs: a path starting with one of `REMOTE_NODE_TESTS`, as vitest's filter reads it */
export const remoteNodeTests = (all: readonly string[]): string[] => all.filter((t) => REMOTE_NODE_TESTS.some((p) => t.startsWith(p)))

/**
 * The files whose times `tooling/test-durations.json` holds: those the Windows unit shards run (`selected`) and those the
 * remote Node's Windows shards run (`remoteNodeTests`). The two overlap; the unit shards alone left the rest (94 of 525) at the
 * median, and the remote Node's shards, which split by these times too, 6.0 and 9.1 minutes apart.
 */
export const timedTests = (selected: readonly string[], all: readonly string[]): string[] => [...new Set([...selected, ...remoteNodeTests(all)])].sort()

/** Where the macOS job's full run looks: of these, the tests `selectMacTests` picks (build.yml `macos-tests`) */
export const MAC_TESTS = ['packages/agent-host', 'packages/protocol', 'packages/common', 'tooling/'] as const
export const macTests = (picked: readonly string[]): string[] => picked.filter((t) => MAC_TESTS.some((p) => t.startsWith(p)))

/** What `verify`'s Linux shards run: every test but tooling/styles.test.ts, which the verify job runs whole (its beforeAll builds the app) */
export const LINUX_LEFT_OUT = 'tooling/styles.test.ts'
export const linuxTests = (all: readonly string[]): string[] => all.filter((t) => t !== LINUX_LEFT_OUT)

/** What a file says about the OS, and what it imports */
export type Scan = {
  /** The import specifiers, as written: static, `export … from`, `import()` and `require` with a string */
  imports: string[]
  /** It imports an OS module (`local/os-imports`) */
  touchesOs: boolean
  /** It asks which OS this is (`local/platform-checks`) */
  asksOs: boolean
  /** It makes or resolves a folder in the OS temp folder (`mkdtemp`, `tmpdir()`, `realpath`): what macOS answers differently (`/var` is a link, #1695) */
  usesTempFolder: boolean
}

let collected: string[] = []
/** vitest's calls that load a module by path: what they name is followed as an import (it may be the real module) */
const VI_LOADS = new Set(['mock', 'doMock', 'importActual', 'importMock'])
const collect: Rule.RuleModule = {
  create: () => {
    // What a node loads, by the lint rule's own reading (`loadedSpecifier`)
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

/** `mkdtemp`, `realpath` (and `realpathSync.native`) and `tmpdir`, called by name or as a member (`fs.mkdtempSync`, `os.tmpdir()`), and the variables the temp folder is named by (`process.env.TMPDIR`) */
const TEMP_FOLDER_CALLS = /^(mkdtemp|mkdtempSync|realpath|realpathSync|tmpdir)$/
const TEMP_FOLDER_VARIABLES = /^(TMPDIR|TMP|TEMP)$/
const tempFolder: Rule.RuleModule = {
  create: (context) => ({
    CallExpression: (n) => {
      const c = n.callee
      let name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.property.type === 'Identifier' ? c.property.name : ''
      // `realpathSync.native(…)` is the call of `realpathSync`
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

/** The repository's files as a selection reads them: the working tree's, or a commit's (`treeAt`) */
export type Tree = { read: (file: string) => string; isFile: (file: string) => boolean }

/** The files of the working tree at `root` (a folder path ending in a separator) */
const workingTree = (root: string): Tree => ({
  read: (file) => readFileSync(`${root}${file}`, 'utf8'),
  isFile: (file) => existsSync(`${root}${file}`) && statSync(`${root}${file}`).isFile(),
})

const WORKING_TREE = workingTree(ROOT)

/** Code a process can start by its path (`node x.mjs`): the files a test may also start rather than import */
const STARTED = /\.(mjs|mts|cjs|js)$/

/** The config every vitest run of the repository loads */
const VITEST_CONFIG = 'vitest.config.ts'

/** The files of `commit` in the repository at `root` */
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

/**
 * The selection's questions, over `tree` (the working tree by default) with `virtual` files laid over it (for tests), and
 * `everyOs` for the tests picked whatever they import
 */
export function osSelector(virtual: ReadonlyMap<string, string> = new Map(), tree: Tree = WORKING_TREE, everyOs: readonly EveryOsTest[] = EVERY_OS_TESTS) {
  const scans = new Map<string, Scan>()
  const read = (file: string) => virtual.get(file) ?? tree.read(file)
  const isFile = (file: string) => virtual.has(file) || tree.isFile(file)

  /** Scans a file (a repository path with `/`) once */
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

  /**
   * The repository file a specifier names, or null for a package outside it. `@cc/<package>` is vitest.config.ts's
   * alias for packages/<package>/src/index.ts, and `@cc/<package>/<name>` for its src/<name>/index.ts or src/<name>.ts (`@cc/protocol/client`). A relative specifier that names no file fails: a test whose imports
   * cannot be followed is not left out quietly. A file that is not code (a JSON, a stylesheet) imports nothing.
   */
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

  /**
   * Does this module, which a test reaches, touch the OS? Only the checked code and the repository's own apps count
   * (`isRepoApp`: they run on the person's machine too). The build and release scripts, tooling and e2e work on the
   * repository and touch files for that, so a test is not about the OS for importing them, nor for a helper that asks
   * the OS only to set its time limits (tooling/test-timing.ts). They are still followed, to what they import.
   */
  const touches = (file: string) => {
    if (inOsLayer(file)) return true
    if (!isChecked(file) && !isRepoApp(file)) return false
    const s = scanFile(file)
    return s.touchesOs || s.asksOs
  }

  /** Why a test runs on every OS, or null: the first module on its import path that touches the OS */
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

  /**
   * The files of `files` that `keep` keeps, giving the event loop a turn after each: scanning the repository takes
   * 10–50 s, and in a test, one synchronous stretch that long fails it in the stall watch (tooling/vitest-stall-setup.ts,
   * #368) and, past 60 s, the whole vitest run.
   */
  async function filterYielding(files: readonly string[], keep: (f: string) => boolean): Promise<string[]> {
    const out: string[] = []
    for (const f of files) {
      if (keep(f)) out.push(f)
      await new Promise((done) => setImmediate(done))
    }
    return out
  }

  /** The tests that run on every OS, of `tests` */
  const selectTests = (tests: readonly string[]): Promise<string[]> => filterYielding(tests, (t) => whyEveryOs(t) !== null)

  /** Does this test, or a module it imports (a script, a helper), make or resolve a folder in the OS temp folder? */
  const reachesTempFolder = (test: string): boolean => [...importClosure(test)].some((f) => scanFile(f).usesTempFolder)

  /**
   * The tests the macOS job runs on a full run: those that run on every OS, and the tests that make or resolve folders in
   * the OS temp folder, whose answers differ on a Mac (`/var` is a link to `/private/var`, #1695) wherever they sit.
   */
  const selectMacTests = (tests: readonly string[]): Promise<string[]> => filterYielding(tests, (t) => whyEveryOs(t) !== null || reachesTempFolder(t))

  const closures = new Map<string, Set<string>>()
  /** A file and every repository file it imports, at any depth (once per file: the tree a selector reads does not change) */
  function importClosure(file: string): Set<string> {
    const known = closures.get(file)
    if (known) return known
    const seen = new Set<string>([file])
    closures.set(file, seen)
    const queue = [file]
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const spec of scanFile(next).imports) {
        const target = resolveImport(next, spec)
        if (target && !seen.has(target)) {
          seen.add(target)
          queue.push(target)
        }
      }
    }
    return seen
  }

  /**
   * The tests of `tests` a change can affect (#2729, a merge queue batch): those that are, or import at any depth, a file
   * of `changed`, or start one by its path (`reachClosure`: tooling/ts-starts.ts, held complete by tooling/os-layer.test.ts,
   * is why a .ts module is followed by imports and starts alone), and those reaching a script that names a changed one
   * whole (namingFiles: a .mjs/.mts/.cjs/.js file a test also starts by a path it builds). All of `tests` when the import walk cannot see a change's reach: a changed file that is not code,
   * code that no test of `all` imports or that is deleted, a file of a Centralu app (run from its folder), a name another
   * tracked file shares, a file naming it that no test imports, or vitest's config, the setup files it names and what
   * they import (`harness`, which every test file runs through). Text cannot see a path built from parts, so it only adds
   * to what imports reach. Code under `e2e/` that no test imports reaches nothing: vitest does not run the scenarios.
   * `changed` holds no documents.
   */
  async function reachingTests(tests: readonly string[], changed: readonly string[], all: readonly string[], files: readonly string[]): Promise<string[]> {
    const tested = new Map<string, Set<string>>()
    for (const t of all) {
      if (isFile(t)) tested.set(t, reachClosure(t, files))
      await new Promise((done) => setImmediate(done))
    }
    if (changed.some((f) => harness(files).has(f))) return [...tests]
    const reached = (f: string) => [...tested.values()].some((c) => c.has(f))
    const readOrNothing = (f: string) => (isFile(f) ? read(f) : '')
    const hits = new Set<string>()
    for (const file of changed) {
      if (file.startsWith('e2e/') && CODE.test(file) && !reached(file)) continue
      if (file.startsWith('.centralu/apps/') || !CODE.test(file) || !reached(file)) return [...tests]
      hits.add(file)
      if (!STARTED.test(file)) continue
      const naming = namingFiles(file, files, readOrNothing)
      if (!naming || !naming.every(reached)) return [...tests]
      for (const f of naming) hits.add(f)
    }
    return tests.filter((t) => [...hits].some((f) => tested.get(t)?.has(f)))
  }

  /**
   * A test's import closure with what it starts by path (tooling/ts-starts.ts, and TS_STARTS_BY_HAND), and what those
   * import and start, at any depth: what a change can reach a test through. Not the OS selection's own closure, which
   * reads imports only.
   */
  function reachClosure(test: string, files: readonly string[]): Set<string> {
    const seen = new Set<string>()
    const queue = [test]
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (seen.has(next)) continue
      seen.add(next)
      for (const spec of scanFile(next).imports) {
        const target = resolveImport(next, spec)
        if (target) queue.push(target)
      }
      queue.push(...startedBy(next, files))
    }
    return seen
  }

  const starts = new Map<string, string[]>()
  /** The files `file` starts by its path, when it is a test or a test helper */
  function startedBy(file: string, files: readonly string[]): string[] {
    const known = starts.get(file)
    if (known) return known
    const found = startsTests(file) && isFile(file) ? tsStarts(file, files, (f) => (isFile(f) ? read(f) : '')).flatMap((s) => s.files) : []
    const all = [...found, ...TS_STARTS_BY_HAND.filter((h) => h.file === file).flatMap((h) => h.starts)]
    starts.set(file, all)
    return all
  }

  /** vitest's config, the files of `files` it names by their path (its setup files), and what each imports at any depth */
  function harness(files: readonly string[]): Set<string> {
    const config = read(VITEST_CONFIG)
    const named = files.filter((f) => CODE.test(f) && !/\.test\.[a-z]+$/.test(f) && config.includes(`./${f}`))
    return new Set([VITEST_CONFIG, ...named].flatMap((f) => [...importClosure(f)]))
  }

  /** The checked files that import an OS module outside the layer: what the allowlist holds */
  const offenders = async (files: readonly string[]): Promise<string[]> =>
    (await filterYielding(files, (f) => isChecked(f) && CODE.test(f) && !inOsLayer(f) && scanFile(f).touchesOs)).sort()

  return { scanFile, resolveImport, whyEveryOs, selectTests, selectMacTests, reachingTests, offenders, isFile }
}

const repo = osSelector()

/** The repository's files, tracked or new (not ignored), with `/` */
export const repoFiles = (): string[] => repositoryFiles(ROOT).filter((f) => repo.isFile(f))

/**
 * The test files vitest runs (vitest.config.ts's projects), with `/`: all of them, or those `listed` names (a file
 * as `CC_TEST_FILES` takes it)
 */
export async function vitestFiles(listed?: string): Promise<string[]> {
  const { createVitest } = await import('vitest/node')
  const env = process.env.CC_TEST_FILES
  if (listed === undefined) delete process.env.CC_TEST_FILES
  else process.env.CC_TEST_FILES = listed
  let vitest: Awaited<ReturnType<typeof createVitest>> | undefined
  try {
    // Inside the try: a config that refuses the list throws here, and the variable is still put back
    vitest = await createVitest('test', { watch: false, run: true, config: `${ROOT}vitest.config.ts` }, {}, {})
    const specs = await vitest.globTestSpecifications()
    const files = [...new Set(specs.map((s) => posix.relative(ROOT.replace(/\\/g, '/'), s.moduleId.replace(/\\/g, '/'))))]
    return files.sort()
  } finally {
    await vitest?.close()
    if (env === undefined) delete process.env.CC_TEST_FILES
    else process.env.CC_TEST_FILES = env
  }
}

/**
 * Each test file's time in seconds, by repository path, on each OS whose shards split by time: Windows (the unit shards
 * and the remote Node's), macOS and Linux (`verify`'s). Read by `balance`; rewritten by `--refresh-durations` from the
 * shards' vitest JSON reports, which build.yml keeps as the `<os>-test-times-*` artifacts of every run (docs/plans/os-layer.md §6.4).
 */
export const DURATIONS = 'tooling/test-durations.json'

/** The OSes the file times: one OS's times do not stand for another's (a Mac starts processes faster; a test may skip on one) */
export const TIMED_OS = ['windows', 'macos', 'linux'] as const
export type TimedOs = (typeof TIMED_OS)[number]

export type Durations = Record<string, number>
export type DurationsByOs = Record<TimedOs, Durations>

/**
 * What loading a test file costs on top of its tests' time, which a vitest JSON report does not count: a file timed at
 * 0 s still takes this. Measured on run 48224388439, (collect + prepare + setup) / files of each OS's shards: Windows
 * 0.77 to 1.04 s, macOS 0.43, Linux 0.45 to 0.55.
 */
export const COLLECT_SECS: Record<TimedOs, number> = { windows: 0.9, macos: 0.45, linux: 0.5 }

/** One value per timed OS, each `of` that OS */
const perOs = <T>(of: (os: TimedOs) => T): Record<TimedOs, T> => ({ windows: of('windows'), macos: of('macos'), linux: of('linux') })

export function parseDurations(text: string): DurationsByOs {
  const parsed: unknown = JSON.parse(text)
  const sections = new Map(typeof parsed === 'object' && parsed !== null ? Object.entries(parsed) : [])
  return perOs((os) => {
    const files: unknown = sections.get(os)
    if (typeof files !== 'object' || files === null) throw new Error(`${DURATIONS}: no "${os}"`)
    const out: Durations = {}
    for (const [file, secs] of Object.entries(files)) if (typeof secs === 'number' && secs >= 0) out[file] = secs
    return out
  })
}

export const readDurations = (): DurationsByOs => parseDurations(readFileSync(`${ROOT}${DURATIONS}`, 'utf8'))

/** What a test with no measured time weighs: the median of those of `tests` that have one, and at least a second */
function fallbackWeight(tests: readonly string[], durations: Durations): number {
  const known = tests.map((t) => durations[t]).filter((d): d is number => d !== undefined).sort((a, b) => a - b)
  return Math.max(1, known[Math.floor(known.length / 2)] ?? 1)
}

/**
 * Splits tests into `shards` lists of about equal time: longest first, each to the lightest list so far, ties by path,
 * so that every shard computes the same split. A file weighs its measured time plus `collectSecs`, what loading it
 * costs (`COLLECT_SECS`: without it the files timed at 0 s all fell in one shard, and the remote Node's Windows shards
 * ran 379 and 204 files, run 48224388439). A file with no measured time weighs the median of those that have one, and
 * at least a second: a new test is usually an ordinary one.
 */
export function balance(tests: readonly string[], durations: Durations, shards: number, collectSecs: number): string[][] {
  const fallback = fallbackWeight(tests, durations)
  const weight = (t: string) => (durations[t] ?? fallback) + collectSecs
  const order = [...tests].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))
  const lists = Array.from({ length: shards }, () => ({ files: [] as string[], secs: 0 }))
  for (const t of order) {
    const lightest = lists.reduce((min, l) => (l.secs < min.secs ? l : min))
    lightest.files.push(t)
    lightest.secs += weight(t)
  }
  return lists.map((l) => l.files.sort())
}

/** A test's path in the repository, from the absolute path a runner reported: from its first top folder of tests */
function repoPathOf(name: string): string {
  const p = name.replace(/\\/g, '/')
  const at = ['/packages/', '/tooling/', '/apps/'].map((d) => p.indexOf(d)).filter((i) => i >= 0)
  return at.length > 0 ? p.slice(Math.min(...at) + 1) : p
}

/** The per-file times in vitest JSON reports (`--reporter=json`), in seconds; the longest when a file repeats */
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

/**
 * The file `--refresh-durations` writes: exactly the `tests` this checkout selects (they exist here), each with
 * - the run's time when the run timed it;
 * - else its entry in `current`, so a file the run did not cover (the run predates it, or skipped it) keeps its time;
 * - else the median of those two kinds (`balance`'s own rule): a file that is new, such as a piece of a split.
 * A file the run or `current` names that is not in `tests` (deleted, renamed, or no longer run on Windows) is dropped.
 * The run may come from an older tree than `tests`, so its names are never trusted to exist.
 */
export function refreshDurations(current: Durations, run: Durations, tests: readonly string[]): Durations {
  const timed: Durations = {}
  for (const t of tests) {
    const secs = run[t] ?? current[t]
    if (secs !== undefined) timed[t] = secs
  }
  const fallback = fallbackWeight(tests, timed)
  return Object.fromEntries(tests.map((t) => [t, timed[t] ?? fallback]))
}

/**
 * `--refresh-durations`: rewrites the durations `file` from the vitest JSON reports at `reportFiles`, each OS's from its
 * own shards' reports, for the `tests` this checkout runs on that OS (`refreshDurations`), and answers the lines to print.
 * An OS with no reports keeps its times (a run that skipped its job). The file is left alone when only the date would
 * change (the weekly job pushes only when the times differ). It throws when an OS's reports time fewer than half of its
 * `tests`: an empty or wrong report would otherwise replace every time with the old ones or the median, under a run's name.
 */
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
    // Dropped: what the file named that is not run here (gone, or not run on this OS now); the run's own extra names are not counted
    const dropped = Object.keys(current[os]).filter((t) => !mine.includes(t)).length
    said.push(`${os}: ${mine.length} files, ${timed} timed by the run, ${kept} kept, ${mine.length - timed - kept} new (the median), ${dropped} dropped (gone, or not run on ${os})`)
    return refreshDurations(current[os], run, mine)
  })
  const same = TIMED_OS.every((os) => Object.keys(next[os]).length === Object.keys(current[os]).length && Object.entries(next[os]).every(([t, secs]) => current[os][t] === secs))
  if (same) return `${DURATIONS}: unchanged\n${said.join('\n')}`
  writeFileSync(file, formatDurations(next, `the shards' vitest JSON reports, refreshed ${today.toISOString().slice(0, 10)}`))
  return `${DURATIONS}: refreshed\n${said.join('\n')}`
}

/** tooling/test-durations.json's text: each OS's files sorted, one per line */
export function formatDurations(durations: DurationsByOs, source: string): string {
  const section = (os: TimedOs) => {
    const files = Object.keys(durations[os])
      .sort()
      .map((f) => `    ${JSON.stringify(f)}: ${durations[os][f]}`)
    return `  "${os}": {\n${files.join(',\n')}\n  }`
  }
  return `{\n  "source": ${JSON.stringify(source)},\n${TIMED_OS.map(section).join(',\n')}\n}\n`
}

/** What the split rule reads of a file: its text at main's merge base and in the working tree, null when it is not there */
export type SplitFiles = { base: (file: string) => string | null; now: (file: string) => string | null }

/**
 * At most this many pieces are cut from a file, and together they may hold `SPLIT_LINES_PER_PIECE` lines each more than it
 * lost, and `SPLIT_LINES` more when it is gone: what is left of a shortened file keeps its own setup
 */
export const SPLIT_MAX_PIECES = 5
export const SPLIT_LINES = 50
export const SPLIT_LINES_PER_PIECE = 20

const TEST_FILE = /\.(test|test-helpers)\.(ts|tsx|mts|mjs)$/
/** A test or a test helper */
const isTestFile = (file: string) => TEST_FILE.test(file)
/** A test, not its helper */
const isTest = (file: string) => TEST_FILE.exec(file)?.[1] === 'test'

/**
 * May `piece` have been cut from `whole`:
 * - it is in its folder and is named by its stem (the name up to the first dot) and then `-` or `.`
 *   (`install-windows.test.ts` to `install-windows-update.test.ts` and `install-windows.test-helpers.ts`);
 * - it was not there at `base`: a file that existed already (`links/away.ts` beside a removed `links/away.test.ts`) is not a piece;
 * - it is a test or test helper when `whole` was one, and neither when it was not: a test lends nothing to shipped code.
 */
function mayBePieceOf(whole: string, piece: string, files: SplitFiles): boolean {
  const dir = whole.slice(0, whole.lastIndexOf('/') + 1)
  const stem = whole.slice(dir.length).split('.')[0] ?? ''
  const name = piece.slice(dir.length)
  return piece.startsWith(dir) && !name.includes('/') && (name.startsWith(`${stem}-`) || name.startsWith(`${stem}.`)) && files.base(piece) === null && isTestFile(piece) === isTestFile(whole)
}

/**
 * The files of `wholes` that this change removed or shortened, each with the `candidates` it was cut into: those that
 * may be its pieces (`mayBePieceOf`), at most `SPLIT_MAX_PIECES`, together no longer than the lines it lost by
 * `SPLIT_LINES_PER_PIECE` for each (the imports each repeats) and `SPLIT_LINES` when it is gone (the setup moved to a
 * helper): the same code cut in pieces, not more of it. A candidate goes to the first file that takes it.
 */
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
    // A file still there was cut only if it lost lines: a new test beside one left as it was is no piece of it
    if ((now !== null && lost <= 0) || size > lost + (now === null ? SPLIT_LINES : 0) + SPLIT_LINES_PER_PIECE * pieces.length) continue
    for (const f of pieces) taken.add(f)
    out.set(whole, pieces)
  }
  return out
}

/**
 * The files that may take the allowlist line of a file this change removed (`os-layer.test.ts` and `tightened` both ask):
 * the pieces (`piecesOf`) of each file of `main`'s list that is gone now, among the `candidates` (files the list would gain:
 * the lines the list has that main's has not, or the offenders it lacks). A file that fits none is a new offender.
 */
export const splitPieces = (main: readonly string[], current: readonly string[], candidates: readonly string[], files: SplitFiles): Map<string, string[]> =>
  piecesOf(main.filter((f) => !current.includes(f) && files.now(f) === null), candidates, files)

/**
 * The tests of `tests` that this change cut (`piecesOf`) from a test the selection picked at main's merge base, and that it
 * does not pick now (#2402), each under the test it was cut from. The selection is made file by file, so a piece whose own
 * text earns it nothing (the OS question stayed in the other piece) would leave Windows without a word. `changed` are the
 * tests changed or removed since the base, and `pickedAtBase` asks the selection there.
 */
export function droppedPieces(tests: readonly string[], picked: ReadonlySet<string>, changed: readonly string[], files: SplitFiles, pickedAtBase: (test: string) => boolean): Map<string, string[]> {
  const unpicked = tests.filter((t) => !picked.has(t))
  const wholes = changed.filter((w) => unpicked.some((t) => mayBePieceOf(w, t, files)) && pickedAtBase(w))
  return piecesOf(wholes, unpicked, files)
}

/**
 * `droppedPieces` of the repository at `root` since `base`, for the tests the selection picks now. The selection at the
 * base reads the base's `EVERY_OS_TESTS`: a test listed there for what its imports do not show loses its line when it is
 * removed, and its pieces are the ones that cannot earn the selection from their own text.
 */
export function droppedPiecesSince(base: string, tests: readonly string[], picked: ReadonlySet<string>, root = ROOT): Map<string, string[]> {
  const changed = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=DM', base, '--'], { cwd: root, encoding: 'utf8' }).split('\0').filter(isTest)
  const before = treeAt(base, root)
  const atBase = osSelector(new Map(), before, everyOsTestsIn(before, root))
  return droppedPieces(tests, picked, changed, splitFiles(before, workingTree(root)), (t) => atBase.whyEveryOs(t) !== null)
}

const OS_LAYER_MODULE = 'tooling/os-layer.js'

/**
 * `EVERY_OS_TESTS` of `tree`'s tooling/os-layer.js, none without one. The list is code (entries built with `map`), so a Node
 * of its own runs it from its text, where a relative import resolves against nothing: the module may import Node's alone.
 */
export function everyOsTestsIn(tree: Tree = WORKING_TREE, root = ROOT): EveryOsTest[] {
  if (!tree.isFile(OS_LAYER_MODULE)) return []
  const script = `${tree.read(OS_LAYER_MODULE)}\nprocess.stdout.write(JSON.stringify(EVERY_OS_TESTS))\n`
  const list: unknown = JSON.parse(execFileSync(process.execPath, ['--input-type=module'], { cwd: root, input: script, encoding: 'utf8' }))
  const isEntry = (t: unknown): t is EveryOsTest => typeof t === 'object' && t !== null && 'file' in t && typeof t.file === 'string' && 'why' in t && typeof t.why === 'string'
  if (!Array.isArray(list) || !list.every(isEntry)) throw new Error(`${OS_LAYER_MODULE}: EVERY_OS_TESTS is not a list of { file, why }`)
  return list
}

/** What the split rule reads of `before` (none: nothing was there) and `now` */
function splitFiles(before: Tree | null, now: Tree): SplitFiles {
  const text = (tree: Tree | null, file: string) => (tree?.isFile(file) ? tree.read(file) : null)
  return { base: (f) => text(before, f), now: (f) => text(now, f) }
}

/** The files of the working tree, with the text at `base` (none when there is no merge base to read) */
export const splitFilesAt = (base: string | null): SplitFiles => splitFiles(base === null ? null : treeAt(base), WORKING_TREE)

/**
 * The allowlist's text with every line the code no longer needs taken out (`--tighten`): a file that moved behind the
 * layer, or is gone. A file git sees renamed since main (`renames`, which `pnpm lint:tighten` follows too) keeps its
 * line under its new path, and the pieces of a file cut up in this change (`splitPieces`, given `files`) take its line; nothing
 * else is added, so a new offender still fails `os-layer.test.ts`. Comments stay where
 * they are and the paths stay sorted. The merge queue runs it on a conflict in the list
 * (`.centralu/apps/project-board/project.json` `queue.conflicts.mechanical`): two pull requests that each take out a
 * line next to the other's conflict in git, and the merged tree says which lines are left.
 */
export function tightened(text: string, offenders: ReadonlySet<string>, renames: readonly Rename[] = [], files?: SplitFiles): string {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const isPath = (l: string) => l.trim() !== '' && !l.trim().startsWith('#')
  const moved = new Map(renames.map(({ from, to }) => [from, to]))
  const listed = [...new Set(lines.filter(isPath).map((l) => moved.get(l.trim()) ?? l.trim()))]
  const added = files ? [...offenders].filter((o) => !listed.includes(o)) : []
  const pieces = files ? [...splitPieces(listed, listed.filter((f) => files.now(f) !== null), added, files).values()].flat() : []
  const paths = [...listed, ...pieces].filter((p) => offenders.has(p)).sort()
  // Each path line takes the next kept path in order; a path line left over is dropped
  let next = 0
  const kept = lines.flatMap((l) => {
    if (!isPath(l)) return [l]
    const path = paths[next]
    if (path === undefined) return []
    next++
    return [path]
  })
  // The pieces sort after the paths that took a line, or among them: what is left of the sorted list goes last
  return [...kept, ...paths.slice(next)].join('\n') + '\n'
}

/** The files git sees renamed since main (`CC_LINT_BASE`, which the merge queue sets, else origin/main); none when unknown */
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
    // `<os>=<vitest JSON report>`, one argument per report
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
  if (!argv.includes('--out') || !out) throw new Error('usage: tsx tooling/os-tests.ts --out <file> [--shard i/n] [--macos | --remote-node | --linux] | --offenders | --tighten | --refresh-durations <os>=<report>...')
  const shardArg = argv.includes('--shard') ? argv[argv.indexOf('--shard') + 1] : undefined
  const shard = shardArg === undefined ? null : /^(\d+)\/(\d+)$/.exec(shardArg)
  if (shardArg !== undefined && (!shard || Number(shard[1]) < 1 || Number(shard[1]) > Number(shard[2]))) throw new Error(`--shard ${shardArg}: expected i/n with 1 <= i <= n`)
  const all = await vitestFiles()
  const os: TimedOs = argv.includes('--macos') ? 'macos' : argv.includes('--linux') ? 'linux' : 'windows'
  const whole = argv.includes('--remote-node') ? remoteNodeTests(all) : os === 'linux' ? linuxTests(all) : os === 'macos' ? macTests(await repo.selectMacTests(all)) : await repo.selectTests(all)
  const changed = argv.includes('--reaching') ? changedFilesOf(process.env.CC_CHANGED_FILES) : null
  const picked = changed ? await repo.reachingTests(whole, changed, all, repoFiles()) : whole
  if (changed) console.error(`tests a change of ${changed.length} file(s) can affect: ${picked.length} of ${whole.length}`)
  const why = argv.includes('--why') && !argv.includes('--remote-node') && os !== 'linux'
  let mine = picked
  if (shard) {
    const durations = readDurations()[os]
    const lists = balance(picked, durations, Number(shard[2]), COLLECT_SECS[os])
    mine = lists[Number(shard[1]) - 1] ?? []
    const secs = lists.map((l) => Math.round(l.reduce((sum, t) => sum + (durations[t] ?? 0) + COLLECT_SECS[os], 0)))
    console.error(`shard ${shardArg}: ${mine.length} test files; ${os} seconds per shard, loading included: ${secs.join(', ')}`)
  }
  writeFileSync(out, mine.join('\n') + '\n')
  // The step that runs the list skips an empty one: vitest fails when it finds no test file
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tests=${mine.length}\n`)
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
