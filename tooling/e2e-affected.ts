import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const AFFECTED = '--affected'

export type Engine = 'chromium' | 'webkit'

export function mergeBase(cwd = process.cwd(), main = 'origin/main'): string | null {
  try {
    return execFileSync('git', ['merge-base', 'HEAD', main], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {
    return null
  }
}

export function changedFiles(base: string, cwd = process.cwd()): string[] {
  const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean)
  return [...git(['diff', '--name-only', '--no-renames', '-z', base]), ...git(['ls-files', '--others', '--exclude-standard', '-z'])]
}

export function changedFilesOf(text: string | undefined): string[] | null {
  if (!text) return null
  const value: unknown = JSON.parse(text)
  if (!Array.isArray(value) || !value.every((f): f is string => typeof f === 'string')) throw new Error('CC_CHANGED_FILES: expected a JSON list of file paths')
  return value
}

const CODE_FILE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/

export const unseenByImports = (changed: readonly string[]): boolean => changed.some((f) => !CODE_FILE.test(f))

export function engineOutput(args: string[], engine: string): string {
  return `--output=${join(dirname(configOf(args)), 'test-results', engine)}`
}

export function withoutShard(args: string[]): string[] {
  return args.filter((a, i) => !a.startsWith('--shard=') && a !== '--shard' && args[i - 1] !== '--shard')
}

export function configOf(args: string[]): string {
  let config = 'playwright.config.ts'
  for (const [i, a] of args.entries()) {
    if (a.startsWith('--config=')) config = a.slice('--config='.length)
    else if (a === '--config' || a === '-c') config = args[i + 1] ?? config
  }
  return config
}

export type Listing = { specs: string[]; engines: Engine[] }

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

function compilerOptions(root: string): ts.CompilerOptions {
  const read = ts.readConfigFile(join(root, 'tsconfig.json'), (p) => ts.sys.readFile(p))
  return ts.parseJsonConfigFileContent(read.config, ts.sys, root).options
}

const keyOf = (path: string): string => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))

export function specsReaching(specs: string[], changed: string[], root: string): string[] {
  return reaching(specs, changed, root, () => true)
}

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
    } catch {}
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

export function specFilter(spec: string): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return `(^|[\\\\/])${[basename(dirname(spec)), basename(spec)].map(escape).join('[\\\\/]')}$`
}

export function noSpecLines(base: string, screen: boolean): string[] {
  const none = `e2e: no spec is or imports a file that differs from ${base.slice(0, 10)}; nothing ran.`
  if (!screen) return [none]
  return [none, 'e2e: this change reaches the screen (CI runs every spec for it): run the specs near it by name, `CI=1 pnpm e2e <filter>`.']
}

export function reachesScreen(files: string[], cwd = process.cwd()): boolean {
  try {
    const script = fileURLToPath(new URL('../.github/scripts/ci-changes.mjs', import.meta.url))
    const answer: unknown = JSON.parse(execFileSync(process.execPath, [script, '--screen'], { cwd, input: JSON.stringify(files), encoding: 'utf8' }))
    return !(typeof answer === 'object' && answer !== null && 'screen' in answer && answer.screen === false)
  } catch {
    return true
  }
}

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
