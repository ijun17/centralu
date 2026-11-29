// The code-quality ratchet (#2626): pre-pr's `quality` check, and `pnpm quality`, which measures the whole repository against
// quality-baseline.json or rewrites it (--baseline). The rules and why: docs/quality-ratchet.md.
//
// open_pr runs main's copy of this folder (scripts/pre-pr.mjs): import nothing from outside `scripts/`.
//
//   node scripts/quality.mjs              the whole repository's numbers against the baseline
//   node scripts/quality.mjs --baseline   rewrites quality-baseline.json from the whole repository
//   node scripts/quality.mjs --reuse-index   rewrites docs/reuse-index.md
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isMain } from './is-main.mjs'
import { codeUnits, comparable, helperName, jaccard, sameNameHelpers, similarClusters, similarLiterals } from './quality-code.mjs'
import { FTA, JSCPD, ftaScores, jscpdReport } from './quality-tools.mjs'
import { reuseIndex } from './quality-reuse.mjs'

/** fta's own line between "could be better" and "needs improvement" */
export const FTA_LIMIT = 60
/** How much a touched file's fta score may rise before it counts: a renamed variable moves it by a fraction */
export const FTA_RISE = 2
/** Two functions this alike are one written twice */
export const SIMILAR = 0.75
/** A function the branch adds is shown its nearest one in another file from this likeness, as a note */
export const NEAREST = 0.6
/** Two literals this alike (word 3-grams) are one message written twice */
export const PROSE = 0.5
/** How many modules of the most imports (fan-out) and the most importers (fan-in) the baseline keeps */
export const HUBS = 15
export const BASELINE_FILE = 'quality-baseline.json'
export const REUSE_INDEX = 'docs/reuse-index.md'

/** Source the ratchet reads: the packages' and the desktop app's, not tests, fixtures, recordings or generated code */
export function isQualitySource(path) {
  return (
    /^(?:packages\/[^/]+|apps\/desktop)\/src\//.test(path) &&
    /\.(?:ts|tsx|mts)$/.test(path) &&
    !/\.(?:test|spec|test-helpers)\.tsx?$|\.d\.ts$/.test(path) &&
    !/\/(?:node_modules|dist|fixtures|__fixtures__|recordings|generated|e2e|test|tests)\//.test(path)
  )
}

/** The package a path counts toward in the baseline */
export const packageOf = (path) => /^(packages\/[^/]+|apps\/desktop)\//.exec(path)?.[1] ?? null

/** The lines each file gained, from `git diff -U0`: { path: Set of line numbers at the head } */
export function addedLines(diff) {
  const added = {}
  let file = null
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) file = line === '+++ /dev/null' ? null : line.slice(6)
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk || !file) continue
    const [start, count] = [Number(hunk[1]), hunk[2] === undefined ? 1 : Number(hunk[2])]
    added[file] ??= new Set()
    for (let n = start; n < start + count; n++) added[file].add(n)
  }
  return added
}

/** The typescript module of the checkout at `dir` */
export const typescriptOf = (dir) => createRequire(join(dir, 'package.json'))('typescript')

/** Writes `files` ({ path: text }) under a new temporary folder; answers it */
function stage(files) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-quality-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

/** Runs `use` on `files` staged in a temporary folder, which goes after */
function withStaged(files, use) {
  if (!Object.keys(files).length) return use(null)
  const dir = stage(files)
  try {
    return use(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The real tools; tests replace them */
export const realTools = {
  /** fta's scores of `files` ({ path: text }) */
  fta: (files) => withStaged(files, (dir) => (dir ? ftaScores(dir) : {})),
  /** jscpd's clones among `files` ({ path: text }) and its line counts */
  jscpd: (files) => withStaged(files, (dir) => (dir ? jscpdReport(dir) : { clones: [], sources: {} })),
}

/** The modules a cruise found, each with how many of the repository's modules it imports (fan-out) and is imported by (fan-in) */
export function fans(cruise) {
  const local = (path) => /^(?:packages|apps)\//.test(path) && !path.includes('/node_modules/')
  return cruise.modules
    .filter((m) => local(m.source))
    .map((m) => ({
      source: m.source,
      fanOut: new Set((m.dependencies ?? []).filter((d) => !d.coreModule && !d.couldNotResolve && local(d.resolved)).map((d) => d.resolved)).size,
      fanIn: new Set((m.dependents ?? []).filter(local)).size,
    }))
}

/** The `HUBS` modules with the most of `key`, as { source: count }, most first */
const topBy = (rows, key) => Object.fromEntries([...rows].sort((a, b) => b[key] - a[key] || a.source.localeCompare(b.source)).slice(0, HUBS).map((r) => [r.source, r[key]]))

/** Every unit of the source files, from `read(path)` */
function unitsOf(ts, paths, read) {
  const functions = []
  const literals = []
  for (const path of paths) {
    const text = read(path)
    if (text === null) continue
    const u = codeUnits(ts, path, text)
    functions.push(...u.functions)
    literals.push(...u.literals)
  }
  return { functions, literals }
}

/** Per package, how many of `groups` (each a list of things with a file) reach into it */
function perPackage(groups) {
  const count = {}
  for (const g of groups) for (const p of new Set(g.map((x) => packageOf(x.file)))) count[p] = (count[p] ?? 0) + 1
  return count
}

/** The near-duplicate numbers of the whole source, per package: similar functions, same-name helpers, prose and class-list pairs */
export function likenessCounts({ functions, literals }) {
  const pairs = similarLiterals(literals, PROSE)
  return {
    similarFunctions: perPackage(similarClusters(functions, SIMILAR)),
    sameNameHelpers: perPackage(sameNameHelpers(functions).map((h) => h.files.map((file) => ({ file })))),
    prosePairs: perPackage(pairs.filter((p) => !p.a.classes && !p.b.classes).map((p) => [p.a, p.b])),
    classListPairs: perPackage(pairs.filter((p) => p.a.classes && p.b.classes).map((p) => [p.a, p.b])),
  }
}

/** The numbers each package keeps in the baseline that `check` compares exactly, the whole source being read at the head */
export const EXACT = ['similarFunctions', 'sameNameHelpers', 'prosePairs']

/**
 * The whole repository's numbers, as the baseline keeps them: `paths` its files, `read(path)` a file's text. `cruise` is dependency-cruiser's JSON of the checkout.
 */
export function measure({ paths, read, ts, cruise, tools = realTools }) {
  const sources = paths.filter(isQualitySource)
  const files = Object.fromEntries(sources.map((p) => [p, read(p)]).filter(([, t]) => t !== null))
  const scores = tools.fta(files)
  const copies = tools.jscpd(files)
  const likeness = likenessCounts(unitsOf(ts, sources, read))
  const packages = {}
  for (const path of Object.keys(files)) {
    const p = (packages[packageOf(path)] ??= { files: 0, ftaOver60: 0, clones: 0, duplicatedLines: 0, lines: 0 })
    p.files++
    if ((scores[path] ?? 0) > FTA_LIMIT) p.ftaOver60++
    p.lines += copies.sources[path]?.lines ?? 0
    p.duplicatedLines += copies.sources[path]?.duplicatedLines ?? 0
  }
  for (const [p, n] of Object.entries(perPackage(copies.clones.map((c) => [c.a, c.b])))) packages[p].clones = n
  const out = {}
  for (const [name, p] of Object.entries(packages).sort(([a], [b]) => a.localeCompare(b))) {
    out[name] = {
      files: p.files,
      ftaOver60: p.ftaOver60,
      clones: p.clones,
      duplicatedPercent: p.lines ? Math.round((p.duplicatedLines / p.lines) * 10000) / 100 : 0,
      ...Object.fromEntries(Object.entries(likeness).map(([k, v]) => [k, v[name] ?? 0])),
    }
  }
  const rows = fans(cruise)
  return { tools: { fta: FTA, jscpd: JSCPD }, packages: out, hubs: { fanOut: topBy(rows, 'fanOut'), fanIn: topBy(rows, 'fanIn') } }
}

/** The numbers a pull request may not raise without a reason: every package number but the size and the duplicated %, and each hub's fan-out */
function ratcheted(baseline) {
  const out = {}
  for (const [p, nums] of Object.entries(baseline?.packages ?? {})) {
    for (const [k, v] of Object.entries(nums)) if (k !== 'files' && k !== 'duplicatedPercent' && k !== 'classListPairs') out[`packages.${p}.${k}`] = v
  }
  for (const [m, v] of Object.entries(baseline?.hubs?.fanOut ?? {})) out[`hubs.fanOut.${m}`] = v
  return out
}

const where = (x) => `${x.file}:${x.line}`
const lineCount = (x) => x.end - x.line + 1
/** Whether the branch wrote most of a unit: half of its lines at least are added ones */
const mostlyAdded = (x, added) => {
  const lines = added[x.file]
  if (!lines) return false
  let n = 0
  for (let l = x.line; l <= x.end; l++) if (lines.has(l)) n++
  return n * 2 >= lineCount(x)
}
const touches = (side, added) => {
  const lines = added[side.file]
  if (!lines) return false
  for (let l = side.start; l <= side.end; l++) if (lines.has(l)) return true
  return false
}
const sameFragment = (s) => s.replace(/\s+/g, ' ').trim()

/**
 * The quality check of a change (pre-pr's `quality`): { findings, notes }, each a message. `paths` are the head's files and
 * `read(path)` a head file's text (null when there is none); `readBase(path)` the same at the base. `changed` is what the change
 * touches ([{ status, path }]), `diff` its `git diff -U0` from the base, `cruise` dependency-cruiser's JSON of the head.
 */
export function check({ ts, paths, read, readBase, changed, diff, cruise, tools = realTools }) {
  const findings = []
  const notes = []
  const added = addedLines(diff)
  const touched = changed.filter((x) => isQualitySource(x.path))
  const headFiles = Object.fromEntries(touched.filter((x) => x.status !== 'D').map((x) => [x.path, read(x.path)]).filter(([, t]) => t !== null))
  const baseFiles = Object.fromEntries(touched.filter((x) => x.status !== 'A').map((x) => [x.path, readBase(x.path)]).filter(([, t]) => t !== null))

  // Complexity: a touched file may not cross the line, nor rise past it
  const [after, before] = [tools.fta(headFiles), tools.fta(baseFiles)]
  const ftaDelta = {}
  for (const path of new Set([...Object.keys(headFiles), ...Object.keys(baseFiles)])) {
    const [b, h] = [before[path], after[path]]
    const over = (s) => (s !== undefined && s > FTA_LIMIT ? 1 : 0)
    ftaDelta[packageOf(path)] = (ftaDelta[packageOf(path)] ?? 0) + over(h) - over(b)
    if (h === undefined || h <= FTA_LIMIT) continue
    if (b === undefined || b <= FTA_LIMIT) findings.push(`${path}: fta ${h.toFixed(1)}, over ${FTA_LIMIT}${b === undefined ? '' : ` (was ${b.toFixed(1)})`}. Split it, or simplify what this change added.`)
    else if (h > b + FTA_RISE) findings.push(`${path}: fta ${b.toFixed(1)} → ${h.toFixed(1)}, a rise of more than ${FTA_RISE} in a file already over ${FTA_LIMIT}. Leave it no worse than it was.`)
  }

  // Copied blocks among the touched files, where the change wrote one side
  const fresh = tools.jscpd(headFiles).clones.filter((c) => touches(c.a, added) || touches(c.b, added))
  if (fresh.length) {
    const old = new Set(tools.jscpd(baseFiles).clones.map((c) => sameFragment(c.fragment)))
    for (const c of fresh.filter((x) => !old.has(sameFragment(x.fragment)))) {
      findings.push(`${c.a.file}:${c.a.start}-${c.a.end} copies ${c.b.file}:${c.b.start}-${c.b.end} (jscpd). Keep one and call it from the other.`)
    }
  }

  // Functions and prose like what another file already has; a helper another file already defines
  const sources = paths.filter(isQualitySource)
  const units = unitsOf(ts, sources, read)
  const inTouched = (x) => Object.hasOwn(headFiles, x.file)
  for (const fn of units.functions.filter((f) => inTouched(f) && comparable(f) && mostlyAdded(f, added))) {
    let best = null
    for (const other of units.functions) {
      if (other.file === fn.file || !comparable(other)) continue
      const s = jaccard(fn.shingles, other.shingles)
      if (!best || s > best.s) best = { other, s }
    }
    if (!best || best.s < NEAREST) continue
    const text = `${where(fn)} ${fn.name ?? '(anonymous)'} is ${Math.round(best.s * 100)}% like ${where(best.other)} ${best.other.name ?? '(anonymous)'}`
    if (best.s >= SIMILAR) findings.push(`${text}. Reuse that one, or make one function of both.`)
    else notes.push(`${text} (under ${Math.round(SIMILAR * 100)}%, not a finding).`)
  }
  const baseHelpers = {}
  for (const [path, text] of Object.entries(baseFiles)) baseHelpers[path] = new Set(codeUnits(ts, path, text).functions.map(helperName).filter(Boolean))
  for (const fn of units.functions.filter((f) => inTouched(f) && helperName(f) && !baseHelpers[f.file]?.has(f.name))) {
    const elsewhere = [...new Set(units.functions.filter((o) => o.file !== fn.file && helperName(o) === fn.name).map(where))]
    if (elsewhere.length) findings.push(`${where(fn)} defines ${fn.name}, which ${elsewhere.join(', ')} already defines. Import that one (${REUSE_INDEX} lists the shared helpers), or name this one for what it does differently.`)
  }
  const prose = units.literals.filter((l) => !l.classes)
  for (const lit of prose.filter((l) => inTouched(l) && added[l.file]?.has(l.line))) {
    const match = prose.find((o) => o.file !== lit.file && jaccard(lit.shingles, o.shingles) >= PROSE)
    if (match) findings.push(`${where(lit)} "${lit.text.slice(0, 80)}" says what ${where(match)} says ("${match.text.slice(0, 80)}"). Say it once, where it belongs, and use that.`)
  }

  return { findings, notes, ftaDelta, likeness: likenessCounts(units), fans: fans(cruise) }
}

/**
 * The baseline's own rules: a number the change raises needs its reason (an exemption of the check, which goes into Verified);
 * one the change lowers is lowered in the file in the same change. `before` and `after` are the baseline at the base and at
 * the head (null when there is none); `result` is {@link check}'s; `touchedPackages` the packages the change touches.
 */
export function baselineFindings({ before, after, result, touchedPackages }) {
  if (!after) return []
  const findings = []
  const write = `Change ${BASELINE_FILE} in this pull request`
  if (before) {
    const [was, now] = [ratcheted(before), ratcheted(after)]
    for (const [key, v] of Object.entries(now)) {
      if (key in was ? v > was[key] : key.startsWith('packages.') && v > 0 && before.packages) {
        findings.push(`${BASELINE_FILE}: ${key} rises from ${was[key] ?? 'nothing'} to ${v}. A raise needs its reason: exempt the quality check with it, and it goes into Verified.`)
      }
    }
    for (const [p, delta] of Object.entries(result.ftaDelta)) {
      const expected = (before.packages?.[p]?.ftaOver60 ?? 0) + delta
      if (delta < 0 && after.packages?.[p] && after.packages[p].ftaOver60 > expected) findings.push(`${write}: ${p} has ${-delta} file(s) fewer over fta ${FTA_LIMIT}, so its ftaOver60 is ${expected}.`)
    }
  }
  for (const p of touchedPackages) {
    const kept = after.packages?.[p]
    if (!kept) continue
    for (const key of EXACT) {
      const measured = result.likeness[key][p] ?? 0
      if (measured > kept[key]) findings.push(`${p} has ${measured} ${key}, over the baseline's ${kept[key]}: the finding above that this change adds, or ${BASELINE_FILE} is behind main (pnpm quality says).`)
      else if (measured < kept[key]) findings.push(`${write}: ${p}'s ${key} is down to ${measured}.`)
    }
  }
  const measuredOut = Object.fromEntries(result.fans.map((r) => [r.source, r.fanOut]))
  for (const [m, v] of Object.entries(after.hubs?.fanOut ?? {})) {
    const now = measuredOut[m]
    if (now === undefined) findings.push(`${write}: ${m} is gone, so it leaves hubs.fanOut (pnpm quality --baseline picks the next hub).`)
    else if (now > v) findings.push(`${m} imports ${now} of the repository's modules, over the baseline's ${v}: a hub may only shed imports. Move what it gained into a module of its own.`)
    else if (now < v) findings.push(`${write}: ${m}'s fan-out is down to ${now}.`)
  }
  return findings
}

// --- The command ---------------------------------------------------------------------------------------------------------

const git = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

/** The checkout's files: tracked ones, and new ones not ignored */
function checkoutFiles(dir) {
  return git(dir, ['ls-files', '--cached', '--others', '--exclude-standard']).split('\n').filter(Boolean)
}

function readIn(dir) {
  return (path) => {
    try {
      return readFileSync(join(dir, path), 'utf8').replaceAll('\r\n', '\n')
    } catch (e) {
      if (e.code === 'ENOENT') return null
      throw e
    }
  }
}

/** dependency-cruiser's JSON of the checkout at `dir`, with its config */
export function cruiseOf(dir) {
  let out
  try {
    out = execFileSync(process.execPath, [join(dir, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruise.mjs'), 'packages', 'apps', '--config', 'tooling/dependency-cruiser.cjs', '--output-type', 'json'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  } catch (e) {
    // It exits non-zero when a rule at error severity fails, with the JSON still on stdout
    out = String(e.stdout ?? '')
  }
  return JSON.parse(out.slice(out.indexOf('{')))
}

function main(argv) {
  const dir = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim()
  if (argv.includes('--reuse-index')) {
    writeFileSync(join(dir, REUSE_INDEX), reuseIndex(typescriptOf(dir), checkoutFiles(dir), readIn(dir)))
    console.log(`Wrote ${REUSE_INDEX}`)
    return 0
  }
  const measured = measure({ paths: checkoutFiles(dir), read: readIn(dir), ts: typescriptOf(dir), cruise: cruiseOf(dir) })
  const text = `${JSON.stringify(measured, null, 2)}\n`
  if (argv.includes('--baseline')) {
    writeFileSync(join(dir, BASELINE_FILE), text)
    console.log(`Wrote ${BASELINE_FILE}`)
    return 0
  }
  const kept = readIn(dir)(BASELINE_FILE)
  const [was, now] = [ratcheted(kept ? JSON.parse(kept) : null), ratcheted(measured)]
  const moved = Object.keys({ ...was, ...now }).filter((k) => was[k] !== now[k])
  for (const k of moved) console.log(`${k}: ${was[k] ?? '-'} in ${BASELINE_FILE}, ${now[k] ?? '-'} measured`)
  console.log(moved.length ? `${moved.length} number(s) differ: pnpm quality --baseline writes them (a raise needs its reason in Verified).` : `${BASELINE_FILE} matches the repository.`)
  return 0
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2))
