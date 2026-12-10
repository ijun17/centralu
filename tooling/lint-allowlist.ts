/**
 * The findings of the type-aware lint (#1339) that predate it, one list per package in tooling/lint-allowlist/.
 *
 * Each line says how many findings of one rule a file may hold: `<file> <rule> <count>`, sorted. A file that holds
 * more fails `pnpm lint` with all of them shown, as does any finding in a file or rule no line names. A file that
 * holds fewer, or a line whose file is gone, passes (`lintFailed` says why); `pnpm lint:tighten` and a weekly job
 * lower such lines. A list per package keeps two changes from editing the same file unless they work on the same
 * package.
 *
 * A count moves only with a file git sees renamed (`tighten`, `alongRenames`); code moved into another file is a new
 * finding there. tooling/type-aware-lint.test.ts compares the lists with main's (`mainLists`, `compareWithBase`):
 * no line may be new or higher but a renamed file's own, so no change can list a new finding, by hand or by command,
 * and a stale line cannot lend its count to anything.
 *
 * This module is the logic; tooling/lint.ts runs ESLint with it.
 */
import { execFileSync } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { ESLint, Linter } from 'eslint'
import { ARCHIVE_ALLOWED } from './guard-exceptions.js'

export const ALLOWLIST_DIR = 'tooling/lint-allowlist'

/**
 * How ESLint runs. Two threads, not one per core: every thread builds the whole TypeScript program, and on a
 * 12-thread PC six of them took 13.6 GB for 34.6 s where two took 5.8 GB for 36.9 s (#1343 review), with several
 * agents' `pnpm verify` running at once. No cache: ESLint's keys a file on its own content, and a type-aware
 * finding can come from a type another file changed.
 */
export const LINT_OPTIONS = { concurrency: 2 } as const satisfies ESLint.Options

/**
 * The heap each ESLint thread may grow to. A thread starts with V8's default limit, which follows the machine's
 * memory (about 2 GB on the 7 GB macOS runner), and a type-aware lint needs about 2.9 GB per thread: the release
 * rehearsals of beta.37 and beta.38 died there with ERR_WORKER_OUT_OF_MEMORY. ESLint gives its threads no
 * `resourceLimits`, so the limit is raised for the process (`v8.setFlagsFromString`, which new threads follow)
 * to half the memory, 4 GB at most, 2 GB at least (never below what V8 gave it).
 */
export const lintHeapMb = (totalMemBytes: number): number => Math.min(4096, Math.max(2048, Math.floor((totalMemBytes / 1048576) * 0.5)))

/** The rule that reports each type assertion, so tooling/lint.ts can count them per package (`assertionTotals`): a warning of the guard pass, taken out of what is shown */
export const ASSERTION_RULE = 'guard/type-assertions'

/**
 * The options of the guard pass (tooling/eslint-guard-pass.js): its own configuration only, not eslint.config.js, and
 * no comment configures it. tooling/lint.ts runs it after the main pass; the tests of its rules lint virtual files with it.
 * More threads than the main pass: no program of types is built, so a thread is small, and parsing the ~2,000 files it reads is what it costs.
 */
export const guardOptions = (cwd: string): ESLint.Options => ({ cwd, concurrency: Math.max(2, Math.min(4, availableParallelism())), overrideConfigFile: join(cwd, 'tooling', 'eslint-guard-pass.js') })

/** The guard pass over every file under `root`, without the notices about comments and ignored files that are not findings. tooling/lint.ts and the test of the ceilings both run it (the test on a temp folder, with `configRoot` the repository). */
export async function guardRun(root: string, configRoot = root): Promise<ESLint.LintResult[]> {
  // Imported here: the module's other users (tests, hooks) only need its types and lists, and ESLint is a slow load
  const { ESLint: Linter } = await import('eslint')
  const results = await new Linter({ ...guardOptions(root), overrideConfigFile: join(configRoot, 'tooling', 'eslint-guard-pass.js') }).lintFiles(['.'])
  for (const r of results) r.messages = r.messages.filter((m) => !(m.ruleId === null && m.severity === 1 && /noInlineConfig|File ignored/.test(m.message)))
  return results
}

/**
 * The guard pass of a run over `paths` ([] is the whole repository): it reads every file under `root` even for some paths, because the
 * ceilings count every file of a package (#1860). `totals` are taken before the files are narrowed to `paths` (counting strips the counting
 * messages), `shown` are the results of the named files, `over` and `under` come from `overAndUnder`, and `all` is every result, for the other
 * counts of the pass (ARCHIVE_ALLOWED). tooling/lint.ts and the test of the ceilings both call it.
 */
export async function guardPassFor(root: string, paths: string[], configRoot = root, ceiling: Readonly<Record<string, number>> = ASSERTIONS): Promise<{ all: ESLint.LintResult[]; shown: ESLint.LintResult[]; totals: Record<string, number>; over: string[]; under: string[] }> {
  const all = await guardRun(root, configRoot)
  const totals = assertionTotals(root, all)
  const named = (file: string) => paths.length === 0 || paths.some((p) => relative(root, file).split(sep).join('/').startsWith(p.split(sep).join('/').replace(/^\.\//, '').replace(/\/$/, '')))
  const shown = all.filter((r) => r.messages.length > 0 && named(r.filePath))
  return { all, shown, totals, ...overAndUnder(totals, ceiling) }
}

/** The options tooling/lint.ts creates ESLint with */
export const eslintOptions = (cwd: string): ESLint.Options => ({ cwd, ...LINT_OPTIONS })

/**
 * The most type assertions (`x as T`, `<T>x`; not `as const`) each package's src may hold outside its tests: exactly what it holds
 * today, with no room, so one more fails `pnpm lint`. A change that removes some lowers its package's number with `pnpm lint:tighten`
 * (`tightenAssertions` writes it); one that needs a safe assertion removes another, or checks the value instead. Nothing raises a
 * number: tooling/type-aware-lint.test.ts refuses one above main's.
 */
export const ASSERTIONS: Readonly<Record<string, number>> = {
  'apps/desktop': 3,
  'apps/web': 6,
  'packages/agent-host': 297,
  'packages/core': 1,
  'packages/platform': 3,
  'packages/protocol': 0,
  'packages/ui': 121,
}

/** The packages above their ceiling, and the numbers a ceiling could come down to (a hint, not a failure: two changes that each lowered it by the same one merge into a ceiling one too high) */
export function overAndUnder(actual: Record<string, number>, ceiling: Readonly<Record<string, number>>): { over: string[]; under: string[] } {
  const over = Object.entries(actual)
    .filter(([pkg, n]) => n > (ceiling[pkg] ?? 0))
    .map(([pkg, n]) => `${pkg}: ${n}, ceiling ${ceiling[pkg] ?? 0}`)
  const under = Object.entries(ceiling)
    .filter(([pkg, n]) => (actual[pkg] ?? 0) < n)
    .map(([pkg]) => `${pkg}: ${actual[pkg] ?? 0}`)
  return { over, under }
}

/** `source` (the text of this module) with each ASSERTIONS number lowered to what its package holds: what `pnpm lint:tighten` writes. Never raised. */
export function tightenAssertions(source: string, actual: Record<string, number>): string {
  const block = /(export const ASSERTIONS\b[^=]*=\s*\{)([^}]*)(\})/
  const entry = /(['"])([^'"]+)\1(\s*:\s*)(\d+)/g
  return source.replace(block, (_all, head: string, body: string, tail: string) => head + body.replace(entry, (_m, quote: string, pkg: string, colon: string, n: string) => quote + pkg + quote + colon + String(Math.min(Number(n), actual[pkg] ?? 0))) + tail)
}

/**
 * The type assertions each package holds, from the results of a whole run, and the results without the messages that
 * counted them (they are not findings to show).
 */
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

/**
 * The rule that reports, once per file, each ARCHIVE_ALLOWED entry (tooling/guard-exceptions.js) a text of the file used: its
 * message is the entry's index. Like the assertions it is a warning of the guard pass that `tooling/lint.ts` takes out of
 * what it shows, and what it counts is whole-run: an entry that no file used is stale.
 */
export const ARCHIVE_USED_RULE = 'guard/archive-allowed-used'

/** The indexes of the ARCHIVE_ALLOWED entries the files of a whole run used, and the results without those messages */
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

/** The lines that say which ARCHIVE_ALLOWED entries no file of the run used: the file it was for is renamed or gone, or no longer says what it lets through */
export function unusedArchiveEntries(used: ReadonlySet<number>, entries: readonly { file: string; text: string; why: string }[] = ARCHIVE_ALLOWED): string[] {
  return entries.flatMap((entry, i) =>
    used.has(i) ? [] : [`tooling/guard-exceptions.js ARCHIVE_ALLOWED: «${entry.why}» (files /${entry.file}/, text /${entry.text}/) is used by no file: remove the entry`],
  )
}

export { LISTABLE_RULES, NO_DISABLE_RULES, noDisable } from './no-disable-rules.js'
import { LISTABLE_RULES, noDisable } from './no-disable-rules.js'

const HEADER = [
  '# Type-aware lint findings that predate the rules (#1339): <file> <rule> <count>, one per line, sorted.',
  '# Lowered by `pnpm lint:tighten`, which also moves a file\'s lines along a rename git sees; no line may be new or higher than main\'s.',
]

/** file → rule → how many findings it may hold */
export type Allowlist = Map<string, Map<string, number>>

/** packages/<name> and apps/<name> by name, anything else by its top folder (tooling, e2e) */
export function packageOf(file: string): string {
  const [top = '', name = ''] = file.split('/')
  return top === 'packages' || top === 'apps' ? `${top}/${name}` : top
}

/** The list a package's lines are in: packages/agent-host → packages-agent-host.txt */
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

/** One package's list as written: the header, then a sorted line per file and rule */
export function formatList(allow: Allowlist): string {
  const lines: string[] = []
  const byName = <T>([a]: [string, T], [b]: [string, T]) => (a < b ? -1 : a > b ? 1 : 0)
  for (const [file, rules] of [...allow].sort(byName)) {
    if (/\s/.test(file)) throw new Error(`cannot list "${file}": a list line holds no spaces`)
    for (const [rule, count] of [...rules].sort(byName)) lines.push(`${file} ${rule} ${count}`)
  }
  return [...HEADER, ...lines].join('\n') + '\n'
}

/** The lists from their files' texts, by file name; throws for a line in another package's list */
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

/** Writes every package's list, and removes the list of a package with nothing left */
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

/** A result's path as the lists write it: relative to the root, with forward slashes */
export const relativeFile = (root: string, filePath: string) => relative(root, filePath).split(sep).join('/')

/** Errors per file and rule, of the rules a line may name (fatal parse errors have no rule) */
export function countFindings(root: string, results: ESLint.LintResult[]): Allowlist {
  const out: Allowlist = new Map()
  for (const result of results) {
    const rules = new Map<string, number>()
    for (const m of result.messages) if (m.severity === 2 && m.ruleId && LISTABLE_RULES.has(m.ruleId)) rules.set(m.ruleId, (rules.get(m.ruleId) ?? 0) + 1)
    if (rules.size > 0) out.set(relativeFile(root, result.filePath), rules)
  }
  return out
}

/** Errors no line may name: other rules', and files that failed to parse */
export function otherErrors(results: ESLint.LintResult[]): number {
  return results.reduce((n, r) => n + r.messages.filter((m) => m.severity === 2 && !(m.ruleId && LISTABLE_RULES.has(m.ruleId))).length, 0)
}

/**
 * The files whose findings these results fully count, so `tighten` may lower their lines: not one that failed to
 * parse (its findings are unknown, not zero) or one ESLint ignored.
 */
export function countedFiles(root: string, results: ESLint.LintResult[]): Set<string> {
  const ignored = (r: ESLint.LintResult) => r.messages.some((m) => m.ruleId === null && m.severity === 1 && m.message.startsWith('File ignored'))
  return new Set(results.filter((r) => r.fatalErrorCount === 0 && !ignored(r)).map((r) => relativeFile(root, r.filePath)))
}

export type Disabled = { file: string; line: number; rule: string }

/**
 * Findings of a rule in `NO_DISABLE_RULES` that an `eslint-disable` comment hid. Such a comment would skip the lists and every
 * check on them (#1343 review), so `pnpm lint` fails on it: read the value through a guard instead.
 */
export function disabledFindings(root: string, results: ESLint.LintResult[]): Disabled[] {
  const out: Disabled[] = []
  for (const r of results) {
    for (const m of r.suppressedMessages) {
      if (m.ruleId && noDisable(m.ruleId) && m.suppressions.some((s) => s.kind === 'directive')) {
        out.push({ file: relativeFile(root, r.filePath), line: m.line, rule: m.ruleId })
      }
    }
  }
  return out
}

export type Over = { file: string; rule: string; count: number; allowed: number }

/**
 * Takes the findings the lists allow out of the results, in place, and says which files hold more than theirs
 * (those keep every finding of that rule, so the new one is among what is shown) and which lines are above what
 * their file holds now (`loose`), of the files whose findings these results fully count.
 */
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

/** A file git sees renamed (`git diff -M`): the only way a count moves from one file to another */
export type Rename = { from: string; to: string }

/**
 * The lists as they read after these renames: each old path's lines become its new path's. A rename's new path was not
 * there before (git pairs a rename onto no existing path), so a line the lists still hold for it is a stale one, left
 * by a file once deleted there: it is replaced, never added to (#1343 review).
 */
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

/**
 * The lists after a run: a renamed file's lines follow it to its new path (`moves`, which `pnpm lint:tighten`
 * prints), then each line is lowered to what its file holds, or taken away at zero or when its file is gone. A file
 * this run did not count keeps its lines. Nothing else is ever raised or added: code moved into another file is a new
 * finding there, and a count freed in one file is not credit for another (#1343 review).
 */
export function tighten(
  allow: Allowlist,
  found: Allowlist,
  counted: Set<string>,
  exists: (file: string) => boolean,
  renames: readonly Rename[] = [],
): { allow: Allowlist; moves: Move[] } {
  // A rename whose old path the lists no longer name was carried with the move (`pnpm module-move` rewrites them): the
  // lines under its new path are its own, not a stale line to replace (#2708)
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

/**
 * The lines that list more than main's lists do, after main's are carried along this change's renames: any new or
 * higher line that is not a renamed file's own lines under its new name. A file this change adds holds nothing, even
 * where main still has a stale line for a file once deleted at that path. No change may list a new finding.
 */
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

/**
 * The commit this branch left main at: the merge base of HEAD and `ref`, or HEAD's first parent when HEAD is on main
 * itself (a push to main, compared with what it landed on); in a merge not committed yet, the merge's own. null when this checkout cannot tell (no such history).
 */
export function baseCommit(root: string, ref: string): string | null {
  const head = runGit(root, 'rev-parse', 'HEAD')?.trim()
  let mergeBase = runGit(root, 'merge-base', 'HEAD', ref)?.trim()
  // A merge not committed yet (the merge queue checks the lists of a conflict it resolved before it commits, #1423): the
  // commit will have both parents, so its merge base with `ref` is the newer of the two parents'. HEAD alone gives the
  // branch's old fork point, and every line main gained since looks new.
  const mergeHead = runGit(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')?.trim()
  if (mergeHead) {
    const other = runGit(root, 'merge-base', mergeHead, ref)?.trim()
    if (other && (!mergeBase || (other !== mergeBase && runGit(root, 'merge-base', '--is-ancestor', mergeBase, other) !== null))) mergeBase = other
  }
  if (!head || !mergeBase) return null
  return mergeBase === head ? (runGit(root, 'rev-parse', '--verify', '--quiet', 'HEAD^1')?.trim() ?? null) : mergeBase
}

/** The files added since `base` (not renamed), in the working tree; null when git cannot tell */
export function addedSince(root: string, base: string): string[] | null {
  const out = runGit(root, 'diff', '--name-only', '-z', '-M', '--diff-filter=A', base, '--')
  return out === null ? null : out.split('\0').filter(Boolean)
}

/**
 * The files renamed since `base`, as git detects them in the working tree (`git diff -M`); null when git cannot tell.
 * A file moved without `git mv` or `git add` is not in the diff, so it is no rename: its count stays behind.
 */
export function renamesSince(root: string, base: string): Rename[] | null {
  // -z: paths as they are (no quoting of other characters), each record `R<score>\0<from>\0<to>\0`
  const out = runGit(root, 'diff', '--name-status', '-z', '-M', '--diff-filter=R', base, '--')
  if (out === null) return null
  return parseRenames(out)
}

/** `git diff --name-status -z --diff-filter=R` read as renames */
export function parseRenames(out: string): Rename[] {
  const fields = out.split('\0')
  const renames: Rename[] = []
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [status = '', from = '', to = ''] = fields.slice(i, i + 3)
    if (/^R\d*$/.test(status) && from && to) renames.push({ from, to })
  }
  return renames
}

/** Where main's lists come from, or why there are none to compare with */
export type MainLists =
  | { kind: 'lists'; base: string; lists: Allowlist }
  | { kind: 'before-lists'; base: string }
  | { kind: 'no-base'; why: string }
  | { kind: 'unreadable'; why: string }

/**
 * main's lists where this branch left it: at the merge base of HEAD and `ref`, or at HEAD's first parent when HEAD
 * is on main itself (a push to main, compared with what it landed on). `before-lists` is a base older than this
 * module, from before the lists existed; once it is there, a missing list means nothing is allowed. Reads trees and
 * the lists' files only, so a clone without file contents (`filter: blob:none`) fetches just those.
 */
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

/**
 * The ASSERTIONS ceilings a copy of this module's source declares, or null when it has none (a base from before they
 * were here). Read from main's copy, so that a change cannot raise them: they only go down.
 */
export function assertionsOf(source: string): Record<string, number> | null {
  const block = /export const ASSERTIONS\b[^=]*=\s*\{([^}]*)\}/.exec(source)
  if (!block) return null
  const ceilings: Record<string, number> = {}
  for (const m of (block[1] ?? '').matchAll(/(['"])([^'"]+)\1\s*:\s*(\d+)/g)) ceilings[m[2] ?? ''] = Number(m[3])
  return ceilings
}

/** The ceilings main had where this branch left it (as `mainLists` finds main's lists), or why they could not be read */
export function mainAssertions(root: string, ref: string): { kind: 'ceilings'; base: string; ceilings: Record<string, number> } | { kind: 'none' | 'unreadable'; why: string } {
  const base = baseCommit(root, ref)
  if (!base) return { kind: 'unreadable', why: `no merge base with ${ref} in this checkout` }
  const source = runGit(root, 'show', `${base}:tooling/lint-allowlist.ts`)
  if (source === null) return { kind: 'unreadable', why: `could not read tooling/lint-allowlist.ts at ${base}` }
  const found = assertionsOf(source)
  return found ? { kind: 'ceilings', base, ceilings: found } : { kind: 'none', why: `main has no ceilings yet at ${base}; this change brings them` }
}

/** What `pnpm lint` adds under ESLint's report about the type-aware findings left, as lines */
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

/**
 * Whether a run failed: errors left (a file over its line, or a finding no line names) or an eslint-disable of a
 * type-aware rule. A line above what its file holds, or for a file that is gone, is not a failure: two changes that
 * each fix one finding of a file would otherwise fail together in a queue batch, and a change that only fixes things
 * would have to edit a list. `pnpm lint:tighten` and the weekly tighten job lower such lines, and no change can raise
 * one again (tooling/type-aware-lint.test.ts).
 */
export function lintFailed(o: { errorsLeft: number; disabled: number; recording: boolean; othersLeft: number; assertionsOver?: number; archiveStale?: number }): boolean {
  if (o.recording) return o.othersLeft > 0 || o.disabled > 0
  return o.errorsLeft > 0 || o.disabled > 0 || (o.assertionsOver ?? 0) > 0 || (o.archiveStale ?? 0) > 0
}
