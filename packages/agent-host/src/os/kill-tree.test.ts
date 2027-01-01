import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STOP_LIST_MS, STOP_READS_MS } from './stop-bounds.js'
import { CLOCK_TICK_MS, groupsChanged, taskkillTree, type WinProcRow, collectAllOrphansWindows, collectOrphansWindows, killTargets, leftoverOs, ownGroupPids, killTree, notedGroups, orphansOf, parsePs, parseWinProcs, pidAlive, stopGroup, stopTree, stopTreeWindows, stopTreesWindows, stopsSettled, survivorTargets, type KillOs } from './kill-tree.js'
import type { TableReader } from './process-table.js'
import { useOwnPidNoInventedRowHas } from './own-pid.test-helpers.js'
import { alive as isAlive, cleanUp, plantTreeScript, settle, treePids } from '../dev-services/process-tree.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { alive, withZombie } from '../process.test-helpers.js'

describe('pidAlive', () => {
  it.skipIf(process.platform !== 'linux')('counts a process that ended but is not yet reaped as gone, though kill(pid, 0) still finds it', () =>
    withZombie((ended, parent) => {
      expect(() => process.kill(ended, 0)).not.toThrow()
      expect(pidAlive(ended)).toBe(false)
      expect(pidAlive(parent)).toBe(true)
    }))

  const NO_SUCH_PROC_ENTRY = 2_000_000_000
  const signalZero = (...answers: ('there' | 'gone')[]) => {
    const spy = vi.spyOn(process, 'kill')
    for (const a of answers) {
      spy.mockImplementationOnce(() => {
        if (a === 'gone') throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
        return true
      })
    }
    return spy
  }

  it.skipIf(process.platform !== 'linux')('counts a process reaped between kill(pid, 0) and the read of its /proc entry as gone', () => {
    const kill = signalZero('there', 'gone')
    try {
      expect(pidAlive(NO_SUCH_PROC_ENTRY)).toBe(false)
    } finally {
      kill.mockRestore()
    }
  })

  it.skipIf(process.platform !== 'linux')('counts a process whose /proc entry cannot be read but which still answers kill(pid, 0) as alive (no /proc mounted)', () => {
    const kill = signalZero('there', 'there')
    try {
      expect(pidAlive(NO_SUCH_PROC_ENTRY)).toBe(true)
    } finally {
      kill.mockRestore()
    }
  })
})

describe('killTargets', () => {
  const rows = (s: string) => parsePs(s)

  it('a non-interactive shell: one target, when the children are in the same group', () => {
    const table = rows('  100   50  100\n  200  100  100\n  300  200  100\n  900   50  900\n')
    expect(killTargets(table, 100, 900)).toEqual([100])
  })

  it('an interactive shell: a job with its own group is a target too', () => {
    const table = rows('  100   50  100\n  200  100  200\n  300  200  200\n  900   50  900\n')
    expect(killTargets(table, 100, 900).sort()).toEqual([100, 200])
  })

  it('follows all the way to a grandchild — a tree, not a list of children', () => {
    const table = rows('  100   50  100\n  200  100  200\n  300  200  300\n  400  300  400\n')
    expect(killTargets(table, 100, 999).sort()).toEqual([100, 200, 300, 400])
  })

  it('never touches someone else\'s branch', () => {
    const table = rows('  100   50  100\n  200  100  200\n  400   50  400\n')
    expect(killTargets(table, 100, 999).sort()).toEqual([100, 200])
  })

  it('never fires at our own group — killing ourselves during cleanup would leave the rest behind', () => {
    const table = rows('  100   50  100\n  200  100  900\n  900   50  900\n')
    expect(killTargets(table, 100, 900)).toEqual([100])
  })

  it('fires at nothing when ps was read but root is missing — this is where a recycled pid could be hit', () => {
    const table = rows('  100   50  100\n  900   50  900\n')
    expect(killTargets(table, 54321, 900)).toEqual([])
  })

  it('falls back to just root\'s own group when ps cannot be read — the old behavior', () => {
    expect(killTargets([], 54321, 900)).toEqual([54321])
  })

  it('init(1) and group 0 are never targets — this is where the system itself could almost be fired at', () => {
    const table = rows('  100   50    1\n  200  100    0\n')
    expect(killTargets(table, 100, 900)).toEqual([])
  })
})

describe('ownGroupPids', () => {
  const rows = [
    { pid: 10, ppid: 1, pgid: 10 },
    { pid: 20, ppid: 10, pgid: 10 },
    { pid: 21, ppid: 20, pgid: 10 },
    { pid: 22, ppid: 20, pgid: 22 },
    { pid: 30, ppid: 10, pgid: 30 },
    { pid: 31, ppid: 1, pgid: 10 },
  ]

  it('names what the tree stands in the host group with, not the host and not what is outside the tree', () => {
    expect(ownGroupPids(rows, [20], 10)).toEqual([20, 21])
  })

  it('names none for a tree in a group of its own, or when the host is not in the table', () => {
    expect(ownGroupPids(rows, [30], 10)).toEqual([])
    expect(ownGroupPids(rows.filter((r) => r.pid !== 10), [20], 10)).toEqual([])
  })
})

describe('survivorTargets', () => {
  const rows = (s: string) => parsePs(s)
  const first = rows('  100   50  100\n  200  100  100\n  300  200  100\n')

  it('even if root dies first, a surviving descendant in that group fires at the whole group', () => {
    const now = rows('  300    1  100\n  900   50  900\n')
    expect(survivorTargets(now, first, 900)).toEqual([100])
  })

  it('a descendant that was in its own group from job control — that group is fired at too', () => {
    const jobs = rows('  100   50  100\n  200  100  200\n  300  200  300\n')
    const now = rows('  300    1  300\n  900   50  900\n')
    expect(survivorTargets(now, jobs, 900)).toEqual([300])
  })

  it('nothing to fire at once everything has ended', () => {
    expect(survivorTargets(rows('  900   50  900\n'), first, 900)).toEqual([])
  })

  it('the same pid in a different group is someone else — a spot where the number was recycled in the meantime', () => {
    const now = rows('  300   77  777\n  900   50  900\n')
    expect(survivorTargets(now, first, 900)).toEqual([])
  })

  it('something a surviving descendant launched during the grace period is fired at too — even in a newly created group of its own', () => {
    const now = rows('  300    1  100\n  400  300  400\n  500  400  400\n  900   50  900\n')
    expect(survivorTargets(now, first, 900).sort()).toEqual([100, 400])
  })

  it('never touches someone else\'s branch — another child of init that was never on the list', () => {
    const now = rows('  300    1  100\n  600    1  600\n  900   50  900\n')
    expect(survivorTargets(now, first, 900)).toEqual([100])
  })

  it('our own group is never fired at here either', () => {
    const mixed = rows('  100   50  100\n  200  100  900\n')
    const now = rows('  200    1  900\n  900   50  900\n')
    expect(survivorTargets(now, mixed, 900)).toEqual([])
  })

  it('init(1) and group 0 are never targets', () => {
    const odd = rows('  100   50  100\n  200  100    1\n  300  100    0\n')
    const now = rows('  200    1    1\n  300    1    0\n')
    expect(survivorTargets(now, odd, 900)).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('stopGroup', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('fires nothing at the group the host itself is in, so a sweep can never end the host', () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const ownGroup = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim())
    expect(ownGroup).toBeGreaterThan(1)
    const fired = vi.spyOn(process, 'kill').mockImplementation(() => true)
    stopGroup(ownGroup, 60_000)
    expect(fired).not.toHaveBeenCalled()
  })

  it('ends a group deaf to SIGTERM once the grace has passed, though the process table could not be read at first', async () => {
    const deaf = spawn('sh', ['-c', "trap '' TERM; echo up; while :; do sleep 1; done"], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const ended = new Promise((resolve) => deaf.once('exit', (_code, signal) => resolve(signal)))
    try {
      await new Promise((resolve) => deaf.stdout.once('data', resolve))
      vi.stubEnv('PATH', '/nonexistent')
      stopGroup(deaf.pid!, 100)
      vi.unstubAllEnvs()
      expect(await ended).toBe('SIGKILL')
    } finally {
      vi.unstubAllEnvs()
      if (deaf.exitCode === null && deaf.signalCode === null) process.kill(-deaf.pid!, 'SIGKILL')
    }
  })
})

describe('parsePs', () => {
  it('reads only a line with exactly three numeric columns — a header or a malformed line is dropped', () => {
    const out = '  PID  PPID  PGID\n  100   50  100\ngarbage\n  200  100  200\n'
    expect(parsePs(out)).toEqual([
      { pid: 100, ppid: 50, pgid: 100 },
      { pid: 200, ppid: 100, pgid: 200 },
    ])
  })
})

describe.skipIf(process.platform === 'win32')('stopTree — a real tree (#149)', () => {
  const GRACE_MS = 500
  const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`
  const table = () => parsePs(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' }))

  const planted: number[] = []
  afterEach(() => {
    for (const g of planted.splice(0)) {
      try {
        process.kill(-g, 'SIGKILL')
      } catch {}
    }
  })

  async function plantTree(jobControl: boolean): Promise<{ root: ChildProcess; rootExited: () => boolean; grandchild: number; groups: number[] }> {
    const grandchild = `trap '' TERM; echo $$; exec sleep 30`
    const child = `${jobControl ? 'set -m; ' : ''}sh -c ${quote(grandchild)} & wait`
    const childShell = jobControl ? 'bash' : 'sh'
    const root = spawn('sh', ['-c', `${childShell} -c ${quote(child)} & wait`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    planted.push(root.pid!)
    let exited = false
    root.once('exit', () => (exited = true))
    const pid = await new Promise<number>((resolve, reject) => {
      let out = ''
      root.stdout.on('data', (d: Buffer) => {
        out += String(d)
        if (out.includes('\n')) resolve(Number(out.trim()))
      })
      root.once('exit', () => reject(new Error(`Fixture exited before it could spawn a grandchild process: ${JSON.stringify(out)}`)))
    })
    const pgid = table().find((r) => r.pid === pid)!.pgid
    planted.push(pgid)
    return { root, rootExited: () => exited, grandchild: pid, groups: [...new Set([root.pid!, pgid])] }
  }

  async function expectTreeGone(jobControl: boolean, rootAlive: 'until-it-exits' | 'always'): Promise<void> {
    const t = await plantTree(jobControl)
    process.kill(t.grandchild, 'SIGTERM')
    await new Promise((r) => setTimeout(r, 50))
    expect(alive(t.grandchild)).toBe(true)
    expect(t.groups).toHaveLength(jobControl ? 2 : 1)

    const handle = { pid: t.root.pid, kill: (s?: string) => void t.root.kill(s as NodeJS.Signals) }
    stopTree(handle, GRACE_MS, rootAlive === 'always' ? () => true : () => !t.rootExited())
    expect(await settle(t.rootExited, (x) => x, 5_000)).toBe(true)

    expect(await settle(() => table().filter((r) => t.groups.includes(r.pgid)), (left) => left.length === 0, GRACE_MS + 3_000)).toEqual([])
  }

  it('even when the grandchild is in root\'s group (zsh -lc, an app process) and the caller saw root end, it is hit by SIGKILL after the grace period', async () => {
    await expectTreeGone(false, 'until-it-exits')
  }, 15_000 * SLOW)

  it('even when the grandchild is in its own group from job control — with alive always true, like a terminal tab', async () => {
    await expectTreeGone(true, 'always')
  }, 15_000 * SLOW)

  it('even when the grandchild is in its own group from job control — with a caller that saw root end', async () => {
    await expectTreeGone(true, 'until-it-exits')
  }, 15_000 * SLOW)
})

describe.runIf(process.platform === 'win32')('stopTree and killTree — a real tree on Windows (#849)', () => {
  let dir = ''
  let pids: number[] = []
  afterEach(async (test) => {
    await cleanUp(pids, test)
    pids = []
  })

  async function plant(): Promise<{ root: ChildProcess; exited: () => boolean; handle: { pid?: number; kill: (s?: string) => void } }> {
    dir = mkdtempSync(join(tmpdir(), 'cc-kill-tree-'))
    const pidFile = join(dir, 'pids')
    const root = spawn(process.execPath, [plantTreeScript(dir), pidFile, '2'], { stdio: 'ignore', windowsHide: true })
    let exited = false
    root.once('exit', () => (exited = true))
    pids = await settle(() => treePids(pidFile), (p) => p.length === 3, 20_000)
    expect(pids).toHaveLength(3)
    expect(pids[0]).toBe(root.pid)
    expect(pids.every(isAlive)).toBe(true)
    return { root, exited: () => exited, handle: { pid: root.pid, kill: (s) => void root.kill(s as NodeJS.Signals | undefined) } }
  }

  it('Stop (stopTree) ends the root and every process under it', async () => {
    const t = await plant()
    stopTree(t.handle, 500, () => !t.exited())
    expect(await settle(t.exited, (x) => x, 10_000)).toBe(true)
    expect(await settle(() => pids.filter(isAlive), (left) => left.length === 0, 10_000)).toEqual([])
  }, 40_000 * SLOW)

  it('a shutdown (killTree) ends the root and every process under it', async () => {
    const t = await plant()
    killTree(t.handle, 'SIGKILL')
    expect(await settle(() => pids.filter(isAlive), (left) => left.length === 0, 10_000)).toEqual([])
  }, 40_000 * SLOW)
})

describe('ending a tree on Windows', () => {
  useOwnPidNoInventedRowHas()

  const windowsPty = (pid: number | undefined) => {
    const calls: (string | undefined)[] = []
    return {
      calls,
      handle: {
        pid,
        kill(signal?: string) {
          if (signal !== undefined) throw new Error('Signals not supported on windows.')
          calls.push(signal)
        },
      },
    }
  }
  const fakeOs = (rows: WinProcRow[] = [], listing: 'ok' | 'unreadable' = 'ok') => {
    const ended: { pid: number; alone: boolean }[] = []
    const os: KillOs = {
      platform: 'win32',
      taskkill: async (pid, alone = false) => void ended.push({ pid, alone }),
      listProcesses: async () => {
        if (listing === 'unreadable') throw new Error('powershell would not start')
        return rows
      },
    }
    return { os, ended }
  }
  const settle = () => new Promise((r) => setImmediate(r))

  it('the tree goes with taskkill, and the pty is not killed again by pid after it (#857)', async () => {
    const { os, ended } = fakeOs([{ pid: 4242, ppid: 1, created: 1_000 }])
    const pty = windowsPty(4242)
    killTree(pty.handle, 'SIGKILL', os)
    await settle()
    expect(ended).toEqual([{ pid: 4242, alone: true }])
    expect(pty.calls).toEqual([])
  })

  it('stops asked in one turn are one read of the table, each tree still ended from it', async () => {
    const rows: WinProcRow[] = [
      { pid: 10, ppid: 1, created: 1_000 },
      { pid: 11, ppid: 10, created: 1_100 },
      { pid: 20, ppid: 1, created: 1_000 },
      { pid: 21, ppid: 20, created: 1_100 },
    ]
    const { os, ended } = fakeOs(rows)
    let reads = 0
    const counting: KillOs = { ...os, listProcesses: (t) => (reads++, os.listProcesses(t)) }
    killTree(windowsPty(10).handle, 'SIGKILL', counting)
    killTree(windowsPty(20).handle, 'SIGKILL', counting)
    await settle()
    expect(reads).toBe(1)
    expect(ended.map((e) => e.pid).sort()).toEqual([10, 11, 20, 21])
  })

  it('trees read from the table are ended side by side, each from its parent down, and every root before any of them', async () => {
    const rows: WinProcRow[] = [
      { pid: 10, ppid: 1, created: 1_000 },
      { pid: 11, ppid: 10, created: 1_100 },
      { pid: 20, ppid: 1, created: 1_000 },
      { pid: 21, ppid: 20, created: 1_100 },
    ]
    const started: number[] = []
    const release = new Map<number, () => void>()
    const os: KillOs = {
      platform: 'win32',
      listProcesses: async () => rows,
      taskkill: (pid) => new Promise<void>((resolve) => (started.push(pid), release.set(pid, resolve))),
    }
    killTree(windowsPty(10).handle, 'SIGKILL', os)
    killTree(windowsPty(20).handle, 'SIGKILL', os)
    await settle()
    expect(started).toEqual([10, 20])
    release.get(10)?.()
    await settle()
    expect(started).toEqual([10, 20])
    release.get(20)?.()
    await settle()
    expect(started).toEqual([10, 20, 11, 21])
    release.get(11)?.()
    release.get(21)?.()
    await stopsSettled(1_000)
  })

  it('a stop that rejects is not an unhandled rejection, and is let go of', async () => {
    const os: KillOs = { platform: 'win32', listProcesses: async () => [null as never], taskkill: async () => {} }
    const unhandled: unknown[] = []
    const on = (e: unknown) => unhandled.push(e)
    process.on('unhandledRejection', on)
    try {
      killTree(windowsPty(10).handle, 'SIGKILL', os)
      await settle()
      await settle()
      await stopsSettled(1_000)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', on)
    }
  })

  it('two stops of one handle in one turn are one root', async () => {
    const { os, ended } = fakeOs([{ pid: 10, ppid: 1, created: 1_000 }])
    const pty = windowsPty(10)
    killTree(pty.handle, 'SIGKILL', os)
    killTree(pty.handle, 'SIGKILL', os)
    await settle()
    expect(ended).toEqual([{ pid: 10, alone: true }])
  })

  it('a table that cannot be read ends every tree with taskkill /T side by side, not one after another', async () => {
    const started: number[] = []
    const release: (() => void)[] = []
    const os: KillOs = {
      platform: 'win32',
      listProcesses: async () => {
        throw new Error('powershell would not start')
      },
      taskkill: (pid) => new Promise<void>((resolve) => (started.push(pid), release.push(resolve))),
    }
    killTree(windowsPty(10).handle, 'SIGKILL', os)
    killTree(windowsPty(20).handle, 'SIGKILL', os)
    await settle()
    expect(started).toEqual([10, 20])
    release.forEach((r) => r())
    await stopsSettled(1_000)
  })

  it('stopsSettled waits for a stop that has not ended the tree yet, and not longer than its bound', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const ended: number[] = []
    const rows = [{ pid: 4242, ppid: 1, created: 1_000 }, { pid: 50, ppid: 4242, created: 2_000 }]
    const os: KillOs = { platform: 'win32', listProcesses: async () => (await held, rows), taskkill: async (pid) => void ended.push(pid) }
    killTree(windowsPty(4242).handle, 'SIGKILL', os)
    let done = false
    const waited = stopsSettled(5_000).then(() => (done = true))
    await settle()
    expect(done).toBe(false)
    release()
    await waited
    expect(ended).toEqual([4242, 50])

    killTree(windowsPty(4243).handle, 'SIGKILL', { ...os, listProcesses: () => new Promise(() => {}) })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await stopsSettled(20)
    expect(err.mock.calls.flat().join('')).toContain('process 4243 and what it started had not ended')
    err.mockRestore()
  })

  it('a stop ends the root alone, then what is under it parents before children (#2141)', async () => {
    const rows = [
      { pid: 4242, ppid: 1, created: 1_000 },
      { pid: 50, ppid: 4242, created: 2_000 },
      { pid: 60, ppid: 50, created: 3_000 },
      { pid: 70, ppid: 1, created: 2_500 },
      { pid: 80, ppid: 4242, created: 500 },
    ]
    for (const stop of [(h: ReturnType<typeof windowsPty>['handle'], os: KillOs) => killTree(h, 'SIGKILL', os), (h: ReturnType<typeof windowsPty>['handle'], os: KillOs) => stopTree(h, 10, () => true, os)]) {
      const { os, ended } = fakeOs(rows)
      const pty = windowsPty(4242)
      stop(pty.handle, os)
      await settle()
      expect(ended).toEqual([
        { pid: 4242, alone: true },
        { pid: 50, alone: true },
        { pid: 60, alone: false },
      ])
      expect(pty.calls).toEqual([])
    }
  })

  it('a process table that cannot be read leaves taskkill /T on the root', async () => {
    const { os, ended } = fakeOs([], 'unreadable')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const pty = windowsPty(4242)
    killTree(pty.handle, 'SIGKILL', os)
    await settle()
    expect(ended).toEqual([{ pid: 4242, alone: false }])
    expect(pty.calls).toEqual([])
  })

  it('Stop is one forceful shot: no second shot by pid after the grace period', async () => {
    const { os, ended } = fakeOs([{ pid: 4242, ppid: 1, created: 1_000 }])
    const pty = windowsPty(4242)
    stopTree(pty.handle, 10, () => true, os)
    await new Promise((r) => setTimeout(r, 60))
    expect(ended).toEqual([{ pid: 4242, alone: true }])
    expect(pty.calls).toEqual([])
  })

  it('a handle with no pid is closed without a signal', () => {
    const { os, ended } = fakeOs()
    const pty = windowsPty(undefined)
    killTree(pty.handle, 'SIGTERM', os)
    expect(ended).toEqual([])
    expect(pty.calls).toEqual([undefined])
  })

  it('a taskkill that fails (the process already ended, or it could not end it) leaves the pty to close itself', async () => {
    const pty = windowsPty(4242)
    const os: KillOs = {
      platform: 'win32',
      listProcesses: async () => [],
      taskkill: async () => {
        throw new Error('ERROR: The process "4242" not found.')
      },
    }
    expect(() => killTree(pty.handle, 'SIGTERM', os)).not.toThrow()
    await settle()
    expect(pty.calls).toEqual([undefined])
  })
})

describe('leftovers of an ended process on Windows', () => {
  useOwnPidNoInventedRowHas()

  const root = { pid: 100, spawnedAt: 1_000, exitedAt: 5_000 }
  const table = (s: string) => parseWinProcs(s)

  it('reads only `pid ppid created` lines, with CRLF endings as PowerShell writes them', () => {
    expect(table('100 4 1000\r\n  200 100 1500 \r\nheader\r\n300 x 1\r\n')).toEqual([
      { pid: 100, ppid: 4, created: 1000 },
      { pid: 200, ppid: 100, created: 1500 },
    ])
  })

  it('follows the dead root\'s children and theirs, whose parents may be gone too', () => {
    const rows = table('200 100 1500\n300 250 2500\n250 100 2000\n400 300 2600\n900 4 10\n')
    expect(orphansOf(rows, root).map((r) => r.pid).sort()).toEqual([200, 250, 300, 400])
  })

  it('a child created before the root was started belonged to an earlier holder of that number', () => {
    expect(orphansOf(table('200 100 999\n'), root)).toEqual([])
  })

  it('a child created within a clock tick after the exit as the host read it is the root\'s own, a later one a later holder\'s', () => {
    const ci = { pid: 8092, spawnedAt: 1793687827086, exitedAt: 1793687827165 }
    expect(orphansOf(table('6416 8092 1793687827167\n'), ci).map((r) => r.pid)).toEqual([6416])
    expect(orphansOf(table(`6416 8092 ${ci.exitedAt + Math.floor(CLOCK_TICK_MS)}\n`), ci).map((r) => r.pid)).toEqual([6416])
    expect(orphansOf(table(`6416 8092 ${ci.exitedAt + Math.ceil(CLOCK_TICK_MS) + 1}\n`), ci)).toEqual([])
  })

  it('a deeper process older than the parent now holding its parent id is someone else\'s', () => {
    expect(orphansOf(table('200 100 3000\n300 200 2000\n'), root).map((r) => r.pid)).toEqual([200])
  })

  it('ends every leftover with taskkill and reports them; a table that cannot be read ends nothing', async () => {
    const ended: number[] = []
    const os = { listProcesses: async () => table('200 100 1500\n300 200 1600\n900 4 10\n'), taskkill: (pid: number) => void ended.push(pid) }
    expect(await collectOrphansWindows(root, os)).toEqual([200, 300])
    expect(ended).toEqual([200, 300])
    const broken = { listProcesses: () => Promise.reject(new Error('powershell missing')), taskkill: () => {} }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await collectOrphansWindows(root, broken)).toEqual([])
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('may still run'))
    logged.mockRestore()
  })

  it('ends parents before their children, each parent alone, and a process with nothing found under it with its tree', async () => {
    const calls: [number, boolean | undefined][] = []
    const rows = table('400 300 2600\n300 200 2000\n250 100 1600\n200 100 1500\n')
    const os = { listProcesses: async () => rows, taskkill: (pid: number, alone?: boolean) => void calls.push([pid, alone]) }
    expect(await collectOrphansWindows(root, os)).toEqual([250, 200, 300, 400])
    expect(calls).toEqual([
      [250, false],
      [200, true],
      [300, true],
      [400, false],
    ])
  })

  it('a running tree is read before its root is ended, then ended parents first, one taskkill after another', async () => {
    const order: unknown[] = []
    const rows = table('300 200 2000\n200 100 1500\n')
    const os = {
      listProcesses: async () => (order.push('list'), rows),
      taskkill: async (pid: number, alone?: boolean) => {
        order.push(['start', pid, alone])
        await new Promise((r) => setTimeout(r, 5))
        order.push(['end', pid])
      },
    }
    expect(await stopTreeWindows({ pid: 100, spawnedAt: 1_000 }, () => void order.push('root'), os)).toEqual([200, 300])
    expect(order).toEqual(['list', 'root', ['start', 200, true], ['end', 200], ['start', 300, false], ['end', 300]])
  })

  it('a running tree whose table cannot be read is ended with taskkill /T on its root, in no order', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls: unknown[] = []
    const broken = { listProcesses: () => Promise.reject(new Error('powershell missing')), taskkill: (pid: number, alone?: boolean) => void calls.push([pid, alone]) }
    expect(await stopTreeWindows({ pid: 100, spawnedAt: 1_000 }, () => void calls.push('root'), broken)).toEqual([])
    expect(calls).toEqual([[100, undefined]])
    const failing = { ...broken, taskkill: () => Promise.reject(Object.assign(new Error('Command failed'), { code: 1 })) }
    await stopTreeWindows({ pid: 100, spawnedAt: 1_000 }, () => void calls.push('root'), failing)
    expect(calls).toEqual([[100, undefined], 'root'])
    logged.mockRestore()
  })

  it('a running tree whose table does not come within 1.5 s is ended with taskkill /T on its root, and the listing is told the bound', async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const calls: unknown[] = []
      const asked: unknown[] = []
      const hung = {
        listProcesses: (ms?: number) => (asked.push(ms), new Promise<never>(() => {})),
        taskkill: (pid: number, alone?: boolean) => void calls.push([pid, alone]),
      }
      let done = false
      const stopped = stopTreeWindows({ pid: 100, spawnedAt: 1_000 }, () => void calls.push('root'), hung).then((r) => ((done = true), r))
      await vi.advanceTimersByTimeAsync(STOP_LIST_MS - 1)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await stopped).toEqual([])
      expect(calls).toEqual([[100, undefined]])
      expect(asked).toEqual([STOP_LIST_MS])
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('timed out'))
    } finally {
      logged.mockRestore()
      vi.useRealTimers()
    }
  })

  it('several running trees take one reading of the table: every root is ended, then each tree parents first, the trees side by side', async () => {
    const order: unknown[] = []
    const rows = table('300 200 2000\n200 100 1500\n600 500 2100\n')
    const os = {
      listProcesses: async () => (order.push('list'), rows),
      taskkill: (pid: number, alone?: boolean) => void order.push([pid, alone]),
    }
    const roots = [
      { pid: 100, spawnedAt: 1_000, endRoot: () => void order.push('root 100') },
      { pid: 500, spawnedAt: 1_000, endRoot: () => void order.push('root 500') },
    ]
    expect(await stopTreesWindows(roots, os)).toEqual([200, 300, 600])
    expect(order).toEqual(['list', 'root 100', 'root 500', [200, true], [600, false], [300, false]])
  })

  it('the leftovers of several ended processes are found from one reading of the table', async () => {
    const ended: number[] = []
    const listProcesses = vi.fn(async () => table('200 100 1500\n300 200 1600\n600 500 2100\n900 4 10\n'))
    const roots = [root, { pid: 500, spawnedAt: 2_000, exitedAt: 5_000 }]
    expect(await collectAllOrphansWindows(roots, { listProcesses, taskkill: (pid: number) => void ended.push(pid) })).toEqual([200, 300, 600])
    expect(ended).toEqual([200, 300, 600])
    expect(listProcesses).toHaveBeenCalledTimes(1)
  })

  it('waits for a table that a starved machine takes 20 s to give, and ends the leftovers in it', async () => {
    const ended: number[] = []
    const run = (async (_exe: string, _args: readonly string[], o: { timeout: number }) => {
      if (o.timeout < 20_000) throw Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' })
      return { stdout: '200 100 1500\n' }
    }) as unknown as Parameters<typeof leftoverOs>[0]
    expect(await collectOrphansWindows(root, { ...leftoverOs(run), taskkill: (pid: number) => void ended.push(pid) })).toEqual([200])
    expect(ended).toEqual([200])
  })

  it('says on stderr which leftover taskkill could not end, not one that was already gone (its 128), and carries on', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const os = {
      listProcesses: async () => table('200 100 1500\n300 100 1600\n400 300 1700\n'),
      taskkill: (pid: number) => {
        if (pid === 200) throw Object.assign(new Error('Command failed: taskkill\nERROR: Access is denied.'), { status: 1 })
        if (pid === 400) throw Object.assign(new Error('Command failed: taskkill'), { status: 128 })
      },
    }
    expect(await collectOrphansWindows(root, os)).toEqual([300])
    expect(logged.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/process 200, left running by 100, could not be ended \(status 1: Command failed: taskkill ERROR: Access is denied\.\)/)])
    logged.mockRestore()
  })

  describe('a leftover that ended before taskkill reached it', () => {
    const NOT_FOUND = Object.assign(new Error('Command failed: taskkill.exe /PID 200 /F\r\nERROR: The process "200" with PID 200 (child process of PID 100) could not be terminated.\r\nReason: There is no running instance of the task.\r\n'), { code: 255 })
    const TABLE = '200 100 1500\n300 100 1600\n'
    const reader = (...texts: string[]): (() => TableReader) => {
      const r = { read: async () => (texts.length > 1 ? texts.shift()! : texts[0]!), warm: () => {}, stop: () => {} }
      return () => r
    }

    it('is not reported as one that could not be ended, whatever exit code taskkill gave, while one that runs on still is', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const denied = Object.assign(new Error('Command failed: taskkill\nERROR: Access is denied.'), { code: 1 })
      const run = (async (_exe: string, args: readonly string[]) => {
        throw args[1] === '200' ? NOT_FOUND : denied
      }) as unknown as Parameters<typeof leftoverOs>[0]
      const seen = new Map([[200, [true, false]]])
      const alive = (pid: number) => (pid === 300 ? true : (seen.get(pid) ?? [false]).shift() ?? false)
      expect(await collectOrphansWindows(root, leftoverOs(run, reader(TABLE), alive))).toEqual([])
      expect(logged.mock.calls.map((x) => String(x[0]))).toEqual([expect.stringMatching(/process 300, left running by 100, could not be ended \(status 1: .*Access is denied/)])
      logged.mockRestore()
    })

    it('starts no taskkill for a process that is no longer there', async () => {
      const started: string[][] = []
      const run = (async (_exe: string, args: readonly string[]) => void started.push([...args])) as unknown as Parameters<typeof leftoverOs>[0]
      await collectOrphansWindows(root, leftoverOs(run, reader(TABLE), (pid) => pid === 300))
      expect(started.map((a) => a[1])).toEqual(['300'])
    })

    it('ends no process that has another creation time than the table showed it with, whose number it has now', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const started: string[][] = []
      const run = (async (_exe: string, args: readonly string[]) => void started.push([...args])) as unknown as Parameters<typeof leftoverOs>[0]
      const answers = reader(TABLE, '200 4 9999\n300 100 1600\n')
      expect(await collectOrphansWindows(root, leftoverOs(run, answers, () => true))).toEqual([300])
      expect(started.map((a) => a[1])).toEqual(['300'])
      expect(logged).not.toHaveBeenCalled()
      logged.mockRestore()
    })

    describe('when the table cannot be read to tell it from another with its number (#3035)', () => {
      type Read = { rows: string; afterMs?: number } | 'times out' | 'hangs'
      const stopWith = async (...reads: Read[]) => {
        vi.useFakeTimers()
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
        const killed: string[] = []
        const run = (async (_exe: string, args: readonly string[]) => void killed.push(args.join(' '))) as unknown as Parameters<typeof leftoverOs>[0]
        const read = (ms: number) => {
          const next = reads.length > 1 ? reads.shift()! : reads[0]!
          if (next === 'hangs') return new Promise<never>(() => {})
          const late = Object.assign(new Error('timed out'), { killed: true })
          return new Promise<string>((resolve, reject) => (next === 'times out' ? setTimeout(reject, ms, late) : setTimeout(resolve, next.afterMs ?? 0, next.rows)))
        }
        const from = Date.now()
        try {
          const stopped = stopTreeWindows({ pid: 100, spawnedAt: 1_000 }, () => {}, leftoverOs(run, () => ({ read, warm: () => {}, stop: () => {} }), () => true)).then((ended) => ({ ended, tookMs: Date.now() - from }))
          await vi.advanceTimersByTimeAsync(60_000)
          return { ...(await stopped), killed, logged: logged.mock.calls.map((x) => String(x[0])) }
        } finally {
          logged.mockRestore()
          vi.useRealTimers()
        }
      }
      const ONE = { rows: '200 100 1500\n' }

      it('reads it again and ends the process once it is known to be the same', async () => {
        expect(await stopWith(ONE, 'times out', ONE)).toMatchObject({ ended: [200], killed: ['/PID 200 /T /F'], logged: [] })
      })

      it('still has time to read it again when the first list came at the last moment', async () => {
        expect(await stopWith({ ...ONE, afterMs: STOP_LIST_MS - 100 }, 'times out', { ...ONE, afterMs: 1_000 })).toMatchObject({ ended: [200], logged: [] })
      })

      it('ends nothing when the second reading shows another process with its number', async () => {
        expect(await stopWith(ONE, 'times out', { rows: '200 4 9999\n' })).toMatchObject({ ended: [], killed: [], logged: [] })
      })

      it.each<[string, Read]>([['times out', 'times out'], ['never comes', 'hangs']])('leaves it alone within the time a stop has for its readings, and names it, when every later one %s', async (_how, later) => {
        const { tookMs, ...rest } = await stopWith(ONE, 'times out', later)
        expect(rest).toEqual({ ended: [], killed: [], logged: [expect.stringMatching(/process 200, left running by 100, could not be ended .*timed out/)] })
        expect(tookMs).toBe(STOP_READS_MS)
      })
    })
  })

  describe('a tree only taskkill can list (#3048)', () => {
    const KOREAN = '오류: PID 14812인 프로세스(PID 16952인 자식 프로세스)를 종료할 수 없습니다.\r\n원인: 이 프로세스는 /F 옵션을 사용하여 강제로 종료해야 합니다.\r\n오류: PID 15876인 프로세스(PID 30300인 자식 프로세스)를 종료할 수 없습니다.\r\n원인: 이 프로세스는 /F 옵션을 사용하여 강제로 종료해야 합니다.\r\n오류: PID 16952인 프로세스(PID 30300인 자식 프로세스)를 종료할 수 없습니다.\r\n원인: 이 프로세스의 자식 프로세스가 하나 이상 실행되고 있습니다.\r\n오류: PID 30300인 프로세스(PID 28516인 자식 프로세스)를 종료할 수 없습니다.\r\n원인: 이 프로세스의 자식 프로세스가 하나 이상 실행되고 있습니다.\r\n'
    const ENGLISH = [[14812, 16952], [15876, 30300], [16952, 30300], [30300, 28516]].map(([pid, ppid]) => `ERROR: The process with PID ${pid} (child process of PID ${ppid}) could not be terminated.\r\nReason: This process can only be terminated forcefully (with /F option).\r\n`).join('')
    const stopped = async (listing: { stdout?: string; stderr?: string }, o: { startedHidden?: boolean; ends?: boolean; alive?: boolean } = {}) => {
      const calls: unknown[] = []
      const run = (async (_exe: string, args: readonly string[]) => {
        calls.push(args.join(' '))
        if (args.includes('/F')) return { stdout: '', stderr: '' }
        throw Object.assign(new Error('Command failed'), { code: 128, stdout: '', stderr: '', ...listing })
      }) as unknown as Parameters<typeof leftoverOs>[0]
      const end = (pids: readonly number[]) => (calls.push(pids), o.ends ?? true)
      const alive = () => (o.alive ?? true) || calls.length === 0
      const os = { ...leftoverOs(run, undefined, alive, end), listProcesses: () => Promise.reject(new Error('powershell missing')) }
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      await stopTreeWindows({ pid: 30300, spawnedAt: 1_000, startedHidden: o.startedHidden ?? true }, () => void calls.push('root'), os)
      logged.mockRestore()
      return calls
    }
    const listing = '/PID 30300 /T'
    const forced = '/PID 30300 /T /F'
    const parentsFirst = [listing, [30300], [15876, 16952, 14812]]

    it.each([['Korean', KOREAN], ['English', ENGLISH]])('reads the tree parents first, without the process that started the root: %s', (_language, listed) => {
      expect(taskkillTree(listed, 30300)).toEqual([30300, 15876, 16952, 14812])
    })

    it('ends the root before what it started, so a git never sees its hook end; a tree that may own a window is not listed, which would ask it to close', async () => {
      expect(await stopped({ stderr: KOREAN })).toEqual(parentsFirst)
      expect(await stopped({ stderr: KOREAN }, { startedHidden: false })).toEqual([forced])
    })

    it('still ends what a root started that left by itself during the listing', async () => {
      expect(await stopped({ stderr: KOREAN }, { ends: false, alive: false })).toEqual(parentsFirst)
    })

    it('leaves the tree to taskkill /F when none is listed, a window was asked to close, or the root cannot be ended here', async () => {
      expect(await stopped({})).toEqual([listing, forced])
      expect(await stopped({ stderr: KOREAN.slice(0, KOREAN.lastIndexOf('30300')) })).toEqual([listing, forced])
      expect(await stopped({ stdout: 'SUCCESS: Sent termination signal to the process with PID 14812.', stderr: KOREAN })).toEqual([listing, forced])
      expect(await stopped({ stderr: KOREAN }, { ends: false })).toEqual([...parentsFirst, forced])
    })
  })

  it('says on stderr which children of the root the time window turned away', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const os = { listProcesses: async () => table('200 100 1500\n300 100 5100\n400 100 999\n'), taskkill: () => {} }
    expect(await collectOrphansWindows(root, os)).toEqual([200])
    expect(logged.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/process 100 ran from 1000 to 5000.*left alone: 300 \(created 5100\), 400 \(created 999\)/)])
    logged.mockRestore()
  })
})

describe.skipIf(process.platform === 'win32')('groupsChanged', () => {
  it('says so when a group is gone, also when its number now belongs to a program that leads no group', () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const leader = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true })
    try {
      expect(groupsChanged(new Set([leader.pid!]))).toBe(false)
      expect(groupsChanged(new Set([child.pid!]))).toBe(true)
    } finally {
      child.kill('SIGKILL')
      leader.kill('SIGKILL')
    }
  })
  it('says so when the leader has returned, though what it started with & is still in the group', async () => {
    const command = spawn('/bin/sh', ['-c', 'sleep 60 & echo up; read done'], { stdio: ['pipe', 'pipe', 'ignore'], detached: true })
    try {
      await new Promise((resolve) => command.stdout.once('data', resolve))
      expect(groupsChanged(new Set([command.pid!]))).toBe(false)
      const returned = new Promise((resolve) => command.once('exit', resolve))
      command.stdin.end()
      await returned
      expect(groupsChanged(new Set([command.pid!]))).toBe(true)
    } finally {
      process.kill(-command.pid!, 'SIGKILL')
    }
  })
})

describe('notedGroups', () => {
  const rows = (s: string) => parsePs(s)

  it('takes every group below the CLI, also one a program of it started, not its own nor the host’s', () => {
    const table = rows('  100  900  100\n  200  100  200\n  300  200  300\n  900   50  900\n')
    expect(notedGroups(table, 100, new Set(), 900)).toEqual(new Set([200, 300]))
  })

  it('forgets what is no longer below the CLI, in the group of a command that returned or in one of its own', () => {
    const table = rows('  100  900  100\n  200  100  200\n  301    1  300\n  400    1  400\n')
    expect(notedGroups(table, 100, new Set([200, 300, 400]), 900)).toEqual(new Set([200]))
  })

  it.each([['ps could not be read', ''], ['the CLI has ended', '  200    1  200\n']])('keeps what it knew when %s', (_when, table) => {
    expect(notedGroups(rows(table), 100, new Set([200, 300]), 900)).toEqual(new Set([200, 300]))
  })
})
