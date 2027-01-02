import { ChildProcess, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnGrouped } from '../dev-services/grouped-child.js'
import { KILL_GRACE_MS, groupsChanged, noteGroups, type NotedGroups } from '../os/kill-tree.js'
import { alive, goneWithin, helperPid, killLeftovers } from './fake-agent-cli.test-helpers.js'
import { FIND_CLI, spawnLocalAgent } from './local-process.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'
import { pidIn } from '../process.test-helpers.js'

vi.mock('../os/kill-tree.js', async (original) => {
  const actual = await original<typeof import('../os/kill-tree.js')>()
  return { ...actual, noteGroups: vi.fn(actual.noteGroups) }
})
vi.mock('../dev-services/grouped-child.js', async (original) => {
  const actual = await original<typeof import('../dev-services/grouped-child.js')>()
  return { ...actual, spawnGrouped: vi.fn(actual.spawnGrouped) }
})

async function duringNextLook(look: (read: () => Promise<NotedGroups>) => Promise<NotedGroups>): Promise<void> {
  const actual = await vi.importActual<typeof import('../os/kill-tree.js')>('../os/kill-tree.js')
  vi.mocked(noteGroups).mockImplementationOnce((root, known) => look(() => actual.noteGroups(root, known)))
}

async function lookWhileInputCloses(p: ReturnType<typeof spawnLocalAgent>): Promise<void> {
  await duringNextLook(async (read) => {
    const saysItIsClosed = new Promise((resolve) => p.stdout.once('data', resolve))
    p.stdin.end()
    await saysItIsClosed
    return read()
  })
  await p.noteTree()
}

const unix = process.platform !== 'win32'
vi.setConfig({ testTimeout: 30_000 * SLOW })
const started: number[] = []
let dir: string | null = null
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  killLeftovers(started)
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

const deafCli = { command: process.execPath, args: ['-e', "process.stdout.write(process.pid + '\\n'); process.stdin.resume(); setInterval(() => {}, 1000)"] }

const helperCli = [
  "const { spawn } = require('node:child_process')",
  "const helper = spawn(process.execPath, ['-e', \"console.log('up'); setInterval(() => {}, 1000)\"], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })",
  "helper.stdout.once('data', () => { process.stdout.write(helper.pid + '\\n'); helper.stdout.destroy() })",
  'process.stdin.resume()',
  'setInterval(() => {}, 1000)',
].join('\n')

const endsWithInput = `${helperCli}\nprocess.stdin.on('end', () => process.exit(0))`

describe('a CLI that must end with its host', () => {
  it.skipIf(!unix)('ends when its host is SIGKILLed, though it ignores stdin’s end', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const host = join(dir, 'host.mts')
    writeFileSync(
      host,
      [
        `import { spawnLocalAgent } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'local-process.ts')).href)}`,
        `const p = spawnLocalAgent({ command: ${JSON.stringify(deafCli.command)}, args: ${JSON.stringify(deafCli.args)}, env: process.env, endsWithHost: true })`,
        "p.stdout.on('data', (d) => process.stdout.write(d))",
        'setInterval(() => {}, 1000)',
      ].join('\n'),
    )
    const h = spawn(process.execPath, ['--import', 'tsx', host], { stdio: ['ignore', 'pipe', 'inherit'] })
    const cli = await helperPid(h.stdout)
    started.push(cli, h.pid!)
    h.kill('SIGKILL')
    expect(await goneWithin(cli, 10_000)).toBe(true)
  })

  it('leaves what a sign-in opened running once the sign-in has ended by itself, and what any other CLI started ends with it', async () => {
    const opens = "const c = require('node:child_process').spawn(process.execPath, ['-e', \"console.log('up'); setInterval(() => {}, 1000)\"], { stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform === 'win32' }); c.stdout.once('data', () => process.stdout.write(c.pid + '\\n', () => process.exit(0)))"
    const run = async (opensBrowser: boolean) => {
      const p = spawnLocalAgent({ command: process.execPath, args: ['-e', opens], env: process.env, endsWithHost: true, ...(opensBrowser ? { opensBrowser } : {}) })
      const exited = new Promise((r) => p.once('exit', r))
      const child = await helperPid(p.stdout)
      started.push(child)
      await exited
      return child
    }
    const browser = await run(true)
    const helper = await run(false)
    expect(await goneWithin(helper, 20_000)).toBe(true)
    expect(alive(browser)).toBe(true)
  })

  it.skipIf(!unix)('ends, with it, a helper it started in a group of its own, once its tree was noted', async () => {
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', helperCli], env: process.env, endsWithHost: true })
    const helper = await helperPid(p.stdout)
    started.push(helper, p.pid!)
    await p.noteTree()
    const exited = new Promise((r) => p.once('exit', r))
    process.kill(p.pid!, 'SIGKILL')
    await exited
    expect(await goneWithin(helper, KILL_GRACE_MS + 5000)).toBe(true)
  })

  it.skipIf(!unix)('reads the process table again only once a noted group has ended, and forgets it then, so its number given to another program is not ended with the CLI', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', helperCli], env: process.env, endsWithHost: true })
    const helper = await helperPid(p.stdout)
    started.push(helper, p.pid!)
    await p.noteTree()
    expect(vi.getTimerCount()).toBe(1)
    const reads = vi.spyOn(p, 'noteTree')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).not.toHaveBeenCalled()
    process.kill(helper, 'SIGKILL')
    await eventually(() => groupsChanged(new Set([helper])))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(reads).toHaveBeenCalledTimes(1)
    await reads.mock.results[0]!.value
    expect(vi.getTimerCount()).toBe(0)
  })

  it.skipIf(!unix)('ends, when its host is SIGKILLed, a helper it started in a group of its own, once its tree was noted, though it ends at once itself', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const host = join(dir, 'host.mts')
    writeFileSync(
      host,
      [
        `import { spawnLocalAgent } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'local-process.ts')).href)}`,
        `const p = spawnLocalAgent({ command: process.execPath, args: ['-e', ${JSON.stringify(endsWithInput)}], env: process.env, endsWithHost: true })`,
        "p.stdout.once('data', async (d) => { await p.noteTree(); process.stdout.write(d) })",
        'setInterval(() => {}, 1000)',
      ].join('\n'),
    )
    const h = spawn(process.execPath, ['--import', 'tsx', host], { stdio: ['ignore', 'pipe', 'inherit'] })
    const helper = await helperPid(h.stdout)
    started.push(helper, h.pid!)
    h.kill('SIGKILL')
    expect(await goneWithin(helper, 10_000)).toBe(true)
  })

  it.skipIf(!unix)('leaves alone, when its host is SIGKILLed, what a noted command let go of with &, once a look came after it returned', async () => {
    const letsGo = [
      "const { spawn } = require('node:child_process')",
      "const own = (script) => spawn('/bin/sh', ['-c', script], { stdio: ['pipe', 'pipe', 'ignore'], detached: true })",
      "const [held, command] = [own('echo $$; sleep 60; :'), own('sleep 60 & echo $!; read done')]",
      "const pidOf = (c) => new Promise((resolve) => c.stdout.once('data', (d) => resolve(String(d).trim())))",
      "Promise.all([held, command].map(pidOf)).then((pids) => console.log(pids.join(' ')))",
      "command.once('exit', () => console.log('returned'))",
      "process.stdin.on('data', () => command.stdin.end())",
    ].join('\n')
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const host = join(dir, 'host.mts')
    writeFileSync(
      host,
      [
        `import { spawnLocalAgent } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'local-process.ts')).href)}`,
        `const p = spawnLocalAgent({ command: process.execPath, args: ['-e', ${JSON.stringify(letsGo)}], env: process.env, endsWithHost: true })`,
        "p.stdout.once('data', async (pids) => { await p.noteTree(); p.stdout.once('data', async () => { await p.noteTree(); process.stdout.write(pids) }); p.stdin.write('return') })",
      ].join('\n'),
    )
    const h = spawn(process.execPath, ['--import', 'tsx', host], { stdio: ['ignore', 'pipe', 'inherit'] })
    started.push(h.pid!)
    const [held, server] = String(await new Promise((resolve) => h.stdout.once('data', resolve))).trim().split(' ').map(Number) as [number, number]
    started.push(held, server)
    h.kill('SIGKILL')
    expect(await goneWithin(held, 10_000)).toBe(true)
    expect(await goneWithin(server, 500)).toBe(false)
  })

  it.skipIf(!unix)('sees, at the looks asked for while another still reads, a helper started in between, with one more read', async () => {
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', `process.stdin.once('data', () => { ${helperCli} })`], env: process.env, endsWithHost: true })
    started.push(p.pid!)
    const told = vi.spyOn(Reflect.get(p, 'watch').stdio[3], 'write')
    const later: Promise<void>[] = []
    await duringNextLook(async (read) => {
      const before = await read()
      p.stdin.write('start it')
      started.push(await helperPid(p.stdout))
      later.push(p.noteTree(), p.noteTree(), p.noteTree())
      return before
    })
    await p.noteTree()
    await Promise.all(later)
    expect(told).toHaveBeenCalledWith(`+${started.at(-1)}\n`)
    expect(vi.mocked(noteGroups).mock.calls.filter(([root]) => root === p.pid)).toHaveLength(2)
  })

  it.skipIf(!unix)('ends, with it, what it held when its input was closed, though a look that began before reads its programs only as they fall apart', async () => {
    const cli = [
      "const { spawn } = require('node:child_process')",
      `const between = spawn(process.execPath, ['-e', ${JSON.stringify(`${helperCli}; process.stdin.on('end', () => process.exit(0)).resume()`)}], { stdio: ['pipe', 'inherit', 'ignore'], detached: true })`,
      "between.once('exit', () => console.log('between ended'))",
      "process.stdin.on('end', () => between.stdin.end()).resume()",
      'setInterval(() => {}, 1000)',
    ].join('\n')
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', cli], env: process.env, endsWithHost: true })
    const helper = await helperPid(p.stdout)
    started.push(helper, p.pid!)
    await p.noteTree()
    await lookWhileInputCloses(p)
    process.kill(p.pid!, 'SIGKILL')
    expect(await goneWithin(helper, KILL_GRACE_MS + 5000)).toBe(true)
  })

  it.skipIf(!unix)('ends, with it, a helper that only a look still reading when the input was closed has seen', async () => {
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', `${helperCli}; process.stdin.on('end', () => console.log('closed'))`], env: process.env, endsWithHost: true })
    const helper = await helperPid(p.stdout)
    started.push(helper, p.pid!)
    await lookWhileInputCloses(p)
    process.kill(p.pid!, 'SIGKILL')
    expect(await goneWithin(helper, KILL_GRACE_MS + 5000)).toBe(true)
  })

  it.skipIf(!unix)('ends such a helper when its host is SIGKILLed the moment it starts, before any of its tree was noted, though it ends at once with its input and the watch comes late', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const host = join(dir, 'host.mts')
    writeFileSync(
      host,
      [
        `import { spawnLocalAgent } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'local-process.ts')).href)}`,
        `const p = spawnLocalAgent({ command: process.execPath, args: ['-e', ${JSON.stringify(endsWithInput)}], env: process.env, endsWithHost: true })`,
        "p.stdout.once('data', (helper) => console.log(p.pid, Reflect.get(p, 'watch').pid, String(helper)))",
        'setInterval(() => {}, 1000)',
      ].join('\n'),
    )
    const h = spawn(process.execPath, ['--import', 'tsx', host], { stdio: ['ignore', 'pipe', 'inherit'] })
    started.push(h.pid!)
    const [cli, watch, helper] = String(await new Promise((resolve) => h.stdout.once('data', resolve))).trim().split(' ').map(Number) as [number, number, number]
    started.push(cli, watch, helper)
    process.kill(watch, 'SIGSTOP')
    h.kill('SIGKILL')
    expect(await goneWithin(cli, 500)).toBe(false)
    process.kill(watch, 'SIGCONT')
    expect(await goneWithin(helper, 10_000)).toBe(true)
  })

  it.skipIf(!unix)('has the time to save for what it leaves running at its own end, and what stays deaf to that ends at once when its host goes meanwhile', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const host = join(dir, 'host.mts')
    const saved = (own: boolean) => join(dir!, `saved-${own}`)
    const saves = (own: boolean) => `() => setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(saved(own))}, ''); process.exit(0) }, 300)`
    const helpers = [false, true].flatMap((own) => [saves(own), '() => {}'].map((onTerm) => ({ own, script: `process.on('SIGTERM', ${onTerm}); console.log('up'); setInterval(() => {}, 1000)` })))
    const cli = [
      "const { spawn } = require('node:child_process')",
      `const up = ${JSON.stringify(helpers)}.map(({ own, script }) => new Promise((resolve) => {`,
      "  const h = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'], detached: own })",
      "  h.stdout.once('data', () => resolve(h.pid))",
      '}))',
      "Promise.all(up).then((pids) => process.stdout.write(pids.join(' ')))",
      "process.stdin.on('end', () => process.exit(0)).resume()",
    ].join('\n')
    writeFileSync(
      host,
      [
        `import { spawnLocalAgent } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'local-process.ts')).href)}`,
        `const p = spawnLocalAgent({ command: process.execPath, args: ['-e', ${JSON.stringify(cli)}], env: process.env, endsWithHost: true })`,
        "p.stdout.once('data', async (pids) => { await p.noteTree(); p.once('exit', () => process.stdout.write(pids)); p.stdin.end() })",
        'setInterval(() => {}, 1000)',
      ].join('\n'),
    )
    const h = spawn(process.execPath, ['--import', 'tsx', host], { stdio: ['ignore', 'pipe', 'inherit'] })
    started.push(h.pid!)
    const pids = (await new Promise<string>((resolve) => h.stdout.once('data', (d: Buffer) => resolve(String(d))))).split(' ').map(Number)
    started.push(...pids)
    await eventually(() => existsSync(saved(false)) && existsSync(saved(true)))
    h.kill('SIGKILL')
    for (const pid of pids) expect(await goneWithin(pid, 10_000)).toBe(true)
  })

  it.skipIf(!unix)('is told to end together with what it started, while the watch beside it stays until the time to end has passed, outside the project', async () => {
    const signals = vi.spyOn(process, 'kill')
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const holdsNoWatchPipe = '(: <&3) 2>/dev/null && exit 9; '
    const p = spawnLocalAgent({ command: '/bin/sh', args: ['-c', `${holdsNoWatchPipe}sleep 60 & echo $!; wait`], cwd: dir, env: process.env, endsWithHost: true })
    const group = -p.pid!
    const below = await helperPid(p.stdout)
    started.push(below)
    const exited = new Promise((r) => p.once('exit', r))
    p.kill('SIGTERM')
    await exited
    expect(p.signalCode).toBe('SIGTERM')
    expect(await goneWithin(below, KILL_GRACE_MS)).toBe(true)
    expect(signals).not.toHaveBeenCalledWith(group, 'SIGKILL')
    const watch: number = Reflect.get(p, 'watch').pid
    expect(alive(watch)).toBe(true)
    if (process.platform === 'linux') expect(readlinkSync(`/proc/${watch}/cwd`)).toBe('/')
    expect(await goneWithin(watch, KILL_GRACE_MS + 5000)).toBe(true)
  })

  it.skipIf(!unix)('works on and ends as ever when the watch beside it cannot be started', async () => {
    const actual = await vi.importActual<typeof import('../dev-services/grouped-child.js')>('../dev-services/grouped-child.js')
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const noMemory = () => {
      throw new Error('spawn ENOMEM')
    }
    const noDescriptors = () => actual.tracked(new ChildProcess(), 0)
    for (const fails of [noMemory, noDescriptors]) {
      said.mockClear()
      vi.mocked(spawnGrouped).mockImplementationOnce(actual.spawnGrouped).mockImplementationOnce(fails)
      const p = spawnLocalAgent({ command: process.execPath, args: ['-e', "process.stdin.on('end', () => process.exit(7)).resume()"], env: process.env, endsWithHost: true })
      started.push(p.pid!)
      const exited = new Promise((r) => p.once('exit', r))
      p.stdin.end()
      expect(await exited).toBe(7)
      expect(said).toHaveBeenCalledWith(expect.stringContaining(`nothing watches over pid ${p.pid}`))
    }
  })

  const pidFileCli = (file: string) => ({
    command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); process.stdin.resume(); setInterval(() => {}, 1000)`],
  })
  async function endsWithItsHost(lines: (cli: { command: string; args: string[] }) => string[]): Promise<void> {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    const host = join(dir, 'host.mts')
    const file = join(dir, 'cli.pid')
    writeFileSync(host, [...lines(pidFileCli(file)), 'setInterval(() => {}, 1000)'].join('\n'))
    const h = spawn(process.execPath, ['--import', 'tsx', host], { stdio: ['ignore', 'ignore', 'inherit'] })
    started.push(h.pid!)
    const cli = await pidIn(file)
    started.push(cli)
    h.kill('SIGKILL')
    expect(await goneWithin(cli, 10_000)).toBe(true)
  }
  const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(join(import.meta.dirname, file)).href)

  it.skipIf(!unix)('ends Codex’s app-server when its host is SIGKILLed', async () => {
    await endsWithItsHost((cli) => [
      `import { CodexClient } from ${moduleUrl('codex/client.ts')}`,
      `new CodexClient({ onNotification: () => {}, onServerRequest: () => {}, onExit: () => {} }, { command: ${JSON.stringify(cli.command)}, args: ${JSON.stringify(cli.args)} })`,
    ])
  })

  it.skipIf(!unix)('ends Claude Code when its host is SIGKILLed', async () => {
    await endsWithItsHost((cli) => [
      `import { claudeQueryOptions } from ${moduleUrl('claude/sdk-query.ts')}`,
      `import { startToolProcess } from ${moduleUrl('core/tool-process.ts')}`,
      "const o = claudeQueryOptions({ sessionId: 's1', opts: { sessionId: 's1', cwd: process.cwd() }, userSettings: true, executablePath: undefined, servers: {}, permissionOptions: { permissionMode: 'default' }, codeIntelligence: {}, spawn: (s) => startToolProcess(s), canUseTool: async () => ({ behavior: 'deny', message: '' }) })",
      `o.spawnClaudeCodeProcess({ command: ${JSON.stringify(cli.command)}, args: ${JSON.stringify(cli.args)}, env: process.env })`,
    ])
  })

  const startError = (env: Record<string, string | undefined>, command: string, cwd?: string) => {
    const p = spawnLocalAgent({ command, args: [], env, cwd, endsWithHost: true })
    return new Promise<{ error: Error; exits: number[] }>((resolve) => {
      const exits: number[] = []
      p.once('exit', (code: number) => exits.push(code))
      p.once('error', (error) => setTimeout(() => resolve({ error, exits }), 100))
    })
  }

  it.skipIf(!unix)('says a CLI that is not there did not start, as without the watch, not that it crashed', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    mkdirSync(join(dir, 'rel'))
    const bin = '/usr/bin:/bin'
    const paths: (string | undefined)[] = [bin, `${bin}:./rel`, `${bin}:~/cc-no-such-dir`, `${bin}::`, `:${bin}`, undefined]
    for (const PATH of paths) {
      for (const command of ['/nonexistent/cc-no-such-cli', 'cc-no-such-cli', './cc-no-such-cli']) {
        const { error } = await startError({ PATH }, command, dir)
        expect(error, `PATH=${PATH} ${command}`).toMatchObject({ code: 'ENOENT', syscall: `spawn ${command}` })
      }
    }
  })

  it.skipIf(!unix)('finds a CLI on a relative or empty PATH entry, from the folder it starts in', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    mkdirSync(join(dir, 'rel'))
    const cli = join(dir, 'rel', 'cc-rel-cli')
    writeFileSync(cli, '#!/bin/sh\necho started\n', { mode: 0o755 })
    for (const PATH of ['/usr/bin:/bin:rel', '/usr/bin:/bin:./rel']) {
      const p = spawnLocalAgent({ command: 'cc-rel-cli', args: [], env: { PATH }, cwd: dir, endsWithHost: true })
      const failed = vi.fn()
      p.on('error', failed)
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      await new Promise((r) => p.once('exit', r))
      expect(out, PATH).toBe('started\n')
      expect(failed).not.toHaveBeenCalled()
    }
  })

  it.skipIf(!unix || process.getuid?.() === 0)('says a file that cannot be run, or a folder, did not start (EACCES), as without the watch', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
    writeFileSync(join(dir, 'plain'), 'not a program', { mode: 0o644 })
    mkdirSync(join(dir, 'folder'))
    const cases: [string, Record<string, string>][] = [
      [join(dir, 'plain'), { PATH: '/usr/bin:/bin' }],
      [join(dir, 'folder'), { PATH: '/usr/bin:/bin' }],
    ]
    for (const [command, env] of cases) {
      const { error } = await startError(env, command)
      const node = await new Promise<Error>((resolve) => spawn(command, [], { env }).once('error', resolve))
      expect(error, command).toMatchObject({ code: 'EACCES' })
      expect(node).toMatchObject({ code: 'EACCES' })
    }
  })

  describe.skipIf(!unix)('the lookup before the watch, in each kind of sh', () => {
    const macLike = 'command() { case "$*" in */*) return 1;; esac; builtin command "$@"; }; '
    const dash011 =
      'command() { [ "$1" = -v ] || { builtin command "$@"; return; }; shift; [ "$1" = -- ] && shift; ' +
      '(IFS=:; set -f; for d in ${PATH:+$PATH:}/dev/null; do if [ -f "${d:-.}/$1" ]; then echo "${d:+$d/}$1"; exit 0; fi; done; exit 1); }; '
    const shells: [string, string, string[]][] = [
      ['sh', '', []],
      ['bash --posix', '', ['--posix']],
      ['a sh whose command -v fails for a path', macLike, []],
      ['a sh whose command -v prints the first file, runnable or not (dash 0.5.11)', dash011, []],
    ]
    const available = (name: string) => spawnSync(name, ['-c', 'exit 0']).status === 0
    const where = (name: string) => spawnSync('sh', ['-c', `command -v ${name}`]).stdout.toString().trim()
    const say = (shell: string, flags: string[], prelude: string, command: string, cwd: string, PATH: string | undefined) => {
      const r = spawnSync(where(shell), [...flags, '-c', `${prelude}${FIND_CLI}exit 0`, 'x', command], { cwd, env: PATH === undefined ? {} : { PATH }, stdio: ['ignore', 'ignore', 'ignore', 'ignore', 'pipe'] })
      return { said: String(r.output[4] ?? '').trim(), status: r.status }
    }
    for (const [label, prelude, flags] of shells) {
      const shell = label.startsWith('bash') || prelude ? 'bash' : 'sh'
      it.skipIf(!available(shell))(`says ENOENT, EACCES or nothing as Node does: ${label}`, () => {
        dir = mkdtempSync(join(tmpdir(), 'cc-ends-with-host-'))
        const bin = join(dir, 'bin')
        mkdirSync(bin)
        mkdirSync(join(dir, 'bin', 'folder-cli'))
        writeFileSync(join(bin, 'plain-cli'), 'not a program', { mode: 0o644 })
        writeFileSync(join(bin, 'good-cli'), '#!/bin/sh\n', { mode: 0o755 })
        chmodSync(join(bin, 'plain-cli'), 0o644)
        mkdirSync(join(dir, 'early'))
        writeFileSync(join(dir, 'early', 'good-cli'), 'not a program', { mode: 0o644 })
        chmodSync(join(dir, 'early', 'good-cli'), 0o644)
        const sys = '/usr/bin:/bin'
        const cases: [string, string, string | undefined, string, number | null][] = [
          ['absolute, missing', join(dir, 'nothing'), sys, 'enoent', 127],
          ['absolute, not runnable', join(bin, 'plain-cli'), sys, 'eacces', 126],
          ['absolute, a folder', join(bin, 'folder-cli'), sys, 'eacces', 126],
          ['absolute, runnable', join(bin, 'good-cli'), sys, '', 0],
          ['relative, not runnable', './bin/plain-cli', sys, 'eacces', 126],
          ['relative, missing', './bin/nothing', sys, 'enoent', 127],
          ['a name, missing', 'cc-no-such-cli', sys, 'enoent', 127],
          ['a name, missing, PATH unset', 'cc-no-such-cli', undefined, 'enoent', 127],
          ['a name, not runnable on PATH', 'plain-cli', `${sys}:${bin}`, 'eacces', 126],
          ['a name, a folder on PATH', 'folder-cli', `${sys}:${bin}`, 'eacces', 126],
          ['a name, not runnable on a relative PATH entry', 'plain-cli', `${sys}:bin`, 'eacces', 126],
          ['a name, not runnable behind an empty PATH entry', 'plain-cli', `${sys}:`, 'eacces', 126],
          ['a name, runnable on a relative PATH entry', 'good-cli', `${sys}:./bin`, '', 0],
          ['a name, runnable after a folder of that name', 'good-cli', `${bin}:${sys}`, '', 0],
          ['a name, runnable in the folder it starts in, PATH set but empty', 'good-cli', '', '', 0],
          ['a name, runnable after a file of that name that is not', 'good-cli', `${sys}:${join(dir, 'early')}:${bin}`, '', 0],
        ]
        for (const [what, command, PATH, said, status] of cases) {
          const cwd = what.includes('empty') ? bin : dir
          expect(say(shell, flags, prelude, command, cwd, PATH), `${label}: ${what}`).toEqual({ said, status })
        }
      })
    }
  })

  it('starts as before without it, and where there are no process groups', async () => {
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', "process.stdout.write(process.pid + '\\n')"], env: process.env })
    const pid = await helperPid(p.stdout)
    started.push(pid)
    expect(pid).toBe(p.pid)
  })
})
