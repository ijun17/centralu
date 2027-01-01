import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GroupedChild } from '../../dev-services/grouped-child.js'
import { pidAlive } from '../../os/kill-tree.js'
import { realOs } from '../../os/real.js'
import { ownProcesses } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { sleepSync } from '../../timing.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { MiniappProcess, EXIT_WAIT_MS } from './miniapp-process.js'

const swept: GroupedChild[] = []
vi.mock('../../dev-services/grouped-child.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../dev-services/grouped-child.js')>()),
  sweepLeftovers: async (started: GroupedChild) => {
    swept.push(started)
    return []
  },
}))

const os = realOs()
const made: string[] = []
afterEach(async () => {
  await Promise.all(made.splice(0).map(removeTree))
})

describe('an app that has ended', () => {
  it('has what it left swept with the time of its exit, not the time of the sweep', async () => {
    const dir = tempRoot('cc-app-sweep-')
    made.push(dir)
    const start = MiniappProcess.start({
      command: os.env.execPath,
      args: ['-e', 'process.exit(3)'],
      cwd: dir,
      env: os.env.all(),
      logPath: os.paths.path.join(dir, 'app.log'),
      logMaxBytes: 1024 * 1024,
      redact: (t) => t,
      probeTimeoutMs: 500,
      connectTimeoutMs: 1500,
      exitWaitMs: 1500,
    })
    await expect(start).rejects.toThrow()
    await vi.waitFor(() => expect(swept.length).toBeGreaterThan(0))
    const exitedAt = swept[0]!.exitedAt()
    expect(exitedAt).toBeTypeOf('number')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(swept[0]!.exitedAt()).toBe(exitedAt)
  })
})

const kills: number[] = []
vi.mock('../../os/kill-tree.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../os/kill-tree.js')>()),
  KILL_GRACE_MS: -1_000,
  stopTree: (handle: { pid?: number }) => void kills.push(handle.pid ?? 0),
}))

async function startApp(mode: 'ignore-eof' | 'grandchild') {
  const dir = tempRoot('cc-app-stop-')
  made.push(dir)
  const log = os.paths.path.join(dir, 'fixture.jsonl')
  const appLog = os.paths.path.join(dir, 'app.log')
  const proc = await MiniappProcess.start({
    command: os.env.execPath,
    args: [os.paths.fromFileUrl(new URL('../runtime/test-fixtures/app.mjs', import.meta.url)), '--log', log, '--mode', mode],
    cwd: dir,
    env: os.env.all(),
    logPath: appLog,
    logMaxBytes: 1024 * 1024,
    redact: (t) => t,
    probeTimeoutMs: 10_000,
    connectTimeoutMs: 10_000,
    exitWaitMs: 1500,
  })
  const grandchild = (JSON.parse(os.files.readFileSync(log, 'utf8').trim().split('\n').find((l) => l.includes('"grandchild"'))!) as { grandchild: number }).grandchild
  const end = () => {
    proc.child.kill('SIGKILL')
    ownProcesses().end([grandchild])
  }
  return { proc, appLog, end }
}

describe('stopping an app and waiting for its tree', () => {
  it('leaves an app alone that ended within its time, though the host stood still past it', async () => {
    const { proc, appLog, end } = await startApp('grandchild')
    const pid = proc.child.pid!
    try {
      const stopped = proc.stop(100, { awaitTree: true })
      setImmediate(() => {
        const until = Date.now() + 5_000 * SLOW
        while (pidAlive(pid) && Date.now() < until) sleepSync(10)
        sleepSync(200)
      })
      await stopped
      expect(kills).not.toContain(pid)
      expect(os.files.readFileSync(appLog, 'utf8')).not.toContain('did not exit within')
    } finally {
      end()
    }
  })

  it('resolves only once the app has exited, even when that is after the stop gave up waiting for the kill', async () => {
    const { proc, end } = await startApp('ignore-eof')
    try {
      let settled = false
      const stopped = proc.stop(0, { awaitTree: true }).then(() => (settled = true))
      await vi.waitFor(() => expect(kills).toContain(proc.child.pid))
      await new Promise((r) => setTimeout(r, 10))
      expect(settled).toBe(false)
      proc.child.kill('SIGKILL')
      await stopped
      expect(proc.alive).toBe(false)
    } finally {
      end()
    }
  })

  it('goes on without an app that never exits once EXIT_WAIT_MS has passed, and says so in its log', async () => {
    const { proc, appLog, end } = await startApp('ignore-eof')
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stopped = proc.stop(0, { awaitTree: true })
      await vi.advanceTimersByTimeAsync(EXIT_WAIT_MS + 1_000)
      await stopped
      expect(proc.alive).toBe(true)
      expect(os.files.readFileSync(appLog, 'utf8')).toContain(`still running ${EXIT_WAIT_MS}ms after it was stopped`)
    } finally {
      vi.useRealTimers()
      end()
    }
  })
})
