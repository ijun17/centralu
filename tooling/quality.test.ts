/**
 * The code-quality ratchet (scripts/quality.mjs, #2626) on files written here: the TypeScript reading is real, fta and jscpd are
 * faked (their real runs are in the pull request's Verified). An fta score is the file's `// fta: N` line.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — a plain .mjs script, so the board app can start it with Node alone
import { addedLines, baselineFindings, check, compareBaseline, isQualitySource, likenessCounts, sealedFrontDoors, tightenBaseline } from '../scripts/quality.mjs'
// @ts-expect-error — a plain .mjs script, as above
import { codeUnits, isClassList } from '../scripts/quality-code.mjs'
// @ts-expect-error — a plain .mjs script, as above
import { CANARY_DIR, jscpdArgs, jscpdReport, jscpdResult, stageCanary } from '../scripts/quality-tools.mjs'
import { SLOW } from './test-timing.js'

type Clone = { a: { file: string; start: number; end: number }; b: { file: string; start: number; end: number }; fragment: string }
type Changed = { status: string; path: string }

const score = (text: string) => Number(/\/\/ fta: (\d+)/.exec(text)?.[1] ?? 10)
/** fta faked by the `// fta: N` line (`// fta: none`: no score, as for a folder fta leaves out); jscpd by the clones given, among the files it is asked about */
const fakeTools = (clones: { head?: Clone[]; base?: Clone[] } = {}) => {
  let call = 0
  return {
    fta: (files: Record<string, string>) => Object.fromEntries(Object.entries(files).filter(([, t]) => !t.includes('// fta: none')).map(([p, t]) => [p, score(t)])),
    // The check asks about the head's files first, then the base's
    jscpd: () => ({ clones: (call++ === 0 ? clones.head : clones.base) ?? [], sources: {} }),
  }
}

/** A diff that adds every line of each file in `added` (path to its line count) */
const diffAdding = (added: Record<string, [number, number]>) =>
  Object.entries(added).map(([path, [start, count]]) => `--- a/${path}\n+++ b/${path}\n@@ -0,0 +${start},${count} @@\n`).join('')

/** Runs the check on a head and a base given as { path: text } */
function run({ head, base = {}, changed, diff, clones, cruise = { modules: [] }, doors }: { head: Record<string, string>; base?: Record<string, string>; changed: Changed[]; diff: string; clones?: { head?: Clone[]; base?: Clone[] }; cruise?: unknown; doors?: Set<string> }) {
  return check({
    ts,
    paths: Object.keys(head),
    read: (p: string) => head[p] ?? null,
    readBase: (p: string) => base[p] ?? null,
    changed,
    diff,
    cruise,
    tools: fakeTools(clones),
    doors,
  }) as { findings: string[]; notes: string[]; ftaDelta: Record<string, number>; likeness: Record<string, Record<string, number>>; reached: string[] }
}

// A function of some size; `extra` lines make another less alike: the two of NEAR_EXTRA leave it about 65% alike
const body = (name: string, extra = '') => `export function ${name}(items: string[], limit: number): string[] {
  const out: string[] = []
  for (const item of items) {
    if (item.length > limit) continue
    const trimmed = item.trim()
    if (!trimmed) continue
    out.push(trimmed.toLowerCase())
  }
  ${extra}
  out.sort()
  return out
}
`
const NEAR_EXTRA = 'if (out.length === 0) return items\n  while (out.length > limit) out.pop()'

describe('what the quality check reads', () => {
  it('reads the source of the packages and the desktop app only, not tests, fixtures or generated code', () => {
    expect(['packages/ui/src/a.tsx', 'packages/agent-host/src/x/b.ts', 'apps/desktop/src/c.ts'].every(isQualitySource)).toBe(true)
    expect(['packages/ui/src/a.test.tsx', 'packages/ui/src/fixtures/a.ts', 'packages/agent-host/src/adapters/codex/generated/v2/A.ts', 'packages/ui/src/a.d.ts', 'tooling/a.ts', 'e2e/a.ts', 'packages/ui/a.ts', 'packages/ui/src/a.css'].some(isQualitySource)).toBe(false)
  })

  it('takes the lines a diff adds, at the head', () => {
    const diff = '--- a/x.ts\n+++ b/x.ts\n@@ -3,0 +4,2 @@\n+a\n+b\n@@ -9 +11 @@\n-c\n+d\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-e\n'
    expect(Object.fromEntries(Object.entries(addedLines(diff)).map(([k, v]) => [k, [...(v as Set<number>)]]))).toEqual({ 'x.ts': [4, 5, 11] })
  })

  it('tells a class list from prose', () => {
    expect(isClassList('flex items-center gap-2 px-3 py-1 text-sm text-ink-muted hover:bg-panel')).toBe(true)
    expect(isClassList('the session is waiting for an answer to its question here')).toBe(false)
  })

  it('finds the top-level helpers of a file, not the functions inside one', () => {
    const { functions } = codeUnits(ts, 'packages/a/src/x.ts', `${body('trimAll')}\nconst inner = () => { return function nested() { return 1 } }\n`)
    expect(functions.map((f: { name: string | null; top: boolean }) => [f.name, f.top])).toEqual([['trimAll', true], ['inner', true], ['nested', false]])
  })
})

describe('the quality check of a change', () => {
  it('fails a touched file whose fta crosses 60 or rises by more than 2 above it, and counts the crossings per package', () => {
    const r = run({
      head: { 'packages/a/src/new.ts': '// fta: 61\n', 'packages/a/src/up.ts': '// fta: 70\n', 'packages/a/src/same.ts': '// fta: 72\n', 'packages/a/src/down.ts': '// fta: 50\n' },
      base: { 'packages/a/src/up.ts': '// fta: 65\n', 'packages/a/src/same.ts': '// fta: 71\n', 'packages/a/src/down.ts': '// fta: 80\n', 'packages/a/src/gone.ts': '// fta: 90\n' },
      changed: [
        { status: 'A', path: 'packages/a/src/new.ts' },
        { status: 'M', path: 'packages/a/src/up.ts' },
        { status: 'M', path: 'packages/a/src/same.ts' },
        { status: 'M', path: 'packages/a/src/down.ts' },
        { status: 'D', path: 'packages/a/src/gone.ts' },
      ],
      diff: '',
    })
    expect(r.findings).toEqual([
      'packages/a/src/new.ts: fta 61.0, over 60. Split it, or simplify what this change added.',
      'packages/a/src/up.ts: fta 65.0 → 70.0, a rise of more than 2 in a file already over 60. Leave it no worse than it was.',
    ])
    // new +1, down -1, gone -1
    expect(r.ftaDelta).toEqual({ 'packages/a': -1 })
  })

  // fta leaves `bin/`, `build/` and `dist/` out, and a file its parser refuses, without a word
  it('notes a touched file fta gives no score, rather than taking it as under 60', () => {
    const r = run({ head: { 'packages/a/src/build/x.ts': '// fta: none\n' }, changed: [{ status: 'A', path: 'packages/a/src/build/x.ts' }], diff: '' })
    expect(r.findings).toEqual([])
    expect(r.notes).toEqual(['packages/a/src/build/x.ts: fta gave no score, so its complexity is not checked.'])
  })

  it('fails a copied block the change wrote, not one the base already had', () => {
    const head = { 'packages/a/src/x.ts': 'a\n', 'packages/a/src/y.ts': 'b\n' }
    const clone = (fragment: string, start: number): Clone => ({ a: { file: 'packages/a/src/x.ts', start, end: start + 9 }, b: { file: 'packages/a/src/y.ts', start: 1, end: 10 }, fragment })
    const changed = [{ status: 'M', path: 'packages/a/src/x.ts' }, { status: 'M', path: 'packages/a/src/y.ts' }]
    const diff = diffAdding({ 'packages/a/src/x.ts': [20, 5] })
    const fresh = run({ head, base: head, changed, diff, clones: { head: [clone('new  block', 18), clone('old block', 50)], base: [clone('old\nblock', 1)] } })
    expect(fresh.findings).toEqual(['packages/a/src/x.ts:18-27 copies packages/a/src/y.ts:1-10 (jscpd). Keep one and call it from the other.'])
    // One the change wrote, that the base had as a clone too (moved, not copied)
    expect(run({ head, base: head, changed, diff, clones: { head: [clone('old block', 18)], base: [clone('old  block', 1)] } }).findings).toEqual([])
  })

  it('fails a function the change adds that another file already has, and notes one somewhat alike', () => {
    const other = body('keepShort')
    const added = { 'packages/b/src/new.ts': [1, 30] as [number, number] }
    const same = run({ head: { 'packages/a/src/old.ts': other, 'packages/b/src/new.ts': body('clipAll').replace('export function', 'function') }, changed: [{ status: 'A', path: 'packages/b/src/new.ts' }], diff: diffAdding(added) })
    expect(same.findings).toEqual([expect.stringMatching(/^packages\/b\/src\/new\.ts:1 clipAll is 100% like packages\/a\/src\/old\.ts:1 keepShort\. Reuse that one/)])
    const near = run({ head: { 'packages/a/src/old.ts': other, 'packages/b/src/new.ts': body('clipAll', NEAR_EXTRA) }, changed: [{ status: 'A', path: 'packages/b/src/new.ts' }], diff: diffAdding(added) })
    expect(near.findings).toEqual([])
    expect(near.notes).toEqual([expect.stringMatching(/^packages\/b\/src\/new\.ts:1 clipAll is \d\d% like packages\/a\/src\/old\.ts:1 keepShort \(under 75%, not a finding\)\.$/)])
    // A function the change did not write (one line of it changed) is not judged
    const touched = run({ head: { 'packages/a/src/old.ts': other, 'packages/b/src/new.ts': body('clipAll') }, base: { 'packages/b/src/new.ts': body('clipAll') }, changed: [{ status: 'M', path: 'packages/b/src/new.ts' }], diff: diffAdding({ 'packages/b/src/new.ts': [3, 1] }) })
    expect(touched.findings).toEqual([])
  })

  it('fails a new top-level helper another file already defines, and points at the reuse index', () => {
    const helper = (name: string) => `export function ${name}(text: string): string {\n  return text.trim().toLowerCase().replace(/\\s+/g, ' ')\n}\n`
    const head = { 'packages/core/src/text.ts': helper('foldText'), 'packages/ui/src/view.ts': `${helper('foldText').replace('toLowerCase', 'toUpperCase')}` }
    const r = run({ head, changed: [{ status: 'A', path: 'packages/ui/src/view.ts' }], diff: diffAdding({ 'packages/ui/src/view.ts': [1, 3] }) })
    expect(r.findings).toEqual(['packages/ui/src/view.ts:1 defines foldText, which packages/core/src/text.ts:1 already defines. Import that one (docs/reuse-index.md lists the shared helpers), or name this one for what it does differently.'])
    // One the file had at the base already is not new
    expect(run({ head, base: { 'packages/ui/src/view.ts': head['packages/ui/src/view.ts'] }, changed: [{ status: 'M', path: 'packages/ui/src/view.ts' }], diff: diffAdding({ 'packages/ui/src/view.ts': [2, 1] }) }).findings).toEqual([])
  })

  it("leaves a sealed front door's wire alone, and still fails one in a door not sealed or anywhere else", () => {
    // This repository's tooling/modules.js: its STRICT modules' index.ts, never an open module's or one not sealed yet
    const doors = sealedFrontDoors(process.cwd())
    const door = (m: string) => `packages/agent-host/src/${m}/index.ts`
    const [archive, cards, tools, kernel] = [door('sessions/archive'), door('sessions/cards'), door('tools'), door('kernel')] as const
    expect([archive, cards, tools, kernel].map((door) => doors.has(door))).toEqual([true, true, false, false])
    const wire = `export function wire(deps: { host: string }): { host: string } {\n  return { host: deps.host.trim() }\n}\n`
    const head = { [archive]: wire, [cards]: wire, [tools]: wire, [kernel]: wire, 'packages/agent-host/src/links/other.ts': wire }
    const added = (path: string) => ({ changed: [{ status: 'A' as const, path }], diff: diffAdding({ [path]: [1, 3] }) })
    expect(run({ head, doors, ...added(cards) }).findings).toEqual([])
    const unsealed = run({ head, doors, ...added(tools) })
    expect(unsealed.findings).toEqual([`${tools}:1 defines wire, which ${kernel}:1, packages/agent-host/src/links/other.ts:1 already defines. Import that one (docs/reuse-index.md lists the shared helpers), or name this one for what it does differently.`])
    expect(unsealed.likeness.sameNameHelpers).toEqual({ 'packages/agent-host': 1 })
  })

  it('fails a sentence the change adds that another file already says, but not a class list', () => {
    const said = (text: string) => `export const line = '${text}'\n`
    const head = {
      'packages/a/src/one.ts': said('the session is waiting for an answer to its question before it goes on'),
      'packages/b/src/two.ts': said('the session is waiting for an answer to its question before it can go on'),
      'packages/a/src/look.ts': said('flex items-center gap-2 px-3 py-1 text-sm text-ink-muted hover:bg-panel'),
      'packages/b/src/look.ts': said('flex items-center gap-2 px-3 py-1 text-sm text-ink-muted hover:bg-raised'),
    }
    const r = run({ head, changed: [{ status: 'A', path: 'packages/b/src/two.ts' }, { status: 'A', path: 'packages/b/src/look.ts' }], diff: diffAdding({ 'packages/b/src/two.ts': [1, 1], 'packages/b/src/look.ts': [1, 1] }) })
    expect(r.findings).toEqual([expect.stringMatching(/^packages\/b\/src\/two\.ts:1 "the session is waiting.*" says what packages\/a\/src\/one\.ts:1 says/)])
    expect(r.likeness.classListPairs).toEqual({ 'packages/a': 1, 'packages/b': 1 })
    // Its pairs reach packages/a from the touched packages/b: the baseline's counts there move with it
    expect(r.reached.sort()).toEqual(['packages/a', 'packages/b'])
    // A deleted file takes its pairs with it: the packages they reached at the base move too
    const one = 'packages/a/src/one.ts'
    const two = 'packages/b/src/two.ts'
    const gone = run({ head: { [one]: head[one] }, base: { [one]: head[one], [two]: head[two] }, changed: [{ status: 'D', path: two }], diff: '' })
    expect(gone.reached.sort()).toEqual(['packages/a', 'packages/b'])
  })

  it('counts likeness per package, a pair across two packages in each', () => {
    const units = [codeUnits(ts, 'packages/a/src/x.ts', body('one')), codeUnits(ts, 'packages/b/src/y.ts', body('one'))]
    const counts = likenessCounts({ functions: units.flatMap((u) => u.functions), literals: [] })
    expect(counts.similarFunctions).toEqual({ 'packages/a': 1, 'packages/b': 1 })
    expect(counts.sameNameHelpers).toEqual({ 'packages/a': 1, 'packages/b': 1 })
  })
})

/** A baseline of one package and one hub, with the numbers given over */
const pkg = (over: Record<string, number> = {}) => ({ files: 9, ftaOver60: 3, clones: 2, duplicatedPercent: 0.5, similarFunctions: 1, sameNameHelpers: 4, prosePairs: 2, classListPairs: 7, ...over })
const baseline = (over: Record<string, number> = {}, fanOut: Record<string, number> = { 'packages/a/src/hub.ts': 20 }) => ({ tools: {}, packages: { 'packages/a': pkg(over) }, hubs: { fanOut, fanIn: {} } })

/** Every module's fan-out as the cruise reads it, here the hubs `b` keeps and any `more` */
const rowsOf = (b: { hubs: { fanOut: Record<string, number> } }, more: Record<string, number> = {}) =>
  Object.entries({ ...b.hubs.fanOut, ...more }).map(([source, fanOut]) => ({ source, fanOut, fanIn: 0 }))

describe('the baseline\'s rules', () => {
  const result = (over: { ftaDelta?: Record<string, number>; likeness?: Record<string, number>; fanOut?: number; reached?: string[] } = {}) => ({
    ftaDelta: over.ftaDelta ?? {},
    likeness: Object.fromEntries(Object.entries({ similarFunctions: 1, sameNameHelpers: 4, prosePairs: 2, ...over.likeness }).map(([k, v]) => [k, { 'packages/a': v }])),
    fans: [{ source: 'packages/a/src/hub.ts', fanOut: over.fanOut ?? 20, fanIn: 1 }],
    reached: over.reached ?? [],
  })
  const findings = (input: Parameters<typeof baselineFindings>[0]) => baselineFindings(input).findings

  it('holds nothing against a change that keeps every number', () => {
    expect(baselineFindings({ before: baseline(), after: baseline(), result: result(), touchedPackages: ['packages/a'] })).toEqual({ findings: [], notes: [] })
    // Before the baseline is there, there is nothing to hold
    expect(baselineFindings({ before: null, after: null, result: result({ fanOut: 30 }), touchedPackages: ['packages/a'] })).toEqual({ findings: [], notes: [] })
  })

  it('asks a raise for its reason, the size, the duplicated % and the class lists aside', () => {
    expect(findings({ before: baseline(), after: baseline({ clones: 3, files: 12, duplicatedPercent: 0.9, classListPairs: 9 }), result: result(), touchedPackages: [] })).toEqual([
      'quality-baseline.json: packages.packages/a.clones rises from 2 to 3. A raise needs its reason: exempt quality-baseline with it, and it goes into Verified.',
    ])
  })

  it('asks the change that lowers a number to lower it in the file', () => {
    expect(findings({ before: baseline(), after: baseline(), result: result({ ftaDelta: { 'packages/a': -1 }, likeness: { sameNameHelpers: 3 }, fanOut: 18 }), touchedPackages: ['packages/a'] })).toEqual([
      'Change quality-baseline.json in this pull request: packages/a has 1 file(s) fewer over fta 60, so its ftaOver60 is 2.',
      'Change quality-baseline.json in this pull request: packages/a\'s sameNameHelpers is down to 3.',
      'Change quality-baseline.json in this pull request: packages/a/src/hub.ts\'s fan-out is down to 18.',
    ])
    // Written down: nothing more to ask
    expect(findings({ before: baseline(), after: baseline({ ftaOver60: 2, sameNameHelpers: 3 }, { 'packages/a/src/hub.ts': 18 }), result: result({ ftaDelta: { 'packages/a': -1 }, likeness: { sameNameHelpers: 3 }, fanOut: 18 }), touchedPackages: ['packages/a'] })).toEqual([])
    // In a package the change neither touches nor reaches, a lower count is main's file behind (two lowerings merged into one number)
    expect(baselineFindings({ before: baseline(), after: baseline(), result: result({ likeness: { prosePairs: 1 } }), touchedPackages: [] })).toEqual({
      findings: [],
      notes: ['packages/a has 1 prosePairs, not the baseline\'s 2, and this change neither touches nor reaches it: quality-baseline.json is behind main (pnpm quality --baseline on main writes it).'],
    })
  })

  it('fails a hub that gains imports, and a count over the baseline', () => {
    expect(findings({ before: baseline(), after: baseline(), result: result({ likeness: { prosePairs: 3 }, fanOut: 21 }), touchedPackages: ['packages/a'] })).toEqual([
      'packages/a has 3 prosePairs, over the baseline\'s 2: the finding above that this change adds, or quality-baseline.json is behind main (pnpm quality says).',
      'packages/a/src/hub.ts imports 21 of the repository\'s modules, over the baseline\'s 20: a hub may only shed imports. Move what it gained into a module of its own.',
    ])
    // A baseline missing a number it compares exactly (one an older version wrote) is not taken as passing
    const { prosePairs: _, ...older } = pkg()
    expect(findings({ before: null, after: { packages: { 'packages/a': older }, hubs: { fanOut: {} } }, result: result(), touchedPackages: ['packages/a'] })).toEqual([
      'quality-baseline.json has no prosePairs for packages/a: pnpm quality --baseline writes the file whole.',
    ])
  })

  // A pair across two packages counts in each, so a change in one moves the other's count too
  it('holds a count over the baseline in a package the change reaches without touching it, and only notes one it neither touches nor reaches', () => {
    const over = { before: baseline(), after: baseline(), touchedPackages: ['packages/b'] }
    expect(findings({ ...over, result: result({ likeness: { prosePairs: 3 }, reached: ['packages/b', 'packages/a'] }) })).toEqual([
      'packages/a has 3 prosePairs, over the baseline\'s 2: the finding above that this change adds, or quality-baseline.json is behind main (pnpm quality says).',
    ])
    expect(baselineFindings({ ...over, result: result({ likeness: { prosePairs: 3 } }) })).toEqual({
      findings: [],
      notes: ['packages/a has 3 prosePairs, not the baseline\'s 2, and this change neither touches nor reaches it: quality-baseline.json is behind main (pnpm quality --baseline on main writes it).'],
    })
  })
})

/** A folder holding `kept` as its quality-baseline.json, and a reader of the file */
const inDir = (kept: object, body: (dir: string, read: () => unknown) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-quality-tighten-'))
  try {
    writeFileSync(join(dir, 'quality-baseline.json'), `${JSON.stringify(kept, null, 2)}\n`)
    body(dir, () => JSON.parse(readFileSync(join(dir, 'quality-baseline.json'), 'utf8')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('pnpm quality --tighten, which the merge queue runs on a conflict in the baseline (#2744)', () => {
  it('writes the measured numbers when none rises: lowered ones, and the recorded ones as they are', () => {
    inDir(baseline(), (dir, read) => {
      const measured = baseline({ clones: 1, sameNameHelpers: 3, files: 12, duplicatedPercent: 0.9 }, { 'packages/a/src/hub.ts': 18 })
      expect(tightenBaseline(dir, measured, rowsOf(measured))).toBe(0)
      expect(read()).toEqual(measured)
    })
  })

  it('writes nothing and fails when a number rises, a hub\'s fan-out included', () => {
    for (const measured of [baseline({ clones: 1, prosePairs: 3 }), baseline({}, { 'packages/a/src/hub.ts': 21 })]) {
      inDir(baseline(), (dir, read) => {
        expect(tightenBaseline(dir, measured, rowsOf(measured))).toBe(1)
        expect(read()).toEqual(baseline())
      })
    }
  })
})

describe('pnpm quality, which CI runs over the whole tree (#2747)', () => {
  it('fails when a number rises over the file, a hub\'s fan-out and a new package included', () => {
    const grown = { ...baseline(), packages: { ...baseline().packages, 'packages/b': pkg() } }
    for (const measured of [baseline({ ftaOver60: 4 }), baseline({}, { 'packages/a/src/hub.ts': 21 }), grown]) expect(compareBaseline(baseline(), measured, rowsOf(measured))).toBe(1)
    expect(compareBaseline(null, baseline(), rowsOf(baseline()))).toBe(1)
  })

  it('passes a tree that matches the file or is under it', () => {
    expect(compareBaseline(baseline(), baseline(), rowsOf(baseline()))).toBe(0)
    const lower = baseline({ clones: 1, files: 12 }, { 'packages/a/src/hub.ts': 18 })
    expect(compareBaseline(baseline(), lower, rowsOf(lower))).toBe(0)
  })

  // #2752: the measured top lists only `HUBS` modules; a kept hub that gained imports while others pushed it out is read from every module
  it('fails a kept hub that rose and left the measured top, and so does --tighten', () => {
    const pushedOut = baseline({}, { 'packages/a/src/other.ts': 30 })
    const rows = rowsOf(pushedOut, { 'packages/a/src/hub.ts': 21 })
    expect(compareBaseline(baseline(), pushedOut, rows)).toBe(1)
    inDir(baseline(), (dir) => expect(tightenBaseline(dir, pushedOut, rows)).toBe(1))
  })
})

describe("jscpd's report", () => {
  const side = (name: string) => ({ name, start: 1, end: 6 })
  const canary = { firstFile: side(`${CANARY_DIR}/a.ts`), secondFile: side(`${CANARY_DIR}/b.ts`), fragment: 'c' }
  const real = { firstFile: side('packages/a/src/x.ts'), secondFile: side('packages/a/src/y.ts'), fragment: 'r' }
  const sources = (...names: string[]) => Object.fromEntries(names.map((n) => [n, { lines: 9, duplicatedLines: 6 }]))
  /** A folder with jscpd's report as `report`, or none */
  const out = (report?: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-jscpd-report-'))
    if (report) writeFileSync(join(dir, 'jscpd-report.json'), JSON.stringify(report))
    return dir
  }

  it('is an error when jscpd wrote none: it read no file, so a clone would pass unseen', () => {
    const dir = out()
    try {
      expect(() => jscpdResult(dir)).toThrow('wrote no report')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("is an error when it does not hold the canary pair's clone: jscpd did not read the files", () => {
    const dir = out({ duplicates: [real], statistics: { formats: { typescript: { sources: sources('packages/a/src/x.ts') } } } })
    try {
      expect(() => jscpdResult(dir)).toThrow('found no clone in its canary pair')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // Cut from a real approval card (#2767): two cards of one shape, their labels, keys and text different, which jscpd's
  // JavaScript reading of .tsx takes for a 110-token copy
  it('reads a .tsx file as TypeScript, so two different cards of the same shape are no copy', () => {
    const cards = [
    '    <WaitingCard',
    '      keys={keys === BARE_KEYS ? \'bare\' : \'composer\'}',
    '    >',
    '        <NameOnMachine name={text.name} machine={text.machine} />',
    '        <ActionKey',
    '          k={keys.allow}',
    '          onClick={() => onAnswer(\'allow\')}',
    '          disabled={busy}',
    '      keys={keys === BARE_KEYS ? \'bare\' : \'composer\'}',
    '    >',
    '        Add the folder <NameOnMachine name={text.name} machine={text.machine} />{\' \'}',
    '        as a project?',
    '        <ActionKey k={keys.allow} label="Add" onClick={() => onAnswer(\'allow\')} testId="approve-allow" disabled={busy} />',
    '        <ActionKey k={keys.deny} label="Deny" onClick={() => onAnswer(\'deny\')} testId="approve-deny" disabled={busy} />',
    ].join('\n')
    const dir = mkdtempSync(join(tmpdir(), 'cc-jscpd-tsx-'))
    try {
      writeFileSync(join(dir, 'cards.tsx'), cards)
      const report = jscpdReport(dir)
      // Read, all of it: a jscpd that skipped the file would find no clone either
      expect(report.sources['cards.tsx']?.lines).toBe(14)
      expect(report.clones).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000 * SLOW)

  it('asks jscpd to read every file, however long: by default it skips one over 1000 lines or 100 kB without a word', () => {
    const args = jscpdArgs('out')
    expect(Number(args[args.indexOf('--max-lines') + 1])).toBeGreaterThan(1_000_000)
    expect(args[args.indexOf('--max-size') + 1]).toBe('1gb')
  })

  it('stages a canary pair jscpd finds a clone in: the same text, of at least its least clone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-jscpd-canary-'))
    try {
      stageCanary(dir)
      const [a = '', b] = ['a.ts', 'b.ts'].map((n) => readFileSync(join(dir, CANARY_DIR, n), 'utf8'))
      expect(a).toBe(b)
      // jscpd's least clone is 5 lines (its default) and 50 tokens: a word, number or mark is one
      expect(a.trim().split('\n').length).toBeGreaterThanOrEqual(5)
      expect(a.match(/\w+|[^\s\w]/g)?.length ?? 0).toBeGreaterThanOrEqual(50)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes a staged file repeating the canary as its clone: jscpd read it, and the real clones stay', () => {
    const repeat = { firstFile: side('packages/a/src/fixture.ts'), secondFile: side(`${CANARY_DIR}/a.ts`), fragment: 'c' }
    const dir = out({ duplicates: [repeat, real], statistics: { formats: { typescript: { sources: sources('packages/a/src/x.ts') } } } })
    try {
      expect(jscpdResult(dir).clones.map((c: { fragment: string }) => c.fragment)).toEqual(['r'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('answers the clones and line counts without the canary pair', () => {
    const dir = out({ duplicates: [canary, real], statistics: { formats: { typescript: { sources: sources(`${CANARY_DIR}/a.ts`, `${CANARY_DIR}/b.ts`, 'packages/a/src/x.ts') } } } })
    try {
      expect(jscpdResult(dir)).toEqual({
        clones: [{ a: { file: 'packages/a/src/x.ts', start: 1, end: 6 }, b: { file: 'packages/a/src/y.ts', start: 1, end: 6 }, fragment: 'r' }],
        sources: sources('packages/a/src/x.ts'),
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
