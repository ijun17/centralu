import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnGrouped, sweepLeftovers, tracked } from './grouped-child.js'
import { useOwnPidNoInventedRowHas } from '../os/own-pid.test-helpers.js'

const fakeChild = (pid: number | undefined) => Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess

const started = vi.hoisted((): { options: SpawnOptions[] } => ({ options: [] }))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (_command: string, _args: readonly string[], options: SpawnOptions) => {
      started.options.push(options)
      return Object.assign(new EventEmitter(), { pid: undefined })
    },
  }
})

describe('how a child is started', () => {
  beforeEach(() => {
    started.options.length = 0
  })

  it('on Windows it stays in the host console with its window hidden, so neither it nor what it starts flashes a console', () => {
    spawnGrouped('node', ['-e', ''], { stdio: 'ignore' }, 'win32')
    expect(started.options).toEqual([expect.objectContaining({ detached: false, windowsHide: true })])
  })

  it("is refused on Windows in a folder whose name Windows shortens to its neighbour's, and nowhere else", () => {
    const start = (platform: NodeJS.Platform) => spawnGrouped('node', [], { cwd: 'C:\\x\\sub.' }, platform)
    expect(() => start('win32')).toThrow('Windows ignores the dot or space at the end of "sub."')
    expect(started.options).toEqual([])
    start('linux')
    start('darwin')
    expect(started.options).toHaveLength(2)
  })
})

describe('the sweep after a child exits', () => {
  useOwnPidNoInventedRowHas()
  afterEach(() => {
    vi.useRealTimers()
  })

  it("windows: ends what the child started before it exited, not what its pid's next owner started after", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1000)
    const child = fakeChild(77)
    const started = tracked(child, 1000)
    vi.setSystemTime(2000)
    child.emit('exit', 0, null)
    vi.setSystemTime(5000)
    const killed: number[] = []
    const ended = await sweepLeftovers(started, 'win32', {
      listProcesses: async () => [
        { pid: 101, ppid: 77, created: 1500 },
        { pid: 102, ppid: 77, created: 3000 },
      ],
      taskkill: (pid) => void killed.push(pid),
    })
    expect(ended).toEqual([101])
    expect(killed).toEqual([101])
    expect(started.exitedAt()).toBe(2000)
  })

  it("windows: ends a grandchild stamped 2 ms after the exit the host recorded (main's CI run)", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1793687827086)
    const child = fakeChild(8092)
    const started = tracked(child, 1793687827086)
    vi.setSystemTime(1793687827165)
    child.emit('exit', 0, null)
    const killed: number[] = []
    const ended = await sweepLeftovers(started, 'win32', {
      listProcesses: async () => [{ pid: 6416, ppid: 8092, created: 1793687827167 }],
      taskkill: (pid) => void killed.push(pid),
    })
    expect(ended).toEqual([6416])
    expect(killed).toEqual([6416])
  })

  it('sweeps nothing for a child that never started', async () => {
    const child = fakeChild(undefined)
    const listProcesses = vi.fn(async () => [])
    expect(await sweepLeftovers(tracked(child, 0), 'win32', { listProcesses, taskkill: () => {} })).toEqual([])
    expect(listProcesses).not.toHaveBeenCalled()
  })
})
