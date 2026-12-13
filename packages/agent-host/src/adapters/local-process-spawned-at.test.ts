import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WinProcRow } from '../os/kill-tree.js'

const clock = vi.hoisted(() => ({ spawnAt: 0 }))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (...args: Parameters<typeof real.spawn>) => {
      clock.spawnAt = Date.now()
      return real.spawn(...args)
    },
  }
})

const { spawnLocalAgent } = await import('./local-process.js')

afterEach(() => vi.restoreAllMocks())

describe('an agent CLI started without a keeper (Windows)', () => {
  it('collects a child created the moment the CLI was spawned', async () => {
    const killed: number[] = []
    let orphan = 0
    const os = {
      platform: 'win32' as const,
      taskkill: (pid: number) => {
        killed.push(pid)
        if (pid === p.pid) process.kill(pid)
      },
      listProcesses: async (): Promise<WinProcRow[]> => [{ pid: orphan, ppid: p.pid!, created: clock.spawnAt }],
    }
    let t = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => (t += 1000))
    const p = spawnLocalAgent({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: process.env }, os)
    vi.restoreAllMocks()
    orphan = p.pid! + 100_000
    const exited = new Promise((r) => p.once('exit', r))
    p.kill('SIGTERM')
    await exited
    await vi.waitFor(() => expect(killed).toEqual([p.pid, orphan]))
  })
})
