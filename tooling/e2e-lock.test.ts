/**
 * The e2e lock (tooling/e2e-lock.ts, tooling/with-e2e-lock.ts; #1632, #1642): a listening socket on 127.0.0.1. It is in the
 * OS layer, so this runs on every OS: real sockets, and real runner processes killed the way a person or a timeout kills them.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection, createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  acquireLock,
  askHolder,
  DEFAULT_PORT,
  describeSelf,
  findHolderCommand,
  lockPort,
  LOCK_ID,
  parseHolder,
  passesSignalOn,
  signalExit,
  tryAcquire,
  waitingLine,
  withoutSeparator,
  type Held,
} from './e2e-lock.js'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import { alive as isAlive } from '../packages/agent-host/src/process.test-helpers.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const win = process.platform === 'win32'

let dir: string
let port: number
const servers: Server[] = []
const helds: Held[] = []

/** Another program listening on the lock's port, which answers `answer` (or nothing) */
async function otherProgram(answer: string | null): Promise<Server> {
  const s = createServer((socket) => {
    socket.on('error', () => {})
    if (answer !== null) socket.write(answer)
  })
  await new Promise<void>((r) => s.listen(port, '127.0.0.1', () => r()))
  servers.push(s)
  return s
}

const take = async (command = 'probe') => {
  const r = await tryAcquire(port, describeSelf(command))
  if (!('held' in r)) throw new Error(`the lock was not taken: ${JSON.stringify(r)}`)
  helds.push(r.held)
  return r.held
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-lock-test-'))
  port = await freePort()
})
afterEach(async () => {
  for (const h of helds.splice(0)) h.release()
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()))
  rmSync(dir, { recursive: true, force: true })
})

describe('where the lock is', () => {
  it('is one fixed port below every ephemeral range, or the one E2E_LOCK_PORT names; anything else there is refused', () => {
    expect(lockPort({})).toBe(DEFAULT_PORT)
    expect(DEFAULT_PORT).toBeLessThan(32_768)
    expect(lockPort({ E2E_LOCK_PORT: '' })).toBe(DEFAULT_PORT)
    expect(lockPort({ E2E_LOCK_PORT: '41234' })).toBe(41_234)
    // WSL's own, which a Windows run on the default port does not see through Windows' relay of WSL's ports
    expect(lockPort({ WSL_DISTRO_NAME: 'Ubuntu' })).toBe(DEFAULT_PORT + 1)
    expect(lockPort({ WSL_DISTRO_NAME: 'Ubuntu', E2E_LOCK_PORT: '41234' })).toBe(41_234)
    for (const bad of ['0', '65536', '12.5', 'abc', '-1']) expect(() => lockPort({ E2E_LOCK_PORT: bad }), bad).toThrow(/E2E_LOCK_PORT must be a port number/)
  })
  it('turns a signal into the exit code a shell reports', () => {
    expect(signalExit('SIGKILL')).toBe(137)
    expect(signalExit('SIGTERM')).toBe(143)
    expect(signalExit('SIGINT')).toBe(130)
    expect(signalExit(null)).toBe(129)
    expect(signalExit('SIGNOPE')).toBe(129)
  })
  it('passes a signal on to the command everywhere but Windows, where Ctrl-C already reaches it and kill would end it outright', () => {
    expect(passesSignalOn('linux')).toBe(true)
    expect(passesSignalOn('darwin')).toBe(true)
    expect(passesSignalOn('win32')).toBe(false)
  })
})

describe('what a holder says', () => {
  const line = (v: object) => JSON.stringify(v)
  it('reads a holder’s own line, and nothing that lacks its mark or a field', () => {
    expect(parseHolder(line({ lock: LOCK_ID, pid: 1, command: 'c', cwd: '/w', at: 5 }))).toEqual({ pid: 1, command: 'c', cwd: '/w', at: 5 })
    expect(parseHolder(line({ lock: LOCK_ID, pid: 1, command: 'c', cwd: '/w', at: 5, child: 9 }))).toMatchObject({ child: 9 })
    expect(parseHolder(line({ lock: 'other', pid: 1, command: 'c', cwd: '/w', at: 5 }))).toBeNull()
    expect(parseHolder(line({ lock: LOCK_ID, pid: '1', command: 'c', cwd: '/w', at: 5 }))).toBeNull()
    expect(parseHolder(line({ lock: LOCK_ID, pid: 1, cwd: '/w', at: 5 }))).toBeNull()
    expect(parseHolder('HTTP/1.1 400 Bad Request')).toBeNull()
    expect(parseHolder('')).toBeNull()
  })
  it('says who holds it, what it runs, where and since when; names the command on one line', () => {
    const at = Date.UTC(2026, 9, 26, 10, 0, 0)
    expect(waitingLine({ holder: { pid: 42, child: 43, command: 'playwright test', cwd: '/work', at } }, 1, at + 5 * 60_000)).toMatch(/^waiting for the e2e lock: held by pid 42, running as pid 43 \(playwright test\) in \/work since \d\d:\d\d:\d\d \(5 min ago\)$/)
    expect(describeSelf('node  -e\n  "x"').command).toBe('node -e "x"')
    expect(describeSelf('x'.repeat(300)).command).toHaveLength(160)
  })
  it('names the port and the command that finds its process on each OS when the holder does not answer', () => {
    expect(waitingLine({ silent: true }, 29173, 0, 'win32')).toContain('netstat -ano | findstr :29173')
    expect(waitingLine({ silent: true }, 29173, 0, 'linux')).toContain("ss -ltnp 'sport = :29173'")
    expect(waitingLine({ silent: true }, 29173, 0, 'darwin')).toContain('lsof -nP -iTCP:29173 -sTCP:LISTEN')
    expect(findHolderCommand(7, 'freebsd')).toBe('lsof -nP -iTCP:7 -sTCP:LISTEN')
  })
})

describe('taking the lock (real sockets)', () => {
  it('lets one process listen, and a second learns who holds it and is refused', async () => {
    const h = await take('first run')
    h.setChild(4321)
    const second = await tryAcquire(port, describeSelf('second run'))
    expect(second).toEqual({ holder: { pid: process.pid, child: 4321, command: 'first run', cwd: process.cwd(), at: expect.any(Number) } })
  })
  it('never closes an answer first: the asker does, so no TIME_WAIT is left on the lock’s port', async () => {
    await take()
    const socket = createConnection({ host: '127.0.0.1', port })
    let text = ''
    let ended = false
    socket.setEncoding('utf8')
    socket.on('data', (d: string) => (text += d))
    socket.on('end', () => (ended = true))
    await eventually(() => text.includes('\n') || undefined)
    expect(parseHolder(text.trim())).toMatchObject({ pid: process.pid })
    // Half a second of an asker that keeps the connection after the answer: the holder has sent no FIN
    await new Promise((r) => setTimeout(r, 500))
    expect(ended).toBe(false)
    socket.destroy()
  })
  it('is free once given back, and can be taken again at once after it answered many askers', async () => {
    for (let round = 0; round < 3; round++) {
      const h = await take()
      for (let i = 0; i < 20; i++) expect(await askHolder(port)).toMatchObject({ holder: { pid: process.pid } })
      h.release()
      helds.splice(helds.indexOf(h), 1)
    }
    // The last one taken and given back: free, and the next take does not wait
    expect(await askHolder(port)).toBe('free')
    const started = Date.now()
    await take()
    expect(Date.now() - started).toBeLessThan(2000 * SLOW)
  })
  it('refuses to wait for another program that answers on the port, naming the port and E2E_LOCK_PORT', async () => {
    await otherProgram('HTTP/1.1 400 Bad Request\r\n\r\n')
    await expect(acquireLock({ command: 'x', port, say: () => {} })).rejects.toThrow(new RegExp(`port ${port} on 127\\.0\\.0\\.1 is used by another program \\(it answered "HTTP/1\\.1 400 Bad Request.*\\); set E2E_LOCK_PORT to a free port`))
  })
  it('waits for a holder that does not answer, saying how to find it, and can be stopped while it waits', async () => {
    await otherProgram(null)
    const lines: string[] = []
    const stop = new AbortController()
    const waiting = acquireLock({ command: 'x', port, pollMs: 50, say: (l) => lines.push(l), signal: stop.signal })
    await eventually(() => lines.length > 0 || undefined, 20_000)
    expect(lines[0]).toContain(`port ${port} on 127.0.0.1 is held, and its holder does not answer`)
    expect(lines[0]).toContain(findHolderCommand(port))
    stop.abort()
    await expect(waiting).rejects.toThrow('stopped while waiting for the e2e lock')
  }, 30_000 * SLOW)
  it('takes it as soon as the holder gives it back, having said once who held it', async () => {
    const h = await take('the holder')
    const lines: string[] = []
    const waiting = acquireLock({ command: 'the waiter', port, pollMs: 20, say: (l) => lines.push(l) })
    await eventually(() => lines.length > 0 || undefined)
    h.release()
    helds.splice(helds.indexOf(h), 1)
    helds.push(await waiting)
    expect(lines).toEqual([expect.stringMatching(/held by pid \d+ \(the holder\)/)])
  })
  it('runs nothing under a lock it took after it was told to stop, and gives that lock back', async () => {
    const stop = new AbortController()
    // Told to stop once the try has begun (the function runs to its first await before this line)
    const taking = acquireLock({ command: 'x', port, say: () => {}, signal: stop.signal })
    stop.abort()
    await expect(taking).rejects.toThrow('stopped while waiting for the e2e lock')
    expect(await askHolder(port)).toBe('free')
  })
  it('says the port cannot be used, and does not wait, where the OS refuses it (EACCES)', async (ctx) => {
    const refused = reservedPort()
    if (refused === null) return ctx.skip('no port this machine refuses to this user')
    await expect(acquireLock({ command: 'x', port: refused, say: () => {} })).rejects.toThrow(new RegExp(`port ${refused} on 127\\.0\\.0\\.1 cannot be used on this machine \\(EACCES.*set E2E_LOCK_PORT`))
  })
})

/** A port this machine refuses to listen on as this user: one below where Linux lets a user listen, one Windows reserves; else null */
function reservedPort(): number | null {
  if (process.platform === 'linux') {
    if (process.getuid?.() === 0) return null
    const start = Number(readFileSync('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8').trim())
    return start > 1 ? 1 : null
  }
  if (process.platform !== 'win32') return null
  const out = spawnSync('netsh', ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], { encoding: 'utf8' }).stdout ?? ''
  const range = /^\s*(\d+)\s+\d+/m.exec(out)
  return range ? Number(range[1]) : null
}

describe('who takes it', () => {
  it('is each of the four commands, and no document tells anyone to wrap them in a shell line any more', () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
    for (const name of ['e2e', 'ux', 'perf', 'perf:memory']) expect(scripts[name], name).toContain('tooling/with-e2e-lock.ts')
    expect(scripts.e2e).toContain('playwright test --config e2e/playwright.config.ts')
    expect(scripts.ux).toContain('playwright test --config e2e/ux/playwright.config.ts')
    expect(scripts.perf).toContain('playwright test perf- --config e2e/playwright.config.ts --workers=1')
    expect(scripts['perf:memory']).toContain('node --import tsx e2e/perf-memory.mts')
    for (const doc of ['AGENTS.md', 'CONTRIBUTING.md', 'docs/ux-metrics.md', 'e2e/perf-memory.mts', 'docs/spikes/2026-10-memory-heavy-store.md']) expect(readFileSync(join(ROOT, doc), 'utf8'), doc).not.toMatch(/until mkdir|rmdir \/tmp\/centralu-e2e/)
  })
  it('is explained where every session reads it: the runners’ own lock and WSL against native Windows', () => {
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8')
    expect(agents).toMatch(/WSL/)
    expect(agents).toMatch(/native Windows/)
    const contributing = readFileSync(join(ROOT, 'CONTRIBUTING.md'), 'utf8')
    expect(contributing).toMatch(/WSL/)
    expect(contributing).toMatch(/E2E_LOCK_PORT/)
    expect(contributing).not.toMatch(/centralu-e2e\.lock|centralu-e2e-lock\.json/)
  })
})

describe('the runners (real processes)', () => {
  const started: ChildProcess[] = []
  const pids: number[] = []
  afterEach(() => {
    for (const c of started.splice(0)) c.kill()
    for (const pid of pids.splice(0)) {
      try {
        process.kill(pid)
      } catch {
        // gone
      }
    }
  })

  /** `tooling/with-e2e-lock.ts node -e <script>` on this test's port */
  function runner(script: string) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'tooling/with-e2e-lock.ts', 'node', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, E2E_LOCK_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    started.push(child)
    let err = ''
    child.stderr.on('data', (d: Buffer) => (err += d.toString()))
    child.stdout.on('data', () => {})
    const result = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
    // A killed runner's child keeps its pipes open, so `close` waits for it; `exit` does not
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
    return { child, done: result.then((r) => r.code), result, exited, stderr: () => err }
  }
  const logLine = (id: string, what: string) => `require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'log.txt'))}, '${id} ${what}\\n')`
  /** A command that writes its pid to `<id>.pid` and runs until it is killed */
  const forever = (id: string) => `require('node:fs').writeFileSync(${JSON.stringify(join(dir, `${id}.pid`))}, String(process.pid)); setInterval(() => {}, 1000)`
  const pidOf = async (id: string): Promise<number> =>
    Number(
      await eventually(() => {
        try {
          return Number(readFileSync(join(dir, `${id}.pid`), 'utf8')) || undefined
        } catch {
          return undefined
        }
      }, 60_000),
    )
  /**
   * A command that logs its start and ends, logging its end, once the test creates `gate`: it holds the lock for as long as the
   * test needs, not for a time a loaded machine can overrun. It ends by itself after two minutes, so a failed test leaves no run.
   */
  const heldUntilGate = (id: string) =>
    `${logLine(id, 'start')}; const t = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(join(dir, 'gate'))})) { clearInterval(t); clearTimeout(cap); ${logLine(id, 'end')} } }, 20); const cap = setTimeout(() => process.exit(1), 120_000)`
  const openGate = () => writeFileSync(join(dir, 'gate'), '')
  const isWaiting = (r: { stderr: () => string }) => /waiting for the e2e lock: held by pid \d+/.test(r.stderr())
  const inTurn = (n: number) => {
    const log = readFileSync(join(dir, 'log.txt'), 'utf8').trim().split('\n')
    expect(log.map((l) => l.split(' ')[1])).toEqual(Array.from({ length: n }, () => ['start', 'end']).flat())
    for (let i = 0; i < log.length; i += 2) expect(log[i]?.split(' ')[0]).toBe(log[i + 1]?.split(' ')[0])
    return log
  }

  it('hands the command what follows a -- without the -- itself (#1692)', () => {
    // A script file, since `node -e` would strip the -- itself and hide the difference
    const script = join(dir, 'argv.cjs')
    writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'tooling/with-e2e-lock.ts', 'node', script, '--', 'tool-setup'], { cwd: ROOT, env: { ...process.env, E2E_LOCK_PORT: String(port) }, encoding: 'utf8' })
    expect(JSON.parse(r.stdout) as string[]).toEqual(['tool-setup'])
  }, 60_000 * SLOW)

  it(
    'lets two runs started together go one after the other, and the second says who it waits for',
    async () => {
      const a = runner(heldUntilGate('a'))
      const b = runner(heldUntilGate('b'))
      await eventually(() => isWaiting(a) || isWaiting(b) || undefined, 60_000)
      openGate()
      expect(await Promise.all([a.done, b.done])).toEqual([0, 0])
      const log = inTurn(2)
      const [first, waiter] = log[0]?.startsWith('a') ? [a, b] : [b, a]
      expect(waiter.stderr()).toContain(`held by pid ${first.child.pid}`)
      expect(await askHolder(port)).toBe('free')
    },
    90_000 * SLOW,
  )

  it(
    'lets six runs started together go one after the other',
    async () => {
      const runs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => runner(heldUntilGate(id)))
      await eventually(() => runs.filter(isWaiting).length === 5 || undefined, 60_000)
      openGate()
      expect(await Promise.all(runs.map((r) => r.done))).toEqual([0, 0, 0, 0, 0, 0])
      inTurn(6)
    },
    120_000 * SLOW,
  )

  it(
    'keeps the lock while the command of a killed runner runs on, and frees it when that ends (Windows: the command ends with the runner)',
    async () => {
      const long = runner(forever('cmd'))
      const command = await pidOf('cmd')
      pids.push(command)
      expect(await askHolder(port)).toMatchObject({ holder: { pid: long.child.pid, child: command } })
      long.child.kill('SIGKILL')
      await long.exited
      if (win) {
        // Node on Windows puts the processes it starts in a job that ends with it
        await eventually(() => !isAlive(command) || undefined, 30_000)
      } else {
        // The command holds the socket it was handed: held, by nobody who answers
        expect(await askHolder(port)).toEqual({ silent: true })
        process.kill(command, 'SIGKILL')
        await eventually(() => !isAlive(command) || undefined, 30_000)
      }
      const next = runner(logLine('next', 'ran'))
      expect(await next.done).toBe(0)
      expect(next.stderr()).not.toContain('waiting for the e2e lock')
      expect(readFileSync(join(dir, 'log.txt'), 'utf8')).toBe('next ran\n')
    },
    120_000 * SLOW,
  )

  // The other half of the case above: what keeps the lock is the socket the runner hands the command, nothing else
  it.skipIf(win)(
    'frees the lock at once when a killed runner’s process was not handed the socket',
    async () => {
      const script = `
        import { spawn } from 'node:child_process'
        import { acquireLock } from './tooling/e2e-lock.ts'
        await acquireLock({ command: 'driver' })
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
        console.log('child ' + child.pid)
        setInterval(() => {}, 1000)
      `
      const driver = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: ROOT, env: { ...process.env, E2E_LOCK_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] })
      started.push(driver)
      let out = ''
      driver.stdout.on('data', (d: Buffer) => (out += d.toString()))
      const exited = new Promise<void>((resolve) => driver.on('exit', () => resolve()))
      const child = Number(await eventually(() => /child (\d+)/.exec(out)?.[1], 60_000))
      pids.push(child)
      driver.kill('SIGKILL')
      await exited
      expect(isAlive(child)).toBe(true)
      expect(await askHolder(port)).toBe('free')
    },
    120_000 * SLOW,
  )

  it(
    'hands back the command’s exit code, and 128 plus the signal for a command a signal ended',
    async () => {
      expect(await runner('process.exit(7)').done).toBe(7)
      // A command that kills itself with SIGKILL: 137 where there are signals; Windows ends the process with exit code 1
      expect(await runner("process.kill(process.pid, 'SIGKILL'); setInterval(() => {}, 1000)").done).toBe(win ? 1 : 137)
      expect(await askHolder(port)).toBe('free')
    },
    90_000 * SLOW,
  )

  it(
    'ends with 143 on a SIGTERM while it waits (Windows has no signal: the process is ended outright), and the holder keeps the lock',
    async () => {
      const holderRun = runner(forever('holder'))
      pids.push(await pidOf('holder'))
      const waiting = runner('process.exit(0)')
      await eventually(() => waiting.stderr().includes('held by pid') || undefined, 60_000)
      process.kill(waiting.child.pid ?? 0, 'SIGTERM')
      expect(await waiting.result).toEqual(win ? { code: 1, signal: null } : { code: 143, signal: null })
      expect(await askHolder(port)).toMatchObject({ holder: { pid: holderRun.child.pid } })
    },
    120_000 * SLOW,
  )

  // The macOS rehearsal of 0.1.0-beta.43: a SIGTERM between the wait's listeners going and the run's coming ended the runner by
  // the OS's default and its command kept running. Sent as the runner says it took the lock, inside that gap, several times.
  // The command never ends by itself, so the runner ends only if it passed the signal on, and the command is then gone (#1696)
  it.skipIf(win)(
    'passes on a SIGTERM that reaches it as it says it took the lock: the command ends, and so does the runner, with 143',
    async () => {
      for (let i = 0; i < 5; i++) {
        const r = runner(forever(`run${i}`))
        let sent = false
        r.child.stderr?.on('data', () => {
          if (sent || !r.stderr().includes('e2e lock: taken')) return
          sent = true
          process.kill(r.child.pid ?? 0, 'SIGTERM')
        })
        expect(await r.exited, `run ${i}`).toEqual({ code: 143, signal: null })
        // The command may have been ended before it wrote its pid; one that did write it is gone
        const pidFile = join(dir, `run${i}.pid`)
        const command = (() => {
          try {
            return Number(readFileSync(pidFile, 'utf8'))
          } catch {
            return null
          }
        })()
        if (command !== null) {
          pids.push(command)
          await eventually(() => !isAlive(command) || undefined, 10_000)
        }
        await r.result
        expect(await askHolder(port)).toBe('free')
      }
    },
    120_000 * SLOW,
  )

  it(
    'passes a SIGTERM that reaches it while the command runs on to the command, ends with 143, and gives the lock back',
    async () => {
      const running = runner(forever('cmd'))
      const command = await pidOf('cmd')
      pids.push(command)
      process.kill(running.child.pid ?? 0, 'SIGTERM')
      // Windows has no signal: the runner is ended outright, and its job object ends the command. `exited`, not `result`: a
      // command the runner left holding its pipes keeps `close` from coming
      expect(await running.exited).toEqual(win ? { code: 1, signal: null } : { code: 143, signal: null })
      await eventually(() => !isAlive(command) || undefined, 30_000)
      expect(await askHolder(port)).toBe('free')
    },
    120_000 * SLOW,
  )
})

describe('withoutSeparator (#1692)', () => {
  it('drops the bare -- that pnpm hands on, so a filter after it reaches Playwright', () => {
    expect(withoutSeparator(['test', '--config', 'c.ts', '--', 'tool-setup'])).toEqual(['test', '--config', 'c.ts', 'tool-setup'])
  })
  it('drops only the first, so a second -- still reaches the command', () => {
    expect(withoutSeparator(['a', '--', 'b', '--', 'c'])).toEqual(['a', 'b', '--', 'c'])
  })
  it('leaves other arguments alone', () => {
    expect(withoutSeparator(['test', '--grep', 'a--b', '--workers=1'])).toEqual(['test', '--grep', 'a--b', '--workers=1'])
  })
})
