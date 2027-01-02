import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { ARCHIVE_ALLOWED } from './guard-exceptions.js'
import { archiveUses, ASSERTIONS, assertionsOf, assertionTotals, lintFailed, overAndUnder, tightenAssertions, unusedArchiveEntries } from './lint-allowlist.js'
import { guardLinter } from './eslint-virtual.test-helpers.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const eslint = guardLinter()
const NL = '\n'

async function lines(file: string, code: string, rule: string): Promise<number[]> {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, file), warnIgnored: false })
  return (result?.messages ?? []).filter((m) => m.ruleId === `guard/${rule}`).map((m) => m.line)
}
async function messages(file: string, code: string, rule: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, file), warnIgnored: false })
  return (result?.messages ?? []).filter((m) => m.ruleId === `guard/${rule}`).map((m) => m.message)
}
async function quiet(file: string, rule: string, code: string, positive: string) {
  expect(await lines(file, code + NL + positive, rule)).toEqual([code.split(NL).length + 1])
}

describe('guard/archive-wording', () => {
  const file = 'packages/ui/src/features/x.tsx'
  it.each([
    ["const a = 'Moved to the trash'"],
    ['const a = `${x} went to the trash`'],
    ['const a = <p>Empty trash…</p>'],
    ['const a = <button title="Move to trash" />'],
    ["const a = { label: 'Trashed items' }"],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'archive-wording')).toEqual([1])
  })
  it.each([
    [`// the trash${NL}const a = 1`],
    ['const a = <i data-testid="trash-list" />'],
    ['const a = <i data-testid={`trash-row-${id}`} />'],
    ['const trash = 1'],
    ["import { x } from './trash.js'"],
    ["export { y } from './trash.js'"],
    ["type A = 'trash' | 'x'"],
    ["const a = 'the session archive'"],
  ])('does not report %s', async (code) => {
    await quiet(file, 'archive-wording', code, "const a = 'trash'")
  })
  it('lets the allowed part of a text through and not the rest of it', async () => {
    const tree = 'packages/ui/src/features/files/FileTree.tsx'
    expect(await lines(tree, "const a = 'Move to Trash'", 'archive-wording')).toEqual([])
    expect(await lines(tree, "const a = 'Move to Trash, or empty the trash'", 'archive-wording')).toEqual([1])
    const store = 'packages/agent-host/src/dev-services/store/x.ts'
    expect(await lines(store, "const q = 'UPDATE sessions SET trash = ? WHERE id = ?'", 'archive-wording')).toEqual([])
    expect(await lines(store, "const q = 'UPDATE sessions SET trash = ? -- the trash'", 'archive-wording')).toEqual([1])
  })
  it('says which entries a run used, so that pnpm lint can tell one no file uses', async () => {
    const run = async (files: Record<string, string>) => {
      const results = await Promise.all(Object.entries(files).map(async ([file, code]) => (await eslint.lintText(code, { filePath: join(ROOT, file), warnIgnored: false }))[0]!))
      return archiveUses(results)
    }
    const index = (text: string) => ARCHIVE_ALLOWED.findIndex((a) => a.text === text)
    const tree = index('\\bto (the )?Trash\\b')
    expect(tree).toBeGreaterThanOrEqual(0)
    const used = await run({ 'packages/ui/src/features/files/FileTree.tsx': "const a = 'Move to Trash'" })
    expect(used.has(tree)).toBe(true)
    const gone = await run({ 'packages/ui/src/features/files/FileTreeRenamed.tsx': "const a = 'Move to Trash'", 'packages/agent-host/src/x.ts': 'const a = 1' })
    expect(gone.has(tree)).toBe(false)
    expect(unusedArchiveEntries(gone).some((line) => line.includes('the OS bin that "Move to Trash" in the file tree uses'))).toBe(true)
    expect(unusedArchiveEntries(new Set(ARCHIVE_ALLOWED.keys()))).toEqual([])
    expect(lintFailed({ errorsLeft: 0, recording: false, othersLeft: 0, archiveStale: 1 })).toBe(true)
    expect(lintFailed({ errorsLeft: 0, recording: false, othersLeft: 0, archiveStale: 0 })).toBe(false)
  })
  it('does not show the uses as findings: they are warnings the run takes out', async () => {
    const [result] = await eslint.lintText("const a = 'Move the report to the Trash'", { filePath: join(ROOT, 'packages/ui/src/features/reports/DeleteReportDialog.tsx'), warnIgnored: false })
    expect(result?.messages.map((m) => [m.ruleId, m.severity])).toEqual([['guard/archive-allowed-used', 1]])
    archiveUses(result ? [result] : [])
    expect(result?.messages).toEqual([])
    expect(result?.warningCount).toBe(0)
  })
  it('reads the texts of the four packages, and not tests or helpers', async () => {
    const code = "const a = 'trash'"
    const found = Object.fromEntries(
      await Promise.all(
        ['packages/ui/src/x.ts', 'packages/platform/src/x.ts', 'packages/protocol/src/x.ts', 'packages/agent-host/src/x.ts', 'packages/ui/src/x.test.tsx', 'packages/agent-host/src/x.test-helpers.ts', 'packages/core/src/x.ts', 'apps/web/src/x.ts'].map(
          async (f) => [f, await lines(f, code, 'archive-wording')] as const,
        ),
      ),
    )
    expect(found).toEqual({
      'packages/ui/src/x.ts': [1],
      'packages/platform/src/x.ts': [1],
      'packages/protocol/src/x.ts': [1],
      'packages/agent-host/src/x.ts': [1],
      'packages/ui/src/x.test.tsx': [],
      'packages/agent-host/src/x.test-helpers.ts': [],
      'packages/core/src/x.ts': [],
      'apps/web/src/x.ts': [],
    })
  })
})

describe('guard/hand-made-looks', () => {
  const file = 'packages/ui/src/features/x.tsx'
  const looks = async (code: string) => (await messages(file, code, 'hand-made-looks')).map((m) => /draws the (\w+) look/.exec(m)?.[1])

  it('a raw control: a button, an input of any kind, a text area or a select, framed or not', async () => {
    expect(await looks('const a = <button className="rounded-md border border-line px-2 text-xs">x</button>')).toEqual(['button'])
    expect(await looks('const a = <button onClick={f}>x</button>')).toEqual(['button'])
    expect(await looks('const a = <input type="checkbox" />')).toEqual(['input'])
    expect(await looks('const a = <textarea rows={2} />')).toEqual(['textarea'])
    expect(await looks('const a = <select><option>x</option></select>')).toEqual(['select'])
    expect(await looks('const a = <Button onClick={f}>x</Button>')).toEqual([])
    expect(await looks('const a = <div className="rounded-md border border-line">x</div>')).toEqual([])
  })
  it('a dialog: role="dialog" or "alertdialog" on an element, not on a component that takes the role', async () => {
    expect(await looks('const a = <div role="dialog" aria-label="x">x</div>')).toEqual(['dialog'])
    expect(await looks('const a = <section role="alertdialog">x</section>')).toEqual(['dialog'])
    expect(await looks('const a = <Popover role="dialog" label="x">x</Popover>')).toEqual([])
  })
  it('reads a class string through a name of the same file, declared any way, and through every branch', async () => {
    for (const kind of ['const', 'let', 'var']) {
      expect(await looks(`${kind} cls = "rounded-full border px-2"` + NL + 'const A = () => <span className={cls}>x</span>'), kind).toEqual(['capsule'])
    }
    expect(await looks('const A = () => <span className={on ? "rounded-full" : "border"}>x</span>')).toEqual(['capsule'])
    expect(await looks('const a = <span className={cn("rounded-full", on && "border")}>x</span>')).toEqual(['capsule'])
    expect(await looks('const a = <span className="rounded-full hover:border px-2">x</span>')).toEqual([])
  })
  it('a small caps label: text-2xs with uppercase, on any element', async () => {
    expect(await looks('const a = <h3 className="readout text-2xs uppercase text-ink-faint">x</h3>')).toEqual(['badge'])
    expect(await looks('const a = <span className="text-2xs text-ink-faint">x</span>')).toEqual([])
    expect(await looks('const a = <span className="text-xs uppercase">x</span>')).toEqual([])
  })
  it('a capsule: rounded-full with a border, on any element', async () => {
    expect(await looks('const a = <span className="flex h-7 rounded-full border px-2.5">x</span>')).toEqual(['capsule'])
    expect(await looks('const a = <span className="size-2 rounded-full bg-ink">x</span>')).toEqual([])
  })
  it('a menu: role="menu" on any element; a popover: a popover shadow, down or up', async () => {
    expect(await looks('const a = <div role="menu">x</div>')).toEqual(['menu'])
    expect(await looks('const a = <div role="menuitem">x</div>')).toEqual([])
    expect(await looks('const a = <div onClick={(e) => e.target.closest(\'[role="menu"]\')}>x</div>')).toEqual([])
    expect(await looks('const a = <div className="fixed rounded-lg shadow-(--shadow-popover)">x</div>')).toEqual(['popover'])
    expect(await looks('const a = <div className="absolute shadow-(--shadow-popover-up)">x</div>')).toEqual(['popover'])
    expect(await looks('const a = <div className="shadow-(--shadow-modal)">x</div>')).toEqual([])
    expect(await messages(file, '<div role="menu" className="shadow-(--shadow-popover)">x</div>', 'hand-made-looks')).toEqual([
      expect.stringContaining('Menu (components/Menu.tsx)'),
      expect.stringContaining('Popover (components/Popover.tsx)'),
    ])
  })
  it('a card surface: rounded-lg, a line border and surface-raised together, on any element', async () => {
    expect(await looks('const a = <form className="rounded-lg border border-line bg-surface-raised px-4">x</form>')).toEqual(['surface'])
    expect(await looks('const a = <div className={`rounded-lg border ${on ? "border-line-strong" : "border-line bg-surface-raised"}`}>x</div>')).toEqual(['surface'])
    expect(await looks('const a = <div className="rounded-lg border border-line bg-surface-raised/40">x</div>')).toEqual([])
    expect(await looks('const a = <div className="rounded-md border border-line bg-surface-raised">x</div>')).toEqual([])
    expect(await looks('const a = <div className="rounded-lg border border-ink-signal bg-surface-raised">x</div>')).toEqual([])
    expect(await messages(file, '<div className="rounded-lg border border-line bg-surface-raised">x</div>', 'hand-made-looks')).toEqual([expect.stringContaining('Surface (components/Surface.tsx)')])
  })
  it('does not count the shared components themselves at their call sites', async () => {
    await quiet(file, 'hand-made-looks', 'const a = <Button variant="ghost" className="mt-2">x</Button>' + NL + 'const b = <TextInput size="sm" className="w-full" />', 'const c = <span className="rounded-full border">x</span>')
  })
  it('names the component to use, and reads the screens, not the shared components or tests', async () => {
    const code = 'const a = <span className="rounded-full border">x</span>'
    expect(await messages(file, code, 'hand-made-looks')).toEqual([expect.stringContaining('Pill (components/Pill.tsx)')])
    const found = Object.fromEntries(
      await Promise.all(['packages/ui/src/components/Pill.tsx', 'packages/ui/src/features/x.test.tsx', 'packages/ui/src/features/y.tsx', 'apps/web/src/x.tsx'].map(async (f) => [f, await lines(f, code, 'hand-made-looks')] as const)),
    )
    expect(found).toEqual({ 'packages/ui/src/components/Pill.tsx': [], 'packages/ui/src/features/x.test.tsx': [], 'packages/ui/src/features/y.tsx': [1], 'apps/web/src/x.tsx': [] })
  })
  it('lets a listed file hold its counts: more fails with every one of that kind, fewer says the line is stale', async () => {
    const intro = 'packages/ui/src/features/palette/SearchField.tsx'
    const one = 'const a = <button className="rounded-md border">x</button>'
    expect(await lines(intro, one, 'hand-made-looks')).toEqual([])
    expect(await lines(intro, one + NL + one, 'hand-made-looks')).toEqual([1, 2])
    expect(await messages(intro, 'const a = 1', 'hand-made-looks')).toEqual([expect.stringContaining('lists 1 button here, 0 found')])
    expect(await lines(intro, one + NL + 'const b = <span className="rounded-md border uppercase text-2xs">x</span>', 'hand-made-looks')).toEqual([2])
  })
})

describe('guard/name-and-note', () => {
  const file = 'packages/ui/src/features/x.tsx'
  const found = async (code: string, at = file) => (await lines(at, code, 'name-and-note')).length
  const two = '<b className="truncate">a</b><i className="ml-auto min-w-0 truncate">b</i>'

  it('two texts in one row that both can be cut, and says what to write instead', async () => {
    expect(await messages(file, `const a = <div className="flex gap-2">${two}</div>`, 'name-and-note')).toEqual([expect.stringContaining('write <NameAndNote>')])
    expect(await found(`const a = <span className="inline-flex">${two}</span>`)).toBe(1)
    expect(await found(`const a = <OptionRow>${two}</OptionRow>`)).toBe(1)
  })
  it('finds the second text behind a condition, a fragment or a class name of the same file', async () => {
    expect(await found('const a = <div className="flex"><b className="truncate">a</b>{hint && <i className="truncate">b</i>}</div>')).toBe(1)
    expect(await found('const a = <div className="flex"><b className="truncate">a</b>{hint ? <i className="truncate">b</i> : null}</div>')).toBe(1)
    expect(await found(`const a = <div className="flex"><>${two}</></div>`)).toBe(1)
    expect(await found(`const row = 'flex gap-2'` + NL + `const a = <div className={row}>${two}</div>`)).toBe(1)
  })
  it('leaves alone one text that can be cut, two that take turns, and texts that do not share a line', async () => {
    expect(await found('const a = <div className="flex"><b className="truncate">a</b><i className="shrink-0">b</i></div>')).toBe(0)
    expect(await found('const a = <div className="flex">{on ? <b className="truncate">a</b> : <i className="truncate">b</i>}</div>')).toBe(0)
    for (const [row, refused] of [['flex', 1], ['', 0], ['flex flex-col', 0], ['flex flex-wrap', 0]] as const)
      expect(await found(`const a = <div className="${row}">${two}</div>`), row).toBe(refused)
    expect(await found('const a = <div className="flex"><NameAndNote><b>a</b><i>b</i></NameAndNote></div>')).toBe(0)
  })
  it('reads the screens, not the shared components or tests', async () => {
    const code = `const a = <div className="flex">${two}</div>`
    expect(await found(code, 'packages/ui/src/features/x.tsx')).toBe(1)
    expect(await found(code, 'packages/ui/src/components/NameAndNote.tsx')).toBe(0)
    expect(await found(code, 'packages/ui/src/features/x.test.tsx')).toBe(0)
  })
})

describe('guard/type-assertions', () => {
  const count = async (file: string, code: string) => (await lines(file, code, 'type-assertions')).length
  it('counts what it says it counts', async () => {
    const file = 'packages/core/src/x.ts'
    expect(await count(file, 'const a = b as string; const c = <number>d; const e = f as unknown as G')).toBe(4)
    expect(await count(file, "const a = ['x'] as const; // b as string" + NL + "const s = 'c as D'")).toBe(0)
    expect(await count('packages/ui/src/x.tsx', 'const a = <div>{b as string}</div>')).toBe(1)
  })
  it('counts shipped code only', async () => {
    const code = 'const a = b as string'
    expect(await count('packages/core/src/x.test.ts', code)).toBe(0)
    expect(await count('packages/core/src/x.test-helpers.ts', code)).toBe(0)
    expect(await count('e2e/x.ts', code)).toBe(0)
    expect(await count('apps/web/src/x.ts', code)).toBe(1)
    expect(await count('packages/agent-host/src/x.mts', code)).toBe(1)
  })
  it('cannot be hidden by a comment: twelve assertions stay twelve', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `const a${i} = b as string`).join(NL)
    const file = 'packages/ui/src/x.ts'
    expect(await count(file, twelve)).toBe(12)
    for (const comment of ['/* eslint guard/type-assertions: off */', '/* eslint-disable guard/type-assertions */', '/* eslint-disable */', '/* eslint "guard/type-assertions": "off" */']) {
      const [result] = await eslint.lintText(comment + NL + twelve, { filePath: join(ROOT, file), warnIgnored: false })
      expect(result?.messages.filter((m) => m.ruleId === 'guard/type-assertions'), comment).toHaveLength(12)
      expect(result?.suppressedMessages, comment).toEqual([])
      expect(assertionTotals(ROOT, result ? [result] : []), comment).toEqual({ 'packages/ui': 12 })
    }
    const jsx = ['export const A = () => (', '  <div>', '    {/* eslint guard/type-assertions: off */}', '    {x as string}{y as string}', '  </div>', ')'].join(NL)
    expect(await count('packages/ui/src/x.tsx', jsx)).toBe(2)
  })
  it('totals the findings of a run by package and takes them out of what it shows', () => {
    const message = (ruleId: string) => ({ ruleId, severity: 1, message: 'm', line: 1, column: 1 })
    const result = (file: string, ruleIds: string[]) => ({ filePath: join(ROOT, file), messages: ruleIds.map(message), suppressedMessages: [], errorCount: 0, fatalErrorCount: 0, warningCount: ruleIds.length, fixableErrorCount: 0, fixableWarningCount: 0, usedDeprecatedRules: [] })
    const results = [result('packages/ui/src/a.ts', ['guard/type-assertions', 'guard/type-assertions', 'no-console']), result('packages/ui/src/b.ts', ['guard/type-assertions']), result('apps/web/src/c.ts', ['guard/type-assertions'])]
    expect(assertionTotals(ROOT, results as never)).toEqual({ 'packages/ui': 3, 'apps/web': 1 })
    expect(results[0]?.messages.map((m) => m.ruleId)).toEqual(['no-console'])
    expect(results[0]?.warningCount).toBe(1)
    expect(results[1]?.messages).toEqual([])
  })
  it('reports a package over its ceiling, with no room, and only that', () => {
    expect(overAndUnder({ a: 3, b: 1, c: 2 }, { a: 2, b: 2 })).toEqual({ over: ['a: 3, ceiling 2', 'c: 2, ceiling 0'], under: ['b: 1'] })
    expect(overAndUnder({ a: 2 }, { a: 2 })).toEqual({ over: [], under: [] })
    expect(overAndUnder({ a: 3 }, { a: 2 }).over).toEqual(['a: 3, ceiling 2'])
    expect(Object.keys(ASSERTIONS).length).toBe(7)
  })
  it("holds the ceilings at what the packages hold today, with no room above them", () => {
    expect(ASSERTIONS).toEqual({ 'apps/desktop': 3, 'apps/web': 6, 'packages/agent-host': 231, 'packages/core': 1, 'packages/platform': 3, 'packages/protocol': 0, 'packages/ui': 108 })
    expect(readFileSync(join(ROOT, 'tooling/lint-allowlist.ts'), 'utf8')).not.toMatch(/ASSERTION_ROOM/)
  })
  it('lowers a ceiling to what its package holds, as pnpm lint:tighten writes it, and never raises one', () => {
    const source = ["export const ASSERTIONS: Readonly<Record<string, number>> = {", "  'packages/ui': 5,", "  'a/b': 3,", "  'c/d': 2,", '}', "export const OTHER = { 'packages/ui': 9 }"].join(NL)
    const lowered = tightenAssertions(source, { 'packages/ui': 4, 'a/b': 3, 'c/d': 7 })
    expect(lowered).toBe(source.replace("'packages/ui': 5", "'packages/ui': 4"))
    expect(tightenAssertions(source, {})).toContain("  'a/b': 0,")
    expect(tightenAssertions(source, {})).toContain("OTHER = { 'packages/ui': 9 }")
    const own = readFileSync(join(ROOT, 'tooling/lint-allowlist.ts'), 'utf8')
    expect(tightenAssertions(own, ASSERTIONS)).toBe(own)
  })
  it('reads the ceilings out of a copy of lint-allowlist.ts, as the compare with main needs', () => {
    const source = ["export const ASSERTIONS: Readonly<Record<string, number>> = {", "  'packages/ui': 5,", "  'a/b': 3,", '}'].join(NL)
    expect(assertionsOf(source)).toEqual({ 'packages/ui': 5, 'a/b': 3 })
    expect(assertionsOf('nothing here')).toBeNull()
    expect(assertionsOf(readFileSync(join(ROOT, 'tooling/lint-allowlist.ts'), 'utf8'))).toEqual(ASSERTIONS)
  })
})

describe('guard/protocol-type-copies', () => {
  const file = 'packages/agent-host/src/x.ts'
  it.each([
    ['type GitCommit = { sha: string }'],
    ['export interface FsEntry { name: string }'],
    ['declare type HostBuild = string'],
    ['export type SessionActivity = "idle"'],
    [`namespace N {${NL}  interface ApprovalDecision {}${NL}}`],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'protocol-type-copies')).length).toBe(1)
  })
  it.each([
    ["import type { GitCommit } from '@cc/protocol'"],
    ["export type { GitCommit } from '@cc/protocol'"],
    ['type MineOnly = { a: 1 }'],
    ['// type GitCommit = {}'],
    ["const a = 'type GitCommit = {}'"],
    ['const GitCommit = 1'],
  ])('does not report %s', async (code) => {
    await quiet(file, 'protocol-type-copies', code, 'type GitCommit = { sha: string }')
  })
  it('reads a declaration file too, as the old test did', async () => {
    expect(await lines('packages/agent-host/src/x.d.ts', 'export interface GitCommit { a: 1 }', 'protocol-type-copies')).toEqual([1])
  })
  it('reads the host and the platform, not the protocol itself or their tests', async () => {
    const code = 'type GitCommit = { sha: string }'
    const result = Object.fromEntries(
      await Promise.all(
        ['packages/agent-host/src/x.ts', 'packages/platform/src/x.ts', 'packages/protocol/src/x.ts', 'packages/ui/src/x.ts', 'packages/agent-host/src/x.test.ts', 'packages/agent-host/src/x.test-helpers.ts'].map(
          async (f) => [f, await lines(f, code, 'protocol-type-copies')] as const,
        ),
      ),
    )
    expect(result).toEqual({
      'packages/agent-host/src/x.ts': [1],
      'packages/platform/src/x.ts': [1],
      'packages/protocol/src/x.ts': [],
      'packages/ui/src/x.ts': [],
      'packages/agent-host/src/x.test.ts': [],
      'packages/agent-host/src/x.test-helpers.ts': [],
    })
  })
  it('knows the names the protocol exports', async () => {
    for (const name of ['GitCommit', 'FsEntry', 'HostBuild', 'SessionActivity', 'ApprovalDecision']) expect(await lines(file, `type ${name} = string`, 'protocol-type-copies'), name).toEqual([1])
  })
})
