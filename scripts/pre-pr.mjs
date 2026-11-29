// The mechanical checks before a pull request opens (#1181): `pnpm pre-pr`.
//
// open_pr runs main's copy of this folder (`scripts/`, written out on its own, #1931): import nothing from outside `scripts/`.
//
// About a quarter of what reviewers sent back could have been caught by a machine before the pull
// request opened, and most merge-queue trouble was a branch that no longer fit main. So, on the
// commits a pull request carries (never the working tree, which a pull request does not carry):
//
//   main      a warning, never a refusal: the head does not contain main (the merge queue merges it in),
//             how far behind it is, and which files a merge would conflict on.
//   tier      never a refusal: the pull request's risk tier by the paths it changes over its base, by
//             main's .centralu/tiers.json (scripts/tier.mjs, #1259); deep when there are no rules or
//             they cannot be read. The board writes it into Verified and labels the pull request tier:<name>.
//
// Then the checks, cheapest first; a run stops after the first one that finds something and names the ones it did not run.
// `--only <check>` runs one (again after a fix); the whole run once more before the pull request. Each step's time is printed.
//
//   lint      `pnpm lint` on the files the branch changed: CI's run (type-aware rules, allowlists, the packages' type-assertion
//             ceilings) over fewer files. A finding in an untouched file is left to CI.
//   tsc       `tsc --noEmit` at every pull request head of the stack, oldest first: each branch tip
//             between main and the head, and the head. A lower pull request must build on its own,
//             since it lands on its own.
//   orphans   dependency-cruiser's `no-orphans` rule as an error, as `pnpm verify` has it.
//   deps      every other dependency-cruiser rule at error severity, as `pnpm depcruise` fails on them (a cycle, a layer rule).
//   repo-guards  the repository-wide guards tooling/guards.ts declares (doc references, the OS allowlist), at the head: they fail
//             on a file the branch did not touch. The declaration is read by scripts/pre-pr-guards.mjs with the head's own tsx.
//   store-step  a store step number this branch adds (a new `to: N,` under the migrations folder) that main
//             already has, or that another open pull request adds (#1203): two parallel changes picking the
//             same number each pass CI alone and clash only when the second lands. `gh` lists the open pull
//             requests; the stack's own are left out. The Assistant assigns the numbers; this is the backstop.
//   readers   the vitest files the branch did not change that quote, word for word, a sentence it took out of a code file that is
//             not a test (a quoted string of SENTENCE_MIN characters or more, on a removed line, in no other code file), run at the
//             head: a test in another folder that asserts on a tool definition's old sentence failed only in CI (#2494, #2495).
//   quality   the code-quality ratchet (scripts/quality.mjs, docs/quality-ratchet.md, #2626), on the source files the branch
//             touches: a file's fta score crossing 60 or rising, a copied block, a function or a sentence like one in another
//             file, a helper another file already defines; and quality-baseline.json, which only goes down without a reason.
//   revert    each new or changed vitest file is run at the head with every other change of the pull
//             request reverted to its base: a new test that passes there protects nothing
//             (CONTRIBUTING.md: a test must fail without its fix). Only tests new in this pull
//             request count; one that was already there passing is no news. Which tests the base's
//             version of a file had is read first by a vitest pass that selects none, so it names them all, the skipped and
//             todo ones too (a test the pull request un-skips was there); the run then ends at the first new test that passes.
//   guards    never a refusal: when the branch changes a guard of tooling/guards.ts (its test, or a file it declares it reads),
//             each changed guard is run against every other open, non-draft pull request, its head merged with this branch, and the
//             ones it would fail are listed with the first line of the failure, as warnings (they go into Verified): a
//             guard that lands breaks a queued pull request otherwise. The author fixes those in the same change, or tells
//             their authors. Bounded: a time limit (--guards-limit), only the guards the branch changed, and a
//             pull request that does not merge cleanly (or needs other dependencies) is skipped and said so. One that
//             merges is started only with as much time left as the guards took in the revert check's run, since a run cut
//             off half way says nothing; the ones left are named, with the time a run needs and the time left.
//
// Each check runs in a temporary worktree of its own commit, in one folder per run, so the person's
// checkout is never touched. `--exempt <check>=<reason>` leaves one check out and says why. The
// board's `open_pr` runs this and refuses with its findings (.centralu/apps/project-board, pre-pr.mjs).
//
//   node scripts/pre-pr.mjs [--head <ref>] [--base <ref>] [--main <ref>] [--stack <ref>]... [--exempt <check>=<reason>]...
//                           [--only <check>]... [--remote <name>] [--no-fetch] [--json] [--run-id <id>] [--limit <seconds>]
//                           [--guards-limit <seconds>]
//   node scripts/pre-pr.mjs --cleanup <run-id>     removes what a run that was killed left behind, and the guard refs of
//                                                  any run whose folder and process are gone
//
// --head defaults to HEAD, --main to <remote>/main, --base (what the pull request merges into: a lower
// pull request's branch in a stack) to main. Unless --no-fetch, the remote is fetched first. The heads of
// the stack are the local and remote branches between main and the head, and each --stack ref (the
// board's open_pr fetches the stack under refs of its own and names them so).
// Exit 0 when nothing was found, 1 with findings, 2 when it could not check, 130 when interrupted: a tool it started was ended by an
// interrupt (scripts/interrupts.mjs), or one reached it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, posix, resolve } from 'node:path'
import { endedByInterrupt, interruptsSoFar, runTool } from './interrupts.mjs'
import { isMain } from './is-main.mjs'
import { GUARDS_LIMIT_MS, GUARDS_PER_PR_MS, guardWarnings, listOpenPrs, otherPrs, runGuards } from './pre-pr-open-prs.mjs'
import { depErrorsOf, failureLabel, failuresOf, filesRunMs, isGuardTest, noReport, orphansOf, passingNewTests, tail, vitestTests } from './pre-pr-reports.mjs'
import { testKey } from './pre-pr-stop-reporter.mjs'
import { BASELINE_FILE, baselineFindings, check as qualityCheck, isQualitySource, packageOf, typescriptOf } from './quality.mjs'
import { STEP_DIR, otherPrsAddingSteps, stepFindings, stepsAddedByDiff, stepsAt } from './pre-pr-store-steps.mjs'
import { ENV, INSTALLED_LOCK, canonical, git, installedHere, mirrorModules, nameStatus, pnpm, removeRun, removeWorktree, runDir, sweepGuardRefs, sweepStale, unlinkLinksOut } from './pre-pr-worktrees.mjs'
import { tierOfChange, unjudged } from './tier.mjs'

// --- What a path is ------------------------------------------------------------------------------

/**
 * A file the tests own: a test, a test helper, a fixture, a UI scenario or ux task. The revert check keeps it, but for an e2e/
 * file a changed vitest test imports ({@link revertedChanges}). The rest of e2e/ (its config, reporters, engine choice) is code
 * vitest tests, so the revert check reverts it.
 */
export function isTestFile(path) {
  return /(?:^|\/)(?:fixtures|__tests__)\//.test(path) || /\.(?:test|spec)(?:-helpers)?\.[cm]?[jt]sx?$/.test(path) || /^e2e\/(?:.*\/)?[^/]+\.task\.ts$/.test(path)
}

/** A file vitest runs (vitest.config.ts: everything but e2e/). */
export function isVitestFile(path) {
  return /\.test\.[cm]?[jt]sx?$/.test(path) && !/(?:^|\/)e2e\//.test(path)
}

/** A file `pnpm lint` reads: what ESLint's configuration covers, by extension. */
export const isLintable = (path) => /\.[cm]?[jt]sx?$/.test(path)

// --- The stack ------------------------------------------------------------------------------------

/**
 * The pull request heads of a stack, oldest first: every ref whose tip is one of `commits` (the
 * commits from main to the head, oldest first), and the head itself last. Refs on one commit are one head.
 */
export function stackHeads({ commits, refs, head }) {
  const at = new Map(commits.map((sha, i) => [sha, i]))
  const by = new Map()
  for (const r of refs) {
    if (!at.has(r.sha)) continue
    if (!by.has(r.sha)) by.set(r.sha, { sha: r.sha, names: [] })
    if (!by.get(r.sha).names.includes(r.name)) by.get(r.sha).names.push(r.name)
  }
  if (!by.has(head.sha)) by.set(head.sha, { sha: head.sha, names: [] })
  if (!by.get(head.sha).names.includes(head.name)) by.get(head.sha).names.unshift(head.name)
  return [...by.values()].sort((a, b) => (at.get(a.sha) ?? Infinity) - (at.get(b.sha) ?? Infinity))
}

// --- Running things ------------------------------------------------------------------------------

/**
 * Runs a Node entry point of the worktree's own node_modules; answers { ok, out, timedOut }. `timeout` is in ms, 0 for none.
 * With a limit it runs under run-limited.mjs, which ends the entry point and everything it started at the limit (a plain
 * kill leaves vitest's workers running, to eat the time of the phases after it).
 */
export function nodeBin(worktree, bin, args, env = {}, timeout = 0) {
  const dir = canonical(worktree)
  const entry = [join(dir, 'node_modules', bin), ...args]
  const [file, argv] = timeout ? [process.execPath, [fileURLToPath(new URL('./run-limited.mjs', import.meta.url)), String(timeout), process.execPath, ...entry]] : [process.execPath, entry]
  try {
    const out = runTool(file, argv, { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
    return { ok: true, out, timedOut: false }
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` || String(e.message), timedOut: timeout > 0 && e.status === 124 }
  }
}

const sameText = (a, b) => existsSync(a) && existsSync(b) && readFileSync(a, 'utf8').replace(/\r\n/g, '\n') === readFileSync(b, 'utf8').replace(/\r\n/g, '\n')

/** The real tools. Each takes a worktree (`gh`: the checkout, to run in); tests replace them. */
export const realRunners = {
  /** The change's tier: tierOfChange of scripts/tier.mjs, which starts git itself (tierOf reads how it ended) */
  tier: tierOfChange,
  /** Runs `gh` in the checkout; answers its stdout. */
  gh(args, dir) {
    try {
      return runTool('gh', args, { cwd: dir, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
    } catch (e) {
      throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${tail(`${e.stderr ?? ''}${e.message}`, 3)}`)
    }
  },
  /**
   * Gives a worktree its dependencies. When the worktree's lockfile is the one the checkout
   * installed, its node_modules folders are mirrored with links (seconds, no network; workspace packages stay the worktree's own); otherwise pnpm installs
   * into the worktree, and into one it installed into before (`installedHere`): pnpm brings its own install to the lockfile, where a
   * mirror would keep its links. removeRun takes every link away before the worktree goes: a delete that
   * followed one would reach the checkout's own dependencies. With `linkOnly`, a worktree whose lockfile
   * differs is not installed (minutes, for each of many pull requests): answers false.
   */
  prepare(dir, root, { linkOnly = false } = {}) {
    if (!sameText(join(root, INSTALLED_LOCK), join(dir, 'pnpm-lock.yaml')) || installedHere(dir)) {
      if (linkOnly) return false
      pnpm(['install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts'], dir)
      return
    }
    mirrorModules(root, dir)
  },
  tsc(dir, { timeoutMs = 0 } = {}) {
    // The heap `pnpm typecheck` gives tsc (package.json): Node's default is a quarter of the machine's memory, under what
    // tsc needs on a 7 GB macOS runner (0.1.0-beta.43's rehearsal)
    return nodeBin(dir, 'typescript/bin/tsc', ['--noEmit', '-p', '.'], { NODE_OPTIONS: `${ENV.NODE_OPTIONS ?? ''} --max-old-space-size=4096`.trim() }, timeoutMs)
  },
  depcruise(dir) {
    const r = nodeBin(dir, 'dependency-cruiser/bin/dependency-cruise.mjs', ['packages', 'apps', '--config', 'tooling/dependency-cruiser.cjs', '--output-type', 'json'])
    // It exits non-zero when a rule at error severity fails, with the JSON still on stdout
    const start = r.out.indexOf('{')
    return JSON.parse(r.out.slice(start))
  },
  /**
   * The repository-wide guards a worktree declares (tooling/guards.ts), read by scripts/pre-pr-guards.mjs with the worktree's
   * tsx: `{ guards: [{ test, tests }] | null, changed: [test] }`, `changed` the ones the commits `from`..`to` change. Throws
   * when it cannot be read.
   */
  guards(dir, from, to) {
    const r = nodeBin(dir, 'tsx/dist/cli.mjs', [fileURLToPath(new URL('./pre-pr-guards.mjs', import.meta.url)), from, to])
    if (!r.ok) throw new Error(`${GUARDS_FILE} could not be read: ${tail(r.out, 5)}`)
    return JSON.parse(r.out.trim().split('\n').at(-1))
  },
  /** scripts/quality.mjs's check of a change, with the worktree's own typescript; `input` as `check` takes it */
  quality(dir, input) {
    return qualityCheck({ ...input, ts: typescriptOf(dir) })
  },
  /** `pnpm lint <files>` (tooling/lint.ts); with no files, the whole repository. */
  lint(dir, files, { timeoutMs = 0 } = {}) {
    return nodeBin(dir, 'tsx/dist/cli.mjs', ['tooling/lint.ts', ...files], {}, timeoutMs)
  },
  /**
   * Runs vitest of the worktree with a data folder of its own; answers `{ report, timedOut }`: vitest's JSON report, or null when
   * it wrote none, whether it was stopped at `timeoutMs`, and what it printed (`out`). Failing tests exit non-zero, which is an answer here, not an error.
   * With `namesOnly` no test runs: a name filter nothing matches leaves every test of the files in the report as skipped, the
   * skipped and todo ones too, in seconds where a run takes minutes. `testNamePattern` runs only the tests whose name it matches.
   * With `known` (`[{ file, name }]`) the run ends at the first test that passes and is not one of them (pre-pr-stop-reporter.mjs);
   * the tests it did not reach are in the report as pending. `env` is added to the run's environment.
   */
  vitest(dir, files, { timeoutMs = 0, namesOnly = false, testNamePattern, known, env = {} } = {}) {
    const tmp = mkdtempSync(join(tmpdir(), 'cc-prepr-vitest-'))
    const out = join(tmp, 'report.json')
    const data = mkdtempSync(join(tmpdir(), 'cc-prepr-data-'))
    try {
      const pattern = namesOnly ? '(?!)' : testNamePattern
      const args = ['run', '--reporter=json', `--outputFile=${out}`, ...(pattern ? ['-t', pattern] : [])]
      // No run here compares the app's JS with main's (tooling/styles.test.ts): CI's verify job does, also where CI is set
      const runEnv = { CC_BUNDLE_COMPARED_BY: 'build.yml verify', ...env, CC_DATA_DIR: data }
      if (known) {
        runEnv.CC_PRE_PR_KNOWN = join(tmp, 'known.json')
        writeFileSync(runEnv.CC_PRE_PR_KNOWN, JSON.stringify(known.map((t) => testKey(t.file, t.name))))
        args.push(`--reporter=${fileURLToPath(new URL('./pre-pr-stop-reporter.mjs', import.meta.url))}`)
      }
      const { timedOut, out: printed } = nodeBin(dir, 'vitest/vitest.mjs', [...args, ...files], runEnv, timeoutMs)
      return { report: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null, timedOut, out: printed }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
      rmSync(data, { recursive: true, force: true })
    }
  },
}

// --- The checks ----------------------------------------------------------------------------------

/** The whole run's time: every phase draws from what is left of it. The board stops the script a little after (pre-pr.mjs there). */
export const TOTAL_LIMIT_MS = 25 * 60_000
/** The least time a phase needs to be worth starting; with less it is reported as not run, not cut off half way. */
export const PHASE_MIN_MS = 60_000

/** Where the repository-wide guards are declared, with the files each reads; read through scripts/pre-pr-guards.mjs */
const GUARDS_FILE = 'tooling/guards.ts'

/** `pnpm lint` on the files the branch changed. */
function lintStep(c) {
  const files = c.changed.filter((x) => x.status !== 'D' && isLintable(x.path)).map((x) => x.path)
  if (!files.length || c.outOfTime('lint', 'pnpm lint')) return
  // A command line has a limit (Windows': 32k): a change this wide is linted whole
  const some = files.join(' ').length > 20000 ? [] : files
  c.log(`pnpm lint on ${some.length || 'all'} file(s)`)
  const r = c.runners.lint(c.top(), some, { timeoutMs: c.left() })
  if (r.timedOut) c.notRun('lint', 'pnpm lint', 'out of time (stopped at the limit)')
  else if (!r.ok) c.findings.push({ check: 'lint', message: `pnpm lint fails on the changed files:\n${tail(r.out, 40)}` })
}

/** `tsc --noEmit` at every head of the stack, oldest first. */
function tscStep(c) {
  for (const h of c.heads) {
    c.check()
    const label = `${h.names.join(', ')} (${h.sha.slice(0, 10)})`
    const wt = h.sha === c.at.head ? c.top() : c.worktree(h.sha)
    if (c.outOfTime('tsc', `tsc at ${label}`)) continue
    c.log(`tsc at ${label}`)
    const r = c.runners.tsc(wt, { timeoutMs: c.left() })
    if (r.timedOut) c.notRun('tsc', `tsc at ${label}`, 'out of time (stopped at the limit)')
    else if (!r.ok) c.findings.push({ check: 'tsc', message: `tsc fails at ${label}; each pull request of a stack lands on its own and must build:\n${tail(r.out)}` })
  }
}

/** dependency-cruiser: its orphans, and its other errors. */
function depsStep(c) {
  c.log('dependency-cruiser')
  const cruise = c.runners.depcruise(c.top())
  // The quality check reads the hubs' imports from it
  c.cruise = cruise
  if (c.want('orphans')) {
    for (const file of orphansOf(cruise)) {
      c.findings.push({ check: 'orphans', message: `${file} is imported by nothing (no-orphans): delete it, import it, or list it in tooling/dependency-cruiser.cjs with why.` })
    }
  }
  if (c.want('deps')) for (const message of depErrorsOf(cruise)) c.findings.push({ check: 'deps', message })
}

/** The guards {@link GUARDS_FILE} declares, at the head, against main as CI compares them. */
function repoGuardsStep(c) {
  const declared = c.declared()
  if (declared.error) {
    c.notRun('repo-guards', GUARDS_FILE, declared.error)
    return
  }
  if (!declared.guards) {
    // A branch older than the declaration has none to run; one that removed it would pass in silence
    if (existsAt(c.root, c.forkMain, GUARDS_FILE)) c.findings.push({ check: 'repo-guards', message: `${GUARDS_FILE} is not at this head, though it was where the branch left main: keep it, with the guards it declares.` })
    else c.notes.push(`No ${GUARDS_FILE} at this head: no repository-wide guard was run.`)
    return
  }
  for (const g of declared.guards) {
    c.check()
    if (!existsSync(join(c.top(), g.test))) {
      c.findings.push({ check: 'repo-guards', message: `${g.test} is not at this head, though ${GUARDS_FILE} declares it: keep it, or change the declaration with it.` })
      continue
    }
    if (c.outOfTime('repo-guards', g.test)) continue
    c.log(`${g.test} (${g.tests})`)
    const limitMs = Math.max(1000, c.left())
    const { report, timedOut, out } = c.runners.vitest(c.top(), [g.test], { timeoutMs: limitMs, testNamePattern: g.tests, env: { CC_LINT_BASE: c.at.main } })
    if (!report) {
      c.notRun('repo-guards', g.test, noReport(timedOut, limitMs, out))
      continue
    }
    const fails = failuresOf(report, c.top())
    for (const f of fails) c.findings.push({ check: 'repo-guards', message: `${failureLabel(f)} fails: ${f.detail.length > 1 ? `\n${f.detail.join('\n')}` : f.line}` })
    // A pattern that matches no test any more would pass in silence. By name: a test vitest filtered out and one skipped on this
    // system both read as skipped
    if (!vitestTests(report, c.top()).some((t) => isGuardTest(g, t.name))) {
      c.findings.push({ check: 'repo-guards', message: `${g.test} has no test named like "${g.tests}": ${GUARDS_FILE} declares a guard that is not there.` })
    }
  }
}

/** Whether `path` is a file at `commit`. */
function existsAt(root, commit, path) {
  try {
    git(root, ['cat-file', '-e', `${commit}:${path}`])
    return true
  } catch {
    return false
  }
}

/** A store step number this branch (the whole stack) adds over where it forked from main, that main or another open pull request has. */
function storeStepStep(c) {
  const added = stepsAddedByDiff(git(c.root, ['diff', '--no-renames', '-U0', c.forkMain, c.at.head, '--', STEP_DIR]))
  if (!added.length) return
  c.log(`Store step(s) ${added.join(', ')}: looking at main and the open pull requests`)
  let others
  try {
    others = otherPrsAddingSteps({ gh: c.runners.gh, root: c.root, listed: c.openPrs(), commits: c.commits, names: c.names })
  } catch (e) {
    throw new Error(`Store step(s) ${added.join(', ')} are new here, and the open pull requests could not be read (${e.message}). Run it where gh is logged in, or exempt store-step with the reason.`)
  }
  c.findings.push(...stepFindings({ added, onMain: stepsAt(c.root, c.at.main), others }))
}

/** The paths from the repository root a module's relative imports may name: `./x.js` is x.js, or x.ts, … */
function importedPaths(from, text) {
  return [...String(text).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].flatMap((m) => {
    const path = posix.join(posix.dirname(from), m[1])
    const stem = path.replace(/\.[cm]?[jt]sx?$/, '')
    return [path, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '/index.ts', '/index.js'].map((x) => stem + x)]
  })
}

/** The text of the file at `path` in `dir`, or null where there is none: an import's path as guessed (importedPaths) may name none, or a folder. */
function textIn(dir, path) {
  try {
    return readFileSync(join(dir, path), 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') return null
    throw e
  }
}

/**
 * The changes (`{ status, path }`) the revert check puts back to the base: all but the tests' own files (isTestFile). A file under
 * e2e/ that a changed vitest file reaches through e2e/ imports, at any depth, goes back too, whatever it is: vitest runs nothing
 * under e2e/, so there it is what a test checks, not a test of its own. `read(path)` answers a file's text at the head, or null
 * where there is none.
 */
export function revertedChanges(changed, read) {
  const reached = new Set()
  const follow = (from) => {
    for (const path of importedPaths(from, read(from) ?? '')) {
      if (!path.startsWith('e2e/') || reached.has(path)) continue
      reached.add(path)
      follow(path)
    }
  }
  for (const x of changed) if (x.status !== 'D' && isVitestFile(x.path)) follow(x.path)
  return changed.filter((x) => !isTestFile(x.path) || (x.path.startsWith('e2e/') && reached.has(x.path)))
}

/** A quoted string this long is a sentence a test may quote; shorter ones (a key, a word) match tests that never read the file */
export const SENTENCE_MIN = 24

/**
 * The files a removed sentence is read from, and where one that moved goes on being said: code. A recording (.jsonl) or a
 * document keeps old words, and a test seldom quotes one
 */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|rs)$/

/**
 * The sentences a branch takes out of code files that are not tests (#2495): each quoted string on a removed line of `diff` (git's,
 * with its `diff --git` headers), and each sentence of it, of at least SENTENCE_MIN characters and with a space in it (an import
 * path has none). A test quotes one sentence of a tool's description as often as the whole (#2494: 'Ask the person with kind:
 * "question".'); a template's `${…}` splits it. A string with an escape in it is left out whole: a test spells it its own way.
 * Whether the head still holds one somewhere (moved code) is readersStep's to ask.
 */
export function removedSentences(diff) {
  const found = new Set()
  let file = null
  let header = false
  for (const line of String(diff).split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true
      file = null
      continue
    }
    if (header) {
      if (line.startsWith('--- ')) file = line.startsWith('--- a/') ? line.slice(6) : null
      if (line.startsWith('@@')) header = false
      continue
    }
    if (!file || !CODE_FILE.test(file) || isTestFile(file) || !line.startsWith('-')) continue
    for (const m of line.slice(1).matchAll(/'((?:[^'\\\n]|\\.)+)'|"((?:[^"\\\n]|\\.)+)"|`((?:[^`\\\n]|\\.)+)`/g)) {
      const quoted = m[1] ?? m[2] ?? m[3]
      if (quoted.includes('\\')) continue
      for (const piece of quoted.split(/\$\{[^}]*\}/)) {
        for (const text of [piece, ...piece.split(/(?<=[.!?])\s+/)].map((t) => t.trim())) {
          if (text.length >= SENTENCE_MIN && text.includes(' ')) found.add(text)
        }
      }
    }
  }
  return [...found]
}

/**
 * The tests that read what the branch took out (#2495, removedSentences), run at the head before the revert step puts it back:
 * a vitest file the branch did not change, holding word for word a removed sentence that no code file at the head other than a
 * test holds (moved code keeps it; a recording or a document that still holds it does not). One that fails is a finding. One git
 * grep, its patterns from a file: on Windows a command line stops at 32,767 characters, which a large branch's sentences pass.
 */
function readersStep(c) {
  const sentences = removedSentences(git(c.root, ['diff', '--no-renames', '-U0', c.fork, c.at.head]))
  if (!sentences.length) {
    c.notes.push(`No sentence of ${SENTENCE_MIN} characters or more taken out of a file that is not a test.`)
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'cc-prepr-readers-'))
  let listed = ''
  try {
    writeFileSync(join(dir, 'sentences'), sentences.join('\n') + '\n')
    listed = git(c.root, ['grep', '-z', '-o', '-F', '-f', join(dir, 'sentences'), c.at.head, '--'])
  } catch (e) {
    // git grep's exit code 1 is "nothing found"
    if (e.status !== 1) {
      c.notRun('readers', `git grep for the ${sentences.length} removed sentence(s)`, tail(`${e.stderr ?? ''}${e.message}`, 3))
      return
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const hits = listed.split('\n').filter(Boolean).map((l) => {
    const [name, text] = l.split('\0')
    return { path: name.slice(name.indexOf(':') + 1), text }
  })
  const kept = hits.filter((h) => CODE_FILE.test(h.path) && !isTestFile(h.path)).map((h) => h.text)
  const gone = new Set(sentences.filter((x) => !kept.some((t) => t.includes(x))))
  const changed = new Set(c.changed.map((x) => x.path))
  const files = [...new Set(hits.filter((h) => isVitestFile(h.path) && !changed.has(h.path) && [...gone].some((x) => h.text.includes(x))).map((h) => h.path))]
  if (!files.length) {
    c.notes.push(`No test the branch left as it was quotes the ${gone.size} sentence(s) it took out.`)
    return
  }
  if (c.outOfTime('readers', `The tests quoting a removed sentence (${files.join(', ')})`)) return
  c.log(`Running ${files.length} test file(s) that quote a sentence the branch took out`)
  c.check()
  const top = c.top()
  const limitMs = Math.max(1000, c.left())
  const pass = c.runners.vitest(top, files, { timeoutMs: limitMs })
  if (!pass.report) {
    c.notRun('readers', `The tests quoting a removed sentence (${files.join(', ')})`, noReport(pass.timedOut, limitMs, pass.out))
    return
  }
  const failures = failuresOf(pass.report, top)
  for (const f of failures) {
    c.findings.push({ check: 'readers', message: `${f.file}${f.name ? `: "${f.name}"` : ''} fails at the head, and it quotes a sentence this pull request took out of a file that is not a test (${f.line}). Change the test with the sentence; if it fails on main as well, exempt readers with that reason.` })
  }
  if (!failures.length) c.notes.push(`${files.length} test file(s) quote a removed sentence and pass at the head.`)
}

/** A file's text at a commit, or null where it has none */
function textAt(root, commit, path) {
  try {
    return git(root, ['show', `${commit}:${path}`])
  } catch (e) {
    if (/does not exist|exists on disk, but not in/.test(String(e.stderr ?? ''))) return null
    throw e
  }
}

/**
 * The code-quality ratchet (scripts/quality.mjs, docs/quality-ratchet.md): what the change makes worse in the source files it
 * touches, and quality-baseline.json's own rules. Its tools are fetched by npx: one that cannot run is the check not run.
 */
function qualityStep(c) {
  if (!c.changed.some((x) => isQualitySource(x.path) || x.path === BASELINE_FILE)) {
    c.notes.push('No source file the quality check reads is changed.')
    return
  }
  if (c.outOfTime('quality', 'The quality check')) return
  const top = c.top()
  const baseline = (commit) => {
    const text = textAt(c.root, commit, BASELINE_FILE)
    try {
      return text === null ? null : JSON.parse(text)
    } catch (e) {
      throw new Error(`${BASELINE_FILE} at ${commit.slice(0, 10)} does not parse (${e.message}): pnpm quality --baseline writes it`)
    }
  }
  c.log('quality: complexity, copies and likeness of the touched files')
  let result
  let before
  let after
  try {
    ;[before, after] = [baseline(c.fork), baseline(c.at.head)]
    result = c.runners.quality(top, {
      paths: git(top, ['ls-files']).split('\n').filter(Boolean),
      // A checkout may write CRLF (core.autocrlf), where the base's text comes from git as committed
      read: (path) => textIn(top, path)?.replaceAll('\r\n', '\n') ?? null,
      readBase: (path) => textAt(c.root, c.fork, path),
      changed: c.changed,
      diff: git(c.root, ['diff', '--no-renames', '-U0', c.fork, c.at.head]),
      cruise: c.cruise ?? c.runners.depcruise(top),
    })
  } catch (e) {
    c.notRun('quality', 'The quality check', e.message)
    return
  }
  const touchedPackages = [...new Set(c.changed.filter((x) => isQualitySource(x.path)).map((x) => packageOf(x.path)))]
  const found = [...result.findings, ...baselineFindings({ before, after, result, touchedPackages })]
  for (const message of found) c.findings.push({ check: 'quality', message })
  c.notes.push(...result.notes)
}

/**
 * The changed tests, at the head, with everything else the pull request changed put back to where it left its base. The base's
 * version of each changed file is asked first which tests it had, by a pass that runs none (it names the skipped and todo ones
 * too, so a test the pull request un-skips was there); then the run ends at the first test that passes and is not one of them.
 */
function revertStep(c) {
  const tests = c.changed.filter((x) => x.status !== 'D' && isVitestFile(x.path))
  if (!tests.length) {
    c.notes.push(`No new or changed vitest file against ${c.base}.`)
    return
  }
  if (c.outOfTime('revert', 'The changed tests')) return
  const top = c.top()
  // The guards check reads the head's declaration, which this step puts back to the base
  if (c.want('guards')) c.declared()
  const sources = revertedChanges(c.changed, (path) => textIn(top, path))
  c.log(`Running ${tests.length} test file(s) with ${sources.length} other change(s) reverted to ${c.base}`)
  for (const s of sources) {
    if (s.status === 'A') rmSync(join(top, s.path), { force: true })
    else git(top, ['checkout', c.fork, '--', s.path])
  }
  // The dependencies changed: the base's, installed (the links into the checkout go first, so nothing installs through them)
  if (sources.some((s) => /(?:^|\/)(?:package\.json|pnpm-lock\.yaml)$/.test(s.path))) {
    unlinkLinksOut(top)
    c.runners.prepare(top, c.root)
  }
  // Answers the tests and the pass (see realRunners.vitest) and the limit it was given; the tests are null when vitest gave no report
  const run = (files, options = {}) => {
    c.check()
    // At least a second: an install before this may have used the time up, and a limit of 0 or less means none to the runner
    const limitMs = Math.max(1000, c.left())
    const pass = c.runners.vitest(top, files, { timeoutMs: limitMs, ...options })
    return { ...pass, limitMs, tests: pass.report ? vitestTests(pass.report, top) : null }
  }
  // A file that is new (added) has no base version to ask
  const existed = tests.filter((t) => t.status !== 'A').map((t) => t.path)
  let before = []
  let judged = tests.map((t) => t.path)
  if (existed.length) {
    for (const p of existed) git(top, ['checkout', c.fork, '--', p])
    const named = run(existed, { namesOnly: true })
    for (const p of existed) git(top, ['checkout', c.at.head, '--', p])
    if (!named.tests) {
      c.notRun('revert', `The base's version of ${existed.join(', ')}`, `no test was judged, since ${noReport(named.timedOut, named.limitMs, named.out)}`)
      return
    }
    before = named.tests
    // A base file that does not load names none of its tests, so every test of it would count as new: it is left out
    for (const f of failuresOf(named.report, top).filter((x) => !x.name)) {
      judged = judged.filter((p) => p !== f.file)
      c.warnings.push({ check: 'revert', message: `${f.file}: its version at ${c.base} does not load with this pull request's other changes reverted (${f.line}), so which of its tests are new is not known: they were not judged.` })
    }
    if (!judged.length || c.outOfTime('revert', 'The changed tests')) return
  }
  const pass = run(judged, { known: before })
  c.revertReport = pass.report
  if (!pass.tests) {
    c.notRun('revert', `The changed tests (${judged.join(', ')})`, noReport(pass.timedOut, pass.limitMs, pass.out))
    return
  }
  const loose = passingNewTests({ reverted: pass.tests, base: before })
  // The stop reporter ends the run only at a new passing test: tests left pending with none such means it and this file named
  // the tests differently, and the ones not run were not judged
  if (!loose.length && pass.tests.some((t) => t.status === 'pending')) {
    c.notRun('revert', `The changed tests (${judged.join(', ')})`, 'the run was ended early, yet no new test passed in it, so the tests it did not run were not judged')
    return
  }
  for (const t of loose) {
    c.findings.push({ check: 'revert', message: `${t.file}: "${t.name}" passes with this pull request's other changes reverted to ${c.base}, so it protects nothing. Make it fail without the change, or exempt the revert check with the reason it cannot.` })
  }
  // Failures, not "not passed": a skipped or todo test is neither, and a file that did not load fails with no test of its own
  if (!loose.length) c.notes.push(`${failuresOf(pass.report, top).length} test(s) of ${judged.length} changed file(s) fail without the change; no new test passes without it.`)
}

/**
 * Only a warning: the guards of {@link GUARDS_FILE} this branch (the whole stack) changes, against every open pull request,
 * merged in. A guard breaks another pull request through what that one adds, in files the guard's branch need not touch, so none
 * is passed over; a branch that changes no guard skips the step.
 */
function guardsStep(c) {
  const declared = c.declared()
  if (declared.error) {
    c.warnings.push({ check: 'guards', message: `No guard was run against the open pull requests: ${declared.error}` })
    return
  }
  const changed = (declared.guards ?? []).filter((g) => declared.changed.includes(g.test) && existsAt(c.root, c.at.head, g.test))
  const guards = changed.map((g) => g.test)
  if (!guards.length) {
    c.notes.push(`No guard of ${GUARDS_FILE} (its test, or a file it reads) is changed: not run against the open pull requests.`)
    return
  }
  if (c.outOfTime('guards', guards.join(', '))) return
  let prs
  try {
    prs = otherPrs(c.openPrs(), c.commits, c.names).filter((p) => !p.isDraft)
  } catch (e) {
    c.warnings.push({ check: 'guards', message: `${guards.join(', ')} could not be run against the open pull requests: they could not be read (${e.message}).` })
    return
  }
  const guardsMs = Math.min(c.guardsLimitMs, c.left())
  // How long the guards took in the revert check's run: the least one run of them needs
  const guardMs = c.revertReport ? filesRunMs(c.revertReport, c.top(), guards) : 0
  c.log(`Guard(s) ${guards.join(', ')}: against ${prs.length} open pull request(s), at most ${Math.round(guardsMs / 1000)} s`)
  const res = runGuards({ root: c.root, remote: c.remote, runId: c.runId, runners: c.runners, prs, head: c.at.head, guards: changed, makeWorktree: (commit) => c.worktree(commit, { linkOnly: true }), dropWorktree: (wt) => removeWorktree(wt, c.root), limitMs: guardsMs, now: c.now, log: c.log, check: c.check, needMs: guardMs, perPrMs: Math.max(GUARDS_PER_PR_MS, Math.ceil(guardMs * 1.5)) })
  c.warnings.push(...guardWarnings(res, guards))
  c.notes.push(`${guards.join(', ')} run against ${prs.length} open pull request(s): ${res.failing.length} would fail, ${res.skipped.length} skipped, ${res.unchecked.length} not reached.`)
}

/**
 * The steps of a run, in this order: the cheap ones first, so the common failure is known in seconds, and a run stops after the
 * first step that finds something. `checks` are the names an exemption and `--only` take; one dependency-cruiser run answers two.
 * The revert step puts the head's worktree back to the base: every step that reads the head comes before it, and it reads the
 * guards' declaration first for the guards step (c.declared).
 */
const STEPS = [
  { name: 'lint', checks: ['lint'], run: lintStep },
  { name: 'tsc', checks: ['tsc'], run: tscStep },
  { name: 'dependency-cruiser', checks: ['orphans', 'deps'], run: depsStep },
  { name: 'repo-guards', checks: ['repo-guards'], run: repoGuardsStep },
  { name: 'store-step', checks: ['store-step'], run: storeStepStep },
  { name: 'readers', checks: ['readers'], run: readersStep },
  { name: 'quality', checks: ['quality'], run: qualityStep },
  { name: 'revert', checks: ['revert'], run: revertStep },
  { name: 'guards', checks: ['guards'], run: guardsStep },
]

/** Runs the steps of the checks `c` wants, each timed, until one finds something; then names the checks it did not run. */
function runSteps(c) {
  const steps = STEPS.filter((s) => s.checks.some(c.want))
  for (const [i, s] of steps.entries()) {
    c.check()
    const found = c.findings.length
    const started = c.now()
    s.run(c)
    // A tool an interrupt stopped fails like a finding: the interrupt is what is said, not that
    c.check()
    c.log(`${s.name}: ${Math.round((c.now() - started) / 1000)} s`)
    if (c.findings.length === found) continue
    const rest = steps.slice(i + 1).flatMap((x) => x.checks.filter(c.want))
    if (rest.length) c.notes.push(`Not run, since ${s.name} found something: ${rest.join(', ')}. Fix it, then run the one that failed with pnpm pre-pr --only <check>, and the whole run once more before the pull request.`)
    return
  }
}

/**
 * What each check held when a run found nothing, as a pull request's Verified names it; `heads` is how many heads tsc built, and
 * `warnings` the run's: the revert check's are the test files it left out, which its line must not claim.
 */
const PASSED = {
  lint: () => 'lint on the changed files',
  tsc: (heads) => `tsc at ${heads} head(s)`,
  orphans: () => 'no orphans',
  deps: () => 'no dependency errors',
  'repo-guards': () => 'the repository-wide guards',
  readers: () => 'no unchanged test quoting a removed sentence fails',
  quality: () => 'the quality ratchet on the touched files',
  revert: (_heads, warnings) => {
    const leftOut = warnings.filter((w) => w.check === 'revert').length
    return `no new test passes without the change${leftOut ? `, in the test files judged (${leftOut} left out: see the warnings)` : ''}`
  },
}

/** The checks a pull request can be exempted from, each with a reason, and `--only` runs. `main` is only ever a warning. */
const CHECKS = STEPS.flatMap((s) => s.checks)

/**
 * The pull request's tier: never a refusal. The review it needs, from the paths it changes over its base, by main's rules;
 * when they cannot be read it is deep, with a warning, so a broken rules file never lets a change through unreviewed.
 */
function tierOf(root, at, warnings, runners) {
  try {
    const t = runners.tier({ root, base: at.base, head: at.head, rulesRef: at.main })
    return { name: t.tier, line: t.line, because: t.because.map((f) => f.path) }
  } catch (e) {
    // tier.mjs starts git on its own (the board runs it as one file): its tool's end is read here
    if (endedByInterrupt(e)) throw new Error('interrupted')
    const t = unjudged(`the tier could not be read: ${String(e.message).trim()}`)
    warnings.push({ check: 'tier', message: `The tier could not be read, so it is deep: ${e.message}` })
    return { name: t.tier, line: t.line, because: [] }
  }
}

/**
 * The warning, never a finding, for a head that does not contain main, or null: the merge queue merges main in anyway; what
 * matters is that a merge would not conflict.
 */
function mainWarning(root, at, head, main) {
  try {
    git(root, ['merge-base', '--is-ancestor', at.main, at.head])
    return null
  } catch {
    // not an ancestor: said below
  }
  const behind = git(root, ['rev-list', '--count', `${at.head}..${at.main}`]).trim()
  let conflicts = []
  try {
    git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', at.main, at.head])
  } catch (e) {
    // Exit 1: the tree's id, then one conflicted file a line
    conflicts = String(e.stdout ?? '').trim().split('\n').slice(1).filter(Boolean)
  }
  const merge = conflicts.length ? ` A merge conflicts in: ${conflicts.join(', ')}: rebase or merge before it lands.` : ''
  return { check: 'main', message: `${head} does not contain ${main}: ${behind} commit(s) behind. The merge queue merges it in; checked without it.${merge}` }
}

/**
 * Runs the checks; answers { ok, findings, warnings, exempted, notes, heads, head, tier }. A finding fails the run; a warning does
 * not. `exempt` maps a check of {@link CHECKS} to the reason it is not run; `only`, when not empty, names the checks to run.
 * `runners` replaces the tools (tests); `log` hears progress, and each step's time. A tool an interrupt ended (scripts/interrupts.mjs)
 * stops the run at the next check, with the error `interrupted`.
 */
export function prePr({ cwd = process.cwd(), head = 'HEAD', base, main, stack = [], remote = 'origin', fetch = true, exempt = {}, only = [], runId = `${process.pid}-${Date.now()}`, runners = realRunners, log = () => {}, guardsLimitMs = GUARDS_LIMIT_MS, limitMs = TOTAL_LIMIT_MS, now = Date.now } = {}) {
  const interruptsAtStart = interruptsSoFar()
  const root = resolve(git(cwd, ['rev-parse', '--show-toplevel']).trim())
  for (const check of [...only, ...Object.keys(exempt)]) if (!CHECKS.includes(check)) throw new Error(`No check is called ${check}; the checks are ${CHECKS.join(', ')}.`)
  for (const [check, why] of Object.entries(exempt)) {
    if (!String(why ?? '').trim()) throw new Error(`An exemption from ${check} needs its reason.`)
    if (only.includes(check)) throw new Error(`${check} is both run alone (--only) and exempted: one or the other.`)
  }
  const want = (check) => !Object.hasOwn(exempt, check) && (!only.length || only.includes(check))
  main ??= `${remote}/main`
  base ??= main
  for (const dir of sweepStale(root)) log(`Removed ${dir}, left by a run that did not finish`)
  if (fetch) {
    log(`Fetching ${remote}`)
    git(root, ['fetch', '--quiet', '--no-tags', remote])
  }
  const sha = (ref) => {
    try {
      return git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim()
    } catch {
      throw new Error(`${ref} is not a commit here.`)
    }
  }
  const at = { head: sha(head), base: sha(base), main: sha(main) }
  const findings = []
  const warnings = []
  const notes = []
  const exempted = Object.entries(exempt).map(([check, reason]) => ({ check, reason: String(reason).trim() }))
  const deadline = now() + limitMs
  const left = () => deadline - now()
  /**
   * Says a check did not run (it must never read as passed). Every check but the guards is a finding then, so open_pr refuses
   * unless it is exempted with a reason, as for a failure; the guards are only ever a warning.
   */
  const notRun = (check, what, why) =>
    (check === 'guards' ? warnings : findings).push({ check, message: `${what}: not run: ${why}.${check === 'guards' ? '' : ` Run it again, or exempt ${check} with the reason it cannot run.`}` })
  /** True (and says so) when `what` cannot start with the time that is left. */
  const outOfTime = (check, what) => {
    if (left() >= PHASE_MIN_MS) return false
    notRun(check, what, `out of time (${Math.max(0, Math.round(left() / 1000))} s of the ${Math.round(limitMs / 1000)} s left)`)
    return true
  }
  let tier = null
  // `passed`: what the checks that ran held, when they found nothing; none when nothing was checked
  const answer = (heads, checked = true) => ({
    ok: findings.length === 0,
    findings,
    warnings,
    exempted,
    notes,
    passed: checked && !findings.length ? CHECKS.filter((k) => want(k) && Object.hasOwn(PASSED, k)).map((k) => PASSED[k](heads.length, warnings)) : [],
    heads: heads.map((h) => ({ sha: h.sha, names: h.names })),
    head: at.head,
    tier,
  })

  tier = tierOf(root, at, warnings, runners)
  const behind = mainWarning(root, at, head, main)
  if (behind) warnings.push(behind)

  const commits = git(root, ['rev-list', '--reverse', `${at.main}..${at.head}`]).split('\n').filter(Boolean)
  if (!commits.length) {
    notes.push(`${head} has no commits over ${main}: nothing to check.`)
    return answer([], false)
  }
  const refs = git(root, ['for-each-ref', '--format=%(objectname) %(refname:short)', 'refs/heads', `refs/remotes/${remote}`])
    .split('\n')
    .filter(Boolean)
    .map((l) => ({ sha: l.slice(0, l.indexOf(' ')), name: l.slice(l.indexOf(' ') + 1) }))
    .filter((r) => !r.name.endsWith('/HEAD'))
  for (const name of stack) refs.push({ sha: sha(name), name })
  const heads = stackHeads({ commits, refs, head: { sha: at.head, name: head } })

  // The run's folder, with who owns it, so a run that dies halfway is cleaned up by the next (sweepStale) or by --cleanup
  const dir = runDir(runId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'owner.json'), `${JSON.stringify({ pid: process.pid, root })}\n`)
  let made = 0
  const worktree = (commit, options) => {
    const wt = join(dir, `wt-${++made}`)
    git(root, ['worktree', 'add', '--detach', '--quiet', wt, commit])
    if (runners.prepare(wt, root, options) === false) {
      removeWorktree(wt, root)
      return null
    }
    return wt
  }
  let topWt = null
  // The head's worktree, made by the first step that reads it
  const top = () => (topWt ??= worktree(at.head))
  let declared = null
  // Against where the head left the base, not the base's tip: what the base gained since is not this pull request's
  const fork = git(root, ['merge-base', at.base, at.head]).trim()
  const forkMain = git(root, ['merge-base', at.main, at.head]).trim()
  let listed
  const c = {
    root, remote, base, at, runId, runners, log, now, guardsLimitMs, findings, warnings, notes, want, left, notRun, outOfTime, commits, worktree, fork,
    heads,
    top,
    forkMain,
    // The guards the head declares, and the ones the branch (the whole stack) changes; `{ error }` when they could not be read
    declared: () => {
      if (!declared) {
        const wt = top()
        try {
          declared = runners.guards(wt, forkMain, at.head)
        } catch (e) {
          declared = { error: String(e.message) }
        }
      }
      return declared
    },
    // What the pull request changes over its base
    changed: nameStatus(root, fork, at.head),
    // The open pull requests, read once for the checks that look at them
    openPrs: () => (listed ??= listOpenPrs(runners.gh, root)),
    names: new Set(heads.flatMap((h) => h.names).flatMap((n) => [n, n.replace(`${remote}/`, ''), n.replace(/^refs\/centralu-pre-pr\/[^/]+\//, '')])),
    check: () => {
      if (interruptsSoFar() > interruptsAtStart) throw new Error('interrupted')
    },
    revertReport: null,
  }
  try {
    runSteps(c)
  } finally {
    for (const l of removeRun(dir, root)) notes.push(`Left ${l}.`)
  }
  return answer(heads)
}

export function parseArgs(argv) {
  const o = { fetch: true, json: false, stack: [], exempt: {}, only: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = argv[i + 1]
    if (a === '--json') o.json = true
    else if (a === '--no-fetch') o.fetch = false
    else if (['--head', '--base', '--main', '--remote'].includes(a) && value !== undefined) o[a.slice(2)] = argv[++i]
    else if (a === '--run-id' && value !== undefined) o.runId = argv[++i]
    else if (a === '--cleanup' && value !== undefined) o.cleanup = argv[++i]
    else if (a === '--limit' && /^\d+$/.test(value ?? '')) o.limitMs = Number(argv[++i]) * 1000
    else if (a === '--guards-limit' && /^\d+$/.test(value ?? '')) o.guardsLimitMs = Number(argv[++i]) * 1000
    else if (a === '--stack' && value !== undefined) o.stack.push(argv[++i])
    else if (a === '--only' && value !== undefined) o.only.push(argv[++i])
    else if (a === '--exempt' && value !== undefined && value.includes('=')) {
      const [check, ...why] = argv[++i].split('=')
      o.exempt[check] = why.join('=')
    } else throw new Error(`Unknown argument ${a}. Usage: pnpm pre-pr [--head <ref>] [--base <ref>] [--main <ref>] [--stack <ref>]... [--exempt <check>=<reason>]... [--only <check>]... [--remote <name>] [--no-fetch] [--json] [--run-id <id>] [--limit <seconds>] [--guards-limit <seconds>] | --cleanup <run-id>`)
  }
  if (o.runId !== undefined && !/^[\w.-]+$/.test(o.runId)) throw new Error('--run-id takes letters, digits, ".", "_" and "-" only.')
  if (o.cleanup !== undefined && !/^[\w.-]+$/.test(o.cleanup)) throw new Error('--cleanup takes a run id: letters, digits, ".", "_" and "-" only.')
  return o
}

function main() {
  let o
  // Ctrl-C reaches the tool running now, which ends: the run knows the interrupt by that (prePr), removes its folder and exits.
  // Handled, the signal does not end this process first; the handler runs only once the synchronous run is over, which an
  // interrupt between two tools reaches as well
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, () => (process.exitCode = 130))
  try {
    o = parseArgs(process.argv.slice(2))
    if (o.cleanup !== undefined) {
      const root = resolve(git(process.cwd(), ['rev-parse', '--show-toplevel']).trim())
      const left = removeRun(runDir(o.cleanup), root)
      // Also what runs killed earlier left without a folder to find it by
      sweepGuardRefs(root)
      for (const l of left) console.error(`Left ${l}.`)
      process.exitCode = left.length ? 2 : 0
      return
    }
    const r = prePr({ ...o, log: (m) => process.stderr.write(`pre-pr: ${m}\n`) })
    if (o.json) process.stdout.write(`${JSON.stringify(r)}\n`)
    else {
      if (r.tier) console.log(r.tier.line)
      for (const n of r.notes) console.log(n)
      for (const x of r.exempted) console.log(`- [${x.check}] not run: ${x.reason}`)
      for (const w of r.warnings) console.log(`! [${w.check}] ${w.message}`)
      for (const f of r.findings) console.log(`✗ [${f.check}] ${f.message}`)
      console.log(r.ok ? `pre-pr: nothing found (${o.only.length ? `only ${o.only.join(', ')}` : `${r.heads.length} head(s) checked`}).` : `pre-pr: ${r.findings.length} finding(s).`)
    }
    process.exitCode = r.ok ? 0 : 1
  } catch (e) {
    const interrupted = e.message === 'interrupted' || interruptsSoFar() > 0
    const message = interrupted ? 'interrupted' : e.message
    if (o?.json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`)
    else console.error(`pre-pr could not check: ${message}`)
    process.exitCode = interrupted ? 130 : 2
  }
}

if (isMain(import.meta.url)) main()
