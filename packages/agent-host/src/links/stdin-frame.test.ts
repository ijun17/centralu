import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  powershellScript,
  PS_PREAMBLE,
  remoteScript,
  SshTunnel,
  SSH_CONNECT_ALLOWANCE_MS,
  SSH_POWERSHELL_START_MS,
  SSH_STDIN_ACK_MS,
  SSH_STDIN_READY_MS,
  STDIN_ACK,
  STDIN_END,
  STDIN_READER_MS,
  STDIN_READY,
} from './tunnel.js'
import { fakeExe } from '../fake-exe.test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'

const KB = 1024
function script(size: number): string {
  return `$n = ${size}\nWrite-Output "got $n"\n# ${'x'.repeat(size)}\nWrite-Output 'done'\n`
}

function decoded(command: string): string {
  return Buffer.from(command.slice(command.lastIndexOf(' ') + 1), 'base64').toString('utf16le')
}

type Framed = { command: string; stdin: string; expect?: readonly string[] }

function framedCommand(ps: string, readerMs?: number, startMs?: number): Framed {
  const c = readerMs === undefined ? remoteScript({ shell: 'powershell' }, { sh: '', ps }) : powershellScript(ps, readerMs, startMs)
  if (typeof c === 'string') throw new Error('expected the script to go on stdin')
  return c
}

describe('the framing of a script on stdin', () => {
  it('goes on stdin whole above 64 KB, base64 then one dot line, with the lines to wait for', () => {
    const c = framedCommand(script(100 * KB))
    expect(c.stdin.length).toBeGreaterThan(64 * KB)
    expect(c.stdin).toMatch(new RegExp(`^[A-Za-z0-9+/=]+\\n\\${STDIN_END}\\n$`))
    expect(c.expect).toEqual([STDIN_READY, STDIN_ACK])
    const body = Buffer.from(c.stdin.split('\n')[0] ?? '', 'base64').toString('utf8')
    expect(body.startsWith(PS_PREAMBLE)).toBe(true)
    expect(body).toContain("Write-Output 'done'")
  })

  it('does not read the text of stdin, whose readers stalled on Windows OpenSSH, and does not need its end', () => {
    const reader = decoded(framedCommand(script(100 * KB)).command)
    expect(reader).not.toContain('ReadToEnd')
    expect(reader).not.toContain('[Console]::In')
    expect(reader).toContain('OpenStandardInput')
    expect(reader).toContain(STDIN_READY)
    expect(reader).toContain(STDIN_ACK)
  })

  it('frames the WSL step the same way', () => {
    const c = remoteScript({ shell: 'wsl', wslDistro: 'Ubuntu' }, { sh: `echo ${'x'.repeat(30 * KB)}`, ps: '' })
    if (typeof c === 'string') throw new Error('expected stdin')
    expect(c.stdin).toMatch(/\n\.\n$/)
    expect(c.expect).toEqual([STDIN_READY, STDIN_ACK])
    expect(decoded(c.command)).not.toContain('ReadToEnd')
  })
})

describe.runIf(process.platform === 'win32')('on Windows PowerShell 5.1', () => {
  function runPowerShell(command: string, input: string, o: { end: boolean; writeAfterMs?: number }): Promise<{ stdout: string; stderr: string; code: number | null }> {
    return new Promise((resolve, reject) => {
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { windowsHide: true, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.stdin.on('error', () => {})
      child.once('error', reject)
      child.once('close', (code) => {
        clearTimeout(guard)
        resolve({ stdout, stderr, code })
      })
      const send = () => {
        if (o.end) child.stdin.end(input)
        else child.stdin.write(input)
      }
      if (o.writeAfterMs === undefined) send()
      else if (o.writeAfterMs >= 0) setTimeout(send, o.writeAfterMs)
      const guard = setTimeout(() => child.kill(), 60_000 * SLOW)
    })
  }

  it('runs a script of 100 KB whole when the input is never closed, saying it runs and that it has the script first', async () => {
    const c = framedCommand(script(100 * KB))
    const r = await runPowerShell(c.command, c.stdin, { end: false })
    expect(r.stdout).toContain(`got ${100 * KB}`)
    expect(r.stdout).toContain('done')
    expect(r.stdout.indexOf(STDIN_READY)).toBeGreaterThanOrEqual(0)
    expect(r.stdout.indexOf(STDIN_READY)).toBeLessThan(r.stdout.indexOf(STDIN_ACK))
    expect(r.stdout.indexOf(STDIN_ACK)).toBeLessThan(r.stdout.indexOf('got '))
    expect(r.code).toBe(0)
  }, 90_000 * SLOW)

  it('runs it the same when the input is closed after the last byte', async () => {
    const c = framedCommand(script(100 * KB))
    const r = await runPowerShell(c.command, c.stdin, { end: true })
    expect(r.stdout).toContain(`got ${100 * KB}`)
    expect(r.code).toBe(0)
  }, 90_000 * SLOW)

  it('takes a dot line that ends with a carriage return too', async () => {
    const c = framedCommand(script(20 * KB))
    const r = await runPowerShell(c.command, c.stdin.replace(/\n\.\n$/, '\n.\r\n'), { end: false })
    expect(r.stdout).toContain('done')
    expect(r.code).toBe(0)
  }, 90_000 * SLOW)

  it('ends on its own when the input never comes, with the input left open, saying it ran and nothing more', async () => {
    const c = framedCommand(script(10 * KB), 1_500)
    const r = await runPowerShell(c.command, c.stdin, { end: false, writeAfterMs: -1 })
    expect(r.code).toBe(4)
    expect(r.stdout).toContain(STDIN_READY)
    expect(r.stdout).not.toContain(STDIN_ACK)
    expect(r.stdout).not.toContain('done')
    expect(r.stderr).not.toContain('The input ended')
  }, 90_000 * SLOW)

  it('runs nothing when it gets the whole input only after its time, whatever the hub did meanwhile', async () => {
    const c = framedCommand(script(10 * KB), 1_500)
    const r = await runPowerShell(c.command, c.stdin, { end: false, writeAfterMs: 4_000 })
    expect(r.code).toBe(4)
    expect(r.stdout).not.toContain(STDIN_ACK)
    expect(r.stdout).not.toContain('got ')
    expect(r.stdout).not.toContain('done')
  }, 90_000 * SLOW)

  it('reads nothing and runs nothing when its PowerShell took too long to start, though the input is already there', async () => {
    const c = framedCommand(script(10 * KB), 20_000, 1)
    const r = await runPowerShell(c.command, c.stdin, { end: false })
    expect(r.code).toBe(4)
    expect(r.stdout).toContain(STDIN_READY)
    expect(r.stdout).not.toContain(STDIN_ACK)
    expect(r.stdout).not.toContain('done')
  }, 90_000 * SLOW)

  it('still runs it when the input comes within its time', async () => {
    const c = framedCommand(script(10 * KB), 20_000)
    const r = await runPowerShell(c.command, c.stdin, { end: false, writeAfterMs: 1_000 })
    expect(r.stdout).toContain('done')
    expect(r.code).toBe(0)
  }, 90_000 * SLOW)

  it('runs nothing when the input ends before its dot line, and says so', async () => {
    const c = framedCommand(script(10 * KB))
    const r = await runPowerShell(c.command, c.stdin.slice(0, 5 * KB), { end: true })
    expect(r.stdout).not.toContain('done')
    expect(r.stdout).not.toContain(STDIN_ACK)
    expect(r.stderr).toContain('The input ended before its end line')
    expect(r.code).toBe(3)
  }, 90_000 * SLOW)
})

describe('the times of a step whose script goes on stdin', () => {
  it('has a reader that ends before the hub stops waiting for it, and a PowerShell wait that counts ssh connecting apart', () => {
    expect(STDIN_READER_MS).toBeLessThan(SSH_STDIN_ACK_MS)
    expect(SSH_STDIN_READY_MS).toBe(SSH_CONNECT_ALLOWANCE_MS + SSH_POWERSHELL_START_MS)
    expect(SSH_CONNECT_ALLOWANCE_MS).toBeGreaterThanOrEqual(4 * 15_000)
    expect(SSH_STDIN_READY_MS).toBeGreaterThan(60_000)
  })
})

describe('a step whose input the remote does not confirm', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cc-stdin-'))
  })
  afterEach(async () => {
    vi.useRealTimers()
    await removeTree(dir)
  })

  const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  async function runOutOnceStarted(runs: () => number, ms: number) {
    await vi.waitFor(() => expect(runs()).toBe(1), { timeout: 20_000 * SLOW })
    await vi.advanceTimersByTimeAsync(ms)
  }

  function fakeSsh(plan: ('none' | 'ready' | 'exit' | 'cut' | 'drop' | 'both')[]) {
    const counter = join(dir, 'runs.txt')
    const source = `
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(counter)}, 'x')
const run = fs.readFileSync(${JSON.stringify(counter)}, 'utf8').length
const what = ${JSON.stringify(plan)}[run - 1]
process.stdin.resume()
if (what === 'none') setTimeout(() => process.exit(0), 600000)
else {
  process.stdout.write(${JSON.stringify(`${STDIN_READY}\n`)})
  if (what === 'both') { process.stdout.write(${JSON.stringify(`${STDIN_ACK}\n`)} + 'step output\\n'); setTimeout(() => process.exit(0), 100) }
  else if (what === 'exit') setTimeout(() => process.exit(4), 100)
  else if (what === 'cut') setTimeout(() => process.exit(3), 100)
  else if (what === 'drop') setTimeout(() => process.exit(255), 100)
  else setTimeout(() => process.exit(0), 600000)
}
`
    return { ssh: fakeExe(dir, 'ssh', source), runs: () => (existsSync(counter) ? readFileSync(counter, 'utf8').length : 0) }
  }

  const framed = (): Framed => framedCommand(script(10 * KB))
  const tunnel = (ssh: string) =>
    new SshTunnel({ target: 'win-pc', ssh, env: process.env, stdinReadyMs: 3_000 * SLOW, stdinAckMs: 400 * SLOW, execTimeoutMs: 600_000 })

  it('fails when PowerShell never says it runs, naming that, and does not send the step again', async () => {
    const { ssh, runs } = fakeSsh(['none', 'none'])
    const t = tunnel(ssh)
    fakeClock()
    const failed = expect(t.exec(framed())).rejects.toThrow(/win-pc did not start this step's PowerShell within \d+ (?:milliseconds?|seconds?)/)
    await runOutOnceStarted(runs, 3_000 * SLOW)
    await failed
    expect(runs()).toBe(1)
    await t.close()
  }, 60_000 * SLOW)

  it('fails within the confirmation time, not the step limit, when PowerShell runs but the input never arrives; it was sent twice', async () => {
    const { ssh, runs } = fakeSsh(['ready', 'ready'])
    const t = tunnel(ssh)
    const at = Date.now()
    await expect(t.exec(framed())).rejects.toThrow(/PowerShell on win-pc did not confirm within \d+ (?:milliseconds?|seconds?) that it had read this step's input, so the step did not start, twice/)
    expect(Date.now() - at).toBeLessThan(20_000 * SLOW)
    expect(runs()).toBe(2)
    await t.close()
  }, 60_000 * SLOW)

  it('sends the step once more when the input did not arrive the first time, and answers the second without the reader\'s lines', async () => {
    const { ssh, runs } = fakeSsh(['ready', 'both'])
    const t = tunnel(ssh)
    const r = await t.exec(framed())
    expect(r.stdout.trim()).toBe('step output')
    expect(runs()).toBe(2)
    await t.close()
  }, 60_000 * SLOW)

  it('sends the step again when PowerShell ended on its own before it had the input, and fails the second time saying so', async () => {
    const { ssh, runs } = fakeSsh(['exit', 'exit'])
    const t = tunnel(ssh)
    await expect(t.exec(framed())).rejects.toThrow(/ended before it had read this step's input.*, twice/)
    expect(runs()).toBe(2)
    await t.close()
  }, 60_000 * SLOW)

  it('sends the step again when the reader ended because its input was cut, not only when its time ran out', async () => {
    const { ssh, runs } = fakeSsh(['cut', 'both'])
    const t = tunnel(ssh)
    expect((await t.exec(framed())).stdout.trim()).toBe('step output')
    expect(runs()).toBe(2)
    await t.close()
  }, 60_000 * SLOW)

  it('does not send the step again when the link drops after PowerShell said it runs; it is a failure to reach the machine', async () => {
    const { ssh, runs } = fakeSsh(['drop', 'both'])
    const t = tunnel(ssh)
    await expect(t.exec(framed())).rejects.toThrow(/ssh could not reach win-pc/)
    expect(runs()).toBe(1)
    await t.close()
  }, 60_000 * SLOW)

  it('waits for nothing from a command that has no script on stdin', async () => {
    const { ssh, runs } = fakeSsh(['none'])
    const t = new SshTunnel({ target: 'win-pc', ssh, env: process.env, stdinReadyMs: 100 * SLOW, stdinAckMs: 100 * SLOW, execTimeoutMs: 600_000 })
    const quick = new SshTunnel({ target: 'win-pc', ssh, env: process.env, execTimeoutMs: 1_500 * SLOW })
    fakeClock()
    const failed = expect(quick.exec('true')).rejects.toThrow(/did not finish within/)
    await runOutOnceStarted(runs, 1_500 * SLOW)
    await failed
    expect(runs()).toBe(1)
    await quick.close()
    await t.close()
  }, 60_000 * SLOW)
})
