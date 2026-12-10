/**
 * `centralu serve --detach` and `--stop` with the host as it ships, asking the host on the port without handing the token
 * on (#838), and finding the folder's host by its lock (the harness: launcher-serve.test-helpers.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { acquireInstanceLock } from '../packages/agent-host/src/dev-services/instance-lock.js'
import { HostServer } from '../packages/agent-host/src/transport/server.js'
import { createRequire } from 'node:module'
import { createHmac } from 'node:crypto'
import {
  DEFAULT_SERVE_PORT,
  SERVE_PID_FILE,
  ensureServeState,
  readServeState,
  recordServePort,
  probeHost,
  askHostToStop,
  heldHere,
  startedByServe,
  foreignHolder,
  lockHolderIsAlive,
  lockHolderPid,
  lockHolder,
  stopServedHost,
  processStartTime,
  processCreatedAt,
  SERVE_STOPPED_FILE,
  readStarting,
  // @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
} from '../packaging/npm/centralu/bin/serve.mjs'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import { ownProcesses } from '../packages/agent-host/src/process.test-helpers.js'
import { pwsh7ModulePath } from '../packages/agent-host/src/links/windows-remote.test-helpers.js'
import { METHOD_RIGHTS } from '../packages/agent-host/src/rpc.js'
import { CLI, HOW, POSIX, ROOT, SOURCE_HOST, cli, cliEnv, connection, removeShippedHost, serve, serveCli, serveConnection, serveHostCredentials, shippedHost, started, tempDir, useServeHarness } from './launcher-serve.test-helpers.js'

useServeHarness()



describe('centralu serve --detach and --stop, end to end (the host as it ships, a temporary data folder)', () => {
  /*
   * The host as a release ships it (#2144): `--detach` gives the host it starts 30 s to answer, a bound for that build.
   * Run from source, the host first loads every module through the TypeScript loader, which under a full suite's load can
   * take most of that before the host says a word (measured on one Windows machine beside 24 busy processes, 2026-11-09:
   * 24 s to the source host's first line, the bound missed in 6 of 8 runs; the bundle under the same load answered in 22 s)
   */
  let shipped: { entry: string; dir: string } | null = null
  beforeAll(async () => {
    shipped = await shippedHost()
  }, 120_000 * SLOW)
  afterAll(async () => {
    if (shipped) await removeShippedHost(shipped.dir)
  })
  const entry = () => ({ CENTRALU_HOST_ENTRY: shipped!.entry })
  const cli = (d: string, args: string[], extra: NodeJS.ProcessEnv = {}) => serveCli(d, args, { ...entry(), ...extra })
  const connection = (d: string) => serveConnection(d, entry())

  // What a test has seen end is not signalled afterwards: its number may be someone else's by then (#1308)
  let own = ownProcesses()
  const alive = (pid: number) => own.alive(pid)
  beforeEach(() => {
    own = ownProcesses()
  })
  /** Ends what a failed test left running: only the processes this data folder's files name, which this test started and has not seen end */
  function cleanup(d: string) {
    for (const file of [SERVE_PID_FILE, 'host.lock']) {
      try {
        own.end([(JSON.parse(readFileSync(join(d, file), 'utf8')) as { pid: number }).pid])
      } catch {
        // not there
      }
    }
  }

  it(
    'starts the host in the background and returns once it answers, then stops it in order on request',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        const started = await cli(d, ['--detach', '--port', String(port)])
        expect(started.code).toBe(0)
        expect(started.line).toMatchObject({ v: 1, port, hostRunning: true, detach: { ok: true, how: HOW, already: false } })
        const pids = JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number; hostPid: number }
        expect(alive(pids.pid) && alive(pids.hostPid)).toBe(true)

        // A second --detach finds it and starts nothing
        const again = await cli(d, ['--detach'])
        expect(again.line).toMatchObject({ hostRunning: true, detach: { ok: true, already: true } })

        const stopped = await cli(d, ['--stop'])
        expect(stopped.line).toEqual({ v: 1, stop: { ok: true, wasRunning: true, how: 'asked' } })
        const log = readFileSync(join(d, 'host.log'), 'utf8')
        expect(log).toContain('[agent-host] asked to stop (centralu serve --stop)')
        expect(log).toContain('[agent-host] shutting down')
        expect(alive(pids.hostPid)).toBe(false)
        expect(existsSync(join(d, SERVE_PID_FILE))).toBe(false)
        expect((await connection(d)).hostRunning).toBe(false)
        // serve.log has the launcher's start, and not the token
        const serveLog = readFileSync(join(d, 'serve.log'), 'utf8')
        // How it was started, and on Windows why not in the sign-in (#1223)
        expect(serveLog).toMatch(
          {
            setsid: /started in the background through setsid \(pid \d+/,
            wsl: /started in the background through a WMI-created wsl\.exe \(pid \d+/,
            wmi: /started in the background through WMI: the sign-in task is turned off \(CENTRALU_SIGNIN_TASK=off\) \(pid \d+/,
          }[HOW],
        )
        expect(serveLog).not.toContain(String(started.line.token))

        expect((await cli(d, ['--stop'])).line).toMatchObject({ v: 1, stop: { ok: true, wasRunning: false } })
      } finally {
        cleanup(d)
      }
    },
    120_000 * SLOW,
  )

  /*
   * #1143: the person's stop is remembered, so a linked hub does not start the host again by itself; the hub's own stop
   * (an update) is not the person's, and the next host to start here, whoever starts it, takes the mark away
   */
  it(
    'remembers the person’s --stop for --connection, not the hub’s, and the next start takes it away',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        expect((await cli(d, ['--detach', '--port', String(port)])).line).toMatchObject({ hostRunning: true })
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'hub' })).line.stop).toMatchObject({ ok: true, wasRunning: true })
        expect(await connection(d)).not.toHaveProperty('stopped')
        expect((await cli(d, ['--detach'])).line).toMatchObject({ hostRunning: true })
        expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: true })
        const line = await connection(d)
        expect(line).toMatchObject({ hostRunning: false, stopped: { by: 'stop', at: expect.any(Number) } })
        // Started again (here --detach, as a hub does at the person's Start): the host removes the mark
        const again = await cli(d, ['--detach'])
        expect(again.line).toMatchObject({ hostRunning: true })
        expect(again.line).not.toHaveProperty('stopped')
        expect(existsSync(join(d, SERVE_STOPPED_FILE))).toBe(false)
        // The window's "Quit completely" (#1466): the mark says the person quit Centralu there, which the hub words that way
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'quit' })).line.stop).toMatchObject({ ok: true, wasRunning: true })
        expect(await connection(d)).toMatchObject({ hostRunning: false, stopped: { by: 'quit', at: expect.any(Number) } })
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'hub' })).line.stop).toMatchObject({ ok: true })
      } finally {
        cleanup(d)
      }
    },
    180_000 * SLOW,
  )

  /*
   * #2150: a --stop given while --detach was starting the host found nothing running (the host had not taken the folder
   * yet), said so, wrote the person's stopped mark, and the host came up after it anyway. The host here waits at a gate in
   * the data folder before it loads, so --stop is given while the start is surely in progress, and the gate opens only
   * once --stop has answered or said it waits: the order is fixed by those events, not by how fast the machine is.
   */
  it(
    'a --stop given while --detach starts the host waits for that start and stops the host, instead of answering that nothing runs',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        // The shipped host behind a gate: `--db <data>/store.db` names the folder, where the test opens it
        const gated = join(shipped!.dir, 'gated-main.mjs')
        writeFileSync(
          gated,
          [
            "import { existsSync } from 'node:fs'",
            "import { dirname, join } from 'node:path'",
            "const gate = join(dirname(process.argv[process.argv.indexOf('--db') + 1]), 'test-gate')",
            'while (!existsSync(gate)) await new Promise((r) => setTimeout(r, 50))',
            "await import('./main.mjs')",
            '',
          ].join('\n'),
        )
        const detach = cli(d, ['--detach', '--port', String(port)], { CENTRALU_HOST_ENTRY: gated })
        // The launcher has started its host, which waits at the gate: nothing holds the folder or answers yet
        await eventually(() => existsSync(join(d, SERVE_PID_FILE)), 60_000)
        expect((await connection(d)).hostRunning).toBe(false)
        // The launcher names its own start, beside --detach's
        const launcherPid = (JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number }).pid
        expect(readStarting(d).map((r: { pid: number }) => r.pid)).toContain(launcherPid)

        const stop = spawn(process.execPath, [CLI, 'serve', '--stop'], { cwd: ROOT, env: { ...cliEnv(d), ...entry() }, stdio: ['ignore', 'pipe', 'pipe'] })
        started.push(stop)
        let out = ''
        let err = ''
        stop.stdout.on('data', (b) => (out += String(b)))
        const ended = new Promise<number | null>((r) => stop.once('close', r))
        let answered = false
        void ended.then(() => (answered = true))
        await new Promise<void>((r) => {
          stop.stderr.on('data', (b) => {
            err += String(b)
            if (/waiting for it, to stop it/.test(err)) r()
          })
          void ended.then(() => r())
        })
        // Before the fix --stop had already answered here, before any host ran
        const answeredBeforeTheHost = answered
        writeFileSync(join(d, 'test-gate'), '')

        const startedLine = (await detach).line
        expect(startedLine).toMatchObject({ hostRunning: true, detach: { ok: true, already: false } })
        expect(await ended).toBe(0)
        expect(answeredBeforeTheHost).toBe(false)
        expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ v: 1, stop: { ok: true, wasRunning: true, how: 'asked' } })
        // The stop and the folder agree: no host, and the person's stop noted
        expect((await connection(d))).toMatchObject({ hostRunning: false, stopped: { by: 'stop' } })
        expect(readStarting(d)).toEqual([])
      } finally {
        cleanup(d)
      }
    },
    180_000 * SLOW,
  )

  // The process group is POSIX's. Windows has no group to kill at once; its counterpart is the first test above, where the
  // host started through WMI belongs to no session at all
  it.skipIf(!POSIX)(
    'outlives the process group of the session that started it',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        // A shell standing in for the ssh session: it runs --detach, then stays, as a session would
        const session = spawn('/bin/sh', ['-c', `"${process.execPath}" "${CLI}" serve --detach --port ${port}; sleep 60`], {
          cwd: ROOT,
          env: { ...cliEnv(d), ...entry() },
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        })
        started.push(session)
        let out = ''
        session.stdout.on('data', (b) => (out += String(b)))
        const deadline = Date.now() + 60_000
        while (!out.includes('"hostRunning":true') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
        expect(out).toContain('"detach":{"ok":true')
        /*
         * What lets the launcher and the host outlive the session is being outside its process group (#845). The test
         * used to kill the group, wait a fixed second and find the host answering, which a loaded machine could do
         * before a kill that reached the host had landed. The groups are read first, so no wait decides it.
         */
        const { pid, hostPid } = JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number; hostPid: number }
        const groups = [pid, hostPid].map((p) => Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(p)], { encoding: 'utf8' }).stdout.trim()))
        expect(groups.every((g) => g > 0)).toBe(true)
        expect(groups).not.toContain(session.pid)
        // The session ends the way sshd can end one: every process in its group, at once
        const ended = new Promise((r) => session.once('exit', r))
        process.kill(-session.pid!, 'SIGKILL')
        await ended
        expect(alive(pid) && alive(hostPid)).toBe(true)
        expect((await connection(d)).hostRunning).toBe(true)
        expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, how: 'asked' })
      } finally {
        cleanup(d)
      }
    },
    120_000 * SLOW,
  )
})


/*
 * `serve --connection`, `serve` and `serve --stop` ask the host on the recorded port with the token (#838). Another
 * account on the linked machine can hold that port while the host is down: the token goes out only after the host
 * proves it holds it, and `proof` in the line comes from the installed build, not from whatever answers.
 */
describe('asking the host on the port without handing the token to anyone else (#838)', () => {
  const TOKEN = 'serve-token-'.padEnd(43, 'x')
  // `ws` is the host's dependency, not the root's: taken from there
  type Peer = { on(e: 'message', f: (d: unknown) => void): void; send(s: string): void }
  type Wss = { on(e: 'connection', f: (ws: Peer) => void): void; once(e: 'listening', f: () => void): void; once(e: 'error', f: (err: Error) => void): void; address(): unknown; close(f: () => void): void }
  const { WebSocketServer } = createRequire(join(ROOT, 'packages/agent-host/package.json'))('ws') as { WebSocketServer: new (o: { port: number; host: string }) => Wss }
  async function squatter(port = 0) {
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    await new Promise<void>((r, reject) => {
      wss.once('listening', () => r())
      wss.once('error', reject)
    })
    const got: string[] = []
    // It answers a prove with a guess, and a hello as a host would
    wss.on('connection', (ws) => ws.on('message', (d) => {
      got.push(String(d))
      const f = JSON.parse(String(d)) as { kind: string; nonce?: string }
      ws.send(JSON.stringify(f.kind === 'prove' ? { kind: 'proof', nonce: f.nonce, mac: 'A'.repeat(43) } : { kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0 }))
    }))
    return { port: (wss.address() as { port: number }).port, got, close: () => new Promise<void>((r) => wss.close(() => r())) }
  }

  it('a program on the port gets a nonce, never the token, from the probe and from --stop', async () => {
    const s = await squatter()
    try {
      const probe = await probeHost({ port: s.port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })
      expect(probe).toEqual({ running: false, unproven: true })
      expect(await askHostToStop({ port: s.port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toMatchObject({ ok: false })
      expect(s.got.join('\n')).not.toContain(TOKEN)
      expect(s.got.map((g) => JSON.parse(g).kind)).toEqual(['prove', 'prove'])
      // Not this folder's host: no live lock holder
      expect(heldHere(probe, tempDir())).toBe(false)
    } finally {
      await s.close()
    }
  })

  /*
   * A hub's ssh forwards 127.0.0.1:DEFAULT_SERVE_PORT to a linked machine's serve host, so on a hub a stranger answers
   * on the default port. A folder with no recorded port is probed there; its answer is not this folder's, even while
   * a live process holds the folder's lock (the Centralu app, a keeper, another serve).
   */
  it('a program on the default port is not this folder’s serve: a folder with no recorded port that another host owns says so', async () => {
    // The default port may be held already (on a hub it is ssh): that is such a stranger too
    const s = await squatter(DEFAULT_SERVE_PORT).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') return null
      throw e
    })
    const d = tempDir()
    // This test process stands in for the Centralu app that owns the folder
    const held = acquireInstanceLock(join(d, 'store.db'))
    expect(held.ok).toBe(true)
    try {
      expect(readServeState(d)).toBeNull()
      const run = serve(d, ['--port', String(await freePort())])
      expect(await run.exited).toBe(1)
      expect(run.out.stderr).not.toContain('is already running')
      expect(run.out.stderr).toContain(`belongs to another Centralu host (pid ${process.pid})`)
      // --connection and --stop read the same probe: nothing of this folder's runs
      expect((await cli(d, ['--connection'])).line).toMatchObject({ hostRunning: false, port: DEFAULT_SERVE_PORT })
      expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: false })
      if (s) expect(s.got.map((g) => JSON.parse(g).kind)).not.toContain('hello')
    } finally {
      if (held.ok) held.release()
      await s?.close()
    }
  }, 90_000 * SLOW)

  /*
   * #1722: serve.json names the port, a stranger answers there (a hub's ssh forward to a linked machine's serve) and
   * another process holds the folder's lock. The lock holder is a separate child process, as the app's host is: a
   * launcher that signals it must not take the test down with it (#1721 review).
   */
  function lockHolderProcess(dir: string, by?: 'app' | 'keeper' | 'serve') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    started.push(child)
    const pid = child.pid!
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    writeFileSync(join(dir, 'host.lock'), JSON.stringify({ pid, started: processStartTime(pid), at: Date.now(), ...(by ? { by } : {}) }))
    return { pid, exited, alive: () => child.exitCode === null && child.signalCode === null }
  }

  it.each([['app'], ['keeper'], [undefined]] as const)(
    'a program on the recorded port is not this folder’s serve while another host holds the lock (started by %s): --stop names it and leaves it',
    async (by) => {
      const s = await squatter()
      const d = tempDir()
      const holder = lockHolderProcess(d, by)
      try {
        ensureServeState(d)
        recordServePort(d, s.port)
        const stopped = (await cli(d, ['--stop'])).line.stop
        expect(stopped).toMatchObject({ ok: true, wasRunning: false, heldByOther: true })
        expect(stopped.message).toContain(`belongs to another Centralu host (pid ${holder.pid})`)
        expect(holder.alive()).toBe(true)
        expect(s.got.map((g) => JSON.parse(g).kind)).not.toContain('hello')
        // The same answer for the other two commands that read the probe
        expect(await connection(d)).toMatchObject({ hostRunning: false, port: s.port })
      } finally {
        await s.close()
      }
    },
    90_000 * SLOW,
  )

  /*
   * The guard inside stopServedHost, past the probe: the host answers with this folder's key, so the folder counts as held
   * here, but the lock says the app's or the keeper's host holds it. Asking it to stop is the most that may happen; no
   * signal, however long it stays up (#1722 review).
   */
  it.skipIf(!POSIX).each([['app'], ['keeper']] as const)('a host that proves the key but is held by the %s is asked to stop and never signalled', async (by) => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const holder = lockHolderProcess(d, by)
    const server = new HostServer({ rights: METHOD_RIGHTS, port: readServeState(d).port!, ...serveHostCredentials(d), onRpc: async () => ({}), build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '1.0.0' } })
    await server.listen()
    const signals: Array<[number, string]> = []
    try {
      const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, platform: 'linux', timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]) })
      expect(signals).toEqual([])
      expect(holder.alive()).toBe(true)
      expect(stopped).toMatchObject({ ok: false, wasRunning: true })
      expect(stopped.message).toContain(`pid ${holder.pid}`)
    } finally {
      await server.close()
    }
  }, 30_000 * SLOW)

  /*
   * A record whose writer cannot be identified (its creation unreadable, as another logon's process on Windows, and no
   * start time recorded) names any process that got a dead host's pid, however young the record: waited on, never signalled
   */
  it('a stop never signals a process host.lock names that it cannot identify as its writer, however young the record', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const stranger = lockHolderProcess(d, 'serve')
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: stranger.pid, started: null, at: Date.now(), by: 'serve' }))
    const signals: Array<[number, string]> = []
    const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]), createdAt: () => null })
    expect(signals).toEqual([])
    expect(stopped).toMatchObject({ ok: true, wasRunning: false })
    expect(stopped.message).toContain('centralu serve is not running')
    expect(stranger.alive()).toBe(true)
  }, 30_000 * SLOW)

  /*
   * What stays stoppable (#838): a host that cannot prove the key (still on the key it had before --rotate-token) which
   * serve started, as its lock says.
   */
  it('a host that cannot prove the key is stopped by signal when its lock says serve started it', async () => {
    const s = await squatter()
    const d = tempDir()
    const holder = lockHolderProcess(d, 'serve')
    try {
      ensureServeState(d)
      recordServePort(d, s.port)
      const stopped = await cli(d, ['--stop'])
      expect(stopped.line.stop).toMatchObject({ ok: true, wasRunning: true, how: POSIX ? 'signal' : 'ended' })
      await holder.exited
      expect(holder.alive()).toBe(false)
    } finally {
      await s.close()
    }
  }, 90_000 * SLOW)

  /*
   * #1903: a host that took the folder's lock and then hung before it listened. Nothing answers on the port, so the
   * probe alone said "not running" and signalled nothing; the version started next then failed on the lock this one
   * keeps. The lock names it and says serve started it, so it is stopped by that pid.
   */
  it('a host that holds the lock but never listened is stopped by the pid its lock names', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const holder = lockHolderProcess(d, 'serve')
    const stopped = await cli(d, ['--stop'])
    expect(stopped.line.stop).toMatchObject({ ok: true, wasRunning: true, how: POSIX ? 'signal' : 'ended' })
    await holder.exited
    expect(holder.alive()).toBe(false)
  }, 90_000 * SLOW)

  /*
   * #1906 review: a host that listens but whose event loop is stalled answers no probe within 2 s either. It is running,
   * with turns and terminals, so it is not ended without its shutdown: only a port where nothing listens counts. And the
   * hand-over's stop (`ifIdle`), which asks again for 30 minutes, never ends a host it could not ask.
   */
  it.each([[false], [true]])('a host that listens but answers nothing in time is not ended (ifIdle %s)', async (ifIdle) => {
    const d = tempDir()
    ensureServeState(d)
    const held: Array<{ destroy(): void }> = []
    // Takes each connection and never answers it, as a host whose event loop is blocked
    const stalled = createServer((socket) => void held.push(socket))
    await new Promise<void>((r) => stalled.listen(0, '127.0.0.1', () => r()))
    try {
      recordServePort(d, (stalled.address() as { port: number }).port)
      const holder = lockHolderProcess(d, 'serve')
      const signals: Array<[number, string]> = []
      const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, ifIdle, timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]) })
      expect(signals).toEqual([])
      expect(holder.alive()).toBe(true)
      expect(stopped).toMatchObject({ ok: true, wasRunning: false })
    } finally {
      for (const s of held) s.destroy()
      await new Promise<void>((r) => stalled.close(() => r()))
    }
  }, 60_000 * SLOW)

  it('the hand-over’s stop does not end a lock holder that never listened either: it is not idle, it is not answering', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const holder = lockHolderProcess(d, 'serve')
    const signals: Array<[number, string]> = []
    const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, ifIdle: true, timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]) })
    expect(signals).toEqual([])
    expect(holder.alive()).toBe(true)
    expect(stopped).toMatchObject({ ok: false, wasRunning: true })
  }, 60_000 * SLOW)

  // On Windows no signal reaches the launcher, so the host is ended and the launcher goes with it (#1723)
  it('a real serve that kept its old key through --rotate-token is still stopped, and nothing else is signalled', async () => {
    const d = tempDir()
    const run = serve(d, ['--port', String(await freePort())])
    await run.until(/listening on 127\.0\.0\.1:\d+/)
    const hostPid = (JSON.parse(readFileSync(join(d, 'host.lock'), 'utf8')) as { pid: number }).pid
    // Prints no JSON line: not `cli`
    expect(spawnSync(process.execPath, [CLI, 'serve', '--rotate-token'], { cwd: ROOT, env: cliEnv(d) }).status).toBe(0)
    const stopped = await cli(d, ['--stop'])
    expect(stopped.line.stop).toMatchObject({ ok: true, wasRunning: true, how: POSIX ? 'signal' : 'ended' })
    await run.exited
    expect(() => process.kill(hostPid, 0)).toThrow()
  }, 120_000 * SLOW)

  it('the real host proves it and then gets the hello', async () => {
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: async () => ({}), build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '9.9.9' } })
    const port = await server.listen()
    try {
      expect(await probeHost({ port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toEqual({ running: true, protocolVersion: PROTOCOL_VERSION, version: '9.9.9' })
    } finally {
      await server.close()
    }
  })

  /*
   * A refusal for another protocol names the host's in `data` for a program to read (server.ts), and in the sentence
   * for a person. `--stop` read `data` first; the probe behind `--connection` read only the sentence, so a rewording
   * there would have reported no protocol. Both read it the same way now.
   */
  it('reads the host protocol a version_mismatch names in its data, in the probe as in --stop', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    // It proves it holds the token, then refuses the hello for its protocol
    wss.on('connection', (ws) => ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as { kind: string; nonce?: string }
      if (f.kind === 'prove') return ws.send(JSON.stringify({ kind: 'proof', nonce: f.nonce, mac: createHmac('sha256', TOKEN).update(`centralu host proof v1\0${f.nonce}`).digest('base64url') }))
      ws.send(JSON.stringify({ kind: 'res', id: null, ok: false, error: { code: 'version_mismatch', message: 'Update Centralu.', retryable: false, data: { protocolVersion: 7 } } }))
    }))
    const port = (wss.address() as { port: number }).port
    try {
      expect(await probeHost({ port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toEqual({ running: true, protocolVersion: 7 })
      expect(await askHostToStop({ port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toMatchObject({ ok: false, protocolVersion: 7 })
    } finally {
      await new Promise<void>((r) => wss.close(() => r()))
    }
  })
})


/*
 * A host.lock a dead host left names a pid another process of the same user may have now (#838 review): counted as the
 * folder's host, `--stop` would signal that stranger. Only the process that started when the lock says counts.
 */
describe('the pid host.lock names', () => {
  it('reads it as a host writes it, and nothing else', () => {
    const d = tempDir()
    expect(lockHolderPid(d)).toBeNull()
    const at = (text: string) => {
      writeFileSync(join(d, 'host.lock'), text)
      return lockHolderPid(d)
    }
    expect(at(JSON.stringify({ pid: 4242, started: 'Thu Oct 16 10:00:00 2026' }))).toBe(4242)
    expect(at(JSON.stringify({ pid: 4242 }))).toBe(4242)
    for (const bad of ['0', '{"pid":0}', '{"pid":-3}', '{"pid":"4242"}', '{"pid":4.5}', '"4242"', '4242', '4.0', 'null', 'not a lock', '']) expect(at(bad), bad).toBeNull()
  })

  // So a serve refused on a folder says whose host holds it (#1223): what it says, never what it does not
  it('reads who started that host when the lock says, and nothing it does not know', () => {
    const d = tempDir()
    const at = (v: unknown) => {
      writeFileSync(join(d, 'host.lock'), JSON.stringify(v))
      return lockHolder(d)
    }
    expect(at({ pid: 4242, started: null, by: 'app', at: 1 })).toEqual({ pid: 4242, started: null, at: 1, by: 'app' })
    expect(at({ pid: 4242, started: null, by: 'serve', from: { hub: 'Mac' } })).toEqual({ pid: 4242, started: null, by: 'serve' })
    expect(at({ pid: 4242, started: null, by: 'robot' })).toEqual({ pid: 4242, started: null })
  })
})


/*
 * Windows has no `ps`, and its host records no start time, only `at`: the process that wrote the lock was created by then
 * (#1723). Before, `--stop` after `--rotate-token` found no host held the folder and left it listening.
 */
describe('the folder’s host on a system with no ps', () => {
  const lock = (d: string, v: unknown) => writeFileSync(join(d, 'host.lock'), JSON.stringify(v))
  const at = 1_000_000

  it('is the live process created by the time the lock was written, and not one given its number later', () => {
    const d = tempDir()
    lock(d, { pid: process.pid, started: null, at, by: 'serve' })
    const noPs = () => null
    expect(lockHolderIsAlive(d, noPs, () => at - 5_000)).toBe(true)
    // Within a clock tick of it: the two readings of the clock
    expect(lockHolderIsAlive(d, noPs, () => at + 16)).toBe(true)
    // Created later: the host that wrote the lock died and its number went to another process
    expect(lockHolderIsAlive(d, noPs, () => at + 17)).toBe(false)
    expect(lockHolderIsAlive(d, noPs, () => at + 1_000)).toBe(false)
    expect(lockHolderIsAlive(d, noPs, () => at + 60_000)).toBe(false)
    // A lock written in the future (a clock set back since) proves nothing, whenever the process was created
    for (const future of [Date.now() + 3_600_000, 1e20]) {
      lock(d, { pid: process.pid, started: null, at: future, by: 'serve' })
      expect(lockHolderIsAlive(d, noPs, () => 0)).toBe(false)
    }
    lock(d, { pid: process.pid, started: null, at, by: 'serve' })
    // Cannot be told when it was created, or when the lock was written
    expect(lockHolderIsAlive(d, noPs, () => null)).toBe(false)
    lock(d, { pid: process.pid, started: null, by: 'serve' })
    expect(lockHolderIsAlive(d, noPs, () => 0)).toBe(false)
    // Not alive at all
    lock(d, { pid: 2 ** 22 + 12345, started: null, at, by: 'serve' })
    expect(lockHolderIsAlive(d, noPs, () => at - 5_000)).toBe(false)
  })

  it.skipIf(POSIX)('reads when a process of its own was created, within the lock the host wrote for it', () => {
    const created = processCreatedAt(process.pid)
    expect(created).toBeGreaterThan(0)
    expect(Math.abs(created! - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000)
    const d = tempDir()
    lock(d, { pid: process.pid, started: null, at: Date.now(), by: 'serve' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(true)
    // A stale lock naming this live process, written before it was created: not its host, so `--stop` leaves it alone
    lock(d, { pid: process.pid, started: null, at: created! - 1_000, by: 'serve' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
  })

  // A CI runner's shell is PowerShell 7: every lock held on Windows read as dead, and `--stop` left a hung host (#1906)
  it.skipIf(POSIX)('reads it when started under PowerShell 7, whose module path Windows PowerShell inherits', () => {
    vi.stubEnv('PSModulePath', pwsh7ModulePath(tempDir()))
    try {
      expect(processCreatedAt(process.pid)).toBeGreaterThan(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.skipIf(!POSIX)('knows nothing of a creation time where ps tells the start', () => {
    expect(processCreatedAt(process.pid)).toBeNull()
  })
})


describe.skipIf(!POSIX)('the folder’s host, by the lock and the start time it records', () => {
  const lock = (d: string, v: unknown) => writeFileSync(join(d, 'host.lock'), typeof v === 'string' ? v : JSON.stringify(v))

  it('is the live process that started when host.lock says, and nothing else', () => {
    const d = tempDir()
    const started = processStartTime(process.pid)
    expect(started).toEqual(expect.any(String))
    lock(d, { pid: process.pid, started })
    expect(lockHolderIsAlive(d)).toBe(true)
    // Alive, but nothing says serve started it (the app, a keeper, or a host started by hand): not serve's
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    expect(foreignHolder(d)).toEqual({ pid: process.pid, started })
    lock(d, { pid: process.pid, started, by: 'app' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    expect(foreignHolder(d)).toMatchObject({ pid: process.pid, by: 'app' })
    lock(d, { pid: process.pid, started, by: 'serve' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(true)
    expect(foreignHolder(d)).toBeNull()
    // A lock without 'by' is not serve's, whatever serve.pid names
    lock(d, { pid: process.pid, started })
    writeFileSync(join(d, SERVE_PID_FILE), JSON.stringify({ pid: 1, hostPid: process.pid, port: 1 }))
    expect(startedByServe(d)).toBe(false)
    lock(d, { pid: process.pid, started, by: 'serve' })
    // An answer on a port serve.json does not name (the default one) is not this folder's, lock holder or not
    expect(heldHere({ running: false, unproven: true }, d, undefined, false)).toBe(false)
    expect(heldHere({ running: true }, d, undefined, false)).toBe(true)
    // The same pid, started at another time: the pid was reused
    lock(d, { pid: process.pid, started: 'Thu Jan  1 00:00:00 1970' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    // No start time (its host found no `ps`): cannot be told apart, so not counted
    lock(d, { pid: process.pid, started: null, by: 'serve' })
    expect(lockHolderIsAlive(d)).toBe(false)
    // A proven host is the host whatever the lock says
    expect(heldHere({ running: true }, d)).toBe(true)
  })
})
