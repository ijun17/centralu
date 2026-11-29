// The outside tools the quality check (scripts/quality.mjs, #2626) runs: fta-cli scores a file's complexity and jscpd finds
// copied blocks. Neither is a dependency of the repository: npx fetches each at a pinned version the first time, with no account.
//
// open_pr runs main's copy of this folder (scripts/pre-pr.mjs): import nothing from outside `scripts/`.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runTool } from './interrupts.mjs'

/** The versions run, so a score or a clone means the same from one run to the next */
export const FTA = 'fta-cli@3.1.0'
export const JSCPD = 'jscpd@4.3.0'
/** jscpd's least clone, in tokens */
export const CLONE_MIN_TOKENS = 50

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

/** fta's score of each TypeScript file under `dir` (a folder holding only the files to score): { path from dir: score } */
export function ftaScores(dir) {
  // --exclude-under 0: a short file is scored too, or it would read as new when it grows past fta's default of 6 lines
  const out = runNpx(FTA, ['.', '--json', '--exclude-under', '0'], dir)
  const rows = JSON.parse(out.slice(out.indexOf('[')))
  return Object.fromEntries(rows.map((r) => [fromDir(r.file_name), r.fta_score]))
}

/**
 * jscpd over the TypeScript files under `dir` (a folder holding only the files to compare): { clones, sources }. A clone is
 * { a, b, fragment }, each side { file, start, end } in lines; sources maps a file to { lines, duplicatedLines }.
 */
export function jscpdReport(dir) {
  const out = mkdtempSync(join(tmpdir(), 'cc-quality-jscpd-'))
  try {
    runNpx(JSCPD, ['.', '--pattern', '**/*.{ts,tsx,mts}', '--min-tokens', String(CLONE_MIN_TOKENS), '--reporters', 'json', '--output', out, '--silent'], dir)
    const report = JSON.parse(readFileSync(join(out, 'jscpd-report.json'), 'utf8'))
    const side = (f) => ({ file: fromDir(f.name), start: f.start, end: f.end })
    const sources = {}
    for (const format of Object.values(report.statistics.formats ?? {})) {
      for (const [name, s] of Object.entries(format.sources ?? {})) sources[fromDir(name)] = { lines: s.lines, duplicatedLines: s.duplicatedLines }
    }
    return { clones: report.duplicates.map((d) => ({ a: side(d.firstFile), b: side(d.secondFile), fragment: d.fragment })), sources }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
