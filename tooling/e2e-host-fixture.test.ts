import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { SLOW } from './test-timing.js'
import { freePort, homeEnv, hostCall, startHost, workspace } from '../e2e/fixtures/real-host.js'
import { endAll, startHostProcess } from './host-process.test-helpers.js'
import { alive } from '../packages/agent-host/src/process.test-helpers.js'
import { powershell } from '../packages/agent-host/src/os.js'

describe('a real host the e2e starts', () => {
  it('checks for updates without the registry or npm, whatever its stored settings', async () => {
    const ws = workspace()
    const port = await freePort()
    const host = await startHost(ws, port)
    try {
      const { result } = await hostCall(port, 'updates.status', { force: true })
      expect(result).toMatchObject({ latest: null, error: 'Updates are off for this host: CC_UPDATES_OFFLINE is set' })
    } finally {
      await host.kill()
      await ws.cleanup()
    }
  }, 90_000 * SLOW)
})

describe('ending every host a test started', () => {
  it('ends the others too when one leaves something running, and then fails', async () => {
    const ended: string[] = []
    const host = (name: string, left = false) => ({
      kill: async (signal?: NodeJS.Signals) => {
        ended.push(`${name} ${signal}`)
        if (left) throw new Error(`${name} left a child running`)
      },
    })
    const hosts = [host('first', true), host('second')]
    await expect(endAll(hosts)).rejects.toThrow('first left a child running')
    expect(ended).toEqual(['first SIGKILL', 'second SIGKILL'])
    expect(hosts).toEqual([])
  })
})

const root = fileURLToPath(new URL('..', import.meta.url))
const win = process.platform === 'win32'
const STAND_IN = { node: ['-e', `console.log(JSON.stringify({ ready: true })); setInterval(() => {}, 1000)`], args: [], env: { ...process.env, CC_DATA_DIR: '' } }

describe.runIf(win)('the home folder of a host a test starts (#3138)', () => {
  it('has the folder Windows PowerShell keeps its cache in, which goes to the working folder without it', async () => {
    const ws = workspace()
    const ask = `require('node:child_process').execFileSync(${JSON.stringify(powershell())}, ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('LocalApplicationData')"], { encoding: 'utf8' })`
    const host = startHostProcess({ node: ['-e', `console.error(${ask}); console.log(JSON.stringify({ ready: true }))`], args: [], env: { ...process.env, ...homeEnv(ws.home), CC_DATA_DIR: '' } })
    try {
      await host.exited
      await expect.poll(() => host.stderr().trim() && realpathSync.native(host.stderr().trim())).toBe(realpathSync.native(join(ws.home, 'AppData', 'Local')))
    } finally {
      await host.kill()
      await ws.cleanup()
    }
  }, 60_000 * SLOW)
})

describe.skipIf(win)('a host an e2e started and stopped with SIGSTOP', () => {
  it('is ended by kill, which asks for SIGTERM: the stop does not hold it back', async () => {
    const host = startHostProcess(STAND_IN)
    await host.ready
    try {
      host.child.kill('SIGSTOP')
      await host.kill()
      expect(host.child.signalCode).toBe('SIGTERM')
    } finally {
      host.child.kill('SIGKILL')
    }
  }, 30_000 * SLOW)

  it('is ended with the worker that started it, when that worker ends without stopping it', async () => {
    const script = `
      import { startHostProcess } from './tooling/host-process.test-helpers.ts'
      const host = startHostProcess(${JSON.stringify({ ...STAND_IN, env: {} })})
      await host.ready
      console.log('host ' + host.child.pid)
      host.child.kill('SIGSTOP')
      process.exit(0)
    `
    const worker = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    worker.stdout.on('data', (d: Buffer) => (out += String(d)))
    const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()))
    let pid = 0
    try {
      await exited
      pid = Number(/host (\d+)/.exec(out)?.[1])
      expect(pid).toBeGreaterThan(0)
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000 * SLOW, interval: 100 })
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
      if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
    }
  }, 60_000 * SLOW)
})
