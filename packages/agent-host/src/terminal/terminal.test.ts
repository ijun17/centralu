import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alive as isAlive, cleanUp, consoleHosts, plantTreeScript, settle, treePids } from '../dev-services/process-tree.test-helpers.js'
import { TerminalService, commandShell, interactiveShell, shellPath, type PtyModule } from './terminal.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { releaseEnded, spawnPty } from './pty-slot.js'
import { ownProcesses, pidIn } from '../process.test-helpers.js'
import { useWarmProcessTable } from '../os/process-table.test-helpers.js'
import { KILL_GRACE_MS } from '../os/kill-tree.js'

useWarmProcessTable()

const tmp = () => mkdtempSync(join(tmpdir(), 'cc-term-'))

function fakePty() {
  const spawned: { cwd: string; cols: number; rows: number }[] = []
  const instances: {
    write: ReturnType<typeof vi.fn>
    resize: ReturnType<typeof vi.fn>
    kill: ReturnType<typeof vi.fn>
    emitData: (d: string) => void
    emitExit: (code: number) => void
  }[] = []
  const mod = {
    spawn(_file: string, _args: string[], opts: Record<string, unknown>) {
      spawned.push({ cwd: opts.cwd as string, cols: opts.cols as number, rows: opts.rows as number })
      let onData = (_d: string) => {}
      let onExit = (_e: { exitCode: number }) => {}
      const inst = {
        write: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
        emitData: (d: string) => onData(d),
        emitExit: (code: number) => onExit({ exitCode: code }),
        onData: (cb: (d: string) => void) => (onData = cb),
        onExit: (cb: (e: { exitCode: number }) => void) => (onExit = cb),
      }
      instances.push(inst)
      return inst
    },
  }
  return { mod, spawned, instances }
}

describe('a terminal is grouped by cwd', () => {
  it('the list belongs to the directory — it stays the same across a session switch', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const cwd = tmp()
    const a = svc.create(cwd, 80, 24)
    expect(svc.list(cwd).map((t) => t.id)).toEqual([a.id])
    expect(fake.spawned).toHaveLength(1)
  })

  it('a different directory means a different list (groundwork for git worktree sessions)', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const one = tmp()
    const two = tmp()
    svc.create(one, 80, 24)
    svc.create(two, 80, 24)

    expect(svc.list(one)).toHaveLength(1)
    expect(svc.list(two)).toHaveLength(1)
    expect(svc.list(one)[0]!.id).not.toBe(svc.list(two)[0]!.id)
  })

  it('querying again returns the output so far (an empty screen is not a real terminal)', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const cwd = tmp()
    svc.create(cwd, 80, 24)
    fake.instances[0]!.emitData('$ pnpm test\r\n254 passed\r\n')

    expect(svc.list(cwd)[0]!.history()).toContain('254 passed')
  })

  it('matches the size of whoever attaches', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const h = svc.create(tmp(), 80, 24)
    svc.resize(h.id, 120, 40)
    expect(fake.instances[0]!.resize).toHaveBeenCalledWith(120, 40)
  })
})

describe('multiple terminals', () => {
  it("go on under the project's new folder, and a restarted one starts there (#3331)", () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)
    const ids = [svc.create('/tmp/a', 80, 24).id, svc.create('/tmp/a', 80, 24).id]
    svc.moveCwd('/tmp/none', '/tmp/moved')
    svc.moveCwd('/tmp/a', '/tmp/moved')
    expect(svc.list('/tmp/moved').map((t) => t.id)).toEqual(ids)
    expect(svc.list('/tmp/a')).toEqual([])
    expect(fake.instances[0]!.kill).not.toHaveBeenCalled()
    svc.restart(ids[0]!, 80, 24)
    expect(fake.spawned.at(-1)!.cwd).toBe('/tmp/moved')
    svc.close(ids[1]!)
    expect(svc.list('/tmp/moved')).toHaveLength(1)
  })

  it('opens several in one directory and names them in order', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const cwd = tmp()
    svc.create(cwd, 80, 24)
    svc.create(cwd, 80, 24)
    svc.create(cwd, 80, 24)

    expect(svc.list(cwd).map((t) => t.title)).toEqual(['Terminal 1', 'Terminal 2', 'Terminal 3'])
    expect(fake.spawned).toHaveLength(3)
  })

  it('closing one kills its shell and renumbers the rest', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const cwd = tmp()
    svc.create(cwd, 80, 24)
    const second = svc.create(cwd, 80, 24)
    svc.create(cwd, 80, 24)

    svc.close(second.id)

    expect(fake.instances[1]!.kill).toHaveBeenCalled()
    expect(svc.list(cwd).map((t) => t.title)).toEqual(['Terminal 1', 'Terminal 2'])
    expect(svc.list(cwd).map((t) => t.id)).not.toContain(second.id)
  })

  it.skipIf(process.platform === 'win32')('closing one also ends a server started from its shell that ignores the hang-up', async () => {
    const dir = tmp()
    const pidFile = join(dir, 'server.pid')
    const script = [
      "const { spawn } = require('node:child_process')",
      "const server = spawn(process.execPath, ['-e', \"process.on('SIGHUP', () => {}); console.log('up'); setInterval(() => {}, 1000)\"], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })",
      `server.stdout.once('data', () => { require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(server.pid)); server.stdout.destroy() })`,
      "process.on('SIGTERM', () => {})",
      'setInterval(() => {}, 1000)',
    ].join('\n')
    const shells: ChildProcess[] = []
    const mod = {
      spawn() {
        const shell = spawn(process.execPath, ['-e', script], { stdio: 'ignore', detached: true })
        shells.push(shell)
        return {
          pid: shell.pid,
          onData: () => {},
          onExit: (cb: (e: { exitCode: number }) => void) => void shell.once('exit', (code) => cb({ exitCode: code ?? 0 })),
          write: () => {},
          resize: () => {},
          kill: (signal = 'SIGHUP') => void shell.kill(signal as NodeJS.Signals),
        }
      },
    }
    const svc = new TerminalService(() => {})
    stubPty(svc, mod)
    const t = svc.create(dir, 80, 24)
    const server = await pidIn(pidFile, 5_000)
    const own = ownProcesses()
    try {
      svc.close(t.id)
      await eventually(() => !own.alive(shells[0]!.pid!) && !own.alive(server))
    } finally {
      shells[0]!.kill('SIGKILL')
      own.end([server])
    }
  }, 30_000 * SLOW)

  it.runIf(process.platform === 'win32')('on Windows, closing one ends its shell, a server started from it and what that server started', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-term-tree-'))
    const pidFile = join(dir, 'pids')
    const ptyModule = createRequire(import.meta.url)('node-pty') as PtyModule
    const shells: number[] = []
    const recording: PtyModule = {
      spawn: (file, args, opts) => {
        const pty = ptyModule.spawn(file, args, opts)
        if (pty.pid) shells.push(pty.pid)
        return pty
      },
    }
    const svc = new TerminalService(() => {}, recording)
    let pids: number[] = []
    onTestFinished(async (test) => {
      svc.disposeAll()
      await cleanUp([...new Set([...pids, ...treePids(pidFile)])], test)
    })
    const t = svc.create(dir, 120, 30)
    expect(shells).toHaveLength(1)
    pids = [...shells]
    await settle(() => t.history(), (h) => /PS .*>/.test(h), 60_000)
    svc.input(t.id, `& '${process.execPath}' '${plantTreeScript(dir)}' '${pidFile}' 2\r`)
    const tree = await settle(() => treePids(pidFile), (p) => p.length === 3, 30_000)
    pids = [shells[0]!, ...tree]
    expect(tree).toHaveLength(3)
    expect(pids.every(isAlive)).toBe(true)

    svc.close(t.id)
    expect(await settle(() => pids.filter(isAlive), (left) => left.length === 0, 15_000)).toEqual([])
  }, 120_000 * SLOW)

  it.runIf(process.platform === 'win32')('on Windows, closing one ends the console host it started', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-term-conhost-')))
    const ptyModule = createRequire(import.meta.url)('node-pty') as PtyModule
    const before = consoleHosts()
    let started: number[] = []
    const svc = new TerminalService(() => {}, ptyModule)
    const t = svc.create(dir, 120, 30)
    await settle(() => t.history(), (h) => /PS .*>/.test(h), 60_000)
    started = consoleHosts().filter((pid) => !before.includes(pid))
    expect(started).toHaveLength(1)

    svc.close(t.id)
    expect(await settle(() => started.filter(isAlive), (left) => left.length === 0, 20_000)).toEqual([])
  }, 120_000 * SLOW)

  it('closing the last one leaves the list empty', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)

    const cwd = tmp()
    const only = svc.create(cwd, 80, 24)
    svc.close(only.id)
    expect(svc.list(cwd)).toEqual([])
  })
})

describe('a shell that is a real process', () => {
  const READY = "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"

  async function realShell(script: string): Promise<{ svc: TerminalService; terminalId: string; kill: ReturnType<typeof vi.fn>; ended: Promise<void> }> {
    const shell = spawn(process.execPath, ['-e', `${script}; ${READY}`], { stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform !== 'win32', windowsHide: true })
    onTestFinished(() => void shell.kill('SIGKILL'))
    const ended = new Promise<void>((resolve) => shell.once('exit', () => resolve()))
    await new Promise<void>((resolve) => shell.stdout.once('data', () => resolve()))
    const kill = vi.fn()
    const mod: PtyModule = { spawn: () => ({ pid: shell.pid, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill }) }
    const svc = new TerminalService(() => {}, mod)
    const { id } = svc.create(tmp(), 80, 24)
    return { svc, terminalId: id, kill, ended }
  }

  it.runIf(process.platform === 'win32')('on Windows, closing one leaves its shell to the stop of its tree, and sends the pty nothing of its own', async () => {
    const { svc, terminalId, kill, ended } = await realShell('')
    svc.close(terminalId)
    expect(kill).not.toHaveBeenCalled()
    await ended
    expect(kill).not.toHaveBeenCalled()
  }, 30_000 * SLOW)

  it('quitting (disposeAll) ends a shell that ignores the hang-up and TERM before a grace period could pass', async () => {
    const { svc, ended } = await realShell("process.on('SIGHUP', () => {}); process.on('SIGTERM', () => {})")
    svc.disposeAll()
    const endedInTime = await Promise.race([ended.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), KILL_GRACE_MS))])
    expect(endedInTime).toBe(true)
  }, 30_000 * SLOW)
})

describe('when a shell ends or fails to launch', () => {
  it('reports the exit and can relaunch with the history kept', () => {
    const fake = fakePty()
    const seen: { terminalId: string; exitCode?: number | null }[] = []
    const svc = new TerminalService((e) => seen.push(e))
    stubPty(svc, fake.mod)

    const cwd = tmp()
    const h = svc.create(cwd, 80, 24)
    fake.instances[0]!.emitData('traces of earlier work\r\n')
    fake.instances[0]!.emitExit(0)

    expect(seen.some((e) => e.exitCode === 0)).toBe(true)

    const again = svc.restart(h.id, 80, 24)!
    expect(again.alive).toBe(true)
    expect(again.history()).toContain('traces of earlier work')
    expect(fake.spawned).toHaveLength(2)
  })

  it('a late exit from the old shell does not overwrite the new shell', () => {
    const fake = fakePty()
    const seen: { terminalId: string; data?: string; exitCode?: number | null }[] = []
    const svc = new TerminalService((e) => seen.push(e))
    stubPty(svc, fake.mod)

    const cwd = tmp()
    const h = svc.create(cwd, 80, 24)
    svc.restart(h.id, 80, 24)
    expect(fake.instances[0]!.kill).toHaveBeenCalled()

    fake.instances[0]!.emitExit(0)

    expect(svc.list(cwd)[0]!.alive).toBe(true)
    expect(seen.some((e) => e.exitCode !== undefined)).toBe(false)

    fake.instances[0]!.emitData('dying words')
    expect(svc.list(cwd)[0]!.history()).not.toContain('dying words')

    fake.instances[1]!.emitExit(1)
    expect(svc.list(cwd)[0]!.alive).toBe(false)
    expect(seen.some((e) => e.exitCode === 1)).toBe(true)
  })

  it('never fails silently when the shell cannot launch, and leaves the reason on screen', () => {
    const seen: { terminalId: string; data?: string }[] = []
    const svc = new TerminalService((e) => seen.push(e))
    stubPty(svc, {
      spawn() {
        throw new Error('posix_spawnp failed')
      },
    })

    const h = svc.create(tmp(), 80, 24)
    expect(h.alive).toBe(false)
    expect(h.history()).toContain('posix_spawnp failed')
    expect(seen.some((e) => e.data?.includes('posix_spawnp failed'))).toBe(true)
  })

  it.runIf(process.platform === 'win32')("says why it does not open in a folder whose name Windows shortens to its neighbour's", () => {
    const seen: { terminalId: string; data?: string; exitCode?: number | null }[] = []
    const svc = new TerminalService((e) => seen.push(e))
    const { mod, spawned } = fakePty()
    stubPty(svc, mod)
    const h = svc.create(join(tmp(), 'sub.'), 80, 24)
    expect(h.alive).toBe(false)
    expect(h.history()).toContain('Windows ignores the dot or space at the end of "sub."')
    expect(seen.at(-1)).toEqual({ terminalId: h.id, exitCode: null })
    expect(spawned).toEqual([])
  })

  it('says so on screen and ends the stream when node-pty itself does not load', () => {
    const seen: { terminalId: string; data?: string; exitCode?: number | null }[] = []
    const svc = new TerminalService((e) => seen.push(e))
    ;(svc as unknown as { loadPty: () => unknown }).loadPty = () => {
      throw new Error('Cannot find module node-pty')
    }
    const h = svc.create(tmp(), 80, 24)
    expect(h.alive).toBe(false)
    expect(h.history()).toContain('Could not open terminal: Cannot find module node-pty')
    expect(seen).toEqual([
      { terminalId: h.id, data: expect.stringContaining('Could not open terminal: Cannot find module node-pty') },
      { terminalId: h.id, exitCode: null },
    ])
  })
})

describe('shell selection', () => {
  it.skipIf(process.platform === 'win32')('picks the shell the user actually uses (so their aliases and prompt show up as-is)', () => {
    expect(shellPath()).toMatch(/\/(zsh|bash|sh|fish)$/)
  })

  it.runIf(process.platform === 'win32')('on Windows a tab runs a PowerShell that exists on this machine', () => {
    const shell = interactiveShell()
    expect(shell.file).toMatch(/\\(pwsh|powershell)\.exe$/i)
    expect(existsSync(shell.file)).toBe(true)
  })

  it('a terminal tab runs the login shell with -l off Windows', () => {
    expect(interactiveShell('darwin')).toEqual({ file: shellPath(), args: ['-l'] })
  })

  it('on Windows a tab runs PowerShell 7 when it is installed, with no -l', () => {
    const shell = interactiveShell('win32', {}, (name) => (name === 'pwsh' ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' : null))
    expect(shell).toEqual({ file: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-NoLogo'] })
  })

  it('on Windows without PowerShell 7, the Windows PowerShell under the system folder', () => {
    const shell = interactiveShell('win32', { SystemRoot: 'C:\\Windows' }, () => null)
    expect(shell).toEqual({ file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: ['-NoLogo'] })
    expect(shell.args).not.toContain('-l')
  })

  it('on Windows never starts a shell from a relative SystemRoot or ComSpec', () => {
    expect(interactiveShell('win32', { SystemRoot: 'Windows' }, () => null).file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(commandShell('npm test', 'win32', { ComSpec: 'cmd.exe', SystemRoot: '' }).file).toBe('C:\\Windows\\System32\\cmd.exe')
  })

  it('a project command runs under the login shell off Windows, and cmd.exe on Windows', () => {
    expect(commandShell('npm run dev', 'linux')).toEqual({ file: shellPath(), args: ['-lc', 'npm run dev'] })
    expect(commandShell('npm run dev -- --port 3000', 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: '/d /s /c "npm run dev -- --port 3000"',
    })
  })

  it("on Windows a pty runs on the ConPTY node-pty ships, and on Windows' own when that one cannot load", () => {
    const asked: Record<string, unknown>[] = []
    const mod = (fail: string | null): PtyModule => ({
      spawn: (_file, _args, opts) => {
        asked.push(opts)
        if (fail && opts.useConptyDll) throw new Error(fail)
        return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }
      },
    })
    const launch = { file: 'C:\\Windows\\System32\\cmd.exe', args: '/d /s /c "echo"' }
    const opts = { cwd: 'C:\\p' }
    spawnPty(mod(null), launch, opts, false)
    spawnPty(mod(null), launch, opts, true)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      spawnPty(mod('Cannot find conpty.dll at C:\\host\\conpty\\conpty.dll'), launch, opts, true)
      expect(error).toHaveBeenCalledOnce()
    } finally {
      error.mockRestore()
    }
    expect(asked).toEqual([opts, { ...opts, useConptyDll: true }, { ...opts, useConptyDll: true }, opts])
    expect(() => spawnPty(mod('File not found: '), launch, {}, true)).toThrow('File not found')
  })

  it("lets go of an ended Windows pty's pipes and output thread, and never throws over node-pty's internals", () => {
    const freed: string[] = []
    const internals = {
      _inSocket: { destroy: () => void freed.push('in') },
      _outSocket: { destroy: () => void freed.push('out') },
      _conoutSocketWorker: { _worker: { terminate: () => (freed.push('worker'), Promise.resolve(1)) } },
    }
    const pty = { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }
    releaseEnded({ ...pty, _agent: internals } as never)
    expect(freed).toEqual(['in', 'out', 'worker'])

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      releaseEnded(pty)
      expect(error).not.toHaveBeenCalled()
      class WindowsTerminal {}
      expect(() => releaseEnded(Object.assign(new WindowsTerminal(), pty))).not.toThrow()
      expect(() => releaseEnded({ ...pty, _agent: { _inSocket: { destroy: () => { throw new Error('gone') } } } } as never)).not.toThrow()
      expect(error).toHaveBeenCalledOnce()
    } finally {
      error.mockRestore()
    }
  })
})

function stubPty(svc: TerminalService, mod: unknown): void {
  ;(svc as unknown as { loadPty: () => unknown }).loadPty = () => mod
}

describe('open speed', () => {
  it('opening several in a row does not repeat the shell probe', () => {
    const fake = fakePty()
    const svc = new TerminalService(() => {})
    stubPty(svc, fake.mod)
    const cwd = tmp()

    const started = process.hrtime.bigint()
    svc.create(cwd, 80, 24)
    svc.create(cwd, 80, 24)
    svc.create(cwd, 80, 24)
    const ms = Number(process.hrtime.bigint() - started) / 1e6

    expect(fake.spawned).toHaveLength(3)
    expect(ms).toBeLessThan(1500)
  })
})
