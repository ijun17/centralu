/**
 * `pnpm e2e --affected` (#2373): the UI scenarios a branch changed, in the engines the config runs in (its
 * `metadata.e2eBrowser`, read from Playwright's listing: readListing), one after the other under one e2e lock
 * (tooling/with-e2e-lock.ts). A spec is affected when it, or a file it imports through the repository's own files at any
 * depth, differs from where the branch left main, uncommitted and untracked files included (specsReaching); every spec
 * is when the change reaches the config or a file it names (configReached). Not followed, as they name no file TypeScript resolves: a file read without an import (a JSON fixture read from disk),
 * an imported asset (`import url from './a.png'`), a module loaded through `createRequire`, and an `import()` of a path
 * built at run time (a template string). Given CI's list (CC_CHANGED_FILES), a changed file that is not code reaches
 * the specs that reach a code file naming it, and every spec when none does or its name is common (withNamingFiles). Each engine's specs are the ones Playwright lists for it, so a `-webkit.spec.ts`
 * twin, which a one-engine run leaves out (playwright.config.ts), is left out here too. A spec drives a browser: it
 * imports e2e/ helpers, and only a few of those import the window's or the host's code (the theme, for one), so most
 * changes to the window pick no spec. When none is picked and CI's screen check (screenFiles,
 * .github/scripts/ci-changes.mjs) says the change reaches the screen, the run says to pick the specs near it by name.
 * `--affected` takes no filter of its own: a filter given with it widens the run (Playwright runs what any filter matches).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/** The flag `pnpm e2e` takes for this; Playwright never sees it. */
export const AFFECTED = '--affected'

export type Engine = 'chromium' | 'webkit'

/** Where the branch left main, or null when main is not in this checkout. */
export function mergeBase(cwd = process.cwd(), main = 'origin/main'): string | null {
  try {
    return execFileSync('git', ['merge-base', 'HEAD', main], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {
    return null
  }
}

/** The files of the working tree (relative to `cwd`, the repository's root) that differ from `base`, untracked ones included. */
export function changedFiles(base: string, cwd = process.cwd()): string[] {
  const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean)
  return [...git(['diff', '--name-only', '--no-renames', '-z', base]), ...git(['ls-files', '--others', '--exclude-standard', '-z'])]
}

/**
 * The changed files a CI batch names in CC_CHANGED_FILES (build.yml's `changes` answer `changed`,
 * .github/scripts/ci-changes.mjs): a JSON list of repository paths, read by `--affected` and tooling/os-tests.ts
 * --reaching. Null when empty or unset: the whole list runs.
 */
export function changedFilesOf(text: string | undefined): string[] | null {
  if (!text) return null
  const value: unknown = JSON.parse(text)
  if (!Array.isArray(value) || !value.every((f): f is string => typeof f === 'string')) throw new Error('CC_CHANGED_FILES: expected a JSON list of file paths')
  return value
}

/** A file an import can name: what an import walk follows, and the only kind of file that can name another for `namingFiles` */
export const CODE_FILE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/

/** The repository's files, tracked or new (not ignored), with `/` */
export function repositoryFiles(cwd = process.cwd()): string[] {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean)
}

/** More files than this naming one: its name says too little to narrow on (`namingFiles`) */
export const NAMING_FILES_MAX = 5
/** Names (without the extension) many files carry and code builds into paths, so a text that has one points at no one file */
const COMMON_NAMES = new Set(['index', 'config', 'types', 'main', 'package', 'tsconfig', 'readme', 'settings', 'data', 'fixture', 'test'])

/**
 * The code files among `files` (the repository's paths) whose text names `file`: where a change the import walk cannot
 * follow (a fixture read from disk, a script a test starts by its path) is read from, so a batch's run (#2729) runs the
 * tests that reach those instead of every test. A text names it when it holds its stem (its file name up to the first dot,
 * so a helper that builds `${stem}.golden.txt` counts); when other files of the repository share its file name, its path
 * from the nearest folder none of them has (`antigravity-1.5.2/signed-out.jsonl`), since a stem or a name points at
 * any of them and a helper building the path from parts is not seen; a file of a Centralu
 * app is named by the app's name (`appOf`). With `by: 'name'` the whole file name is asked instead of the stem (the
 * scripts a reached file is also started as). Null when that does not narrow it, and the whole list runs: no file names
 * it (it may be found by a pattern or a folder walk), its twins leave no folder of its own, its stem is a common one
 * (COMMON_NAMES), or more than `max` files name it. The one rule of the OS tests' narrowing (tooling/os-tests.ts
 * --reaching) and the scenarios' (`--affected` given CC_CHANGED_FILES).
 */
export function namingFiles(file: string, files: readonly string[], read: (file: string) => string, o: { max?: number; by?: 'stem' | 'name' } = {}): string[] | null {
  const app = appOf(file)
  const name = basename(file)
  const stem = name.replace(/\..*$/, '')
  if (!app && COMMON_NAMES.has(stem.toLowerCase())) return null
  let word = app ?? (o.by === 'name' ? name : stem)
  const twins = app ? [] : files.filter((f) => f !== file && basename(f) === name)
  if (twins.length) {
    // The path from the nearest folder no twin has: only a text holding that tells them apart
    const parts = file.split('/')
    const at = parts.slice(0, -1).findLastIndex((seg) => twins.every((t) => !t.split('/').includes(seg)))
    if (at < 0) return null
    word = parts.slice(at).join('/')
  }
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Whole: `update` is not named by `apply-update.ts`. Of twins, a string that is just the stem names it too: a helper
  // that builds the path from it (`recording('load')`) cannot be told from one building a twin's, so it counts
  const holds = new RegExp(`(?<![\\w-])${escape(word)}(?![\\w-])${twins.length ? `|['"\`]${escape(stem)}['"\`]` : ''}`)
  const naming = files.filter((f) => f !== file && CODE_FILE.test(f) && holds.test(read(f)))
  return naming.length === 0 || naming.length > (o.max ?? NAMING_FILES_MAX) ? null : naming
}

/** The app a file of a Centralu app (`.centralu/apps/<app>/`) belongs to: the runtime runs it from its folder by that name, and no test names the file itself */
const appOf = (file: string): string | null => /^\.centralu\/apps\/([^/]+)\//.exec(file)?.[1] ?? null

/**
 * `changed` (repository paths under `root`) with, for each file that is not code (no import names it), the code files
 * naming it (namingFiles): the files the specs' import walk then looks for. Null when one is named by no file or by a
 * common name: every spec is affected.
 */
export function withNamingFiles(changed: string[], root: string): string[] | null {
  const unseen = changed.filter((f) => !CODE_FILE.test(f))
  if (!unseen.length) return changed
  const files = repositoryFiles(root)
  const texts = new Map<string, string>()
  const read = (f: string): string => {
    if (!texts.has(f)) texts.set(f, statSync(join(root, f), { throwIfNoEntry: false })?.isFile() ? readFileSync(join(root, f), 'utf8') : '')
    return texts.get(f) ?? ''
  }
  const reach = [...changed]
  for (const file of unseen) {
    const naming = namingFiles(file, files, read)
    if (!naming) return null
    reach.push(...naming)
  }
  return reach
}

/**
 * The argument that keeps one engine's results (traces, error context) in `test-results/<engine>` beside the config
 * (`--config` or `-c`), where Playwright would put them: each run empties its output folder first, so one shared folder
 * would keep only the last engine's.
 */
export function engineOutput(args: string[], engine: string): string {
  return `--output=${join(dirname(configOf(args)), 'test-results', engine)}`
}

/**
 * A command line without Playwright's `--shard` (`--shard=i/n` or `--shard i/n`): the listing `--affected` picks from is every
 * spec, so that each shard of a CI job picks the same ones and then runs its own share of them.
 */
export function withoutShard(args: string[]): string[] {
  return args.filter((a, i) => !a.startsWith('--shard=') && a !== '--shard' && args[i - 1] !== '--shard')
}

/** The config a Playwright command line names (`--config`, `--config=` or `-c`), as given; Playwright's default without one. */
export function configOf(args: string[]): string {
  let config = 'playwright.config.ts'
  for (const [i, a] of args.entries()) {
    if (a.startsWith('--config=')) config = a.slice('--config='.length)
    else if (a === '--config' || a === '-c') config = args[i + 1] ?? config
  }
  return config
}

/** What a listing says: its spec files, and the engines a run of the config is in. */
export type Listing = { specs: string[]; engines: Engine[] }

/**
 * Playwright's `--list --reporter=json`. The specs (absolute): each top-level suite is one file, named relative to the
 * config's `rootDir`. The engines: the config's own `metadata.e2eBrowser` (an engine, or `mixed`: Chromium with the twins
 * in WebKit, which CI runs as every spec in each), since the listing's projects do not carry their browserName. Answers
 * why not when the listing is not that, or names errors (a spec that does not load).
 */
export function readListing(json: string): Listing | { why: string } {
  let listing: unknown
  try {
    listing = JSON.parse(json)
  } catch {
    return { why: 'the listing is not JSON' }
  }
  if (typeof listing !== 'object' || listing === null) return { why: 'the listing is not an object' }
  const errors = 'errors' in listing && Array.isArray(listing.errors) ? listing.errors : []
  const messages = errors.map((e: unknown) => (typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message.split('\n')[0] : 'an error'))
  if (messages.length) return { why: messages.join('; ') }
  const config = 'config' in listing && typeof listing.config === 'object' && listing.config !== null ? listing.config : {}
  const rootDir = 'rootDir' in config ? config.rootDir : null
  const suites = 'suites' in listing ? listing.suites : null
  if (typeof rootDir !== 'string' || !Array.isArray(suites)) return { why: 'the listing names no rootDir or suites' }
  const files = suites.map((s: unknown) => (typeof s === 'object' && s !== null && 'file' in s && typeof s.file === 'string' ? s.file : null))
  if (files.includes(null)) return { why: 'a suite of the listing names no file' }
  const metadata = 'metadata' in config && typeof config.metadata === 'object' && config.metadata !== null ? config.metadata : {}
  const named = 'e2eBrowser' in metadata ? metadata.e2eBrowser : undefined
  const engines: Engine[] | null = named === 'mixed' ? ['chromium', 'webkit'] : named === 'chromium' || named === 'webkit' ? [named] : null
  if (!engines) return { why: 'the config names no engine (metadata.e2eBrowser: chromium, webkit or mixed)' }
  return { specs: [...new Set(files.filter((f) => f !== null).map((f) => resolve(rootDir, f)))], engines }
}

/** The repository's compiler options (tsconfig.json at `root`), so an import resolves as tsc resolves it, `paths` included. */
function compilerOptions(root: string): ts.CompilerOptions {
  const read = ts.readConfigFile(join(root, 'tsconfig.json'), (p) => ts.sys.readFile(p))
  return ts.parseJsonConfigFileContent(read.config, ts.sys, root).options
}

/** A path as one key on every system: absolute, and on Windows without regard to case or the separator. */
const keyOf = (path: string): string => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))

/**
 * The files of `specs` that are one of `changed`, or import one through the repository's own files at any depth (all
 * absolute paths; `root` the repository's). Imports resolve as tsc resolves them; one into node_modules is not followed
 * (a workspace package resolves to its source through tsconfig's `paths`). A spec's tests are often defined in a fixture
 * the spec imports, so the file a test is defined in does not say which spec a change reaches.
 */
export function specsReaching(specs: string[], changed: string[], root: string): string[] {
  return reaching(specs, changed, root, () => true)
}

/**
 * The files of `starts` that are one of `changed` or import one at any depth, following the imports `follow` takes
 * (by the specifier as written), resolved as tsc resolves them and never into node_modules (all absolute paths).
 */
function reaching(starts: string[], changed: string[], root: string, follow: (specifier: string) => boolean): string[] {
  const options = compilerOptions(root)
  const touched = new Set(changed.map(keyOf))
  const imports = new Map<string, string[]>()
  const importsOf = (file: string): string[] => {
    const known = imports.get(keyOf(file))
    if (known) return known
    let found: string[] = []
    try {
      found = ts
        .preProcessFile(readFileSync(file, 'utf8'), true, true)
        .importedFiles.filter((i) => follow(i.fileName))
        .map((i) => ts.resolveModuleName(i.fileName, file, options, ts.sys).resolvedModule?.resolvedFileName)
        .filter((f): f is string => f !== undefined)
        .map((f) => resolve(f))
        .filter((f) => !/[\\/]node_modules[\\/]/.test(f))
    } catch {
      // A file that cannot be read imports nothing that can be followed
    }
    imports.set(keyOf(file), found)
    return found
  }
  return starts.filter((start) => {
    const seen = new Set<string>()
    const queue = [resolve(start)]
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      const key = keyOf(file)
      if (touched.has(key)) return true
      if (seen.has(key)) continue
      seen.add(key)
      queue.push(...importsOf(file))
    }
    return false
  })
}

/**
 * The files of the Playwright config `config` (absolute) that a change in `changed` reaches (`root` the repository's): the
 * config and the files it imports, and each file it names by a relative path in a string (its setup and teardown, its
 * reporters, a web server's script in its command) with the files that one imports by a relative path. A word that does
 * not start with `./` or `../` is not taken for a path: a path the config builds (`join(dirname(...), 'x.ts')`), or one
 * quoted inside a command (`node '../x.mjs'`). Every spec runs
 * through them, so a change to one reaches every spec. Read from the config's own source, so a file it starts naming
 * counts at once. A named file's imports of workspace packages are not followed: a spec that uses that code imports it
 * itself (the reporter's error text helper would otherwise make every protocol change a run of every spec). A config that
 * cannot be read reaches nothing here: Playwright's listing then says why.
 */
export function configReached(config: string, changed: string[], root: string): string[] {
  const named = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const word of node.text.split(/\s+/)) {
        if (!word.startsWith('./') && !word.startsWith('../')) continue
        const file = resolve(dirname(config), word)
        if (statSync(file, { throwIfNoEntry: false })?.isFile()) named.add(file)
      }
    }
    ts.forEachChild(node, visit)
  }
  let source: string
  try {
    source = readFileSync(config, 'utf8')
  } catch {
    return []
  }
  visit(ts.createSourceFile(config, source, ts.ScriptTarget.Latest, true))
  return [
    ...reaching([config], changed, root, () => true),
    ...reaching([...named], changed, root, (specifier) => specifier.startsWith('.')),
  ]
}

/**
 * The filter that picks one spec file (absolute) and no other: Playwright reads a filter as a regular expression over a
 * test file's path. The spec's own folder is part of it, so `a.spec.ts` does not pick `x/a.spec.ts`; any separator.
 */
export function specFilter(spec: string): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return `(^|[\\\\/])${[basename(dirname(spec)), basename(spec)].map(escape).join('[\\\\/]')}$`
}

/** What a run that picked no spec says: nothing ran, and when the screen changed, how to run the specs near the change. */
export function noSpecLines(base: string, screen: boolean): string[] {
  const none = `e2e: no spec is or imports a file that differs from ${base.slice(0, 10)}; nothing ran.`
  if (!screen) return [none]
  return [none, 'e2e: this change reaches the screen (CI runs every spec for it): run the specs near it by name, `CI=1 pnpm e2e <filter>`.']
}

/**
 * Whether `files` (relative to `cwd`, the repository's root) reach the screen: CI's one definition, asked of
 * `ci-changes.mjs --screen` (the files on stdin). An answer that cannot be had is taken to say yes: the run
 * then only names a filter.
 */
export function reachesScreen(files: string[], cwd = process.cwd()): boolean {
  try {
    const script = fileURLToPath(new URL('../.github/scripts/ci-changes.mjs', import.meta.url))
    const answer: unknown = JSON.parse(execFileSync(process.execPath, [script, '--screen'], { cwd, input: JSON.stringify(files), encoding: 'utf8' }))
    return !(typeof answer === 'object' && answer !== null && 'screen' in answer && answer.screen === false)
  } catch {
    return true
  }
}

/**
 * One `--affected` run under the lock. The command is listed first as it is run (`list` given null; a listing starts no
 * browser and no server), which names the engines its config is in. When the change reaches the config (`config`: the
 * config's files it reaches, as shown), every spec, in each engine in turn. Otherwise each engine's specs are the ones
 * listed for it (the first listing's, when there is one engine) and the affected ones picked (`pick`); nothing more when
 * no engine has one; then each engine with any, in turn, given its specs (`run` given null: every spec). `stopCode` is
 * the exit code a signal that reached the runner asks for, or null: once there is one, nothing further starts. Answers the
 * exit code: of several runs, the first failing one's; 1 when a listing fails.
 */
export async function runAffected(o: {
  base: string
  config: () => string[]
  list: (engine: Engine | null) => Promise<Listing | { why: string }>
  pick: (specs: string[]) => string[]
  run: (engine: Engine, specs: string[] | null) => Promise<number>
  stopCode: () => number | null
  screen: () => boolean
  say: (line: string) => void
}): Promise<number> {
  /** The listing of `engine` (null: as the command is run), or the exit code that ends the run */
  const list = async (engine: Engine | null): Promise<Listing | number> => {
    const listed = await o.list(engine)
    const stopped = o.stopCode()
    if (stopped !== null) return stopped
    if (!('why' in listed)) return listed
    o.say(`e2e: the specs${engine ? ` in ${engine}` : ''} could not be listed: ${listed.why}`)
    return 1
  }
  const first = await list(null)
  if (typeof first === 'number') return first
  const config = o.config()
  if (config.length) {
    o.say(`e2e: the change reaches ${config.join(', ')}: the config, or a file it imports or names (setup, teardown, a reporter, a web server), which every spec runs through.`)
    return runEach(first.engines.map((engine) => [engine, null]), o)
  }
  const picked: [Engine, string[]][] = []
  for (const engine of first.engines) {
    const listed = first.engines.length === 1 ? first : await list(engine)
    if (typeof listed === 'number') return listed
    picked.push([engine, o.pick(listed.specs)])
  }
  if (picked.every(([, specs]) => !specs.length)) {
    for (const line of noSpecLines(o.base, o.screen())) o.say(line)
    return 0
  }
  return runEach(picked, o)
}

/** Each engine's run in turn (null: every spec), none started once a signal came; the first failing run's exit code. */
async function runEach(
  runs: [Engine, string[] | null][],
  o: { run: (engine: Engine, specs: string[] | null) => Promise<number>; stopCode: () => number | null; say: (line: string) => void },
): Promise<number> {
  let code = 0
  for (const [engine, specs] of runs) {
    const stop = o.stopCode()
    if (stop !== null) return code || stop
    if (specs?.length === 0) {
      o.say(`e2e: no affected spec runs in ${engine}`)
      continue
    }
    o.say(specs ? `e2e: ${specs.length} affected spec(s) in ${engine}: ${specs.map((s) => basename(s)).join(', ')}` : `e2e: every spec in ${engine}`)
    const ran = await o.run(engine, specs)
    if (code === 0) code = ran
  }
  return code
}
