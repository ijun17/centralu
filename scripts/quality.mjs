// The code-quality ratchet (#2626): pre-pr's `quality` check, and `pnpm quality`, which measures the whole repository against
// quality-baseline.json or rewrites it (--baseline). The rules and why: docs/quality-ratchet.md.
//
// open_pr runs main's copy of this folder (scripts/pre-pr.mjs): import nothing from outside `scripts/`.
//
//   node scripts/quality.mjs              the whole repository's numbers against the baseline; exit 1 when one rises
//   node scripts/quality.mjs --baseline   rewrites quality-baseline.json from the whole repository
//   node scripts/quality.mjs --tighten    the same, unless a ratcheted number rises: then exit 1 and nothing written
//   node scripts/quality.mjs --reuse-index   rewrites docs/reuse-index.md
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isMain } from './is-main.mjs'
import { depcruise, git } from './pre-pr-worktrees.mjs'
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

/**
 * The sealed front doors of the host's modules in the checkout at `dir`: the index.ts of each module its tooling/modules.js
 * names STRICT, by that file's own `doorOf`. Their `wire` is the name the module rules ask of every module (eslint.config.js,
 * docs/architecture.md §2), not one helper written twice. Required from the checkout, as this folder imports nothing outside
 * it (pre-pr.mjs runs main's copy); none where the file is not there
 */
export function sealedFrontDoors(dir) {
  let map
  try {
    ;({ MAP: map } = createRequire(import.meta.url)(join(dir, 'tooling', 'modules.js')))
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND') return new Set()
    throw e
  }
  return new Set(map.strict.flatMap((id) => map.doorOf(id)).filter((path) => path.endsWith('/index.ts')))
}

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

/** Every unit of the source files, from `read(path)`; the `wire` of a sealed front door (`doors`, `sealedFrontDoors`) is marked */
function unitsOf(ts, paths, read, doors) {
  const functions = []
  const literals = []
  for (const path of paths) {
    const text = read(path)
    if (text === null) continue
    const u = codeUnits(ts, path, text)
    for (const f of u.functions) if (f.name === 'wire' && doors.has(f.file)) f.frontDoor = true
    functions.push(...u.functions)
    literals.push(...u.literals)
  }
  return { functions, literals }
}

/** Per package, how many of `groups` (each a list of files) reach into it */
function perPackage(groups) {
  const count = {}
  for (const g of groups) for (const p of new Set(g.map(packageOf))) count[p] = (count[p] ?? 0) + 1
  return count
}

/** The packages of every group (see likenessGroups) with a file in `files`: the counts there move with a change to them */
const packagesReached = (groups, files) => Object.values(groups).flatMap((list) => list.filter((g) => g.some((f) => files.has(f))).flat().map(packageOf))

/**
 * Each number the baseline keeps per package, and how pre-pr holds it (docs/quality-ratchet.md "The baseline"):
 * - `recorded`: kept only;
 * - `ratchet`: may not rise without a reason;
 * - `exact`: as `ratchet`, and measured over the whole source at the head, so it must equal the file for a package the change touches.
 */
export const METRICS = {
  // The size: a pull request changes it by being one
  files: 'recorded',
  // Lowered from the touched files that cross back under the line
  ftaOver60: 'ratchet',
  // jscpd over the whole repository, which only pnpm quality --baseline runs
  clones: 'ratchet',
  // It moves when lines are added anywhere in the package
  duplicatedPercent: 'recorded',
  similarFunctions: 'exact',
  sameNameHelpers: 'exact',
  prosePairs: 'exact',
  // Class lists repeat on purpose: the same look in two components
  classListPairs: 'recorded',
}
const metricsHeld = (how) => Object.keys(METRICS).filter((k) => how.includes(METRICS[k]))

/** The near-duplicates of the whole source, each as the files it is in: similar functions, same-name helpers, prose and class-list pairs */
function likenessGroups({ functions, literals }) {
  const pairs = similarLiterals(literals, PROSE)
  const files = (p) => [p.a.file, p.b.file]
  return {
    similarFunctions: similarClusters(functions, SIMILAR).map((c) => c.map((f) => f.file)),
    sameNameHelpers: sameNameHelpers(functions).map((h) => h.files),
    prosePairs: pairs.filter((p) => !p.a.classes && !p.b.classes).map(files),
    classListPairs: pairs.filter((p) => p.a.classes && p.b.classes).map(files),
  }
}
const countsOf = (groups) => Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, perPackage(g)]))

/** The near-duplicate numbers of the whole source, per package (see likenessGroups) */
export const likenessCounts = (units) => countsOf(likenessGroups(units))

/**
 * The whole repository's numbers, as the baseline keeps them: `paths` its files, `read(path)` a file's text, `cruise`
 * dependency-cruiser's JSON of the checkout.
 */
export function measure({ paths, read, ts, cruise, tools = realTools, doors = new Set() }) {
  const sources = paths.filter(isQualitySource)
  const files = Object.fromEntries(sources.map((p) => [p, read(p)]).filter(([, t]) => t !== null))
  const scores = tools.fta(files)
  const copies = tools.jscpd(files)
  const counts = { ...likenessCounts(unitsOf(ts, sources, read, doors)), clones: perPackage(copies.clones.map((c) => [c.a.file, c.b.file])) }
  const sizes = {}
  for (const path of Object.keys(files)) {
    const s = (sizes[packageOf(path)] ??= { files: 0, ftaOver60: 0, duplicatedLines: 0, lines: 0 })
    s.files++
    if ((scores[path] ?? 0) > FTA_LIMIT) s.ftaOver60++
    s.lines += copies.sources[path]?.lines ?? 0
    s.duplicatedLines += copies.sources[path]?.duplicatedLines ?? 0
  }
  const packages = {}
  for (const [name, s] of Object.entries(sizes).sort(([a], [b]) => a.localeCompare(b))) {
    const value = { ...s, duplicatedPercent: s.lines ? Math.round((s.duplicatedLines / s.lines) * 10000) / 100 : 0 }
    packages[name] = Object.fromEntries(Object.keys(METRICS).map((k) => [k, k in counts ? (counts[k][name] ?? 0) : value[k]]))
  }
  const rows = fans(cruise)
  return { tools: { fta: FTA, jscpd: JSCPD }, packages, hubs: { fanOut: topBy(rows, 'fanOut'), fanIn: topBy(rows, 'fanIn') } }
}

/** The numbers a pull request may not raise without a reason, by a key that names each: the ratcheted package numbers, each hub's fan-out */
function ratcheted(baseline) {
  const held = metricsHeld(['ratchet', 'exact'])
  const out = {}
  for (const [p, nums] of Object.entries(baseline?.packages ?? {})) for (const k of held) if (k in nums) out[`packages.${p}.${k}`] = nums[k]
  for (const [m, v] of Object.entries(baseline?.hubs?.fanOut ?? {})) out[`hubs.fanOut.${m}`] = v
  return out
}

// --- The check of a change -----------------------------------------------------------------------------------------------

const where = (x) => `${x.file}:${x.line}`
const nameOf = (fn) => fn.name ?? '(anonymous)'
const addedIn = (added, file, from, to) => {
  let n = 0
  for (let l = from; l <= to; l++) if (added[file]?.has(l)) n++
  return n
}
/** Whether the change wrote most of a unit: half of its lines at least are added ones */
const mostlyAdded = (x, added) => addedIn(added, x.file, x.line, x.end) * 2 >= x.end - x.line + 1
const sameFragment = (s) => s.replace(/\s+/g, ' ').trim()
const overLimit = (score) => (score !== undefined && score > FTA_LIMIT ? 1 : 0)

/**
 * A touched file may not cross fta's line, nor rise past it; answers the findings, a note for each touched file fta gave no score
 * (a folder it leaves out, such as `build/`, or a file its parser refuses), and, per package, the change in files over it.
 */
function complexity({ tools, headFiles, baseFiles }) {
  const [after, before] = [tools.fta(headFiles), tools.fta(baseFiles)]
  const findings = []
  const notes = Object.keys(headFiles).filter((path) => after[path] === undefined).map((path) => `${path}: fta gave no score, so its complexity is not checked.`)
  const ftaDelta = {}
  for (const path of new Set([...Object.keys(headFiles), ...Object.keys(baseFiles)])) {
    const [b, h] = [before[path], after[path]]
    ftaDelta[packageOf(path)] = (ftaDelta[packageOf(path)] ?? 0) + overLimit(h) - overLimit(b)
    if (!overLimit(h)) continue
    const was = b === undefined ? '' : ` (was ${b.toFixed(1)})`
    if (!overLimit(b)) findings.push(`${path}: fta ${h.toFixed(1)}, over ${FTA_LIMIT}${was}. Split it, or simplify what this change added.`)
    else if (h > b + FTA_RISE) findings.push(`${path}: fta ${b.toFixed(1)} → ${h.toFixed(1)}, a rise of more than ${FTA_RISE} in a file already over ${FTA_LIMIT}. Leave it no worse than it was.`)
  }
  return { findings, notes, ftaDelta }
}

/** Copied blocks among the touched files with a side the change wrote, that the base did not have as a copy (a move) */
function copies({ tools, headFiles, baseFiles, added }) {
  const touches = (side) => addedIn(added, side.file, side.start, side.end) > 0
  const fresh = tools.jscpd(headFiles).clones.filter((c) => touches(c.a) || touches(c.b))
  if (!fresh.length) return []
  const old = new Set(tools.jscpd(baseFiles).clones.map((c) => sameFragment(c.fragment)))
  return fresh.filter((c) => !old.has(sameFragment(c.fragment))).map((c) => `${c.a.file}:${c.a.start}-${c.a.end} copies ${c.b.file}:${c.b.start}-${c.b.end} (jscpd). Keep one and call it from the other.`)
}

/** Each function the change wrote, against its nearest in another file: a finding from SIMILAR, a note from NEAREST */
function likeFunctions({ units, isTouched, added }) {
  const findings = []
  const notes = []
  const others = units.functions.filter(comparable)
  for (const fn of others.filter((f) => isTouched(f) && mostlyAdded(f, added))) {
    let best = null
    for (const other of others) {
      if (other.file === fn.file) continue
      const s = jaccard(fn.shingles, other.shingles)
      if (!best || s > best.s) best = { other, s }
    }
    if (!best || best.s < NEAREST) continue
    const text = `${where(fn)} ${nameOf(fn)} is ${Math.round(best.s * 100)}% like ${where(best.other)} ${nameOf(best.other)}`
    if (best.s >= SIMILAR) findings.push(`${text}. Reuse that one, or make one function of both.`)
    else notes.push(`${text} (under ${Math.round(SIMILAR * 100)}%, not a finding).`)
  }
  return { findings, notes }
}

/** A top-level helper new to its file whose name another file defines */
function sameNames({ ts, units, isTouched, baseFiles }) {
  const atBase = {}
  for (const [path, text] of Object.entries(baseFiles)) atBase[path] = new Set(codeUnits(ts, path, text).functions.map(helperName).filter(Boolean))
  const findings = []
  for (const fn of units.functions.filter((f) => isTouched(f) && helperName(f) && !atBase[f.file]?.has(f.name))) {
    const elsewhere = [...new Set(units.functions.filter((o) => o.file !== fn.file && helperName(o) === fn.name).map(where))]
    if (elsewhere.length) findings.push(`${where(fn)} defines ${fn.name}, which ${elsewhere.join(', ')} already defines. Import that one (${REUSE_INDEX} lists the shared helpers), or name this one for what it does differently.`)
  }
  return findings
}

/** A sentence on an added line that another file already says */
function sameProse({ units, isTouched, added }) {
  const prose = units.literals.filter((l) => !l.classes)
  const findings = []
  for (const lit of prose.filter((l) => isTouched(l) && added[l.file]?.has(l.line))) {
    const match = prose.find((o) => o.file !== lit.file && jaccard(lit.shingles, o.shingles) >= PROSE)
    if (match) findings.push(`${where(lit)} "${lit.text.slice(0, 80)}" says what ${where(match)} says ("${match.text.slice(0, 80)}"). Say it once, where it belongs, and use that.`)
  }
  return findings
}

/**
 * The quality check of a change (pre-pr's `quality`): its findings and notes, each a message, and what the baseline's rules
 * read ({@link baselineFindings}). `paths` are the head's files and `read(path)` a head file's text (null when there is none);
 * `readBase(path)` the same at the base. `changed` is what the change touches ([{ status, path }]), `diff` its `git diff -U0`
 * from the base, `cruise` dependency-cruiser's JSON of the head.
 */
export function check({ ts, paths, read, readBase, changed, diff, cruise, tools = realTools, doors = new Set() }) {
  const touched = changed.filter((x) => isQualitySource(x.path))
  const textsOf = (list, readOne) => Object.fromEntries(list.map((x) => [x.path, readOne(x.path)]).filter(([, t]) => t !== null))
  const headFiles = textsOf(touched.filter((x) => x.status !== 'D'), read)
  const units = unitsOf(ts, paths.filter(isQualitySource), read, doors)
  const ctx = { ts, tools, units, headFiles, baseFiles: textsOf(touched.filter((x) => x.status !== 'A'), readBase), added: addedLines(diff), isTouched: (x) => Object.hasOwn(headFiles, x.file) }
  const fta = complexity(ctx)
  const functions = likeFunctions(ctx)
  const groups = likenessGroups(units)
  // A deleted or rewritten file leaves the groups it was in at the base: the packages those reached move too
  const was = new Set(Object.keys(ctx.baseFiles))
  const baseOwn = unitsOf(ts, [...was], (path) => ctx.baseFiles[path], doors)
  const baseUnits = Object.fromEntries(['functions', 'literals'].map((k) => [k, [...units[k].filter((u) => !touched.some((x) => x.path === u.file)), ...baseOwn[k]]]))
  return {
    findings: [...fta.findings, ...copies(ctx), ...functions.findings, ...sameNames(ctx), ...sameProse(ctx)],
    notes: [...fta.notes, ...functions.notes],
    ftaDelta: fta.ftaDelta,
    likeness: countsOf(groups),
    // The packages a near-duplicate with a touched file reaches, at the head or at the base: its count there moves with this change
    reached: [...new Set([...packagesReached(groups, new Set(Object.keys(headFiles))), ...packagesReached(likenessGroups(baseUnits), was)])],
    fans: fans(cruise),
  }
}

// --- The baseline's rules ------------------------------------------------------------------------------------------------

const WRITE = `Change ${BASELINE_FILE} in this pull request`

/** A number the change raises over the base's baseline needs its reason. A package new to the file raises each of its numbers; `keys` picks which are read. */
function raises(before, after, keys = () => true) {
  if (!before) return []
  const [was, now] = [ratcheted(before), ratcheted(after)]
  const isRaise = (key) => (key in was ? now[key] > was[key] : key.startsWith('packages.') && now[key] > 0)
  return Object.keys(now)
    .filter((key) => keys(key) && isRaise(key))
    .map((key) => `${BASELINE_FILE}: ${key} rises from ${was[key] ?? 'nothing'} to ${now[key]}. A raise needs its reason: exempt quality-baseline with it, and it goes into Verified.`)
}

/** Files the change brought back under fta's line are taken off the package's count */
function ftaLowered(before, after, ftaDelta) {
  if (!before) return []
  return Object.entries(ftaDelta)
    .filter(([p, delta]) => delta < 0 && after.packages?.[p] && after.packages[p].ftaOver60 > (before.packages?.[p]?.ftaOver60 ?? 0) + delta)
    .map(([p, delta]) => `${WRITE}: ${p} has ${-delta} file(s) fewer over fta ${FTA_LIMIT}, so its ftaOver60 is ${(before.packages?.[p]?.ftaOver60 ?? 0) + delta}.`)
}

/**
 * The exact numbers of every package, measured at the head, against the file. A count other than the file's in a package this
 * change neither touches nor reaches (not in `ours`) is not its doing: the file fell behind main (two pull requests that lowered
 * one number merge into one), which a note says. A missing count is a finding everywhere.
 */
function exactCounts(after, likeness, ours) {
  const findings = []
  const notes = []
  for (const [p, kept] of Object.entries(after.packages ?? {})) {
    for (const key of metricsHeld(['exact'])) {
      const measured = likeness[key][p] ?? 0
      if (!(key in kept)) {
        findings.push(`${BASELINE_FILE} has no ${key} for ${p}: pnpm quality --baseline writes the file whole.`)
        continue
      }
      if (measured === kept[key]) continue
      if (!ours.includes(p)) notes.push(`${p} has ${measured} ${key}, not the baseline's ${kept[key]}, and this change neither touches nor reaches it: ${BASELINE_FILE} is behind main (pnpm quality --baseline on main writes it).`)
      else if (measured > kept[key]) findings.push(`${p} has ${measured} ${key}, over the baseline's ${kept[key]}: the finding above that this change adds, or ${BASELINE_FILE} is behind main (pnpm quality says).`)
      else findings.push(`${WRITE}: ${p}'s ${key} is down to ${measured}.`)
    }
  }
  return { findings, notes }
}

/**
 * Each hub the file keeps whose fan-out, read from every module the cruise found (`rows`), is over the file's: a hub only
 * sheds imports. Read from every module, not the measured top `HUBS`, so a hub that gained imports while others pushed it
 * out of the top still counts (#2752). pre-pr's check and the whole tree's both use it
 */
export function hubRises(kept, rows) {
  const measured = Object.fromEntries(rows.map((r) => [r.source, r.fanOut]))
  return Object.entries(kept?.hubs?.fanOut ?? {})
    .filter(([m, v]) => (measured[m] ?? 0) > v)
    .map(([m, v]) => `${m} imports ${measured[m]} of the repository's modules, over the baseline's ${v}: a hub may only shed imports. Move what it gained into a module of its own.`)
}

/** A hub may only shed imports; one that sheds some has the lower number written */
function hubs(after, rows) {
  const measured = Object.fromEntries(rows.map((r) => [r.source, r.fanOut]))
  const shed = Object.entries(after.hubs?.fanOut ?? {}).flatMap(([m, v]) => {
    const now = measured[m]
    if (now === undefined) return [`${WRITE}: ${m} is gone, so it leaves hubs.fanOut (pnpm quality --baseline picks the next hub).`]
    return now < v ? [`${WRITE}: ${m}'s fan-out is down to ${now}.`] : []
  })
  return [...hubRises(after, rows), ...shed]
}

/** What a measured tree raises over the file `kept`: a package's ratcheted number, or a kept hub's fan-out among all `rows` */
const treeRises = (kept, measured, rows) => [...raises(kept, measured, (key) => key.startsWith('packages.')), ...hubRises(kept, rows)]

/**
 * The baseline's own rules: a number the change raises needs its reason (an exemption of the check, which goes into Verified);
 * one the change lowers is lowered in the file in the same change. `before` and `after` are the baseline at the base and at
 * the head (null when there is none); `result` is {@link check}'s; `touchedPackages` the packages the change touches. Answers
 * `{ findings, notes }`.
 */
export function baselineFindings({ before, after, result, touchedPackages }) {
  if (!after) return { findings: [], notes: [] }
  const exact = exactCounts(after, result.likeness, [...new Set([...touchedPackages, ...result.reached])])
  return { findings: [...raises(before, after), ...ftaLowered(before, after, result.ftaDelta), ...exact.findings, ...hubs(after, result.fans)], notes: exact.notes }
}

// --- The command ---------------------------------------------------------------------------------------------------------

/** A reader of the checkout at `dir`: a file's text with CRLF made LF (a checkout may write CRLF, git keeps LF), null where there is none */
export function readText(dir) {
  return (path) => {
    try {
      return readFileSync(join(dir, path), 'utf8').replaceAll('\r\n', '\n')
    } catch (e) {
      if (e.code === 'ENOENT') return null
      throw e
    }
  }
}

/** The checkout's files: tracked ones, and new ones not ignored */
const checkoutFiles = (dir) => git(dir, ['ls-files', '--cached', '--others', '--exclude-standard']).split('\n').filter(Boolean)
/** The checkout measured as the baseline holds it, and every module's fan-out (`fans`), which the hubs' check reads */
const measureCheckout = (dir) => {
  const cruise = depcruise(dir)
  return { measured: measure({ paths: checkoutFiles(dir), read: readText(dir), ts: typescriptOf(dir), cruise, doors: sealedFrontDoors(dir) }), rows: fans(cruise) }
}

/**
 * Rewrites the baseline in `dir` from `measured` when no number it holds rises; else writes nothing and answers 1. The merge
 * queue runs it on a conflict in the file (#2744): two lowerings merge, and a raise is left to the pull request's review.
 */
export function tightenBaseline(dir, measured, rows) {
  const up = treeRises(keptBaseline(dir), measured, rows)
  if (up.length) {
    console.error(`${BASELINE_FILE} is not written: the merged tree raises what it holds, which a review decides.`)
    for (const line of up) console.error(line)
    return 1
  }
  return writeBaseline(dir, measured)
}

/**
 * The whole tree against the baseline: prints each number that differs, and answers 1 when one the file ratchets rises or
 * there is no file. CI's `verify` runs it on a pull request and on the merge queue's batch (#2747), so a rise fails before it
 * lands; a lowered number fails nothing, as two pull requests that each lower one merge into a tree under the file.
 */
export function compareBaseline(kept, measured, rows) {
  if (!kept) {
    console.error(`There is no ${BASELINE_FILE}: pnpm quality --baseline writes it.`)
    return 1
  }
  const [was, now] = [ratcheted(kept), ratcheted(measured)]
  const moved = Object.keys({ ...was, ...now }).filter((key) => was[key] !== now[key])
  for (const k of moved) console.log(`${k}: ${was[k] ?? '-'} in ${BASELINE_FILE}, ${now[k] ?? '-'} measured`)
  const up = treeRises(kept, measured, rows)
  for (const line of up) console.error(line)
  if (!moved.length) console.log(`${BASELINE_FILE} matches the repository.`)
  else if (!up.length) console.log(`No number rises over ${BASELINE_FILE}; pnpm quality --tighten writes the lowered ones.`)
  return up.length ? 1 : 0
}

const keptBaseline = (dir) => {
  const kept = readText(dir)(BASELINE_FILE)
  return kept ? JSON.parse(kept) : null
}

function writeBaseline(dir, measured) {
  writeFileSync(join(dir, BASELINE_FILE), `${JSON.stringify(measured, null, 2)}\n`)
  console.log(`Wrote ${BASELINE_FILE}`)
  return 0
}

/** What each argument does; none compares the repository with the baseline ({@link compareBaseline}) */
const MODES = {
  '--tighten': (dir) => {
    const { measured, rows } = measureCheckout(dir)
    return tightenBaseline(dir, measured, rows)
  },
  '--reuse-index': (dir) => {
    writeFileSync(join(dir, REUSE_INDEX), reuseIndex(typescriptOf(dir), checkoutFiles(dir), readText(dir)))
    console.log(`Wrote ${REUSE_INDEX}`)
    return 0
  },
  '--baseline': (dir) => writeBaseline(dir, measureCheckout(dir).measured),
  compare: (dir) => {
    const { measured, rows } = measureCheckout(dir)
    return compareBaseline(keptBaseline(dir), measured, rows)
  },
}

function main(argv) {
  const mode = argv[0] ?? 'compare'
  if (!Object.hasOwn(MODES, mode) || argv.length > 1) {
    console.error(`Usage: pnpm quality [${Object.keys(MODES).filter((m) => m !== 'compare').join(' | ')}]`)
    return 2
  }
  return MODES[mode](git(process.cwd(), ['rev-parse', '--show-toplevel']).trim())
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2))
