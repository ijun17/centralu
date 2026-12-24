import { execFileSync } from 'node:child_process'
import { availableParallelism, totalmem } from 'node:os'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { getHeapStatistics } from 'node:v8'
import type { ESLint, Linter } from 'eslint'
import { ARCHIVE_ALLOWED } from './guard-exceptions.js'

export const ALLOWLIST_DIR = 'tooling/lint-allowlist'

export const ONE_THREAD_HEAP_MB = 4096
const TWO_THREADS_MEMORY_BYTES = 12 * 1024 ** 3
const lintThreads = (totalMemBytes: number, heapMb: number): 'off' | 2 => (totalMemBytes < TWO_THREADS_MEMORY_BYTES && heapMb >= ONE_THREAD_HEAP_MB ? 'off' : 2)

export const lintHeapMb = (totalMemBytes: number): number => Math.min(4096, Math.max(2048, Math.floor((totalMemBytes / 1048576) * 0.5)))

export const ASSERTION_RULE = 'guard/type-assertions'

export const guardOptions = (cwd: string): ESLint.Options => ({ cwd, concurrency: Math.max(2, Math.min(4, availableParallelism())), overrideConfigFile: join(cwd, 'tooling', 'eslint-guard-pass.js') })

export async function guardRun(root: string, configRoot = root): Promise<ESLint.LintResult[]> {
  const { ESLint: Linter } = await import('eslint')
  const results = await new Linter({ ...guardOptions(root), overrideConfigFile: join(configRoot, 'tooling', 'eslint-guard-pass.js') }).lintFiles(['.'])
  for (const r of results) r.messages = r.messages.filter((m) => !(m.ruleId === null && m.severity === 1 && /noInlineConfig|File ignored/.test(m.message)))
  return results
}

export async function guardPassFor(root: string, paths: string[], configRoot = root, ceiling: Readonly<Record<string, number>> = ASSERTIONS): Promise<{ all: ESLint.LintResult[]; shown: ESLint.LintResult[]; totals: Record<string, number>; over: string[]; under: string[] }> {
  const all = await guardRun(root, configRoot)
  const totals = assertionTotals(root, all)
  const named = (file: string) => paths.length === 0 || paths.some((p) => relative(root, file).split(sep).join('/').startsWith(p.split(sep).join('/').replace(/^\.\//, '').replace(/\/$/, '')))
  const shown = all.filter((r) => r.messages.length > 0 && named(r.filePath))
  return { all, shown, totals, ...overAndUnder(totals, ceiling) }
}

export const eslintOptions = (cwd: string, totalMemBytes = totalmem(), heapMb = getHeapStatistics().heap_size_limit / 1048576): ESLint.Options => ({ cwd, concurrency: lintThreads(totalMemBytes, heapMb) })

export const ASSERTIONS: Readonly<Record<string, number>> = {
  'apps/desktop': 3,
  'apps/web': 6,
  'packages/agent-host': 297,
  'packages/core': 1,
  'packages/platform': 3,
  'packages/protocol': 0,
  'packages/ui': 121,
}

export function overAndUnder(actual: Record<string, number>, ceiling: Readonly<Record<string, number>>): { over: string[]; under: string[] } {
  const over = Object.entries(actual)
    .filter(([pkg, n]) => n > (ceiling[pkg] ?? 0))
    .map(([pkg, n]) => `${pkg}: ${n}, ceiling ${ceiling[pkg] ?? 0}`)
  const under = Object.entries(ceiling)
    .filter(([pkg, n]) => (actual[pkg] ?? 0) < n)
    .map(([pkg]) => `${pkg}: ${actual[pkg] ?? 0}`)
  return { over, under }
}

export function tightenAssertions(source: string, actual: Record<string, number>): string {
  const block = /(export const ASSERTIONS\b[^=]*=\s*\{)([^}]*)(\})/
  const entry = /(['"])([^'"]+)\1(\s*:\s*)(\d+)/g
  return source.replace(block, (_all, head: string, body: string, tail: string) => head + body.replace(entry, (_m, quote: string, pkg: string, colon: string, n: string) => quote + pkg + quote + colon + String(Math.min(Number(n), actual[pkg] ?? 0))) + tail)
}

export function assertionTotals(root: string, results: ESLint.LintResult[]): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const r of results) {
    const counted = r.messages.filter((m) => m.ruleId === ASSERTION_RULE)
    if (counted.length === 0) continue
    const pkg = packageOf(relativeFile(root, r.filePath))
    totals[pkg] = (totals[pkg] ?? 0) + counted.length
    r.messages = r.messages.filter((m) => m.ruleId !== ASSERTION_RULE)
    recount(r)
  }
  return totals
}

export const ARCHIVE_USED_RULE = 'guard/archive-allowed-used'

export function archiveUses(results: ESLint.LintResult[]): Set<number> {
  const used = new Set<number>()
  for (const r of results) {
    const counted = r.messages.filter((m) => m.ruleId === ARCHIVE_USED_RULE)
    if (counted.length === 0) continue
    for (const m of counted) used.add(Number(m.message))
    r.messages = r.messages.filter((m) => m.ruleId !== ARCHIVE_USED_RULE)
    recount(r)
  }
  return used
}

export function unusedArchiveEntries(used: ReadonlySet<number>, entries: readonly { file: string; text: string; why: string }[] = ARCHIVE_ALLOWED): string[] {
  return entries.flatMap((entry, i) =>
    used.has(i) ? [] : [`tooling/guard-exceptions.js ARCHIVE_ALLOWED: «${entry.why}» (files /${entry.file}/, text /${entry.text}/) is used by no file: remove the entry`],
  )
}

export { LISTABLE_RULES } from './listable-rules.js'
import { LISTABLE_RULES } from './listable-rules.js'

const HEADER = [
  '# Type-aware lint findings that predate the rules (#1339): <file> <rule> <count>, one per line, sorted.',
  '# Lowered by `pnpm lint:tighten`, which also moves a file\'s lines along a rename git sees; no line may be new or higher than main\'s.',
]

export type Allowlist = Map<string, Map<string, number>>

export function packageOf(file: string): string {
  const [top = '', name = ''] = file.split('/')
  return top === 'packages' || top === 'apps' ? `${top}/${name}` : top
}

export const listFileOf = (pkg: string) => `${pkg.replace('/', '-')}.txt`

export function parseList(text: string, name: string): Allowlist {
  const out: Allowlist = new Map()
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) return
    const m = /^(\S+) (\S+) ([1-9]\d*)$/.exec(line)
    if (!m) throw new Error(`${name}:${i + 1}: expected "<file> <rule> <count>", got "${line}"`)
    const [, file = '', rule = '', count = ''] = m
    if (!LISTABLE_RULES.has(rule)) throw new Error(`${name}:${i + 1}: ${rule} is not a type-aware rule; its findings cannot be listed`)
    const rules = out.get(file) ?? new Map<string, number>()
    if (rules.has(rule)) throw new Error(`${name}:${i + 1}: ${file} ${rule} is listed twice`)
    out.set(file, rules.set(rule, Number(count)))
  })
  return out
}

export function formatList(allow: Allowlist): string {
  const lines: string[] = []
  const byName = <T>([a]: [string, T], [b]: [string, T]) => (a < b ? -1 : a > b ? 1 : 0)
  for (const [file, rules] of [...allow].sort(byName)) {
    if (/\s/.test(file)) throw new Error(`cannot list "${file}": a list line holds no spaces`)
    for (const [rule, count] of [...rules].sort(byName)) lines.push(`${file} ${rule} ${count}`)
  }
  return [...HEADER, ...lines].join('\n') + '\n'
}

export function parseLists(texts: ReadonlyMap<string, string>): Allowlist {
  const out: Allowlist = new Map()
  for (const [name, text] of [...texts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const [file, rules] of parseList(text, name)) {
      if (listFileOf(packageOf(file)) !== name) throw new Error(`${name}: ${file} belongs in ${listFileOf(packageOf(file))}`)
      out.set(file, rules)
    }
  }
  return out
}

export function readAllowlist(root: string): Allowlist {
  const dir = join(root, ALLOWLIST_DIR)
  if (!existsSync(dir)) return new Map()
  const names = readdirSync(dir).filter((n) => n.endsWith('.txt'))
  return parseLists(new Map(names.map((n) => [n, readFileSync(join(dir, n), 'utf8')])))
}

export function writeAllowlist(root: string, allow: Allowlist): void {
  const dir = join(root, ALLOWLIST_DIR)
  mkdirSync(dir, { recursive: true })
  const byList = new Map<string, Allowlist>()
  for (const [file, rules] of allow) {
    const name = listFileOf(packageOf(file))
    const list = byList.get(name) ?? new Map<string, Map<string, number>>()
    byList.set(name, list.set(file, rules))
  }
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.txt'))) {
    if (!byList.has(name)) rmSync(join(dir, name))
  }
  for (const [name, list] of byList) writeFileSync(join(dir, name), formatList(list))
}

export const relativeFile = (root: string, filePath: string) => relative(root, filePath).split(sep).join('/')

export function countFindings(root: string, results: ESLint.LintResult[]): Allowlist {
  const out: Allowlist = new Map()
  for (const result of results) {
    const rules = new Map<string, number>()
    for (const m of result.messages) if (m.severity === 2 && m.ruleId && LISTABLE_RULES.has(m.ruleId)) rules.set(m.ruleId, (rules.get(m.ruleId) ?? 0) + 1)
    if (rules.size > 0) out.set(relativeFile(root, result.filePath), rules)
  }
  return out
}

export function otherErrors(results: ESLint.LintResult[]): number {
  return results.reduce((n, r) => n + r.messages.filter((m) => m.severity === 2 && !(m.ruleId && LISTABLE_RULES.has(m.ruleId))).length, 0)
}

export function countedFiles(root: string, results: ESLint.LintResult[]): Set<string> {
  const ignored = (r: ESLint.LintResult) => r.messages.some((m) => m.ruleId === null && m.severity === 1 && m.message.startsWith('File ignored'))
  return new Set(results.filter((r) => r.fatalErrorCount === 0 && !ignored(r)).map((r) => relativeFile(root, r.filePath)))
}

export type Over = { file: string; rule: string; count: number; allowed: number }

export function applyAllowlist(root: string, results: ESLint.LintResult[], allow: Allowlist): { over: Over[]; loose: Over[] } {
  const over: Over[] = []
  const loose: Over[] = []
  const counts = countFindings(root, results)
  const counted = countedFiles(root, results)
  for (const result of results) {
    const file = relativeFile(root, result.filePath)
    const listed = allow.get(file)
    if (!listed) continue
    const found = counts.get(file) ?? new Map<string, number>()
    const allowed = new Set<string>()
    for (const [rule, max] of listed) {
      const count = found.get(rule) ?? 0
      if (count > max) over.push({ file, rule, count, allowed: max })
      else allowed.add(rule)
      if (count < max && counted.has(file)) loose.push({ file, rule, count, allowed: max })
    }
    result.messages = result.messages.filter((m: Linter.LintMessage) => !(m.severity === 2 && m.ruleId && allowed.has(m.ruleId)))
    recount(result)
  }
  return { over, loose }
}

function recount(result: ESLint.LintResult): void {
  const errors = result.messages.filter((m) => m.severity === 2)
  const warnings = result.messages.filter((m) => m.severity === 1)
  result.errorCount = errors.length
  result.fatalErrorCount = errors.filter((m) => m.fatal).length
  result.fixableErrorCount = errors.filter((m) => m.fix).length
  result.warningCount = warnings.length
  result.fixableWarningCount = warnings.filter((m) => m.fix).length
}

const byKey = <T>([a]: [string, T], [b]: [string, T]) => (a < b ? -1 : a > b ? 1 : 0)

export type Rename = { from: string; to: string }

export function alongRenames(allow: Allowlist, renames: readonly Rename[]): Allowlist {
  const out: Allowlist = new Map([...allow].map(([file, rules]) => [file, new Map(rules)]))
  for (const { to } of renames) out.delete(to)
  for (const { from, to } of renames) {
    const moved = allow.get(from)
    out.delete(from)
    if (moved) out.set(to, new Map(moved))
  }
  return out
}

export type Move = { from: string; to: string; rule: string; count: number }

export function tighten(
  allow: Allowlist,
  found: Allowlist,
  counted: Set<string>,
  exists: (file: string) => boolean,
  renames: readonly Rename[] = [],
): { allow: Allowlist; moves: Move[] } {
  const moved = alongRenames(allow, renames.filter(({ from }) => allow.has(from)))
  const out: Allowlist = new Map()
  for (const [file, rules] of moved) {
    if (!exists(file)) continue
    const kept = new Map<string, number>()
    for (const [rule, max] of rules) {
      const n = counted.has(file) ? Math.min(max, found.get(file)?.get(rule) ?? 0) : max
      if (n > 0) kept.set(rule, n)
    }
    if (kept.size > 0) out.set(file, kept)
  }
  const moves: Move[] = []
  for (const { from, to } of renames) {
    for (const [rule, was] of allow.get(from) ?? []) {
      const count = Math.min(was, out.get(to)?.get(rule) ?? 0)
      if (count > 0) moves.push({ from, to, rule, count })
    }
  }
  return { allow: out, moves }
}

export function compareWithBase(base: Allowlist, current: Allowlist, renames: readonly Rename[] = [], added: readonly string[] = []): string[] {
  const expected = alongRenames(base, renames)
  for (const file of added) expected.delete(file)
  const raised: string[] = []
  for (const [file, rules] of [...current].sort(byKey)) {
    for (const [rule, n] of [...rules].sort(byKey)) {
      const was = expected.get(file)?.get(rule) ?? 0
      if (n > was) raised.push(`${file} ${rule} ${n} (main: ${was})`)
    }
  }
  return raised
}

const runGit = (root: string, ...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

export function baseCommit(root: string, ref: string): string | null {
  const head = runGit(root, 'rev-parse', 'HEAD')?.trim()
  let mergeBase = runGit(root, 'merge-base', 'HEAD', ref)?.trim()
  const mergeHead = runGit(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')?.trim()
  if (mergeHead) {
    const other = runGit(root, 'merge-base', mergeHead, ref)?.trim()
    if (other && (!mergeBase || (other !== mergeBase && runGit(root, 'merge-base', '--is-ancestor', mergeBase, other) !== null))) mergeBase = other
  }
  if (!head || !mergeBase) return null
  return mergeBase === head ? (runGit(root, 'rev-parse', '--verify', '--quiet', 'HEAD^1')?.trim() ?? null) : mergeBase
}

export function addedSince(root: string, base: string): string[] | null {
  const out = runGit(root, 'diff', '--name-only', '-z', '-M', '--diff-filter=A', base, '--')
  return out === null ? null : out.split('\0').filter(Boolean)
}

export function renamesSince(root: string, base: string): Rename[] | null {
  const out = runGit(root, 'diff', '--name-status', '-z', '-M', '--diff-filter=R', base, '--')
  if (out === null) return null
  return parseRenames(out)
}

export function parseRenames(out: string): Rename[] {
  const fields = out.split('\0')
  const renames: Rename[] = []
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [status = '', from = '', to = ''] = fields.slice(i, i + 3)
    if (/^R\d*$/.test(status) && from && to) renames.push({ from, to })
  }
  return renames
}

export type MainLists =
  | { kind: 'lists'; base: string; lists: Allowlist }
  | { kind: 'before-lists'; base: string }
  | { kind: 'no-base'; why: string }
  | { kind: 'unreadable'; why: string }

export function mainLists(root: string, ref: string): MainLists {
  const git = (...args: string[]) => runGit(root, ...args)
  const base = baseCommit(root, ref)
  if (!base) return { kind: 'no-base', why: `no merge base with ${ref} in this checkout (or HEAD is ${ref} and its parent is not here)` }
  const module = git('ls-tree', '--name-only', base, '--', 'tooling/lint-allowlist.ts')
  if (module === null) return { kind: 'unreadable', why: `could not read the tree of ${base}` }
  if (module.trim() === '') return { kind: 'before-lists', base }
  const names = git('ls-tree', '--name-only', base, '--', `${ALLOWLIST_DIR}/`)
  if (names === null) return { kind: 'unreadable', why: `could not read ${ALLOWLIST_DIR}/ at ${base}` }
  const texts = new Map<string, string>()
  for (const path of names.split('\n').filter((n) => n.endsWith('.txt'))) {
    const text = git('show', `${base}:${path}`)
    if (text === null) return { kind: 'unreadable', why: `could not read ${path} at ${base}` }
    texts.set(path.slice(ALLOWLIST_DIR.length + 1), text)
  }
  return { kind: 'lists', base, lists: parseLists(texts) }
}

export function assertionsOf(source: string): Record<string, number> | null {
  const block = /export const ASSERTIONS\b[^=]*=\s*\{([^}]*)\}/.exec(source)
  if (!block) return null
  const ceilings: Record<string, number> = {}
  for (const m of (block[1] ?? '').matchAll(/(['"])([^'"]+)\1\s*:\s*(\d+)/g)) ceilings[m[2] ?? ''] = Number(m[3])
  return ceilings
}

export function mainAssertions(root: string, ref: string): { kind: 'ceilings'; base: string; ceilings: Record<string, number> } | { kind: 'none' | 'unreadable'; why: string } {
  const base = baseCommit(root, ref)
  if (!base) return { kind: 'unreadable', why: `no merge base with ${ref} in this checkout` }
  const source = runGit(root, 'show', `${base}:tooling/lint-allowlist.ts`)
  if (source === null) return { kind: 'unreadable', why: `could not read tooling/lint-allowlist.ts at ${base}` }
  const found = assertionsOf(source)
  return found ? { kind: 'ceilings', base, ceilings: found } : { kind: 'none', why: `main has no ceilings yet at ${base}; this change brings them` }
}

export function lintHints(left: readonly Linter.LintMessage[]): string[] {
  const typeAware = left.filter((m) => m.ruleId?.startsWith('@typescript-eslint/'))
  if (typeAware.length === 0) return []
  return [
    'Type-aware findings (#1339). Fix new code; the lists hold only what predates the rules.',
    '  A renamed file: `pnpm lint:tighten` moves its lines to the new path. Code moved into another file is a new finding there.',
    ...(typeAware.some((m) => /type 'Error'/.test(m.message)) ? ["  `(e as Error).message`: errorMessage(e) from '@cc/protocol'."] : []),
    ...(typeAware.some((m) => m.ruleId === '@typescript-eslint/no-unnecessary-type-assertion') ? ['  An assertion a type made unnecessary: `pnpm exec eslint --fix <files>` takes it out.'] : []),
    '  Data from outside the process (JSON.parse, a file, a socket, a stream): a zod schema or a narrowing guard, never `as`.',
  ]
}

export function lintFailed(o: { errorsLeft: number; recording: boolean; othersLeft: number; assertionsOver?: number; archiveStale?: number }): boolean {
  if (o.recording) return o.othersLeft > 0
  return o.errorsLeft > 0 || (o.assertionsOver ?? 0) > 0 || (o.archiveStale ?? 0) > 0
}
