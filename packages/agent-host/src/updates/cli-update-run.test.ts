import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realOs } from '../os/real.js'
import { wire } from '../terminal/index.js'
import type { Os } from '../os/port.js'
import { cliUpdates } from './cli-update-run.js'

const { files, paths, env } = realOs()
const { join } = paths.path
const NODE = env.execPath

describe('running a CLI update (#2985)', () => {
  let folder = ''
  beforeEach(() => {
    folder = join(files.mkdtempSync(join(env.temp, 'cc-cli-update-')), 'cli-updates')
  })
  afterEach(() => files.rmSync(join(folder, '..'), { recursive: true, force: true }))

  it('gives the exit code and both outputs, and leaves no mark of a running update', async () => {
    const run = cliUpdates({ folder, start: wire().runPastHost }).run('codex')
    const script = "console.log('Updating'); console.error('Error: no'); process.exitCode = 3"
    expect(await run({ command: NODE, args: ['-e', script] })).toEqual({ code: 3, out: 'Updating\n', err: 'Error: no\n' })
    expect(files.readdirSync(folder).sort()).toEqual(['codex.err', 'codex.out'])
  })

  it('rejects when the program cannot start', async () => {
    const run = cliUpdates({ folder, start: wire().runPastHost }).run('codex')
    await expect(run({ command: join(folder, 'missing'), args: [] })).rejects.toThrow('ENOENT')
  })

  it('waits for an update whose terminal service ended under it, and gives what it wrote', async () => {
    const alive = new Set([42])
    let looks = 0
    const updates = cliUpdates({
      folder,
      os: { ...realOs(), processes: { ...realOs().processes, alive: (pid) => alive.has(pid) }, clock: { ...realOs().clock, sleep: async () => void (++looks === 2 && (files.writeFileSync(join(folder, 'codex.out'), 'updated'), alive.delete(42))) } },
      start: async (r) => {
        for (const path of [r.out, r.err]) files.writeFileSync(path, '')
        r.started(42)
        throw new Error('the terminal service ended (1)')
      },
    })
    expect(await updates.run('codex')({ command: 'codex', args: ['update'] })).toEqual({ code: null, out: 'updated', err: '' })
    expect(files.readdirSync(folder).sort()).toEqual(['codex.err', 'codex.out'])
  })

  function onFakeProcesses(alive: Set<number>, at: { now: number }) {
    const started: number[] = []
    const sleeps: number[] = []
    const os: Pick<Os, 'files' | 'paths' | 'processes' | 'clock' | 'env'> = {
      ...realOs(),
      processes: { ...realOs().processes, alive: (pid) => alive.has(pid) },
      clock: {
        ...realOs().clock,
        now: () => at.now,
        sleep: async (ms) => {
          sleeps.push(ms)
          at.now += ms
          if (sleeps.length === 3) alive.delete(41)
        },
      },
    }
    const updates = cliUpdates({
      folder,
      os,
      start: async (r) => {
        started.push(sleeps.length)
        r.started(42)
        expect(files.readFileSync(join(folder, 'codex.pid'), 'utf8')).toBe('42')
        files.writeFileSync(r.out, '')
        files.writeFileSync(r.err, '')
        return 0
      },
    })
    return { run: () => updates.run('codex')({ command: 'codex', args: ['update'] }), ended: () => updates.ended('codex'), started, sleeps }
  }

  const leaveRunning = (pid: number) => {
    files.mkdirSync(folder)
    files.writeFileSync(join(folder, 'codex.pid'), String(pid))
  }

  it('waits for the one a host that quit left running, so that two never write one CLI', async () => {
    const h = onFakeProcesses(new Set([41]), { now: Date.now() })
    leaveRunning(41)
    await h.run()
    expect(h.started).toEqual([3])
  })

  it('does not wait for a process that took the number of an update from long ago', async () => {
    const h = onFakeProcesses(new Set([41]), { now: Date.now() + 2 * 60 * 60 * 1000 })
    leaveRunning(41)
    await h.run()
    expect(h.started).toEqual([0])
  })

  it('holds a start until the running one ends, whichever host began it', async () => {
    const h = onFakeProcesses(new Set([41]), { now: Date.now() })
    leaveRunning(41)
    expect(await h.ended()).toBe(true)
    expect(h.sleeps).toHaveLength(3)
  })

  it('holds no start when none runs, or when the one that ran is dead', async () => {
    const h = onFakeProcesses(new Set(), { now: Date.now() })
    expect(await h.ended()).toBe(false)
    leaveRunning(41)
    expect(await h.ended()).toBe(false)
    expect(h.sleeps).toEqual([])
  })
})
