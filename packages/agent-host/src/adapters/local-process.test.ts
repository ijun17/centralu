import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KILL_GRACE_MS, type WinProcRow } from '../os/kill-tree.js'
import { CodexClient } from './codex/client.js'
import { alive, fakeAgentCli, goneWithin, helperPid, killLeftovers, ownCli, ownPid } from './fake-agent-cli.test-helpers.js'
import { spawnLocalAgent } from './local-process.js'
import { eventually, quietFor, SLOW } from '../../../../tooling/test-timing.js'
import { pidIn } from '../process.test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'

const unix = process.platform !== 'win32'
vi.setConfig({ testTimeout: 30_000 * SLOW })
const started: number[] = []
afterEach(() => killLeftovers(started))

function exitOf(p: { once(e: 'exit', l: (code: number | null, signal: NodeJS.Signals | null) => void): unknown }) {
  return new Promise<[number | null, NodeJS.Signals | null]>((r) => p.once('exit', (c, s) => r([c, s])))
}

describe('an agent CLI started without a keeper, for real', () => {
  it.skipIf(!unix)('leads a process group of its own, not the host’s', async () => {
    const p = spawnLocalAgent({ ...fakeAgentCli(), env: process.env })
    started.push(await helperPid(p.stdout), ownCli(p))
    const pgid = (pid: number) => Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim())
    expect(pgid(p.pid!)).toBe(p.pid)
    expect(pgid(p.pid!)).not.toBe(pgid(process.pid))
    const exited = exitOf(p)
    p.kill('SIGKILL')
    await exited
  })

  it.skipIf(!unix)('TERM ends the helper a CLI leaves behind when it dies of it', async () => {
    const p = spawnLocalAgent({ ...fakeAgentCli(), env: process.env })
    const helper = await helperPid(p.stdout)
    started.push(helper)
    const exited = exitOf(p)
    expect(p.kill('SIGTERM')).toBe(true)
    expect(await exited).toEqual([null, 'SIGTERM'])
    expect(await goneWithin(helper, 5000)).toBe(true)
  })

  it.skipIf(!unix)('a CLI and a helper that ignore TERM are KILLed once the grace is over', async () => {
    const p = spawnLocalAgent({ ...fakeAgentCli({ ignoreTerm: true }), env: process.env })
    const helper = await helperPid(p.stdout)
    started.push(helper, ownCli(p))
    const exited = exitOf(p)
    p.kill('SIGTERM')
    await new Promise((r) => setTimeout(r, 300))
    expect(alive(p.pid!) && alive(helper)).toBe(true)
    expect(await exited).toEqual([null, 'SIGKILL'])
    expect(await goneWithin(helper, KILL_GRACE_MS + 3000)).toBe(true)
  })

  it.runIf(!unix)('Windows: a stop ends the CLI and its helper (the order is pinned in kill-tree.test.ts)', async () => {
    const p = spawnLocalAgent({ ...fakeAgentCli(), env: process.env })
    const helper = await helperPid(p.stdout)
    started.push(helper, ownCli(p))
    const exited = exitOf(p)
    expect(p.kill('SIGTERM')).toBe(true)
    expect(await exited).toEqual([1, null])
    expect(await goneWithin(helper, 15_000)).toBe(true)
  })

  it('a CLI that exits by itself does not leave its helper running', async () => {
    const p = spawnLocalAgent({ ...fakeAgentCli({ crash: true }), env: process.env })
    const helper = await helperPid(p.stdout)
    started.push(helper)
    expect(await exitOf(p)).toEqual([3, null])
    expect(await goneWithin(helper, unix ? 5000 : 15_000)).toBe(true)
  })

  it('codex closed with stdin EOF does not leave its helper running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-codex-helper-'))
    try {
      const pidFile = join(dir, 'helper.pid')
      const ended = new Promise<void>((resolve) => {
        const client = new CodexClient(
          { onNotification: () => {}, onServerRequest: () => {}, onExit: () => resolve() },
          { command: process.execPath, args: fakeAgentCli({ pidFile }).args },
        )
        void pidIn(pidFile).then(() => client.dispose())
      })
      await ended
      const helper = await pidIn(pidFile)
      started.push(ownPid(helper))
      expect(await goneWithin(helper, unix ? 5000 : 15_000)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.runIf(!unix)('an agent CLI installed as an npm .cmd shim (Windows)', () => {
  it('starts without a shell, and its arguments and working folder arrive intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc shim 한글 '))
    try {
      const entry = join(dir, 'npm', 'node_modules', 'fake-cli', 'bin', 'cli.js')
      mkdirSync(dirname(entry), { recursive: true })
      writeFileSync(
        entry,
        [
          "const { writeFileSync } = require('node:fs')",
          'const [out, ...rest] = process.argv.slice(2)',
          'writeFileSync(out, JSON.stringify({ args: rest, cwd: process.cwd() }))',
          "process.stdin.on('end', () => process.exit(0))",
          'process.stdin.resume()',
        ].join('\n'),
      )
      const shim = join(dir, 'npm', 'fake-cli.cmd')
      writeFileSync(
        shim,
        [
          '@ECHO off',
          'GOTO start',
          ':find_dp0',
          'SET dp0=%~dp0',
          'EXIT /b',
          ':start',
          'SETLOCAL',
          'CALL :find_dp0',
          '',
          'IF EXIST "%dp0%\\node.exe" (',
          '  SET "_prog=%dp0%\\node.exe"',
          ') ELSE (',
          '  SET "_prog=node"',
          '  SET PATHEXT=%PATHEXT:;.JS;=;%',
          ')',
          '',
          'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\fake-cli\\bin\\cli.js" %*',
          '',
        ].join('\r\n'),
      )
      const cwd = join(dir, '프로젝트 폴더')
      mkdirSync(cwd)
      const out = join(dir, 'seen.json')
      const args = ['with space', 'a "quoted" word', '한글 인자', '%PATH%', 'a^b&c|d<e>f', 'ends with a backslash\\', '']
      const ended = new Promise<boolean>((resolve) => {
        const client = new CodexClient(
          { onNotification: () => {}, onServerRequest: () => {}, onExit: (_code, expected) => resolve(expected) },
          { command: shim, args: [out, ...args], cwd },
        )
        const wait = setInterval(() => {
          if (!existsSync(out)) return
          clearInterval(wait)
          void client.dispose()
        }, 20)
      })
      expect(await ended).toBe(true)
      expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ args, cwd })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts a CLI behind a shim that starts another shim (Yarn v1 global bin)', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-yarn-shim-')))
    try {
      const entry = join(dir, 'Data', 'global', 'node_modules', 'fake-cli', 'cli.js')
      mkdirSync(dirname(entry), { recursive: true })
      writeFileSync(entry, "require('node:fs').writeFileSync(process.argv[2], 'ran'); process.stdin.on('end', () => process.exit(0)); process.stdin.resume()\n")
      mkdirSync(join(dir, 'Data', 'global', 'node_modules', '.bin'))
      writeFileSync(join(dir, 'Data', 'global', 'node_modules', '.bin', 'fake-cli.cmd'), '@ECHO off\r\n"%~dp0\\..\\fake-cli\\cli.js" %*\r\n')
      mkdirSync(join(dir, 'bin'))
      const shim = join(dir, 'bin', 'fake-cli.cmd')
      writeFileSync(shim, '@"%~dp0\\..\\Data\\global\\node_modules\\.bin\\fake-cli.cmd"   %*\r\n')
      const out = join(dir, 'ran')
      const ended = new Promise<boolean>((resolve) => {
        const client = new CodexClient({ onNotification: () => {}, onServerRequest: () => {}, onExit: (_code, expected) => resolve(expected) }, { command: shim, args: [out] })
        const wait = setInterval(() => {
          if (!existsSync(out)) return
          clearInterval(wait)
          void client.dispose()
        }, 20)
      })
      expect(await ended).toBe(true)
      expect(readFileSync(out, 'utf8')).toBe('ran')
    } finally {
      await removeTree(dir)
    }
  })

  it('a .cmd that is not a shim fails the session, never the constructor that starts it', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-plain-cmd-')))
    try {
      const cmd = join(dir, 'codex.cmd')
      writeFileSync(cmd, '@echo codex\r\n')
      let client: CodexClient | undefined
      const exited = new Promise<boolean>((resolve) => {
        client = new CodexClient({ onNotification: () => {}, onServerRequest: () => {}, onExit: (_code, expected) => resolve(expected) }, { command: cmd })
      })
      expect(client).toBeDefined()
      expect(await exited).toBe(false)
    } finally {
      await removeTree(dir)
    }
  })
})

describe('an agent CLI that cannot be started at all', () => {
  it('reports why as an error event, and never throws where it is started', async () => {
    const p = spawnLocalAgent({ command: 'no\u0000such-cli', args: [], env: process.env })
    const err = await new Promise<Error>((resolve) => p.once('error', resolve))
    expect(err).toBeInstanceOf(Error)
    expect(p.pid).toBeUndefined()
    expect(p.kill('SIGTERM')).toBe(false)
    expect(() => p.stdin.write('{}\n')).not.toThrow()
  })

  it.each([
    ['refused outright (a NUL in the name)', 'no\u0000such-cli'],
    ['not there (ENOENT)', 'cc-no-such-agent-cli'],
  ])('%s, reports its error, then its exit', async (_what, command) => {
    const p = spawnLocalAgent({ command, args: [], env: process.env })
    const seen: string[] = []
    const exited = new Promise<void>((resolve) => p.once('exit', () => resolve()))
    p.on('error', () => seen.push('error'))
    p.on('exit', () => seen.push('exit'))
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000 * SLOW))])
    expect(seen).toEqual(['error', 'exit'])
  })
})

describe('an agent CLI started without a keeper (Windows)', () => {
  it('a stop is taskkill on its tree, and its exit collects what it left running', async () => {
    const killed: number[] = []
    let listed = 0
    let orphan = 0
    const os = {
      platform: 'win32' as const,
      taskkill: (pid: number) => {
        killed.push(pid)
        if (pid === p.pid) process.kill(pid)
      },
      listProcesses: async (): Promise<WinProcRow[]> => {
        listed++
        return [{ pid: orphan, ppid: p.pid!, created: Date.now() - 50 }]
      },
    }
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: process.env }, os)
    orphan = p.pid! + 100_000
    started.push(ownCli(p))
    await quietFor(150)
    const exited = exitOf(p)
    expect(p.kill('SIGTERM')).toBe(true)
    await exited
    expect(killed[0]).toBe(p.pid)
    await eventually(() => killed.length === 2)
    await quietFor(100)
    expect(listed).toBe(2)
    expect(killed).toEqual([p.pid, orphan])
  })
})

describe('the stderr an agent CLI leaves for a failure message', () => {
  it('keeps a character whole when the pipe splits it between two chunks', async () => {
    const script = "const b = Buffer.from('실패: 한글\\n'); process.stderr.write(b.subarray(0, 4)); setTimeout(() => process.stderr.write(b.subarray(4)), 200)"
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', script], env: process.env })
    started.push(ownCli(p))
    await exitOf(p)
    expect(p.stderrTail()).toBe('실패: 한글\n')
  })
})

describe('the exit of an agent CLI', () => {
  it('is reported after the last line it wrote is read, even when that line is read after the process ended', async () => {
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', "process.stdout.write('the last line\\n')"], env: process.env })
    const pid = ownCli(p)
    started.push(pid)
    const heard: string[] = []
    let reading = false
    p.stdout.setEncoding('utf8')
    const read = () => {
      for (let chunk: unknown = p.stdout.read(); typeof chunk === 'string'; chunk = p.stdout.read()) heard.push(chunk.trim())
    }
    p.stdout.on('readable', () => {
      if (reading) read()
    })
    const exited = exitOf(p).then(() => heard.push('exit'))
    await vi.waitFor(() => expect(p.exitCode).toBe(0), { timeout: 10_000 * SLOW, interval: 10 })
    reading = true
    read()
    await exited
    expect(heard).toEqual(['the last line', 'exit'])
  })
})
