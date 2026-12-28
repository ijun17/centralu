import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommandRunner } from './commands.js'
import { alive, cleanUp, consoleHosts, plantTreeScript, processCounters, settle, treePids } from '../dev-services/process-tree.test-helpers.js'
import type { PtyModule } from './terminal.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { ownProcesses } from '../process.test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'

function fakePty() {
  const instances: {
    kill: ReturnType<typeof vi.fn>
    resize: ReturnType<typeof vi.fn>
    emitData: (d: string) => void
    emitExit: (code: number) => void
  }[] = []
  const mod = {
    pid: undefined as number | undefined,
    spawn(_file: string, args: string[], _opts: Record<string, unknown>) {
      let onData = (_d: string) => {}
      let onExit = (_e: { exitCode: number }) => {}
      const inst = {
        pid: mod.pid,
        args,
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
  return { mod, instances }
}

function stub(svc: CommandRunner, mod: unknown): void {
  ;(svc as unknown as { loadPty: () => unknown }).loadPty = () => mod
}

describe('CommandRunner', () => {
  it('output accumulates in the log, and an exit code is left once it ends', () => {
    const fake = fakePty()
    const frames: unknown[] = []
    const svc = new CommandRunner((f) => frames.push(f))
    stub(svc, fake.mod)

    const r = svc.run('/tmp/p', 'pnpm test')
    fake.instances[0]!.emitData('0 errors\r\n')
    fake.instances[0]!.emitExit(0)

    const log = svc.log('/tmp/p', 'pnpm test')!
    expect(log.history).toBe('0 errors\r\n')
    expect(log.running).toBe(false)
    expect(log.exitCode).toBe(0)
    expect(frames).toContainEqual({ terminalId: r.runId, data: '0 errors\r\n' })
    expect(frames).toContainEqual({ terminalId: r.runId, exitCode: 0 })
  })

  it('rerunning kills the old one, starts fresh, and replaces the log — with a new runId too', () => {
    const fake = fakePty()
    const svc = new CommandRunner(() => {})
    stub(svc, fake.mod)

    const r1 = svc.run('/tmp/p', 'pnpm dev')
    fake.instances[0]!.emitData('old log')
    const r2 = svc.run('/tmp/p', 'pnpm dev')

    expect(fake.instances[0]!.kill).toHaveBeenCalled()
    expect(r2.runId).not.toBe(r1.runId)
    expect(svc.log('/tmp/p', 'pnpm dev')!.history).toBe('')
    fake.instances[0]!.emitData('ghost output')
    expect(svc.log('/tmp/p', 'pnpm dev')!.history).toBe('')
  })

  it('different commands run at the same time — one process per command', () => {
    const fake = fakePty()
    const svc = new CommandRunner(() => {})
    stub(svc, fake.mod)

    svc.run('/tmp/p', 'pnpm dev')
    svc.run('/tmp/p', 'pnpm test')
    expect(fake.instances).toHaveLength(2)
    expect(fake.instances[0]!.kill).not.toHaveBeenCalled()

    const state = svc.state('/tmp/p')
    expect(state.map((s) => s.command).sort()).toEqual(['pnpm dev', 'pnpm test'])
    expect(state.every((s) => s.running)).toBe(true)
  })

  it('stop kills only the process — the log survives (an exit is a result too)', () => {
    const fake = fakePty()
    const svc = new CommandRunner(() => {})
    stub(svc, fake.mod)

    svc.run('/tmp/p', 'pnpm dev')
    fake.instances[0]!.emitData('server up\r\n')
    svc.stop('/tmp/p', 'pnpm dev')
    fake.instances[0]!.emitExit(130)

    const log = svc.log('/tmp/p', 'pnpm dev')!
    expect(log.running).toBe(false)
    expect(log.history).toBe('server up\r\n')
    expect(log.exitCode).toBe(130)
  })

  it('the log of a command that has never run is null — distinct from an empty log', () => {
    const svc = new CommandRunner(() => {})
    stub(svc, fakePty().mod)
    expect(svc.log('/tmp/p', 'pnpm build')).toBeNull()
  })

  it('the same command in a different directory is a separate entry (groundwork for worktrees — the same rule as a terminal)', () => {
    const fake = fakePty()
    const svc = new CommandRunner(() => {})
    stub(svc, fake.mod)
    svc.run('/tmp/a', 'pnpm dev')
    svc.run('/tmp/b', 'pnpm dev')
    expect(fake.instances).toHaveLength(2)
    expect(svc.state('/tmp/a')).toHaveLength(1)
  })

  it("a run goes on under the project's new folder, with its log, and the old folder has none (#3331)", () => {
    const fake = fakePty()
    const svc = new CommandRunner(() => {})
    stub(svc, fake.mod)
    const run = svc.run('/tmp/a', 'pnpm dev')
    svc.run('/tmp/b', 'pnpm dev')
    svc.moveCwd('/tmp/a', '/tmp/moved')
    expect(svc.log('/tmp/moved', 'pnpm dev')).toMatchObject({ runId: run.runId, running: true })
    expect(svc.state('/tmp/moved')).toHaveLength(1)
    expect(svc.log('/tmp/a', 'pnpm dev')).toBeNull()
    expect(svc.state('/tmp/b')).toHaveLength(1)
    expect(fake.instances[0]!.kill).not.toHaveBeenCalled()
  })
})

describe.skipIf(process.platform === 'win32')('CommandRunner — tree kill', () => {
  const spawned: number[] = []
  const livePid = (): number => {
    const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
    child.unref()
    spawned.push(child.pid!)
    return child.pid!
  }
  afterEach(() => {
    for (const pid of spawned.splice(0)) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    }
  })

  it('stop sends SIGTERM to the process group, and SIGKILL if it is still alive after the grace period', () => {
    vi.useFakeTimers()
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      const fake = fakePty()
      const pid = livePid()
      fake.mod.pid = pid
      const svc = new CommandRunner(() => {})
      stub(svc, fake.mod)

      svc.run('/tmp/p', 'pnpm dev')
      svc.stop('/tmp/p', 'pnpm dev')
      expect(killSpy).toHaveBeenCalledWith(-pid, 'SIGTERM')
      expect(fake.instances[0]!.kill).not.toHaveBeenCalled()

      vi.advanceTimersByTime(3000)
      expect(killSpy).toHaveBeenCalledWith(-pid, 'SIGKILL')
    } finally {
      killSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('no SIGKILL if it dies within the grace period — a polite exit is honored', () => {
    vi.useFakeTimers()
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      const fake = fakePty()
      const pid = livePid()
      fake.mod.pid = pid
      const svc = new CommandRunner(() => {})
      stub(svc, fake.mod)

      svc.run('/tmp/p', 'pnpm dev')
      svc.stop('/tmp/p', 'pnpm dev')
      fake.instances[0]!.emitExit(143)
      vi.advanceTimersByTime(3000)
      expect(killSpy).not.toHaveBeenCalledWith(-pid, 'SIGKILL')
    } finally {
      killSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('an app shutdown (disposeAll) sends SIGKILL to the group immediately — there is no process to wait a grace period for', () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      const fake = fakePty()
      const pid = livePid()
      fake.mod.pid = pid
      const svc = new CommandRunner(() => {})
      stub(svc, fake.mod)

      svc.run('/tmp/p', 'pnpm dev')
      svc.disposeAll()
      expect(killSpy).toHaveBeenCalledWith(-pid, 'SIGKILL')
    } finally {
      killSpy.mockRestore()
    }
  })

  it('falls back to pty.kill as before when there is no pid (a fake pty, win32)', () => {
    const fake = fakePty()
    const svc = new CommandRunner(() => {})
    stub(svc, fake.mod)

    svc.run('/tmp/p', 'pnpm dev')
    svc.stop('/tmp/p', 'pnpm dev')
    expect(fake.instances[0]!.kill).toHaveBeenCalledWith('SIGTERM')
  })
})

describe.runIf(process.platform === 'win32')('CommandRunner — the whole tree on Windows (#849)', () => {
  const ptyModule = createRequire(import.meta.url)('node-pty') as PtyModule
  let dir = ''
  let pids: number[] = []
  afterEach(async (test) => {
    await cleanUp(pids, test)
    pids = []
  })

  async function runTree(): Promise<{ svc: CommandRunner; command: string; ended: () => boolean }> {
    dir = mkdtempSync(join(tmpdir(), 'cc-cmd-tree-'))
    const pidFile = join(dir, 'pids')
    const shells: number[] = []
    const recording: PtyModule = {
      spawn: (file, args, opts) => {
        const pty = ptyModule.spawn(file, args, opts)
        if (pty.pid) shells.push(pty.pid)
        return pty
      },
    }
    let ended = false
    const svc = new CommandRunner((f) => {
      if (f.exitCode !== undefined) ended = true
    }, recording)
    const command = `"${process.execPath}" "${plantTreeScript(dir)}" "${pidFile}" 2`
    svc.run(dir, command)
    expect(shells).toHaveLength(1)
    const tree = await settle(() => treePids(pidFile), (p) => p.length === 3, 30_000)
    pids = [shells[0]!, ...tree]
    expect(tree).toHaveLength(3)
    expect(pids.every(alive)).toBe(true)
    return { svc, command, ended: () => ended }
  }

  it('Stop ends cmd.exe, the command and everything it started outside its job', async () => {
    const r = await runTree()
    r.svc.stop(dir, r.command)
    expect(await settle(() => pids.filter(alive), (left) => left.length === 0, 15_000)).toEqual([])
    expect(await settle(r.ended, (x) => x, 10_000)).toBe(true)
    expect(r.svc.log(dir, r.command)!.running).toBe(false)
  }, 60_000 * SLOW)

  it('an app shutdown (disposeAll) ends the whole tree too', async () => {
    const r = await runTree()
    r.svc.disposeAll()
    expect(await settle(() => pids.filter(alive), (left) => left.length === 0, 15_000)).toEqual([])
    expect(await settle(r.ended, (x) => x, 10_000)).toBe(true)
  }, 60_000 * SLOW)

  it('runs that ended, stopped or on their own, leave no threads, handles or memory behind in the host', async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-cmd-leak-')))
    let ended = 0
    const svc = new CommandRunner((f) => {
      if (f.exitCode !== undefined) ended++
    }, ptyModule)
    const long = (i: number) => `ping -n 60 127.0.0.1 >nul & rem ${i}`
    const round = async (n: number) => {
      ended = 0
      for (let i = 0; i < n; i++) svc.run(dir, i % 2 ? `echo run ${i}` : long(i))
      expect(await settle(() => ended, (x) => x >= Math.floor(n / 2), 30_000)).toBeGreaterThanOrEqual(Math.floor(n / 2))
      for (let i = 0; i < n; i += 2) svc.stop(dir, long(i))
      expect(await settle(() => ended, (x) => x === n, 30_000)).toBe(n)
    }
    await round(2)
    const before = processCounters()
    const n = 10
    await round(n)
    const grew = () => {
      const now = processCounters()
      return { threads: now.threads - before.threads, handles: now.handles - before.handles, privateMb: now.privateMb - before.privateMb }
    }
    const left = await settle(grew, (g) => g.threads <= 2 && g.handles <= n * 5 && g.privateMb <= n * 4, 20_000)
    expect({ threads: left.threads <= 2, handles: left.handles <= n * 5, privateMb: left.privateMb <= n * 4 }, `grew by ${JSON.stringify(left)}`).toEqual({ threads: true, handles: true, privateMb: true })
  }, 120_000 * SLOW)

  it('a command that ends on its own takes its console host with it', async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-cmd-conhost-')))
    const before = consoleHosts()
    let ended = false
    const svc = new CommandRunner((f) => {
      if (f.exitCode !== undefined) ended = true
    }, ptyModule)
    const command = 'ping -n 4 127.0.0.1 >nul && echo done'
    svc.run(dir, command)
    const started = consoleHosts().filter((pid) => !before.includes(pid))
    expect(started).toHaveLength(1)
    expect(await settle(() => ended, (x) => x, 30_000)).toBe(true)
    expect(svc.log(dir, command)!.history).toContain('done')
    expect(await settle(() => started.filter(alive), (left) => left.length === 0, 20_000)).toEqual([])
  }, 90_000 * SLOW)

  it('Stop leaves no late kill by pid and no console-list agent behind (#857)', async () => {
    const childProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
    const fork = vi.spyOn(childProcess, 'fork')
    const kills: number[] = []
    const realKill = process.kill.bind(process)
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (signal !== 0) kills.push(pid)
      return realKill(pid, signal)
    })
    try {
      const r = await runTree()
      const shell = pids[0]!
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
      r.svc.stop(dir, r.command)
      expect(await settle(() => pids.filter(alive), (left) => left.length === 0, 15_000)).toEqual([])
      expect(await settle(r.ended, (x) => x, 10_000)).toBe(true)
      await vi.advanceTimersByTimeAsync(7_000)
      expect({ forks: fork.mock.calls.map((c) => String(c[0])), lateKills: kills.filter((pid) => pid === shell) }).toEqual({ forks: [], lateKills: [] })
    } finally {
      vi.useRealTimers()
      fork.mockRestore()
      kill.mockRestore()
    }
  }, 90_000 * SLOW)
})

const own = ownProcesses()
const started: ChildProcess[] = []
let removeDir = ''

const realProcesses: PtyModule = {
  spawn() {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true })
    started.push(child)
    return {
      pid: child.pid,
      onData: () => {},
      onExit: (cb) => void child.once('exit', (code) => cb({ exitCode: code ?? 0 })),
      write: () => {},
      resize: () => {},
      kill: (signal) => void child.kill(signal as NodeJS.Signals | undefined),
    }
  },
}

const deafProcesses: PtyModule = {
  spawn: () => ({ onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} }),
}

async function project(ptys: PtyModule) {
  removeDir = realpathSync(mkdtempSync(join(tmpdir(), 'cc-cmd-remove-')))
  const adapters = new Map<ToolName, AgentAdapter>()
  const rpc = createRpcHandler(testHost(new Store(), adapters, () => {}), adapters, { commands: new CommandRunner(() => {}, ptys) })
  const { id } = (await rpc('projects.add', { path: removeDir })) as { id: string }
  const saved = [{ command: 'pnpm dev' }, { command: 'pnpm test' }]
  await rpc('projects.setCommands', { projectId: id, commands: saved })
  await rpc('commands.run', { projectId: id, command: 'pnpm dev' })
  const running = async () => ((await rpc('commands.state', { projectId: id })) as { runs: { command: string; running: boolean }[] }).runs
  const list = async () => ((await rpc('projects.list', {})) as { id: string; commands: unknown[] }[]).find((p) => p.id === id)!.commands
  return { rpc, id, running, list }
}

describe('removing a saved command while it runs (#2472)', () => {
  afterEach(async () => {
    await own.endAfter(started.map((c) => c.pid ?? 0), 500)
    started.length = 0
    vi.useRealTimers()
    if (removeDir) await removeTree(removeDir)
    removeDir = ''
  })

  it('stops it, and answers once the process has ended; a command that stays, renamed or moved, keeps running', async () => {
    const p = await project(realProcesses)
    await p.rpc('commands.run', { projectId: p.id, command: 'pnpm test' })
    const [dev, test] = started.map((c) => c.pid!)
    await p.rpc('projects.setCommands', { projectId: p.id, commands: [{ command: ' pnpm test ', label: 'Tests' }, { command: 'pnpm dev' }] })
    expect([own.alive(dev!), own.alive(test!)]).toEqual([true, true])

    await expect(p.rpc('projects.setCommands', { projectId: p.id, commands: [{ command: 'pnpm test' }] })).resolves.toEqual([{ command: 'pnpm test' }])

    expect([own.alive(dev!), own.alive(test!)]).toEqual([false, true])
    expect(await p.running()).toEqual([
      expect.objectContaining({ command: 'pnpm dev', running: false }),
      expect.objectContaining({ command: 'pnpm test', running: true }),
    ])
    expect(await p.list()).toEqual([{ command: 'pnpm test' }])
  }, 30_000 * SLOW)

  it('keeps the command on the list, and says why, when the stop does not end it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const p = await project(deafProcesses)

    const removing = p.rpc('projects.setCommands', { projectId: p.id, commands: [{ command: 'pnpm test' }] })
    const said = expect(removing).rejects.toThrow('pnpm dev did not stop, so it stays on the list')
    await vi.advanceTimersByTimeAsync(60_000)
    await said

    expect(await p.list()).toEqual([{ command: 'pnpm dev' }, { command: 'pnpm test' }])
    expect(await p.running()).toEqual([expect.objectContaining({ command: 'pnpm dev', running: true })])
  })
})
