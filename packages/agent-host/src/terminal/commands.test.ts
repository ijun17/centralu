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

/**
 * The contract for the frequently used command runner (#60):
 *   - one, the most recent run per command (running again kills the old one and starts fresh, replacing the log)
 *   - different commands run at the same time
 *   - once it ends, a log with an exit code is left (no distinction between one-shot and long-running)
 */

function fakePty() {
  const instances: {
    kill: ReturnType<typeof vi.fn>
    resize: ReturnType<typeof vi.fn>
    emitData: (d: string) => void
    emitExit: (code: number) => void
  }[] = []
  const mod = {
    /** Giving a real pid brings the group-kill path to life — only ever do this in a test that has mocked process.kill */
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
    // The dying old process's last output does not mix into the new log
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
})

/**
 * The bug where Stop did not actually work (dogfooding, 2026-09-07): node-pty's kill() sends a
 * signal to only one pty child pid, but a command is launched via `zsh -lc`, so the real server was
 * a tree underneath it.
 * The contract: given a pid, SIGTERM goes to the process **group** (-pid); if it has not died
 * within the grace period, SIGKILL follows.
 */
// Process groups and signals: not on Windows, which ends the tree with taskkill (the real-pty block after this one)
describe.skipIf(process.platform === 'win32')('CommandRunner — tree kill', () => {
  /*
   * The pid has to be **genuinely alive.** killTree walks the tree with ps, and if ps was read but
   * that pid is missing from it, it is treated as "already dead" and nothing is fired at all (the
   * rule against hitting a recycled pid). A made-up pid would trip that rule and leave nothing here
   * to actually verify.
   *
   * Launched detached so it gets **its own process group** — if it stayed in our own group,
   * killTree would see it as "itself" and skip it.
   */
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
        process.kill(-pid, 'SIGKILL') // actually cleans it up (the process.kill mock has already been restored by this point)
      } catch {
        // already gone
      }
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
      // this never fell back to a single-pid kill — the group is the target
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
      fake.instances[0]!.emitExit(143) // died after receiving SIGTERM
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

/**
 * Stop on Windows (#849), with the real pty (ConPTY) and the real cmd.exe a command runs under. The command ignores the
 * hang-up its closing console sends, and starts two processes below it that are outside every job and have no console
 * (`plantTreeScript`), as a dev server started by a script runner is: closing the pty never reaches those two, and
 * only `taskkill /T` does.
 */
describe.runIf(process.platform === 'win32')('CommandRunner — the whole tree on Windows (#849)', () => {
  const ptyModule = createRequire(import.meta.url)('node-pty') as PtyModule
  let dir = ''
  let pids: number[] = []
  afterEach(async (test) => {
    await cleanUp(pids, test)
    pids = []
  })

  /** Runs the tree as a project command; returns the runner, the pids of cmd.exe and the tree, and whether the run has ended */
  async function runTree(): Promise<{ svc: CommandRunner; command: string; ended: () => boolean }> {
    dir = mkdtempSync(join(tmpdir(), 'cc-cmd-tree-'))
    const pidFile = join(dir, 'pids')
    const shells: number[] = []
    // The real node-pty, with the pid of each cmd.exe it starts noted down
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
    /*
     * And the pty has reported its end, as the Stop test waits for. Until then its console host still has the
     * folder as its working directory, and removing the folder failed with EBUSY on windows-2022 after 21 s of
     * rmSync's retries (#845). The slot still reports the exit after disposeAll (PtySlot.kill leaves the handle).
     */
    expect(await settle(r.ended, (x) => x, 10_000)).toBe(true)
  }, 60_000 * SLOW)

  /*
   * #849: node-pty frees nothing of a Windows pty that has ended. Every one kept a worker thread, its pipes (17 handles)
   * and 21 MB of private memory in the host until it exited, stopped by taskkill or ended on its own (measured with 20
   * per round). The slot lets go of them when the pty ends (`releaseEnded`). Ten runs, half of each kind, against a
   * baseline taken after one warm-up round: what node-pty loads once is not counted.
   */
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
      // Every long one is running (its pty has printed nothing yet, so wait on the short ones' exits)
      expect(await settle(() => ended, (x) => x >= Math.floor(n / 2), 30_000)).toBeGreaterThanOrEqual(Math.floor(n / 2))
      for (let i = 0; i < n; i += 2) svc.stop(dir, long(i))
      expect(await settle(() => ended, (x) => x === n, 30_000)).toBe(n)
    }
    await round(2)
    const before = processCounters()
    const n = 10
    await round(n)
    // The worker threads end asynchronously: wait until the counts are back, or the bound runs out and the check names them
    const grew = () => {
      const now = processCounters()
      return { threads: now.threads - before.threads, handles: now.handles - before.handles, privateMb: now.privateMb - before.privateMb }
    }
    const left = await settle(grew, (g) => g.threads <= 2 && g.handles <= n * 5 && g.privateMb <= n * 4, 20_000)
    // Before the fix, measured on Windows 11: +10 threads, +110 handles, +121 MB
    expect({ threads: left.threads <= 2, handles: left.handles <= n * 5, privateMb: left.privateMb <= n * 4 }, `grew by ${JSON.stringify(left)}`).toEqual({ threads: true, handles: true, privateMb: true })
  }, 120_000 * SLOW)

  /*
   * #849: with the ConPTY of Windows, every command left its console host (`conhost.exe`, ~7 MB) running until the host
   * exited, also one that ended on its own: node-pty never closes a pseudoconsole whose shell has ended.
   */
  it('a command that ends on its own takes its console host with it', async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-cmd-conhost-')))
    const before = consoleHosts()
    let ended = false
    const svc = new CommandRunner((f) => {
      if (f.exitCode !== undefined) ended = true
    }, ptyModule)
    // Long enough to see its console host while it runs
    const command = 'ping -n 4 127.0.0.1 >nul && echo done'
    svc.run(dir, command)
    const started = consoleHosts().filter((pid) => !before.includes(pid))
    expect(started).toHaveLength(1)
    expect(await settle(() => ended, (x) => x, 30_000)).toBe(true)
    expect(svc.log(dir, command)!.history).toContain('done')
    expect(await settle(() => started.filter(alive), (left) => left.length === 0, 20_000)).toEqual([])
  }, 90_000 * SLOW)

  /*
   * #857. node-pty's own Windows kill(), after our taskkill had ended the tree, forked an agent to list the gone shell's
   * console ("AttachConsole failed" on the host's stderr) and 5 s later process.kill()ed the shell's pid, which Windows
   * may have given to another process by then. Both are watched for well past those 5 s.
   */
  it('Stop leaves no late kill by pid and no console-list agent behind (#857)', async () => {
    // node-pty forks through the CommonJS module object, so the spy goes there; it still forks
    const childProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
    const fork = vi.spyOn(childProcess, 'fork')
    const kills: number[] = []
    const realKill = process.kill.bind(process)
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      // Signal 0 only asks whether a pid is alive (this test's own `alive`)
      if (signal !== 0) kills.push(pid)
      return realKill(pid, signal)
    })
    try {
      const r = await runTree()
      const shell = pids[0]!
      // The grace's and node-pty's timers are set by the stop: the clock runs, and is then moved past both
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

/**
 * A saved command removed while it runs is stopped first (#2472): its row holds the only
 * Stop on screen, so a run that outlived its row could not be stopped until the app quit. Through the RPC door the
 * window knocks on, with a real process standing in for the pty's shell: it leads a group of its own as node-pty's
 * does, so the stop is the same tree stop a run gets.
 */

const own = ownProcesses()
const started: ChildProcess[] = []
let removeDir = ''

/** Each run is a real Node process that idles until it is ended */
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

/** A run that no stop ends */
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
