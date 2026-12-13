import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runTool } from './interrupts.mjs'

export const FTA = 'fta-cli@3.1.0'
export const JSCPD = 'jscpd@4.3.0'
export const CLONE_MIN_TOKENS = 50
export const jscpdArgs = (out) => ['.', '--pattern', '**/*.{ts,tsx,mts}', '--formats-exts', 'typescript:ts,mts,tsx', '--min-tokens', String(CLONE_MIN_TOKENS), '--max-lines', '100000000', '--max-size', '1gb', '--reporters', 'json', '--output', out, '--silent']

export const CANARY_DIR = 'cc-jscpd-canary'
const CANARY = `export function jscpdCanaryOfTheQualityCheck(first: number, second: number): number {
  const doubled = first * 2 + second * 7919
  const thirds = doubled - first / 3 + 104729
  if (thirds > 1299709) return thirds + doubled - second
  return [first, second, doubled, thirds].reduce((sum, x) => sum + x * 15485863, 0)
}
`

export function stageCanary(dir) {
  mkdirSync(join(dir, CANARY_DIR), { recursive: true })
  for (const name of ['a.ts', 'b.ts']) writeFileSync(join(dir, CANARY_DIR, name), CANARY)
}

function npx() {
  const bin = dirname(process.execPath)
  for (const cli of [join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js'), join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js')]) {
    if (existsSync(cli)) return { file: process.execPath, pre: [cli], shell: false }
  }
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

const fromDir = (name) => name.replaceAll('\\', '/').replace(/^\.\//, '')

export function jscpdResult(out) {
  const path = join(out, 'jscpd-report.json')
  if (!existsSync(path)) throw new Error(`${JSCPD} wrote no report, so it read no file, not even its canary pair: no clone could be found`)
  const report = JSON.parse(readFileSync(path, 'utf8'))
  const duplicates = report.duplicates ?? []
  const canary = (name) => fromDir(name).startsWith(`${CANARY_DIR}/`)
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

export function ftaScores(dir) {
  const out = runNpx(FTA, ['.', '--json', '--exclude-under', '0'], dir)
  const rows = JSON.parse(out.slice(out.indexOf('[')))
  return Object.fromEntries(rows.map((r) => [fromDir(r.file_name), r.fta_score]))
}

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
