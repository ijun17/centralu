import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { guardLinter, virtualFileLinter } from './eslint-virtual.test-helpers.js'
import { ARCHIVE_ALLOWED, EXCEPTIONS } from './guard-exceptions.js'
import { guardConfigs, guards } from './eslint-guards.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const eslint = guardLinter()
const NL = '\n'

type Hit = { rule: string; line: number }

async function hits(file: string, code: string): Promise<Hit[]> {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, file), warnIgnored: false })
  return (result?.messages ?? []).filter((m) => m.ruleId?.startsWith('guard/')).map((m) => ({ rule: m.ruleId!.slice('guard/'.length), line: m.line }))
}
const lines = async (file: string, code: string, rule?: string) => (await hits(file, code)).filter((h) => !rule || h.rule === rule).map((h) => h.line)

async function quiet(file: string, rule: string, code: string, positive: string) {
  const all = await lines(file, code + NL + positive, rule)
  expect(all).toEqual([code.split(NL).length + 1])
}

describe('guard/no-hand-split', () => {
  const file = 'packages/agent-host/src/x.ts'
  it.each([
    ["p.split('/')"],
    ['parts.join("/")'],
    ['p.split(`/`)'],
    ["a.b.split('/').pop()"],
    ["p.split( '/' )"],
    ["p?.split('/')"],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'no-hand-split')).toEqual([1])
  })
  it.each([
    ["text.split('\\n')"],
    ['name.split(/[-:_/]/)'],
    ["p.split('/', 2)"],
    ['p.split(sep)'],
    ["// p.split('/') is what this forbids"],
    ["const s = 'p.split(\"/\")'"],
    ["split('/')"],
  ])('does not report %s', async (code) => {
    await quiet(file, 'no-hand-split', code, "p.split('/')")
  })
  it('reads the shipped sources of every package, not tests and not other roots, and lets the protocol path module through', async () => {
    const code = "p.split('/')"
    const found = Object.fromEntries(
      await Promise.all(
        ['packages/ui/src/x.tsx', 'packages/protocol/src/x.ts', 'packages/protocol/src/paths.ts', 'packages/agent-host/src/x.test.ts', 'apps/web/src/x.ts', 'packages/ui/src/x.test.tsx'].map(async (f) => [f, await lines(f, code, 'no-hand-split')] as const),
      ),
    )
    expect(found).toEqual({ 'packages/ui/src/x.tsx': [1], 'packages/protocol/src/x.ts': [1], 'packages/protocol/src/paths.ts': [], 'packages/agent-host/src/x.test.ts': [], 'apps/web/src/x.ts': [], 'packages/ui/src/x.test.tsx': [] })
  })
})

describe('guard/ui-no-os', () => {
  const file = 'packages/ui/src/x.tsx'
  it.each([
    ['process.platform'],
    ['navigator.platform'],
    ['navigator.userAgentData'],
    ['window.navigator.platform'],
    ["navigator['platform']"],
    ['const isMac = true'],
    ['if (isMac) {}'],
    ['const a = <Kbd isMac />'],
    ["const s = { 'isMac': true }"],
    ["const a = x['isMac']"],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'ui-no-os')).toHaveLength(1)
  })
  it.each([['const platform = ports.platform'], ['// process.platform is read in the host'], ["const s = 'navigator'"], ['isMacLike()'], ['const { platform } = ports'], ["const s = 'isMac'"]])('does not report %s', async (code) => {
    await quiet(file, 'ui-no-os', code, 'navigator.platform')
  })
  it('reads the UI package, tests included, and nothing else', async () => {
    const found = Object.fromEntries(await Promise.all(['packages/ui/src/x.test.tsx', 'apps/web/src/x.ts', 'packages/core/src/x.ts'].map(async (f) => [f, await lines(f, 'navigator.platform', 'ui-no-os')] as const)))
    expect(found).toEqual({ 'packages/ui/src/x.test.tsx': [1], 'apps/web/src/x.ts': [], 'packages/core/src/x.ts': [] })
  })
})

describe('guard/ui-no-key-glyphs', () => {
  const file = 'packages/ui/src/x.tsx'
  it.each([["const a = '⌘K'"], ['const a = `${x}⌥`'], ['const a = <kbd>⌘</kbd>'], ['const a = /⌘/'], ['const a = <div title="⌥ Option" />']])('reports %s', async (code) => {
    expect(await lines(file, code, 'ui-no-key-glyphs')).toEqual([1])
  })
  it.each([['// ⌘A copies'], ['/* ⌘ */ const a = 1'], ['const a = <div>{/* ⌘ */}</div>'], ["const a = '⇧'"]])('does not report %s', async (code) => {
    await quiet(file, 'ui-no-key-glyphs', code, "const k = '⌘'")
  })
  it('reads shipped UI sources, not the tests that pin the Mac notation', async () => {
    expect(await lines('packages/ui/src/app/shortcut.test.ts', "const k = '⌘'", 'ui-no-key-glyphs')).toEqual([])
    expect(await lines('packages/ui/src/app/shortcut.ts', "const k = '⌘'", 'ui-no-key-glyphs')).toEqual([1])
  })
})

describe('guard/ui-type-scale', () => {
  const file = 'packages/ui/src/features/x.tsx'
  it.each([
    ["const c = 'text-[9px]'"],
    ["const c = 'text-[0.7rem] font-mono'"],
    ["const c = 'leading-[18px]'"],
    ['const c = `leading-[1.5] ${x}`'],
    ['const c = <p className="text-[11px]" />'],
    ['const s = { fontSize: 12 }'],
    ["const s = { fontSize: '12px' }"],
    ['const s = { fontSize: `12px` }'],
    ["const s = { 'fontSize': 12 }"],
    ['const s = { fontSize: 13 as const }'],
    ["const s = { fontSize: 1.5 + 'rem' }"],
    ['const c = `text-[${size}px] flex`'],
    ['const c = `leading-[${h}px]`'],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'ui-type-scale')).toEqual([1])
  })
  it.each([
    ["const c = 'text-[var(--ink)]'"],
    ["const c = 'text-[#fff]'"],
    ["const c = 'text-sm leading-tight'"],
    ["const c = 'context-[9px]'"],
    ['const s = { fontSize: size }'],
    ['const s = { fontSize: `${n}px` }'],
    ['const c = `text-[${color}]`'],
    ["// 'text-[9px]' is what the scale forbids"],
  ])('does not report %s', async (code) => {
    await quiet(file, 'ui-type-scale', code, "const c = 'text-[9px]'")
  })
  it('lets the two listed sizes through in their files, and says when one is gone', async () => {
    const code = "const c = 'leading-[18px]'"
    expect(await lines('packages/ui/src/features/viewer/CodeViewer.tsx', code, 'ui-type-scale')).toEqual([])
    expect(await lines('packages/ui/src/features/viewer/CodeViewer.tsx', "const c = 'leading-[19px]'", 'ui-type-scale')).toEqual([1, 1])
    expect(await lines('packages/ui/src/features/git/DiffView.tsx', code, 'ui-type-scale')).toEqual([1, 1])
  })
  it('reads the three roots a screen is drawn from, not their tests', async () => {
    const code = "const c = 'text-[9px]'"
    const found = Object.fromEntries(
      await Promise.all(['apps/web/src/x.tsx', 'apps/desktop/src/x.ts', 'packages/ui/src/x.test.tsx', 'packages/core/src/x.ts'].map(async (f) => [f, await lines(f, code, 'ui-type-scale')] as const)),
    )
    expect(found).toEqual({ 'apps/web/src/x.tsx': [1], 'apps/desktop/src/x.ts': [1], 'packages/ui/src/x.test.tsx': [], 'packages/core/src/x.ts': [] })
  })
})

describe('guard/ui-radius-scale', () => {
  const file = 'packages/ui/src/features/x.tsx'
  it.each([
    ['<div className="rounded-[14px] border" />'],
    ["const c = 'rounded-t-[14px] rounded-br-[3px]'"],
    ['<span className="[&_.keycap]:rounded-[5px]" />'],
    ['const s = { borderRadius: 6 }'],
    ["const s = { 'borderRadius': '6px' }"],
    ['const c = `rounded-[${r}px]`'],
    ['const c = `flex rounded-t-[${r}px] ${x}`'],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'ui-radius-scale')).length).toBeGreaterThan(0)
  })
  it.each([['<div className="rounded-bubble rounded-t-field rounded-full rounded-md" />'], ["const c = 'rounded-lg'"], ['const s = { border: "var(--radius-md)" }'], ['// rounded-[14px]']])('does not report %s', async (code) => {
    await quiet(file, 'ui-radius-scale', code, "const c = 'rounded-[14px]'")
  })
  it('reads screens, not the shared components or the stylesheet', async () => {
    const code = "const c = 'rounded-[14px]'"
    const found = Object.fromEntries(
      await Promise.all(['packages/ui/src/components/Button.tsx', 'packages/ui/src/styles/x.ts', 'packages/ui/src/features/x.tsx', 'apps/web/src/x.tsx'].map(async (f) => [f, await lines(f, code, 'ui-radius-scale')] as const)),
    )
    expect(found).toEqual({ 'packages/ui/src/components/Button.tsx': [], 'packages/ui/src/styles/x.ts': [], 'packages/ui/src/features/x.tsx': [1], 'apps/web/src/x.tsx': [1] })
  })
  it('lets a listed file hold its count: more than the list fails with every one, fewer says the line is stale', async () => {
    const listed = 'packages/ui/src/features/pinned-miniapp/PinnedMiniapps.tsx'
    expect(await lines(listed, "const c = 'rounded-[14px]'", 'ui-radius-scale')).toEqual([])
    expect(await lines(listed, "const c = 'rounded-[14px] rounded-[3px]'", 'ui-radius-scale')).toEqual([1, 1])
    expect(await lines(listed, 'const c = 1', 'ui-radius-scale')).toEqual([1])
  })
})

describe('guard/hidden-children', () => {
  const file = 'packages/agent-host/src/x.ts'
  const imports = "import { execFile, spawn as start, type ChildProcess } from 'node:child_process'" + NL + "import { promisify } from 'node:util'" + NL
  const found = (body: string) => lines(file, imports + body, 'hidden-children')

  it.each([
    ["start('git', ['status'], { cwd })"],
    ["execFile('du', ['-sk'], { cwd }, (err) => {})"],
    ["const run = promisify(execFile)" + NL + "await run('ps', ['-A'], { timeout: 5000 })"],
    ["const run = promisify(execFile)" + NL + "const again = promisify(run)" + NL + "again('ps')"],
    ["start('ssh', args, {" + NL + "  env," + NL + "  stdio: 'pipe'," + NL + '})'],
    ["start('git', [], { cwd, windowsHide: false })"],
    ["start('git', [], { cwd, windowsHide: false as const })"],
    ["const opts = { windowsHide: true }" + NL + "start('git', [], opts)"],
  ])('reports a start without windowsHide: %s', async (body) => {
    expect(await found(body)).toHaveLength(1)
  })

  it.each([
    ["start('git', ['status'], { cwd, windowsHide: true })"],
    ["execFile('git', [], {" + NL + '  cwd,' + NL + '  windowsHide: true,' + NL + '}, () => {})'],
    ["const hide = true" + NL + "start('git', [], { windowsHide: hide })"],
    ["start('git', [], { ...base, windowsHide: true })"],
    ["/x/.exec(line); db.exec('BEGIN'); keeper.spawn({ kind: 'pty' })"],
  ])('does not report %s', async (body) => {
    expect(await found(body)).toEqual([])
    expect(await found(body + NL + "start('git')")).toHaveLength(1)
  })

  it('does not report a function of the same name that is not from child_process', async () => {
    expect(await lines(file, "const exec = (a: string) => a" + NL + "exec('x')", 'hidden-children')).toEqual([])
    expect(await lines(file, "import { exec } from './mine.js'" + NL + "exec('x')", 'hidden-children')).toEqual([])
  })

  it.each([
    ["import * as cp from 'node:child_process'" + NL + "cp.spawn('git', [])"],
    ["import cp from 'child_process'" + NL + "cp.execFile('git', [])"],
    ["import cp, { spawn } from 'node:child_process'"],
    ["const cp = require('node:child_process')"],
    ["import cp = require('node:child_process')"],
    ["const { spawn } = await import('child_process')"],
  ])('reports a way of reaching child_process that cannot be followed to its calls: %s', async (source) => {
    expect(await lines(file, source, 'hidden-children')).toHaveLength(1)
  })
  it('does not report a type import', async () => {
    await quiet(file, 'hidden-children', "import type { ChildProcess } from 'node:child_process'", "const cp = require('node:child_process')")
  })

  it('reads a .cjs file too, as CommonJS', async () => {
    expect(await lines('packages/agent-host/src/x.cjs', "const cp = require('node:child_process')", 'hidden-children')).toEqual([1])
  })

  it('reads the host sources, not its tests or fixtures', async () => {
    const code = "import { spawn as start } from 'node:child_process'" + NL + "start('git')"
    const result = Object.fromEntries(
      await Promise.all(
        ['packages/agent-host/src/adapters/codex/centralu-bridge.mjs', 'packages/agent-host/src/x.test.ts', 'packages/agent-host/src/x.test-helpers.ts', 'packages/agent-host/src/miniapps/runtime/test-fixtures/app.mjs', 'packages/ui/src/x.ts'].map(
          async (f) => [f, await lines(f, code, 'hidden-children')] as const,
        ),
      ),
    )
    expect(result).toEqual({
      'packages/agent-host/src/adapters/codex/centralu-bridge.mjs': [2],
      'packages/agent-host/src/x.test.ts': [],
      'packages/agent-host/src/x.test-helpers.ts': [],
      'packages/agent-host/src/miniapps/runtime/test-fixtures/app.mjs': [],
      'packages/ui/src/x.ts': [],
    })
  })
})

describe('guard/git-start', () => {
  const file = 'packages/agent-host/src/sessions/x.ts'
  it.each([
    ["spawn(programPath('git'), ['status'])"],
    ["await exec(programPath( 'git' ), args)"],
    ["execFileSync('git', ['status'])"],
    ['spawn("git.exe", [])'],
    ["cp.execFileSync('git', ['status'])"],
    ['spawnSync(`git`, [])'],
    ["programPath(`git`)"],
    ["spawn('git' as string, [])"],
    ["execFile('git' as const, [])"],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'git-start')).toEqual([1])
  })
  it.each([["exec(programPath('gh'), ['pr', 'view'])"], ["spawn('gitk')"], ["run('git', args)"], ["// execFile('git')"], ["const s = \"execFile('git')\""]])('does not report %s', async (code) => {
    await quiet(file, 'git-start', code, "execFileSync('git')")
  })
  it('lets git-exec.ts and the remote installer through, and reads tests no more than the old guard did', async () => {
    const code = "execFileSync('git')"
    expect(await lines('packages/agent-host/src/dev-services/git-exec.ts', code, 'git-start')).toEqual([])
    expect(await lines('packages/agent-host/src/machines/remote-install.mjs', code, 'git-start')).toEqual([])
    expect(await lines('packages/agent-host/src/links/other.mjs', code, 'git-start')).toEqual([1])
    expect(await lines('packages/agent-host/src/sessions/x.test.ts', code, 'git-start')).toEqual([])
  })
})

describe('guard/agent-start', () => {
  it('reports a start of an agent process anywhere in the host but its one place, and a second one there', async () => {
    const code = 'adapter.createSession(opts, sink)'
    expect(await lines('packages/agent-host/src/sessions/x.ts', code, 'agent-start')).toEqual([1])
    expect(await lines('packages/agent-host/src/sessions/x.ts', 'how.adapter.createSession(opts, sink)', 'agent-start')).toEqual([1])
    const own = 'packages/agent-host/src/sessions/session-start.ts'
    expect(await lines(own, code, 'agent-start')).toEqual([])
    expect(await lines(own, code + NL + code, 'agent-start')).toEqual([1, 2])
    await quiet('packages/agent-host/src/sessions/x.ts', 'agent-start', 'this.host.createSession(params)', code)
  })
})

describe('guard/repo-programs', () => {
  const file = 'packages/agent-host/src/sessions/x.ts'
  it.each([
    ['runGit(cwd, args, { allowRepoPrograms: trust.trusted === true })'],
    ["streamGit(cwd, args, take, { ...opts, 'allowRepoPrograms': true })"],
    ['boundGit(cwd, true)'],
    ['git.boundGit(cwd, trusted)'],
    ['opts.allowRepoPrograms = true'],
    ["opts['allowRepoPrograms'] = trusted"],
    ["import { boundGit as bind } from '../dev-services/git-exec.js'"],
    ["export { boundGit } from './git-exec.js'"],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'repo-programs')).toEqual([1])
  })
  it.each([
    ['runGit(cwd, args, { input })'],
    ['const { allowRepoPrograms } = opts'],
    ['gitArgv(cwd, args, opts.allowRepoPrograms)'],
    ['gitIn(cwd)'],
    ["import type { boundGit } from './git-exec.js'"],
  ])('does not report %s', async (code) => {
    await quiet(file, 'repo-programs', code, 'runGit(cwd, args, { allowRepoPrograms: true })')
  })
  it('lets git-exec.ts and the workspace through, not a read of the same folder, and reads no test', async () => {
    const code = 'boundGit(cwd, true)'
    expect(await lines('packages/agent-host/src/dev-services/git-exec.ts', code, 'repo-programs')).toEqual([])
    expect(await lines('packages/agent-host/src/projects/workspace/project-files.ts', code, 'repo-programs')).toEqual([])
    expect(await lines('packages/agent-host/src/dev-services/git.ts', code, 'repo-programs')).toEqual([1])
    expect(await lines('packages/agent-host/src/dev-services/x.test.ts', code, 'repo-programs')).toEqual([])
  })
})

describe('guard/host-stdout', () => {
  const file = 'packages/agent-host/src/miniapps/x.ts'
  it.each([
    ["process.stdout.write('x')"],
    ["globalThis.process.stdout.write('x')"],
    ["console.log('x')"],
    ["console.info('x')"],
    ["writeSync(1, 'x')"],
    ["writeFileSync(1, 'x')"],
    ["realOs().files.writeSync(1, 'x')"],
    ["import { stdout } from 'node:process'"],
    ["import { stdout as out } from 'process'"],
    ["import * as p from 'node:process'; p.stdout.write('x')"],
    ["import p from 'process'; p.stdout.write('x')"],
    ['const { stdout } = process'],
    ["createWriteStream('', { fd: 1 })"],
    ["console.count('x')"],
    ["console.group('x')"],
    ["console.timeLog('x')"],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'host-stdout')).length).toBeGreaterThan(0)
  })
  it.each([["console.error('x')"], ["process.stderr.write('x')"], ['realOs().files.writeSync(fd, text)'], ["writeSync(2, 'x')"], ["import { env } from 'node:process'"], ['const { stderr } = process'], ["createWriteStream('', { fd: 2 })"], ["console.warn('x')"]])('does not report %s', async (code) => {
    await quiet(file, 'host-stdout', code, "console.log('x')")
  })
  it('lets its owner and tests through', async () => {
    const code = "process.stdout.write('x')"
    expect(await lines('packages/agent-host/src/lifecycle/start.ts', code, 'host-stdout')).toEqual([])
    expect(await lines('packages/agent-host/src/x.test.ts', code, 'host-stdout')).toEqual([])
    expect(await lines('packages/agent-host/src/main.ts', code, 'host-stdout')).toEqual([1])
  })
})

describe('guard/display-name (#2755)', () => {
  const file = 'packages/agent-host/src/tools/x.ts'
  it.each([
    ['oneLineText(p.name)'],
    ['oneLineText(name, 80)'],
    ["oneLineText(s.project ?? 'none')"],
    ['oneLineText(m?.machine)'],
    ["oneLineText(String(p.from.name ?? ''))"],
    ['oneLineText(this.nameOf(to), 200)'],
    ['oneLineText(w.branch)'],
    ['oneLineText(`${r.name} on ${r.machine}`, 120)'],
    ['oneLineText(this.d.reach.labelOf(to, reader), 120)'],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'display-name')).length).toBeGreaterThan(0)
  })
  it.each([['displayName(p.name, 120)'], ['oneLineText(s.state, 40)'], ['oneLineText(errorMessage(e))'], ['oneLineText(task.text)']])('does not report %s', async (code) => {
    await quiet(file, 'display-name', code, 'oneLineText(p.name)')
  })
  it('refuses an approval card a name field of its detail rendered as it came, and lets the names core builds through', async () => {
    const card = 'packages/ui/src/features/approval/X.tsx'
    expect(await lines(card, 'const a = <p>{detail.to.name}</p>', 'display-name')).toEqual([1])
    expect(await lines(card, 'const a = <p>{`on ${detail.machine}`}</p>', 'display-name')).toEqual([1])
    expect(await lines(card, 'const a = <p>{detail?.source?.branch}</p>', 'display-name')).toEqual([1])
    expect(await lines(card, 'const a = <p>{text.name}{detail.path}</p>', 'display-name')).toEqual([])
    expect(await lines(card, 'const a = detail.to.machine && <p>{notes.remembered}</p>', 'display-name')).toEqual([])
    expect(await lines('packages/ui/src/features/x/X.tsx', 'const a = <p>{detail.to.name}</p>', 'display-name')).toEqual([])
  })
  it('lets tests through, and reads every package', async () => {
    const code = 'oneLineText(p.name)'
    expect(await lines('packages/agent-host/src/tools/x.test.ts', code, 'display-name')).toEqual([])
    expect(await lines('packages/core/src/approval/x.ts', code, 'display-name')).toEqual([1])
  })
})

describe('guard/held-files', () => {
  const file = 'packages/agent-host/src/miniapps/x.ts'
  it.each([
    ["import { rmSync } from 'node:fs'"],
    ["import { existsSync, renameSync as move } from 'fs'"],
    ["import { rm } from 'node:fs/promises'"],
    ["import { 'rename' as r } from 'fs/promises'"],
    ["import * as fs from 'node:fs'; fs.rmSync(p)"],
    ["import fsp from 'node:fs/promises'; await fsp['rename'](a, b)"],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'held-files')).length).toBeGreaterThan(0)
  })
  it.each([["import { readFileSync, rmdirSync } from 'node:fs'"], ["import type { rm } from 'node:fs/promises'"], ['realOs().files.rmSync(p)'], ['os.files.promises.rename(a, b)'], ["import { rm } from './remove.js'"]])('does not report %s', async (code) => {
    await quiet(file, 'held-files', code, "import { rmSync } from 'node:fs'")
  })
  it('lets the real Os and tests through', async () => {
    const code = "import { rmSync } from 'node:fs'"
    expect(await lines('packages/agent-host/src/os/real.ts', code, 'held-files')).toEqual([])
    expect(await lines('packages/agent-host/src/os/x.test.ts', code, 'held-files')).toEqual([])
    expect(await lines('packages/agent-host/src/os/x.ts', code, 'held-files')).toEqual([1])
  })
})

describe('guard/one-path-rule', () => {
  const file = 'packages/agent-host/src/dev-services/x.ts'
  it.each([
    ['export function pathKey(p: string) { return p }'],
    ['export const samePath = (a: string, b: string) => a === b'],
    ['function expandHome() {}' + NL + 'export { expandHome }'],
    ["if (p.startsWith('~/')) p = home"],
    ['const home = /^~(?=$|[/])/.test(p)'],
    ['export function isInside(root: string, p: string) { return p > root }'],
    ['if (p.startsWith(root + sep)) note()'],
    ['if (p.startsWith(root + path.sep)) note()'],
    ['if (p.startsWith(`${root}${sep}`)) note()'],
    ['if (p.startsWith(root.endsWith(sep) ? root : root + sep)) note()'],
    ["if (relative(root, p).startsWith('..')) note()"],
    ['if (!rel.startsWith(`..${sep}`)) note()'],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'one-path-rule')).length).toBeGreaterThan(0)
  })
  it.each(['scripts/x.mjs', 'packages/agent-host/scripts/x.mjs', 'e2e/fixtures/x.ts', 'packages/agent-host/src/x.test-helpers.ts', '.centralu/apps/project-board/x.mjs'])('reads %s too', async (path) => {
    expect(await lines(path, 'if (p.startsWith(root + sep)) note()', 'one-path-rule')).toEqual([1])
  })
  it.each([["if (p.startsWith('~')) note()"], ['if (p.startsWith(sep)) note()'], ['if (p.startsWith(a + b)) note()'], ["if (n.startsWith('.')) note()"], ['function pathKey(p: string) { return p }'], ["import { pathKey } from '../os/rules.js'"], ['const r = /~$/']])('does not report %s', async (code) => {
    await quiet(file, 'one-path-rule', code, "p.startsWith('~/')")
  })
  it('lets os/rules.ts and tests through', async () => {
    const code = 'export function pathKey(p: string) { return p }'
    expect(await lines('packages/agent-host/src/os/rules.ts', code, 'one-path-rule')).toEqual([])
    expect(await lines('packages/agent-host/src/os/x.test.ts', code, 'one-path-rule')).toEqual([])
    expect(await lines('scripts/relative-inside.mjs', 'rel.startsWith(`..${sep}`)', 'one-path-rule')).toEqual([])
  })
})

describe('guard/no-hand-coded-error', () => {
  const file = 'packages/agent-host/src/x.ts'
  it.each([
    ["throw Object.assign(new Error('Gone'), { code: 'internal' })"],
    ['throw Object.assign(' + NL + '  new Error(' + NL + '    `Gone (${a}) now`,' + NL + '  ),' + NL + "  { code: 'internal' }," + NL + ')'],
    ["Object.assign(new Error('x'), { retryable: true, code: 'session_not_found' })"],
    ["Object.assign(new Error('x'), { 'code': 'internal' })"],
    ["Object.assign(new Error('x'), { code: 'internal' } as const)"],
    ["Object.assign(new Error('x'), { code: 'internal' } satisfies Coded)"],
    ["Object.assign(new Error('x') as Coded, { code: 'internal' as const })"],
  ])('reports %s', async (code) => {
    expect(await lines(file, code, 'no-hand-coded-error')).toHaveLength(1)
  })
  it.each([
    ["Object.assign(new Error(`Git exited with ${code}`), { code, stderr })"],
    ["Object.assign(new Error('gh was stopped'), { code: 'ABORT_ERR' })"],
    ["Object.assign(base, { code: 'internal' })"],
    ["Object.assign(new Error('x'), props)"],
    ["rpcError('x', 'internal')"],
  ])('does not report %s', async (code) => {
    await quiet(file, 'no-hand-coded-error', code, "Object.assign(new Error('x'), { code: 'internal' })")
  })
  it('reads the host and the mock, and lets the two builders through', async () => {
    const code = "Object.assign(new Error('x'), { code: 'internal' })"
    const found = Object.fromEntries(
      await Promise.all(
        ['packages/agent-host/src/kernel/rpc-error.ts', 'packages/agent-host/src/sessions/x.ts', 'packages/platform/src/mock/mock-error.ts', 'packages/platform/src/mock/x.ts', 'packages/platform/src/web/x.ts', 'packages/agent-host/src/x.test.ts'].map(
          async (f) => [f, await lines(f, code, 'no-hand-coded-error')] as const,
        ),
      ),
    )
    expect(found).toEqual({
      'packages/agent-host/src/kernel/rpc-error.ts': [],
      'packages/agent-host/src/sessions/x.ts': [1],
      'packages/platform/src/mock/mock-error.ts': [],
      'packages/platform/src/mock/x.ts': [1],
      'packages/platform/src/web/x.ts': [],
      'packages/agent-host/src/x.test.ts': [],
    })
  })
})

describe('guard/purge-callers and guard/subagent-purge-callers', () => {
  const RPC_LISTED = ['archive.trash.emptyTrash()', 'archive.purgeSession(id)', 'archive.trash.purgeTrashedRuns(ids)']
  it.each([
    ['guard purge', 'packages/agent-host/src/sessions/x.ts', 'mgr.purgeSession(id)', 'purge-callers'],
    ['guard empty', 'packages/agent-host/src/x.ts', 'this.store.emptyTrash()', 'purge-callers'],
    ['subagent steps', 'packages/agent-host/src/sessions/x.ts', 'mgr.purgeSubagentSteps(id, 0)', 'subagent-purge-callers'],
    ['store steps', 'packages/agent-host/src/sessions/x.ts', 'this.host.store.subagentSteps.purge(id)', 'subagent-purge-callers'],
    ['a call on a call', 'packages/agent-host/src/sessions/x.ts', 'getManager().purgeSession(id)', 'purge-callers'],
    ["the archive port's purge", 'packages/agent-host/src/sessions/x.ts', 'mgr.archive.purgeSession(id)', 'purge-callers'],
    ["the purge of an app's kept runs", 'packages/agent-host/src/x.ts', 'mgr.archive.trash.purgeTrashedRuns(ids)', 'purge-callers'],
    ["the store's purge of kept runs", 'packages/agent-host/src/sessions/x.ts', 'this.host.store.keptRuns.purgeKeptRuns(ids)', 'purge-callers'],
  ])('reports %s in a file that is not listed', async (_what, file, code, rule) => {
    expect(await lines(file, code, rule)).toEqual([1])
  })
  it.each([
    ["a computed string", "mgr['purgeSession'](id)"],
    ['a template string', 'mgr[`purgeSession`](id)'],
    ['an optional call', 'mgr?.purgeSession(id)'],
    ['a non-null receiver', 'mgr!.purgeSession(id)'],
    ['a reference kept', 'const f = mgr.purgeSession'],
    ['bind', 'mgr.purgeSession.bind(mgr)(id)'],
    ['call', 'mgr.purgeSession.call(mgr, id)'],
    ['apply', 'mgr.purgeSession.apply(mgr, [id])'],
    ['a destructured method', 'const { purgeSession } = mgr; purgeSession(id)'],
    ['a destructured method, renamed', 'const { purgeSession: purge } = mgr; purge(id)'],
    ['a destructured string key', "const { 'purgeSession': purge } = mgr; purge(id)"],
    ['a computed destructured key', "const { ['purgeSession']: purge } = mgr; purge(id)"],
    ['a destructuring assignment', 'let purge; ({ purgeSession: purge } = mgr)'],
    ['a destructured parameter', 'const f = ({ purgeSession }: M) => purgeSession(id)'],
    ['a nested destructuring', 'const { trash: { purgeSession } } = mgr'],
    ["the archive port kept in a variable first", 'const a = mgr.archive; a.purgeSession(id)'],
    ["the archive port's purge by Reflect.get", "Reflect.get(mgr.archive, 'purgeSession')"],
    ['Reflect.get', "Reflect.get(mgr, 'purgeSession')"],
    ['a name kept in a variable', "const key = 'purgeSession'; mgr[key](id)"],
    ['the emptying', "mgr['emptyTrash']()"],
  ])('reports %s', async (_what, code) => {
    expect(await lines('packages/agent-host/src/sessions/x.ts', code, 'purge-callers')).not.toEqual([])
  })
  it.each([
    ['a destructured method of the store', 'const { purge } = this.host.store.subagentSteps; purge(id, 0)'],
    ['a destructured, renamed method of the store', 'const { purge: p } = store.subagentSteps; p(id, 0)'],
    ['a computed method of the store', "this.host.store.subagentSteps['purge'](id, 0)"],
    ['bind on the store', 'store.subagentSteps.purge.bind(store.subagentSteps)(id, 0)'],
    ['a nested destructuring of the store', 'const { subagentSteps: { purge } } = store'],
    ['the steps kept, then called', 'const { subagentSteps } = store; subagentSteps.purge(id, 0)'],
    ['the steps purge by name', "mgr['purgeSubagentSteps'](id, 0)"],
    ['the steps purge, destructured', 'const { purgeSubagentSteps } = mgr'],
  ])('reports %s for the subagent steps', async (_what, code) => {
    expect(await lines('packages/agent-host/src/sessions/x.ts', code, 'subagent-purge-callers')).not.toEqual([])
  })
  it('does not report a method that is only named, defined, typed or mentioned', async () => {
    const file = 'packages/agent-host/src/sessions/x.ts'
    const only = [
      "// mgr.purgeSession(id) is the RPC's",
      'class A { purgeSession(id: string) {} }',
      'const o = { purgeSession: (id: string) => id }',
      "const q = { 'purgeSession': 1, ['emptyTrash']: 2 }",
      'interface I { purgeSession(id: string): void; emptyTrash: () => void }',
      "type T = Parameters<M['purgeSession']>",
      "type P = Pick<M, 'purgeSession' | 'emptyTrash'>",
      'const { purge } = other',
      'const { purgeSession2 } = mgr',
      'mgr.purgeSessions(id)',
      "const s = 'purgeSessions'",
      'other.purge(id)',
      'const { purge: p } = something.subagentSteps2',
    ]
    for (const code of only) await quiet(file, 'purge-callers', code, 'mgr.purgeSession(id)')
    await quiet(file, 'subagent-purge-callers', 'other.purge(id)' + NL + 'const { purge } = other' + NL + 'type S = Pick<M, "purgeSubagentSteps">', 'store.subagentSteps.purge(id, 0)')
  })
  it('counts a reference of any spelling against the listed ones of the file (#204)', async () => {
    const rpc = 'packages/agent-host/src/sessions/archive/rpc.ts'
    const listed = RPC_LISTED.join(NL)
    expect(await lines(rpc, listed, 'purge-callers')).toEqual([])
    expect(await lines(rpc, [RPC_LISTED[0], "archive['purgeSession'](id)", RPC_LISTED[2]].join(NL), 'purge-callers')).toEqual([])
    expect(await lines(rpc, listed + NL + 'archive.purgeSession.bind(archive)(id)', 'purge-callers')).toEqual([2, 4])
    expect(await lines(rpc, listed + NL + 'const { purgeSession } = archive', 'purge-callers')).toEqual([4])
    expect(await lines(rpc, listed + NL + "const k = 'purgeSession'", 'purge-callers')).toEqual([4])
  })
  it('lets a listed file make the calls listed for it, and no others', async () => {
    const rpc = 'packages/agent-host/src/sessions/archive/rpc.ts'
    expect(await lines(rpc, RPC_LISTED.join(NL), 'purge-callers')).toEqual([])
    expect(await lines(rpc, [...RPC_LISTED, 'other.purgeSession(id)'].join(NL), 'purge-callers')).toEqual([4])
    expect(await lines(rpc, [RPC_LISTED[0], RPC_LISTED[2]].join(NL), 'purge-callers')).toEqual([1])
  })
  it('lets a listed call be made as many times as listed: a second identical call is a finding (#204)', async () => {
    const trash = 'packages/agent-host/src/sessions/archive/session-purge.ts'
    const once = ['this.host.store.trash.purgeSession(id)', 'this.purgeSession(id)'].join(NL)
    expect(await lines(trash, once, 'purge-callers')).toEqual([])
    expect(await lines(trash, once + NL + 'this.purgeSession(other)', 'purge-callers')).toEqual([2, 3])
    expect(await lines('packages/agent-host/src/sessions/archive/rpc.ts', [RPC_LISTED[0], 'archive.purgeSession(a)', 'archive.purgeSession(b)', RPC_LISTED[2]].join(NL), 'purge-callers')).toEqual([2, 3])
    expect(await lines('packages/agent-host/src/sessions/archive/rpc.ts', 'archive.trash.purgeSubagentSteps(a)' + NL + 'archive.trash.purgeSubagentSteps(b)', 'subagent-purge-callers')).toEqual([1, 2])
  })
  it('reads the host sources, not its tests', async () => {
    expect(await lines('packages/agent-host/src/sessions/x.test.ts', 'mgr.purgeSession(id)', 'purge-callers')).toEqual([])
    expect(await lines('packages/agent-host/src/x.tsx', 'mgr.purgeSession(id)', 'purge-callers')).toEqual([1])
  })
})

describe('guard/rpc-declarations', () => {
  const file = 'packages/agent-host/src/rpc/x.ts'
  const HANDLER = "const h = { 'sessions.list': async () => [] }"
  it.each([
    ['a rights class outside a declaration', "const t = { rights: 'everyday' }", 'rights'],
    ['every class', "const t = [{ rights: 'asks' }, { rights: 'window' }, { rights: 'link' }, { rights: 'bridge' }]", 'rights'],
    ['a conditional right outside a declaration', "const t = { rights: { asks: presetAbove, when: 'x' } }", 'rights'],
    ['a judging function written in a declaration', "declare('prefs.set', { rights: { asks: (p) => true, when: 'x' }, route: HUB, handler })", 'judge'],
    ['a handler under a method name', HANDLER, 'handler'],
    ['a method shorthand', "const h = { async 'sessions.list'() { return [] } }", 'handler'],
    ['a computed name', "const h = { ['sessions.list']: async () => [] }", 'handler'],
    ['a function expression', "const h = { 'sessions.list': async function () { return [] } }", 'handler'],
    ['map.set', "handlers.set('sessions.list', async () => [])", 'handler'],
    ['an entry', "const m = new Map([['sessions.list', async () => []]])", 'handler'],
    ['an assignment', "handlers['sessions.list'] = async () => []", 'handler'],
    ['a rights table keyed by method', "const t = { 'agents.usage': 'everyday', 'agents.account': 'asks' }", 'rights'],
    ['a conditional right under a method name', "const t = { 'updates.setAuto': { asks: switchedOn('enabled'), when: 'x' } }", 'rights'],
    ['a rights entry', "const m = new Map([['agents.usage', 'everyday']])", 'rights'],
    ['rights by map.set', "table.set('agents.usage', 'window')", 'rights'],
    ['rights by an assignment', "table['agents.usage'] = 'link'", 'rights'],
  ])('reports %s', async (_what, code, id) => {
    const [result] = await eslint.lintText(code, { filePath: join(ROOT, file), warnIgnored: false })
    const found = (result?.messages ?? []).filter((m) => m.ruleId === 'guard/rpc-declarations')
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((m) => m.message.includes(id === 'rights' ? 'set in its declaration' : id === 'judge' ? 'judging function' : 'handled in its declaration'))).toBe(true)
  })
  it.each([
    ['a declaration', "declare('sessions.list', { rights: 'everyday', route: MERGE, handler: async () => [] })"],
    ['a named judging function', "declare('prefs.set', { rights: { asks: prefsWiden, when: 'x' }, route: HUB, handler })"],
    ['a judging function made by a call', "declare('updates.setAuto', { rights: { asks: switchedOn('enabled'), when: 'x' }, route: HUB, handler })"],
    ["the transport's own rights of a call", "send({ rights: 'limited' }); const r = { rights, message }"],
    ['a call of a method by its name', "callWindow(w, 'trash.list', {})"],
    ['a method name kept with a value', "const t = { 'sessions.list': 1 }; m.set('sessions.list', 2)"],
    ['a function under a name that is no method', "const h = { 'turn.started': () => 1 }"],
    ['a rights word under a name that is no method', "const t = { 'turn.started': 'everyday' }; m.set('turn.started', 'asks')"],
    ['an object without asks under a method name', "const t = { 'sessions.list': { when: 'x' } }"],
    ['a word that is no rights class under a method name', "const t = { 'sessions.list': 'listed' }"],
  ])('does not report %s', async (_what, code) => {
    await quiet(file, 'rpc-declarations', code, HANDLER)
  })
  it('reads the host sources, not its tests', async () => {
    expect(await lines('packages/agent-host/src/x.test.ts', HANDLER, 'rpc-declarations')).toEqual([])
    expect(await lines('packages/agent-host/src/sessions/x.ts', HANDLER, 'rpc-declarations')).toEqual([1])
  })
})

describe('guard/one-call-to-the-host (#2953)', () => {
  const file = 'packages/platform/src/web/index.ts'
  it.each([["rpc.call('git.status', { projectId })"], ["this.rpc.call('git.status', {})"], ['rpc.call(`git.status`, {})'], ["rpc?.call('git.status', {})"]])('reports %s', async (code) => {
    expect(await lines(file, code, 'one-call-to-the-host')).toEqual([1])
  })
  it.each([['platform.git.status({ projectId })'], ['rpc.call(method, params)'], ["fn.call('a word')"], ["call('git.status', {})"]])('does not report %s', async (code) => {
    await quiet(file, 'one-call-to-the-host', code, "rpc.call('git.status', {})")
  })
  it('lets the app views and the desktop files send their own, and no other file of the platform package', async () => {
    const files = ['web/app-views.ts', 'web/desktop-files.ts', 'web/host-calls.ts', 'tauri/index.ts', 'mock/index.ts']
    const found = await Promise.all(files.map(async (f) => [f, await lines(`packages/platform/src/${f}`, "rpc.call('git.status', {})", 'one-call-to-the-host')] as const))
    expect(Object.fromEntries(found)).toEqual({ 'web/app-views.ts': [], 'web/desktop-files.ts': [], 'web/host-calls.ts': [1], 'tauri/index.ts': [1], 'mock/index.ts': [1] })
  })
})

describe('guard/import-boundary, the UI protocol entry (#1648)', () => {
  const POSITIVE = "import { a } from '@cc/protocol'"
  it.each(['packages/ui/src/x.tsx', 'packages/platform/src/web/x.ts', 'packages/platform/src/mock/x.ts', 'packages/core/src/x.ts', 'apps/web/src/x.tsx'])('reports the whole protocol in %s', async (file) => {
    expect(await lines(file, POSITIVE, 'import-boundary')).toEqual([1])
    expect(await lines(file, "export * from '@cc/protocol'", 'import-boundary')).toEqual([1])
    expect(await lines(file, "import type { A } from '@cc/protocol'", 'import-boundary')).toEqual([1])
  })
  it('reports a relative path into the protocol package other than its client entry (#1648)', async () => {
    const file = 'packages/ui/src/x.tsx'
    for (const spec of ['../../../protocol/src/commands.js', '../../protocol/src/index.js', '../../protocol/src/commands/methods/apps.params.js']) {
      expect(await lines(file, `export { RpcMethods } from '${spec}'`, 'import-boundary'), spec).toEqual([1])
    }
    await quiet(file, 'import-boundary', "export { A } from '../../protocol/src/client.js'", "export { A } from '../../protocol/src/commands.js'")
  })
  it('lets the client entry in, and tests and the host import the whole protocol', async () => {
    await quiet('packages/ui/src/x.tsx', 'import-boundary', "import { a } from '@cc/protocol/client'", POSITIVE)
    expect(await lines('packages/ui/src/x.test.tsx', POSITIVE, 'import-boundary')).toEqual([])
    expect(await lines('packages/platform/src/web/x.test-helpers.ts', POSITIVE, 'import-boundary')).toEqual([])
    expect(await lines('packages/agent-host/src/x.ts', POSITIVE, 'import-boundary')).toEqual([])
  })
})

describe('guard/import-boundary', () => {
  const external = 'packages/agent-host/src/miniapps/runtime/x.ts'
  it.each([
    ["import { a } from '../../sessions/manager.js'"],
    ["import type { A } from '../../sessions/manager.js'"],
    ["export { a } from '../../sessions/manager.js'"],
    ["export * from '../../sessions/manager.js'"],
    ["const m = await import('../../sessions/manager.js')"],
    ["const m = require('../../sessions/manager.js')"],
    ["import '../../sessions/setup.js'"],
    ["import m = require('../../sessions/manager.js')"],
    ["type M = import('../../sessions/manager.js').Manager"],
    ["type M = typeof import('../../sessions/manager.js')"],
  ])('reports, in the external app runtime, every form of %s', async (code) => {
    expect(await lines(external, code, 'import-boundary')).toEqual([1])
  })
  it.each([["import { a } from './sessionsLike.js'"], ["import { a } from '@cc/protocol'"], ["// import { a } from '../../sessions/manager.js'"]])('does not report, in the external app runtime, %s', async (code) => {
    await quiet(external, 'import-boundary', code, "import { a } from '../../sessions/manager.js'")
  })
  it.each([
    ["import { a } from '../../sessions/manager.js'"],
    ["import { a } from '../../adapters/claude/x.js'"],
    ["import { a } from '../../dev-services/store.js'"],
    ["const m = await import('../../dev-services/terminal.js')"],
    ["type T = import('../../dev-services/terminal.js').Terminal"],
  ])('reports, in the external app runtime, %s', async (code) => {
    expect(await lines(external, code, 'import-boundary')).toEqual([1])
  })
  it.each([
    ["import { a } from '../../dev-services/watch.js'"],
    ["import { a } from '../../dev-services/path-guard.js'"],
    ["import { a } from '../../os/kill-tree.js'"],
    ["import { a } from '../../dev-services/grouped-child.js'"],
    ["import { a } from '../../dev-services/data-folder.js'"],
    ["import { a } from '../contract.js'"],
  ])('lets the external app runtime borrow %s', async (code) => {
    await quiet(external, 'import-boundary', code, "import { a } from '../../dev-services/store.js'")
  })
  it('reads the external app runtime, tests included, and nothing outside it', async () => {
    const code = "import { a } from '../../sessions/manager.js'"
    expect(await lines('packages/agent-host/src/miniapps/runtime/x.test.ts', code, 'import-boundary')).toEqual([1])
    expect(await lines('packages/agent-host/src/miniapps/x.ts', "import { a } from '../sessions/manager.js'", 'import-boundary')).toEqual([])
    expect(await lines('packages/agent-host/src/rpc.ts', code, 'import-boundary')).toEqual([])
  })
})

describe('guard/no-tool-names', () => {
  const file = 'packages/protocol/src/x.ts'
  it.each([["export const a = 'claude'"], ["export type T = 'codex' | 'other'"], ['export const claude = 1'], ['export const a = `use Codex`'], ['export const a = /claude/i'], ["export const o = { codex: 1 }"], ["export const a = 'Claude Code'"], ['export class A { #claude = 1 }'], ['export class A { m() { return this.#codex } }']])('reports %s', async (code) => {
    expect((await lines(file, code, 'no-tool-names')).length).toBeGreaterThan(0)
  })
  it.each([['// claude and codex are named in this comment'], ['/** The adapters (claude, codex) introduce themselves */ export const a = 1'], ['export const claudeCode = 1'], ["export const a = 'cursor-agent'"]])('does not report %s', async (code) => {
    await quiet(file, 'no-tool-names', code, "export const a = 'claude'")
  })
  it('reads the protocol sources, not their tests, and no other package', async () => {
    const code = "export const a = 'claude'"
    expect(await lines('packages/protocol/src/x.test.ts', code, 'no-tool-names')).toEqual([])
    expect(await lines('packages/protocol/src/deep/x.ts', code, 'no-tool-names')).toEqual([1])
    expect(await lines('packages/agent-host/src/x.ts', code, 'no-tool-names')).toEqual([])
  })
})

describe('guard/no-sleeps', () => {
  const file = 'packages/agent-host/src/x.test.ts'
  it.each([
    ['await new Promise((r) => setTimeout(r, 50))'],
    ['const settle = (ms) => new Promise((r) => setTimeout(r, ms))'],
    ['await new Promise((done) => setTimeout(() => done(), 50))'],
    ['await new Promise((r) => { setTimeout(r, 50) })'],
    ['await new Promise((r) => void setTimeout(r, 50))'],
    ['await new Promise((r) => setTimeout(() => { r() }, 50))'],
    ['await new Promise((r) => setTimeout(function () { r() }, 50))'],
    ['await setTimeout(50)'],
    ['await sleep(10)'],
    ['await delay(5)'],
    ['await page.waitForTimeout(5)'],
    ["await page['waitForTimeout'](5)"],
    ['await page[`waitForTimeout`](5)'],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'no-sleeps')).length).toBeGreaterThan(0)
  })
  it.each([
    ['await new Promise((r) => setTimeout(r, 0))'],
    ['await new Promise((r) => setTimeout(r))'],
    ['await new Promise((r) => setTimeout(() => { socket.send(1); r() }, 50))'],
    ['const answer = () => setTimeout(() => socket.send(1), 50)'],
    ["await Promise.race([gone, new Promise((_, no) => setTimeout(() => no(new Error('late')), 50))])"],
    ['await quietFor(50)'],
    ['await eventually(() => ok)'],
    ['test.setTimeout(60_000)'],
    ['vi.advanceTimersByTime(100)'],
    ["const s = 'sleep(1)'"],
    ['const sleepy = 1'],
  ])('does not report %s', async (code) => {
    await quiet(file, 'no-sleeps', code, 'await sleep(1)')
  })

  const framed = 'packages/agent-host/src/adapters/frames/x.test.ts'
  it.each([['setTimeout(() => {}, 10)'], ['vi.advanceTimersByTime(100)'], ['await vi.advanceTimersToNextTimerAsync()'], ['globalThis.setTimeout(f, 1)'], ['await sleep(10)']])('reports %s in the frame-replayed adapters tests, which use no timer at all', async (code) => {
    expect((await lines(framed, code, 'no-sleeps')).length).toBeGreaterThan(0)
  })
  it.each([['// setTimeout(f, 1) is what waiting for time looks like'], ['await vi.waitFor(() => ok)'], ['clearTimeout(t)']])('does not report %s there', async (code) => {
    await quiet(framed, 'no-sleeps', code, 'await sleep(1)')
  })

  it('reads tests, their helpers and e2e, not the product, the measurements of time or the file that owns the waits', async () => {
    const reported = async (f: string) => (await lines(f, 'await sleep(1)', 'no-sleeps')).length > 0
    for (const f of ['packages/ui/src/x.test.tsx', 'tooling/x.test.ts', 'packages/agent-host/src/x.test-helpers.ts', 'packages/agent-host/src/miniapps/runtime/test-helpers.ts', 'e2e/x.spec.ts', 'e2e/fixtures/x.ts']) expect(await reported(f), f).toBe(true)
    for (const f of ['packages/agent-host/src/x.ts', 'e2e/perf-x.spec.ts', 'tooling/test-timing.ts']) expect(await reported(f), f).toBe(false)
  })

  it('holds the pauses that were there before it, and no more', () => {
    const counts = Object.values(EXCEPTIONS['no-sleeps']!)
    expect(counts.every((n) => typeof n === 'number' && n > 0)).toBe(true)
    expect(counts.reduce<number>((sum, n) => sum + Number(n), 0)).toBeLessThanOrEqual(168)
  })
})

describe('guard/one-test-host', () => {
  const file = 'packages/agent-host/src/x.test.ts'
  it.each([
    ["spawn(process.execPath, ['--import', 'tsx', 'packages/agent-host/src/main.ts', '--port', '0'])"],
    ["cp.spawnSync('node', ['packages/agent-host/src/main.ts'])"],
    ["fork('../agent-host/src/main.ts')"],
    ['spawn(process.execPath, [`${ROOT}/packages/agent-host/src/main.ts`])'],
    ["spawn(process.execPath, [join(ROOT, 'packages', 'agent-host', 'src', 'main.ts')])"],
    ["const MAIN = join(ROOT, 'packages/agent-host/src/main.ts')" + NL + 'spawn(process.execPath, [MAIN])'],
    ["const args = ['--import', 'tsx', 'packages/agent-host/src/main.ts']" + NL + 'spawn(process.execPath, [...args, 0])'],
    ['new Links({ registry })'],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'one-test-host')).length).toBe(1)
  })
  it.each([["startHostProcess({ args: ['--port', '0'] })"], ["readFileSync('packages/agent-host/src/main.ts')"], ["spawn('node', ['e2e/fixtures/linked-host-main.ts'])"], ['hubSide(store).link(deps)']])('does not report %s', async (code) => {
    await quiet(file, 'one-test-host', code, 'new Links({})')
  })
  it('reads which file new URL() and fromSource() name', async () => {
    const found = async (argument: string) => (await lines(file, `spawn(process.execPath, [${argument}])`, 'one-test-host')).length
    expect(await found("fileURLToPath(new URL('./main.ts', import.meta.url))")).toBe(1)
    expect(await found("fileURLToPath(new URL('./other.ts', import.meta.url))")).toBe(0)
    expect(await found('...fromSource()')).toBe(1)
    expect(await found("...fromSource('e2e/fixtures/linked-host-main.ts')")).toBe(0)
  })
  it('reads tests, their helpers and e2e, and not the host that builds its own links', async () => {
    const found = async (f: string) => (await lines(f, 'new Links({})', 'one-test-host')).length
    for (const f of ['e2e/x.spec.ts', 'e2e/fixtures/x.ts', 'tooling/x.test.ts']) expect(await found(f), f).toBe(1)
    expect(await found('packages/agent-host/src/main.ts')).toBe(0)
  })
})

describe('guard/assistant-kind', () => {
  const file = 'packages/agent-host/src/x.ts'
  it.each([
    ["s.kind === 'orchestrator'"],
    ["s?.kind !== 'orchestrator'"],
    ["'orchestrator' === m.kind"],
    ['s.kind === `orchestrator`'],
    ['s.kind === ASSISTANT_KIND'],
    ["host.meta.get(id)?.kind == 'orchestrator'"],
    ['switch (s.kind) { case "orchestrator": }'],
    ["['orchestrator', 'coordinator'].includes(s.kind)"],
    ["new Set(['orchestrator']).has(s?.kind)"],
    ["const f = ({ kind }) => kind === 'orchestrator'"],
    ["const { kind: k } = s; if (k !== 'orchestrator') {}"],
    ["function f({ kind }) { switch (kind) { case 'orchestrator': } }"],
    ["const f = ({ kind }) => ['orchestrator'].includes(kind)"],
    ["({ orchestrator: 'Assistant', worker: 'Worker' })[s.kind]"],
  ])('reports %s', async (code) => {
    expect((await lines(file, code, 'assistant-kind')).length).toBeGreaterThan(0)
  })
  it.each([
    ['isAssistantKind(s.kind)'],
    ["s.kind === 'coordinator'"],
    ["kind === 'orchestrator'"],
    ["s.profile === 'assistant'"],
    ["item.kind === 'assistant'"],
    ["// s.kind === 'orchestrator' is what this forbids"],
    ["const kind: SessionKind = 'orchestrator'"],
    ["['worker', 'coordinator'].includes(s.kind)"],
    ["['orchestrator'].includes(s.tool)"],
    ["new Set(['coordinator']).has(s.kind)"],
    ["new Map([['orchestrator', 1]]).has(s.kind)"],
    ["const f = ({ tool }) => tool === 'orchestrator'"],
    ["const f = ({ kind }) => kind === 'coordinator'"],
    ["({ coordinator: 'C' })[s.kind]"],
    ["({ orchestrator: 'A' })[s.tool]"],
  ])('does not report %s', async (code) => {
    await quiet(file, 'assistant-kind', code, "s.kind === 'orchestrator'")
  })
  it('reads the shipped sources of every package and the web entry, not tests', async () => {
    const code = "s.kind === 'orchestrator'"
    const found = Object.fromEntries(
      await Promise.all(
        ['packages/ui/src/x.tsx', 'packages/core/src/x.ts', 'packages/platform/src/mock/x.ts', 'apps/web/src/x.ts', 'packages/agent-host/src/x.test.ts', 'packages/ui/src/x.test-helpers.ts'].map(
          async (f) => [f, await lines(f, code, 'assistant-kind')] as const,
        ),
      ),
    )
    expect(found).toEqual({
      'packages/ui/src/x.tsx': [1],
      'packages/core/src/x.ts': [1],
      'packages/platform/src/mock/x.ts': [1],
      'apps/web/src/x.ts': [1],
      'packages/agent-host/src/x.test.ts': [],
      'packages/ui/src/x.test-helpers.ts': [],
    })
  })
})

describe('the guard rules as a set', () => {
  it('has every rule switched on somewhere, and names no rule that is not there', () => {
    const on = new Set(guardConfigs.flatMap((c) => Object.entries(c.rules).filter(([, level]) => level !== 'off').map(([r]) => r.slice('guard/'.length))))
    expect([...on].sort()).toEqual(Object.keys(guards.rules).sort())
    for (const rule of Object.keys(EXCEPTIONS)) expect(Object.keys(guards.rules), rule).toContain(rule)
  })

  it('is a pass of its own that reads no comment as configuration, and the main configuration holds none of these rules', async () => {
    const pass = await eslint.calculateConfigForFile(join(ROOT, 'packages/agent-host/src/x.test.ts'))
    expect(pass?.linterOptions?.noInlineConfig).toBe(true)
    const main = await virtualFileLinter().calculateConfigForFile(join(ROOT, 'packages/agent-host/src/x.test.ts'))
    for (const rule of Object.keys(main?.rules ?? {})) expect(/^(guard|test-env|test-limits)\//.test(rule), rule).toBe(false)
    for (const file of ['packages/agent-host/src/x.ts', 'packages/ui/src/x.tsx', 'packages/protocol/src/x.ts', 'packages/agent-host/src/x.test.ts', 'e2e/x.ts', 'packages/agent-host/src/x.cjs']) {
      const rules = Object.keys((await eslint.calculateConfigForFile(join(ROOT, file)))?.rules ?? {})
      expect(rules.length, file).toBeGreaterThan(0)
      for (const rule of rules) expect(/^(guard|test-env|test-limits)\//.test(rule), `${file} ${rule}`).toBe(true)
    }
  })

  it('ignores the build output of an app or a package, and reads a source folder that happens to be named dist', async () => {
    const built = ['apps/web/dist/x.js', 'apps/desktop/dist/assets/x.js', 'packages/ui/dist/x.js', 'packages/agent-host/dist/sessions/x.js']
    const source = ['packages/agent-host/src/dist/x.ts', 'packages/ui/src/features/dist/Panel.tsx', 'apps/web/src/dist/x.ts', 'packages/agent-host/src/sessions/dist/x.mjs', 'e2e/dist/x.ts']
    for (const linter of [eslint, virtualFileLinter()]) {
      for (const file of built) expect(await linter.isPathIgnored(join(ROOT, file)), file).toBe(true)
      for (const file of source) expect(await linter.isPathIgnored(join(ROOT, file)), file).toBe(false)
    }
    expect(await lines('packages/agent-host/src/dist/x.ts', "execFileSync('git')", 'git-start')).toEqual([1])
  })

  it('reads a file named test-helpers.ts as a source, as the tests it replaced did: only x.test-helpers.ts is a helper', async () => {
    const source = 'packages/agent-host/src/miniapps/runtime/test-helpers.ts'
    const helper = 'packages/agent-host/src/miniapps/runtime/zip.test-helpers.ts'
    const probes: [string, string][] = [
      ['hidden-children', "import { spawn } from 'node:child_process'" + NL + "spawn('du')"],
      ['git-start', "execFileSync('git')"],
      ['no-hand-coded-error', "Object.assign(new Error('x'), { code: 'internal' })"],
      ['purge-callers', 'mgr.purgeSession(id)'],
      ['subagent-purge-callers', 'mgr.purgeSubagentSteps(id, 0)'],
    ]
    for (const [rule, code] of probes) {
      expect((await lines(source, code, rule)).length, `${rule} in test-helpers.ts`).toBeGreaterThan(0)
      expect(await lines(helper, code, rule), `${rule} in zip.test-helpers.ts`).toEqual([])
    }
  })

  describe('cannot be switched off by a comment', () => {
    const host = 'packages/agent-host/src/x.mjs'
    const spawnGit = ["import { spawn } from 'node:child_process'", "spawn('git', ['x'])"].join(NL)
    const cases: [string, string, string, Record<string, number[]>][] = [
      ['a configuration comment naming two rules, in an .mjs', host, ['/* eslint guard/hidden-children: off, guard/git-start: off */', spawnGit].join(NL), { 'hidden-children': [3], 'git-start': [3] }],
      ['a quoted rule name', host, ['/* eslint "guard/git-start": "off" */', spawnGit].join(NL), { 'hidden-children': [3], 'git-start': [3] }],
      ['an eslint-disable of the whole file', host, ['/* eslint-disable */', spawnGit].join(NL), { 'hidden-children': [3], 'git-start': [3] }],
      ['an eslint-disable-next-line', host, ["import { spawn } from 'node:child_process'", '// eslint-disable-next-line guard/git-start, guard/hidden-children', "spawn('git', ['x'])"].join(NL), { 'hidden-children': [3], 'git-start': [3] }],
      ['an eslint-disable-line', host, ["import { spawn } from 'node:child_process'", "spawn('git', ['x']) // eslint-disable-line guard/git-start, guard/hidden-children"].join(NL), { 'hidden-children': [2], 'git-start': [2] }],
      ['an eslint-disable of a rule in a .cjs, the main pass reads none of', 'packages/agent-host/src/x.cjs', ['/* eslint-disable guard/hidden-children */', "const cp = require('node:child_process')"].join(NL), { 'hidden-children': [2] }],
      ['a JSX comment', 'packages/ui/src/x.tsx', ['export const A = () => (', '  <div className="text-[13px]">', '    {/* eslint guard/ui-type-scale: off */}', '  </div>', ')'].join(NL), { 'ui-type-scale': [2] }],
      ['a comment just before a closing brace', 'packages/agent-host/src/x.ts', ['function f(p: string) {', "  p.split('/')", '  /* eslint guard/no-hand-split: off */', '}'].join(NL), { 'no-hand-split': [2] }],
      ['a comment just before a closing bracket', 'packages/agent-host/src/x.ts', ['const a = [', "  p.split('/'),", '  /* eslint guard/no-hand-split: off */', ']'].join(NL), { 'no-hand-split': [2] }],
      ['a comment at the end of the file', 'packages/agent-host/src/x.ts', ["p.split('/')", '/* eslint guard/no-hand-split: off */'].join(NL), { 'no-hand-split': [1] }],
    ]
    it.each(cases)('%s', async (_what, file, code, expected) => {
      const [result] = await eslint.lintText(code, { filePath: join(ROOT, file), warnIgnored: false })
      const found: Record<string, number[]> = {}
      for (const m of result?.messages ?? []) if (m.ruleId?.startsWith('guard/') && m.ruleId !== 'guard/no-comments') (found[m.ruleId.slice('guard/'.length)] ??= []).push(m.line)
      expect(found).toEqual(expected)
      expect(result?.suppressedMessages).toEqual([])
    })
  })

  it('has exceptions that only shrink, each a tracked file with its reason', () => {
    const tracked = new Set(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split(NL))
    let count = 0
    for (const [rule, files] of Object.entries(EXCEPTIONS)) {
      for (const [file, entry] of Object.entries(files)) {
        expect(tracked.has(file), `${rule}: ${file} is a tracked file`).toBe(true)
        if (typeof entry === 'number') {
          expect(rule, `${file}: a number alone gives no reason, so only no-sleeps takes one`).toBe('no-sleeps')
          continue
        }
        count++
        const reasons = typeof entry.reason === 'string' ? { '': entry.reason } : entry.reason
        for (const [kind, reason] of Object.entries(reasons)) expect(reason.length, `${rule}: ${file} ${kind} says why`).toBeGreaterThan(10)
        if (entry.count !== undefined) expect(entry.count, `${rule}: ${file}`).toBeGreaterThan(0)
        if (entry.counts) {
          if (typeof entry.reason !== 'string') expect(Object.keys(reasons).sort(), `${rule}: ${file}`).toEqual(Object.keys(entry.counts).sort())
          for (const n of Object.values(entry.counts)) expect(n).toBeGreaterThan(0)
        }
      }
    }
    expect(count).toBeLessThanOrEqual(70)
    expect(ARCHIVE_ALLOWED.length).toBeLessThanOrEqual(11)
    for (const a of ARCHIVE_ALLOWED) expect(a.why.length, a.text).toBeGreaterThan(10)
  })
})

describe('guard/timed-start', () => {
  const file = 'packages/agent-host/src/sessions/x.ts'
  it.each([
    ["execFile('claude', ['--version'], { timeout: 5000 }, cb)"],
    ["execFileSync('ps', args, { encoding: 'utf8', timeout: 2000 })"],
    ["const run = promisify(execFile)" + NL + "await run('npm', ['root'], { timeout: 60_000, windowsHide: true })"],
    ["cp.exec(command, { cwd, timeout: 90_000 }, cb)"],
    ["const run = promisify(execFile)" + NL + "await run('git', args, { cwd, ...DEFAULTS, windowsHide: true })"],
    ["execFileSync('ps', args, { ...base, encoding: 'utf8' })"],
  ])('reports %s', async (code) => {
    expect(new Set(await lines(file, code, 'timed-start')).size).toBe(1)
  })
  it.each([["os.processes.run('claude', args, { timeoutMs: 5000 })"], ["setTimeout(stop, 5000)"], ["new Database(path, { timeout: 0 })"], ["spawn('node', args, { ...base, stdio: 'ignore' })"]])('does not report %s', async (code) => {
    await quiet(file, 'timed-start', code, "execFileSync('ps', args, { timeout: 1 })")
  })
  it('lets the OS layer and the files that cannot ask it through, and reads tests no more than the other host guards do', async () => {
    const code = "execFileSync('ps', args, { timeout: 2000 })"
    expect(await lines('packages/agent-host/src/os/real.ts', code, 'timed-start')).toEqual([])
    expect(await lines('packages/agent-host/src/os/kill-tree.ts', code, 'timed-start')).toEqual([])
    expect(await lines('packages/agent-host/src/dev-services/other.ts', code, 'timed-start')).toEqual([1])
    expect(await lines('packages/agent-host/src/sessions/x.test.ts', code, 'timed-start')).toEqual([])
  })
  it.each([
    ["execFileSync('agy', ['--version'], { encoding: 'utf8' })"],
    ["execFileSync(cmd, ['--version'], { encoding: 'utf8' })"],
    ["const run = promisify(execFile)" + NL + "await run('claude', ['--help'])"],
    ["spawnSync(found, ['--version'])"],
    ["execSync('agy --version')"],
    ["execFileSync('npm', ['-v'])"],
    ["execFileSync('go', ['version'])"],
    ["execSync('npm -v')"],
    ["execFileSync('agy', ['--version=json'])"],
    ["os.processes.runSync('codex', ['--version'], { timeoutMs: 5000 })"],
    ["execTextSync('codex', ['--version'], { timeoutMs: 5000 })"],
  ])('reports the probe %s in host code, scripts, tests and tooling', async (code) => {
    for (const at of ['packages/agent-host/src/sessions/x.ts', 'scripts/x.mts', 'packages/agent-host/scripts/x.mjs', 'packages/agent-host/src/x.test.ts', 'tooling/x.test.ts', 'e2e/x.spec.ts']) {
      expect((await lines(at, code, 'timed-start')).length, at).toBe(1)
    }
  })
  it.each([["execFileSync('git', ['--version'])"], ["execFileSync('git.exe', ['--help'])"], ["execSync('git --version')"], ["spawnSync('gpgv', ['--version'])"], ["execFileSync(process.execPath, ['--version'])"], ["execFileSync('codex', ['app-server', 'generate-ts'])"], ["execText(cmd, ['--version'], { timeoutMs: 5000 })"], ["os.processes.runSync('git', ['--version'], { timeoutMs: 5000 })"], ["os.processes.runSync('ps', ['-o', 'pid'], { timeoutMs: 5000 })"], ["execFileSync('npm', ['view', id, 'version', '--json'])"], ["execFileSync('ssh', [host, '-v'])"]])('does not report %s as a probe', async (code) => {
    await quiet('scripts/x.mts', 'timed-start', code, "execFileSync('agy', ['--version'])")
  })
  it.each([["os.processes.runSync('cmd.exe', ['/d', '/c', shim], {})"], ["runSync('node', [], {})"], ['export function execTextSync(command: string) { return os.processes.runSync(command, [], {}) }'], ['realOs().processes.runSync(found, [], {})'], ['execTextSync(source.file, source.args, {})'], ["execTextSync(systemTool(['powershell.exe']), [], {})"]])(
    'reports %s in host code: a synchronous run ends the pid only, so it runs only a program that starts nothing (#2370)',
    async (code) => expect(await lines('packages/agent-host/src/sessions/x.ts', code, 'timed-start')).toHaveLength(1),
  )
  it.each([["realOs().processes.runSync('ps', ['-A'], {})"], ["execTextSync('/usr/bin/plutil', args, {})"], ["runSync(systemTool(['reg.exe']), [], {})"]])(
    'lets %s run synchronously in host code',
    async (code) => quiet('packages/agent-host/src/sessions/x.ts', 'timed-start', code, "os.processes.runSync('cmd.exe', [], {})"),
  )
  it("reads a synchronous run in host code alone (os/exec.ts's execTextSync hands its command on): scripts, tests and tooling run what they need", async () => {
    const code = 'runSync(process.execPath, [], {})'
    expect(await lines('packages/agent-host/src/x.ts', code, 'timed-start')).toHaveLength(1)
    await quiet('packages/agent-host/src/os/exec.ts', 'timed-start', 'export function execTextSync(command: string) { return os.processes.runSync(command, [], {}) }', code)
    for (const at of ['scripts/x.mts', 'tooling/x.test.ts', 'packages/agent-host/src/x.test.ts']) await quiet(at, 'timed-start', code, "execFileSync('agy', ['--version'])")
  })
  it('reads a limit in host code alone: scripts, tests and tooling are read for probes', async () => {
    for (const at of ['scripts/x.mts', 'packages/agent-host/scripts/x.mjs', 'tooling/x.test.ts', 'packages/agent-host/src/x.test.ts']) {
      await quiet(at, 'timed-start', "execFileSync('ps', args, { timeout: 2000 })", "execFileSync('agy', ['--version'])")
    }
  })
})

describe('guard/no-comments (#2866)', () => {
  it.each(['packages/core/src/x.ts', 'packages/ui/src/x.tsx', 'scripts/x.mjs', 'scripts/x.mts', 'tooling/x.js', 'packages/agent-host/src/x.cjs', 'e2e/x.spec.ts', 'packages/core/src/x.test.ts'])(
    'reports a comment in %s',
    async (file) => {
      expect(await lines(file, ['f()', '// a line', 'g() /* a block */', '/** a doc */', 'h()'].join(NL), 'no-comments')).toEqual([2, 3, 4])
    },
  )
  it('reports a comment inside JSX and the directives no rule reads any more', async () => {
    const code = ['const a = <div>{/* note */}</div>', '// eslint-disable-next-line no-x', 'f()', '// @ts-expect-error', 'g()'].join(NL)
    expect(await lines('packages/ui/src/x.tsx', code, 'no-comments')).toEqual([1, 2, 4])
  })
  it('lets through what a tool reads: a shebang, a triple-slash reference and a Vite ignore', async () => {
    const code = ['#!/usr/bin/env node', '/// <reference types="vite/client" />', 'await import(/* @vite-ignore */ url)', '// x'].join(NL)
    expect(await lines('scripts/x.mjs', code, 'no-comments')).toEqual([4])
  })
  it('reads no comment-like text in a string or a template', async () => {
    expect(await lines('packages/core/src/x.ts', ["const a = '// no'", 'const b = `/* no */`'].join(NL), 'no-comments')).toEqual([])
  })
  it('leaves the comments of the app template, which teach whoever edits a new app', async () => {
    expect(await lines('packages/agent-host/app-template/server.mjs', ['// Edit this file', 'f()'].join(NL), 'no-comments')).toEqual([])
    expect(await lines('packages/agent-host/src/miniapps/server.mjs', ['// Edit this file', 'f()'].join(NL), 'no-comments')).toEqual([1])
  })
})
