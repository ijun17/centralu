// The outside tools the quality check (scripts/quality.mjs, #2626) runs: fta-cli scores a file's complexity and jscpd finds
// copied blocks. Neither is a dependency of the repository: npx fetches each at a pinned version the first time, with no account.
//
// open_pr runs main's copy of this folder (scripts/pre-pr.mjs): import nothing from outside `scripts/`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runTool } from './interrupts.mjs'

/** The versions run, so a score or a clone means the same from one run to the next */
export const FTA = 'fta-cli@3.1.0'
export const JSCPD = 'jscpd@4.3.0'
/** jscpd's least clone, in tokens */
export const CLONE_MIN_TOKENS = 50
/**
 * jscpd's arguments, its report written to `out`. By default it skips a file over 1000 lines or 100 kB without a word, and
 * writes no report at all when it read no file; the largest files are where copies hide, so the limits are set past any
 * source file. A .tsx file is read as TypeScript: jscpd's own tsx format tokenizes it as JavaScript, which takes two
 * different JSX blocks of one shape for a copy (#2767).
 */
export const jscpdArgs = (out) => ['.', '--pattern', '**/*.{ts,tsx,mts}', '--formats-exts', 'typescript:ts,mts,tsx', '--min-tokens', String(CLONE_MIN_TOKENS), '--max-lines', '100000000', '--max-size', '1gb', '--reporters', 'json', '--output', out, '--silent']

/**
 * A pair of files jscpd must find a clone in, staged beside the files it compares. It reads no file of fewer than
 * CLONE_MIN_TOKENS tokens either, so no report, or a report without some file, can be a clean run as well as a broken one;
 * the pair tells them apart. Its folder is no path of the repository, and its function no name the repository uses.
 */
export const CANARY_DIR = 'cc-jscpd-canary'
const CANARY = `export function jscpdCanaryOfTheQualityCheck(first: number, second: number): number {
  const doubled = first * 2 + second * 7919
  const thirds = doubled - first / 3 + 104729
  if (thirds > 1299709) return thirds + doubled - second
  return [first, second, doubled, thirds].reduce((sum, x) => sum + x * 15485863, 0)
}
`

/** Writes the canary pair into `dir`: CANARY_DIR's a.ts and b.ts, the same text */
export function stageCanary(dir) {
  mkdirSync(join(dir, CANARY_DIR), { recursive: true })
  for (const name of ['a.ts', 'b.ts']) writeFileSync(join(dir, CANARY_DIR, name), CANARY)
}

/** npm's own npx beside the running node, so nothing goes through a shell; `npx` on the PATH when it is not there */
function npx() {
  const bin = dirname(process.execPath)
  for (const cli of [join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js'), join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js')]) {
    if (existsSync(cli)) return { file: process.execPath, pre: [cli], shell: false }
  }
  // npx is a .cmd on Windows, which only a shell starts; the arguments are fixed words and paths without spaces (mkdtemp's)
  return { file: 'npx', pre: [], shell: process.platform === 'win32' }
}

function runNpx(pkg, args, cwd) {
  const { file, pre, shell } = npx()
  try {
    return runTool(file, [...pre, '--yes', pkg, ...args], { cwd, encoding: 'utf8', shell, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  } catch (e) {
    throw new Error(`npx ${pkg} failed: ${String(`${e.stderr ?? ''}${e.message}`).trim().split('\n').slice(-3).join(' / ')}`)
  }
}

/** A path as the tools print it, from `dir`, with forward slashes and no leading `./` */
const fromDir = (name) => name.replaceAll('\\', '/').replace(/^\.\//, '')

/**
 * The clones and line counts of jscpd's JSON report in `out`, without its canary pair (`CANARY_DIR`). A report that is not
 * there, or that does not hold the pair's clone, is an error that says so: jscpd read none of the files, so a clone would pass unseen.
 */
export function jscpdResult(out) {
  const path = join(out, 'jscpd-report.json')
  if (!existsSync(path)) throw new Error(`${JSCPD} wrote no report, so it read no file, not even its canary pair: no clone could be found`)
  const report = JSON.parse(readFileSync(path, 'utf8'))
  const duplicates = report.duplicates ?? []
  const canary = (name) => fromDir(name).startsWith(`${CANARY_DIR}/`)
  // Either side: jscpd reports a copy against the first file holding the text, which may be a staged one repeating the canary
  if (!duplicates.some((d) => canary(d.firstFile.name) || canary(d.secondFile.name))) {
    throw new Error(`${JSCPD} found no clone in its canary pair, so it did not read the files as asked: no clone could be found`)
  }
  const side = (f) => ({ file: fromDir(f.name), start: f.start, end: f.end })
  const sources = {}
  for (const format of Object.values(report.statistics.formats ?? {})) {
    for (const [name, s] of Object.entries(format.sources ?? {})) if (!canary(name)) sources[fromDir(name)] = { lines: s.lines, duplicatedLines: s.duplicatedLines }
  }
  const clones = duplicates.filter((d) => !canary(d.firstFile.name) && !canary(d.secondFile.name))
  return { clones: clones.map((d) => ({ a: side(d.firstFile), b: side(d.secondFile), fragment: d.fragment })), sources }
}

/** fta's score of each TypeScript file under `dir` (a folder holding only the files to score): { path from dir: score } */
export function ftaScores(dir) {
  // --exclude-under 0: a short file is scored too, or it would read as new when it grows past fta's default of 6 lines
  const out = runNpx(FTA, ['.', '--json', '--exclude-under', '0'], dir)
  const rows = JSON.parse(out.slice(out.indexOf('[')))
  return Object.fromEntries(rows.map((r) => [fromDir(r.file_name), r.fta_score]))
}

/**
 * jscpd over the TypeScript files under `dir` (a folder holding only the files to compare, which this also writes the canary
 * pair into): { clones, sources }. A clone is { a, b, fragment }, each side { file, start, end } in lines; sources maps a file
 * to { lines, duplicatedLines }.
 */
export function jscpdReport(dir) {
  const out = mkdtempSync(join(tmpdir(), 'cc-quality-jscpd-'))
  try {
    stageCanary(dir)
    runNpx(JSCPD, jscpdArgs(out), dir)
    return jscpdResult(out)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
