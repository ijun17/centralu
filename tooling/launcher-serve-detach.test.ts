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
} from '../packaging/npm/centralu/bin/serve.mjs'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import { ownProcesses } from '../packages/agent-host/src/process.test-helpers.js'
import { pwsh7ModulePath } from '../packages/agent-host/src/links/windows-remote.test-helpers.js'
import { METHOD_RIGHTS } from '../packages/agent-host/src/rpc.js'
import { CLI, HOW, POSIX, ROOT, SOURCE_HOST, cli, cliEnv, connection, removeShippedHost, serve, serveCli, serveConnection, serveHostCredentials, shippedHost, started, tempDir, useServeHarness } from './launcher-serve.test-helpers.js'

useServeHarness()



describe('centralu serve --detach and --stop, end to end (the host as it ships, a temporary data folder)', () => {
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

  let own = ownProcesses()
  const alive = (pid: number) => own.alive(pid)
  beforeEach(() => {
    own = ownProcesses()
  })
  function cleanup(d: string) {
    for (const file of [SERVE_PID_FILE, 'host.lock']) {
      try {
        own.end([(JSON.parse(readFileSync(join(d, file), 'utf8')) as { pid: number }).pid])
      } catch {}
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
        const serveLog = readFileSync(join(d, 'serve.log'), 'utf8')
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
        const again = await cli(d, ['--detach'])
        expect(again.line).toMatchObject({ hostRunning: true })
        expect(again.line).not.toHaveProperty('stopped')
        expect(existsSync(join(d, SERVE_STOPPED_FILE))).toBe(false)
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'quit' })).line.stop).toMatchObject({ ok: true, wasRunning: true })
        expect(await connection(d)).toMatchObject({ hostRunning: false, stopped: { by: 'quit', at: expect.any(Number) } })
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'hub' })).line.stop).toMatchObject({ ok: true })
      } finally {
        cleanup(d)
      }
    },
    180_000 * SLOW,
  )

  it(
    'a --stop given while --detach starts the host waits for that start and stops the host, instead of answering that nothing runs',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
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
        await eventually(() => existsSync(join(d, SERVE_PID_FILE)), 60_000)
        expect((await connection(d)).hostRunning).toBe(false)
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
        const answeredBeforeTheHost = answered
        writeFileSync(join(d, 'test-gate'), '')

        const startedLine = (await detach).line
        expect(startedLine).toMatchObject({ hostRunning: true, detach: { ok: true, already: false } })
        expect(await ended).toBe(0)
        expect(answeredBeforeTheHost).toBe(false)
        expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ v: 1, stop: { ok: true, wasRunning: true, how: 'asked' } })
        expect((await connection(d))).toMatchObject({ hostRunning: false, stopped: { by: 'stop' } })
        expect(readStarting(d)).toEqual([])
      } finally {
        cleanup(d)
      }
    },
    180_000 * SLOW,
  )

  it.skipIf(!POSIX)(
    'outlives the process group of the session that started it',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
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
        const { pid, hostPid } = JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number; hostPid: number }
        const groups = [pid, hostPid].map((p) => Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(p)], { encoding: 'utf8' }).stdout.trim()))
        expect(groups.every((g) => g > 0)).toBe(true)
        expect(groups).not.toContain(session.pid)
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


describe('asking the host on the port without handing the token to anyone else (#838)', () => {
  const TOKEN = 'serve-token-'.padEnd(43, 'x')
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
      expect(heldHere(probe, tempDir())).toBe(false)
    } finally {
      await s.close()
    }
  })

  it('a program on the default port is not this folder’s serve: a folder with no recorded port that another host owns says so', async () => {
    const s = await squatter(DEFAULT_SERVE_PORT).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') return null
      throw e
    })
    const d = tempDir()
    const held = acquireInstanceLock(join(d, 'store.db'))
    expect(held.ok).toBe(true)
    try {
      expect(readServeState(d)).toBeNull()
      const run = serve(d, ['--port', String(await freePort())])
      expect(await run.exited).toBe(1)
      expect(run.out.stderr).not.toContain('is already running')
      expect(run.out.stderr).toContain(`belongs to another Centralu host (pid ${process.pid})`)
      expect((await cli(d, ['--connection'])).line).toMatchObject({ hostRunning: false, port: DEFAULT_SERVE_PORT })
      expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: false })
      if (s) expect(s.got.map((g) => JSON.parse(g).kind)).not.toContain('hello')
    } finally {
      if (held.ok) held.release()
      await s?.close()
    }
  }, 90_000 * SLOW)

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
        expect(await connection(d)).toMatchObject({ hostRunning: false, port: s.port })
      } finally {
        await s.close()
      }
    },
    90_000 * SLOW,
  )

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

  it.each([[false], [true]])('a host that listens but answers nothing in time is not ended (ifIdle %s)', async (ifIdle) => {
    const d = tempDir()
    ensureServeState(d)
    const held: Array<{ destroy(): void }> = []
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

  it('a real serve that kept its old key through --rotate-token is still stopped, and nothing else is signalled', async () => {
    const d = tempDir()
    const run = serve(d, ['--port', String(await freePort())])
    await run.until(/listening on 127\.0\.0\.1:\d+/)
    const hostPid = (JSON.parse(readFileSync(join(d, 'host.lock'), 'utf8')) as { pid: number }).pid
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

  it('reads the host protocol a version_mismatch names in its data, in the probe as in --stop', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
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


describe('the folder’s host on a system with no ps', () => {
  const lock = (d: string, v: unknown) => writeFileSync(join(d, 'host.lock'), JSON.stringify(v))
  const at = 1_000_000

  it('is the live process created by the time the lock was written, and not one given its number later', () => {
    const d = tempDir()
    lock(d, { pid: process.pid, started: null, at, by: 'serve' })
    const noPs = () => null
    expect(lockHolderIsAlive(d, noPs, () => at - 5_000)).toBe(true)
    expect(lockHolderIsAlive(d, noPs, () => at + 16)).toBe(true)
    expect(lockHolderIsAlive(d, noPs, () => at + 17)).toBe(false)
    expect(lockHolderIsAlive(d, noPs, () => at + 1_000)).toBe(false)
    expect(lockHolderIsAlive(d, noPs, () => at + 60_000)).toBe(false)
    for (const future of [Date.now() + 3_600_000, 1e20]) {
      lock(d, { pid: process.pid, started: null, at: future, by: 'serve' })
      expect(lockHolderIsAlive(d, noPs, () => 0)).toBe(false)
    }
    lock(d, { pid: process.pid, started: null, at, by: 'serve' })
    expect(lockHolderIsAlive(d, noPs, () => null)).toBe(false)
    lock(d, { pid: process.pid, started: null, by: 'serve' })
    expect(lockHolderIsAlive(d, noPs, () => 0)).toBe(false)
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
    lock(d, { pid: process.pid, started: null, at: created! - 1_000, by: 'serve' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
  })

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
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    expect(foreignHolder(d)).toEqual({ pid: process.pid, started })
    lock(d, { pid: process.pid, started, by: 'app' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    expect(foreignHolder(d)).toMatchObject({ pid: process.pid, by: 'app' })
    lock(d, { pid: process.pid, started, by: 'serve' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(true)
    expect(foreignHolder(d)).toBeNull()
    lock(d, { pid: process.pid, started })
    writeFileSync(join(d, SERVE_PID_FILE), JSON.stringify({ pid: 1, hostPid: process.pid, port: 1 }))
    expect(startedByServe(d)).toBe(false)
    lock(d, { pid: process.pid, started, by: 'serve' })
    expect(heldHere({ running: false, unproven: true }, d, undefined, false)).toBe(false)
    expect(heldHere({ running: true }, d, undefined, false)).toBe(true)
    lock(d, { pid: process.pid, started: 'Thu Jan  1 00:00:00 1970' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    lock(d, { pid: process.pid, started: null, by: 'serve' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: true }, d)).toBe(true)
  })
})
