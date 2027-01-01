import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { PROTOCOL_VERSION, type StoreWork, storeWorkWords } from '@cc/protocol'
import { acquireInstanceLock } from '../packages/agent-host/src/dev-services/instance-lock.js'
import { credentialCheck } from '../packages/agent-host/src/lifecycle/serve-credentials.js'
import { generateKeyPairSync } from 'node:crypto'
import { hostLinkKey, linkPublicKeyOf } from '../packages/agent-host/src/transport/link-keys.js'
import {
  connectionLine,
  DEFAULT_SERVE_PORT,
  runDetach,
  runStop,
  STOP_RESERVE_MS,
  LOCK_GRACE_MS,
  SERVE_PID_FILE,
  ensureServeState,
  readServeState,
  recordServePort,
  verifierOf,
  limitedOf,
  SERVE_STATE_FILE,
  listensHere,
  lockHolderIsAlive,
  lockHolder,
  runServe,
  processStartTime,
  STARTING_MAX_MS,
  clearStarting,
  liveStarts,
  markStarting,
  readStarting,
  startingNow,
  storeWork,
  storeWorkText,
  isLockWriter,
  describe as describeServe,
  readStopped,
} from '../packaging/npm/centralu/bin/serve.mjs'
import { isAlive } from '../packaging/npm/centralu/bin/serve-util.mjs'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import { CLI, HOW, POSIX, ROOT, SOURCE_HOST, askHost, cli, cliEnv, connection, fakeClock, hello, keyLink, pastTheGrace, serve, tempDir, useServeHarness } from './launcher-serve.test-helpers.js'

useServeHarness()


describe('centralu serve, end to end (a host from source, a temporary data folder)', () => {
  it(
    'serves on 127.0.0.1 with its token, reports itself in --connection, refuses a second serve, and stops on SIGTERM (--stop on Windows)',
    async () => {
      const d = tempDir()
      const before = await connection(d)
      expect(before).toMatchObject({ v: 1, port: DEFAULT_SERVE_PORT, protocolVersion: PROTOCOL_VERSION, dataDir: d, hostRunning: false })

      chmodSync(d, 0o755)
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      if (POSIX) expect(statSync(d).mode & 0o777).toBe(0o700)

      const info = await connection(d)
      expect(info).toMatchObject({ v: 1, port, limited: before.limited, protocolVersion: PROTOCOL_VERSION, dataDir: d, hostRunning: true, proof: true })
      expect(before.proof).toBe(true)
      expect(info.token).toBeUndefined()
      expect(String(info.limited)).toMatch(/^ccl1:/)

      const paired = (await cli(d, ['--connection', '--pair', 'hub:test'])).line
      expect(paired).toMatchObject({ token: expect.any(String), credential: expect.stringMatching(/^[0-9a-f]{8}$/), others: [] })
      expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).not.toContain(String(paired.token))
      const ok = await hello(port, String(paired.token))
      expect(ok).toMatchObject({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, elevated: expect.any(Boolean) })
      expect(await hello(port, String(info.limited))).toMatchObject({ kind: 'hello_ok' })
      await expect(hello(port, String(readServeState(d).key))).rejects.toThrow(/closed 4001/)
      await expect(hello(port, 'not-the-token')).rejects.toThrow(/closed 4001/)
      const revoked = await cli(d, ['--revoke', String(paired.credential)])
      expect(revoked.code).toBe(0)
      expect(revoked.stderr).toContain(
        `withdrew ${String(paired.credential)}. A running host refuses its next hello with it and closes a connection already open with it within a second.
`,
      )
      await expect(hello(port, String(paired.token))).rejects.toThrow(/closed 4001/)

      const second = serve(d, [])
      expect(await second.exited).toBe(1)
      expect(second.out.stderr).toContain(`centralu serve is already running for ${d} on 127.0.0.1:${port}`)

      if (POSIX) s.child.kill('SIGTERM')
      else expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: true })
      expect(await s.exited).toBe(0)
      expect(s.out.stderr).toContain('[agent-host] shutting down')
      expect(s.out.stdout).toBe('')
      expect(s.out.stderr).not.toContain(String(paired.token))
      expect(s.out.stderr).not.toContain(String(readServeState(d).key))
      expect((await connection(d)).hostRunning).toBe(false)
    },
    90_000 * SLOW,
  )

  it('--revoke of an id nothing has says so, names the file and where the ids are listed, and exits 1', async () => {
    const d = tempDir()
    ensureServeState(d)
    const revoked = await cli(d, ['--revoke', 'deadbeef'])
    expect(revoked.code).toBe(1)
    expect(revoked.line).toMatchObject({ v: 1, revoked: false, id: 'deadbeef' })
    expect(revoked.stderr).toContain(`no credential deadbeef in ${join(d, SERVE_STATE_FILE)}; --connection lists them under others.
`)
  })

  it(
    'lists a credential used and withdrawn before any read as gone, and the ids used under hub labels, from a real host',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      try {
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        const r = (await askHost(port, String(hub.token), 'host.credentials')) as Record<string, any>
        expect(r.credentials).toEqual(expect.arrayContaining([expect.objectContaining({ id: x.credential, label: 'x', gone: true })]))
        expect(r.usedUnderHubLabels).toEqual([expect.objectContaining({ id: hub.credential, label: 'hub:test-0123abcd' })])
        expect(r.unreadable).toBeNull()
      } finally {
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited
      }
    },
    90_000 * SLOW,
  )

  it(
    'tells a linked hub of a full hello at once, and a restarted host reports it after a stop right behind it',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      let s2: ReturnType<typeof serve> | null = null
      try {
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        const events: Record<string, any>[] = []
        const link = new WebSocket(`ws://127.0.0.1:${port}`)
        link.onopen = () => link.send(JSON.stringify({ kind: 'hello', token: String(hub.token), protocolVersion: PROTOCOL_VERSION }))
        link.onmessage = (ev) => {
          const f = JSON.parse(String(ev.data)) as Record<string, any>
          if (f.kind === 'event') events.push(f.event)
        }
        await vi.waitFor(() => expect(link.readyState).toBe(WebSocket.OPEN))
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        const usedOf = (id: unknown) => events.find((e) => e.type === 'host_credential_used' && e.credential.id === id)?.credential
        await vi.waitFor(() => expect(usedOf(x.credential)).toBeDefined(), { timeout: 20_000 * SLOW })
        const told = usedOf(x.credential)
        expect(told).toMatchObject({ id: x.credential, label: 'x' })
        expect(told.check).toBe(credentialCheck(verifierOf(String(x.token)), told.nonce))
        expect(JSON.stringify(events)).not.toContain(verifierOf(String(x.token)))
        expect(readFileSync(join(d, 'serve-used.jsonl'), 'utf8')).toContain(String(x.credential))
        link.close()
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited

        const port2 = await freePort()
        s2 = serve(d, ['--port', String(port2)])
        await s2.until(/listening on 127\.0\.0\.1:\d+/)
        const r = (await askHost(port2, String(hub.token), 'host.credentials')) as Record<string, any>
        expect(r.credentials.filter((c: Record<string, unknown>) => c.id === x.credential)).toEqual([expect.objectContaining({ label: 'x', gone: true })])
      } finally {
        if (POSIX) (s2 ?? s).child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await (s2 ?? s).exited
      }
    },
    120_000 * SLOW,
  )

  it(
    'reports a use made with no hub linked at every read and after a restart, with far more than 256 records in the file',
    async () => {
      const d = tempDir()
      const older = Array.from({ length: 1022 }, (_, i) => {
        const id = (i + 1).toString(16).padStart(8, '0')
        return `${JSON.stringify({ v: 1, id, verifier: verifierOf(id), label: 'old', created: i + 1, replaced: false })}
`
      })
      writeFileSync(join(d, 'serve-used.jsonl'), older.join(''))
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      let s2: ReturnType<typeof serve> | null = null
      try {
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        for (let read = 1; read <= 4; read++) {
          const r = (await askHost(port, String(hub.token), 'host.credentials')) as Record<string, any>
          expect(r.credentials.filter((c: Record<string, unknown>) => c.id === x.credential), `read ${read}`).toEqual([expect.objectContaining({ label: 'x', gone: true })])
          expect(r.usedIds, `read ${read}`).toContain(x.credential)
        }
        expect(readFileSync(join(d, 'serve-used.jsonl'), 'utf8')).toContain(String(x.credential))
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited
        const port2 = await freePort()
        s2 = serve(d, ['--port', String(port2)])
        await s2.until(/listening on 127\.0\.0\.1:\d+/)
        for (let read = 1; read <= 2; read++) {
          const r = (await askHost(port2, String(hub.token), 'host.credentials')) as Record<string, any>
          expect(r.credentials.filter((c: Record<string, unknown>) => c.id === x.credential), `after the restart, read ${read}`).toEqual([expect.objectContaining({ label: 'x', gone: true })])
          expect(r.usedIds).toContain(x.credential)
        }
      } finally {
        if (POSIX) (s2 ?? s).child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await (s2 ?? s).exited
      }
    },
    120_000 * SLOW,
  )

  it(
    'pairs a hub by key with a running host, lists the entry, and after --rotate-token links again once that host restarted',
    async () => {
      const d = tempDir()
      const port = await freePort()
      let s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      let startKey = String(readServeState(d).key)
      const stop = async () => {
        if (POSIX) s.child.kill('SIGTERM')
        else await askHost(port, limitedOf(startKey), 'host.stop').catch(() => undefined)
        await s.exited
      }
      try {
        const hubPair = generateKeyPairSync('ed25519')
        const hub = linkPublicKeyOf(hubPair.privateKey)!.text
        const first = (await cli(d, ['--connection', '--pair-key', 'hub:test-0123abcd', hub])).line
        expect(first).toMatchObject({ hostKey: hostLinkKey(startKey).publicKey.text, keyId: expect.stringMatching(/^[0-9a-f]{8}$/), hostRunning: true, takes: expect.arrayContaining(['pairKey']) })
        expect(first.token).toBeUndefined()
        const linked = await keyLink(port, hubPair.privateKey, hub, String(first.keyId))
        expect(linked.first).toBe('hello_ok')
        const r = (await linked.call('host.credentials')) as Record<string, any>
        expect(r.credentials).toEqual([expect.objectContaining({ id: first.keyId, label: 'hub:test-0123abcd', publicKey: hub })])
        expect(r.usedUnderHubLabels).toEqual([expect.objectContaining({ id: first.keyId, publicKey: hub })])
        for (const v of [startKey, hub, String(first.keyId), limitedOf(startKey)]) {
          const got = await hello(port, v).then((f) => String(f.kind), (e: Error) => e.message)
          if (v === limitedOf(startKey)) expect(got).toBe('hello_ok')
          else expect(got, v).toMatch(/closed 4001/)
        }
        expect(await new Promise((r) => spawn(process.execPath, [CLI, 'serve', '--rotate-token'], { cwd: ROOT, env: cliEnv(d), stdio: 'ignore' }).once('close', r))).toBe(0)
        expect(await linked.closed).toBe(4001)
        const between = (await cli(d, ['--connection', '--pair-key', 'hub:test-0123abcd', hub])).line
        expect(between).toMatchObject({ hostRunning: true })
        expect(between.hostKey).toBeUndefined()
        await stop()
        startKey = String(readServeState(d).key)
        s = serve(d, ['--port', String(port)])
        await s.until(/listening on 127\.0\.0\.1:\d+/)
        const again = (await cli(d, ['--connection', '--pair-key', 'hub:test-0123abcd', hub])).line
        expect(again.hostKey).toBe(hostLinkKey(startKey).publicKey.text)
        expect(again.keyId).not.toBe(first.keyId)
        const relinked = await keyLink(port, hubPair.privateKey, hub, String(again.keyId))
        expect(relinked.first).toBe('hello_ok')
        relinked.close()
      } finally {
        await stop()
      }
    },
    90_000 * SLOW,
  )

  it.skipIf(!POSIX)(
    'passes Ctrl+C (SIGINT) to the host, which shuts down cleanly',
    async () => {
      const d = tempDir()
      const s = serve(d, ['--port', String(await freePort())])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      s.child.kill('SIGINT')
      expect(await s.exited).toBe(0)
      expect(s.out.stderr).toContain('[agent-host] shutting down')
    },
    90_000 * SLOW,
  )

  it(
    'takes the host down when the launcher itself is killed, instead of leaving it unsupervised',
    async () => {
      const d = tempDir()
      const s = serve(d, ['--port', String(await freePort())])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      const hostPid = (JSON.parse(readFileSync(join(d, 'host.lock'), 'utf8')) as { pid: number }).pid
      expect(hostPid).not.toBe(s.child.pid)
      s.child.kill('SIGKILL')
      await s.exited
      const left = await eventually(() => !isAlive(hostPid), 30_000).then(() => false, () => true)
      if (left) process.kill(hostPid, 'SIGKILL')
      expect(left).toBe(false)
    },
    90_000 * SLOW,
  )

  it(
    'refuses to start on a data folder another host owns, and names its pid',
    async () => {
      const d = tempDir()
      const held = acquireInstanceLock(join(d, 'store.db'))
      expect(held.ok).toBe(true)
      try {
        const s = serve(d, ['--port', String(await freePort())])
        expect(await s.exited).toBe(1)
        expect(s.out.stderr).toContain(`belongs to another Centralu host (pid ${process.pid})`)
      } finally {
        if (held.ok) held.release()
      }
    },
    90_000 * SLOW,
  )
  it(
    'starts on the next free port when another program holds the recorded one, and reports that port (#482)',
    async () => {
      const d = tempDir()
      let held = 0
      for (let p = 18000 + Math.floor(Math.random() * 1500); p < 19990 && !held; p += 7) {
        if (!(await listensHere(p)) && !(await listensHere(p + 1))) held = p
      }
      expect(held).toBeGreaterThan(0)
      ensureServeState(d)
      recordServePort(d, held)
      const blocker = createServer((socket) => socket.destroy())
      await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: held }, r))
      try {
        const s = serve(d, [])
        await s.until(/listening on 127\.0\.0\.1:\d+/)
        expect(s.out.stderr).toContain(`127.0.0.1:${held} is in use by another program; started on ${held + 1} instead`)
        const info = await connection(d)
        expect(info).toMatchObject({ port: held + 1, hostRunning: true })
        expect(await hello(held + 1, String(info.limited))).toMatchObject({ kind: 'hello_ok' })
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        expect(await s.exited).toBe(0)
      } finally {
        await new Promise((r) => blocker.close(r))
      }
    },
    90_000 * SLOW,
  )
  it(
    'gives serve\'s advice, not a developer\'s, when the port given with --port is taken (#482)',
    async () => {
      const d = tempDir()
      const blocker = createServer((socket) => socket.destroy())
      await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: 0 }, r))
      const port = (blocker.address() as { port: number }).port
      try {
        const s = serve(d, ['--port', String(port)])
        expect(await s.exited).not.toBe(0)
        expect(s.out.stderr).toContain(`Port ${port} is already in use.`)
        expect(s.out.stderr).toContain('centralu serve --port <n>')
        expect(s.out.stderr).not.toContain('pnpm host')
      } finally {
        await new Promise((r) => blocker.close(r))
      }
    },
    90_000 * SLOW,
  )
})


describe('a --stop during a start (#2150)', () => {
  const stopNow = async (d: string, o: { budgetMs?: number; writer?: (h: unknown) => boolean | null } = {}) => {
    const lines: string[] = []
    await runStop({ env: { CC_DATA_DIR: d }, home: d, entry: SOURCE_HOST, write: (l: string) => void lines.push(l), ...o })
    return JSON.parse(lines.join('')) as { v: 1; stop: Record<string, unknown> }
  }
  const sleepers: ChildProcess[] = []
  const sleeper = () => {
    const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    sleepers.push(c)
    return c.pid!
  }
  afterEach(() => {
    for (const c of sleepers.splice(0)) c.kill()
  })
  const SHORT = STOP_RESERVE_MS + 500

  it('waits while a live process names a start, and answers that it is still starting, stopping and marking nothing, within its budget', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    expect(startingNow(d)).toBe(true)
    const t0 = Date.now()
    expect(await stopNow(d, { budgetMs: SHORT })).toMatchObject({ v: 1, stop: { ok: false, wasRunning: true, starting: true } })
    expect(Date.now() - t0).toBeLessThan(SHORT)
    expect(readStopped(d)).toBeNull()
  })

  it('goes on once the start is over, as with no start at all', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const stopping = stopNow(d)
    clearStarting(d)
    expect(await stopping).toMatchObject({ v: 1, stop: { ok: true, wasRunning: false } })
  })

  it('stops what has held the folder past a grace, rather than wait out a start that took it and hung (#1903: before it listened)', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: holder, started: processStartTime(holder), at: Date.now(), by: 'app' }))
    fakeClock()
    const t0 = Date.now()
    const stopping = stopNow(d, { budgetMs: 60_000 })
    pastTheGrace()
    expect((await stopping).stop).not.toHaveProperty('starting')
    expect(Date.now() - t0).toBeLessThan(LOCK_GRACE_MS + 10_000)
  }, 40_000 * SLOW)

  it('counts a live host whose creation time is unreadable as having taken the folder, so a start that hung is stopped after the grace and not at the end of the budget', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: holder, started: null, at: Date.now() - 2000, by: 'app' }))
    fakeClock()
    const t0 = Date.now()
    const stopping = stopNow(d, { budgetMs: 60_000, writer: (h) => ((h as { pid: number }).pid === holder ? null : true) })
    pastTheGrace()
    expect((await stopping).stop).not.toHaveProperty('starting')
    expect(Date.now() - t0).toBeLessThan(LOCK_GRACE_MS + 10_000)
  }, 40_000 * SLOW)

  it('does not count it past the time a start takes: a stranger with the number of a dead host is not the host', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: holder, started: null, at: Date.now() - 10 * 60_000, by: 'app' }))
    expect(await stopNow(d, { budgetMs: SHORT, writer: () => null })).toMatchObject({ stop: { starting: true } })
  })

  it('ends a start whose launcher serve.pid names when the wait has used its share, the launcher and the host it started', async () => {
    const d = tempDir()
    ensureServeState(d)
    const launcher = sleeper()
    const host = sleeper()
    writeFileSync(join(d, SERVE_PID_FILE), `${JSON.stringify({ pid: launcher, hostPid: host, port: 1 })}\n`)
    markStarting(d, launcher)
    expect(await stopNow(d, { budgetMs: SHORT })).toMatchObject({ v: 1, stop: { ok: true, wasRunning: true, how: 'ended' } })
    expect(isAlive(launcher) || isAlive(host)).toBe(false)
    expect(readStopped(d)).toMatchObject({ by: 'stop' })
  })

  it('takes no account of a record older than any start takes (one that hung)', () => {
    const d = tempDir()
    markStarting(d)
    const at = readStarting(d)[0].at as number
    expect(startingNow(d, new Map(), { now: at + STARTING_MAX_MS })).toBe(true)
    expect(startingNow(d, new Map(), { now: at + STARTING_MAX_MS + 1 })).toBe(false)
  })

  it('keeps each writer’s start: two at once, and one ending leaves the other', () => {
    const d = tempDir()
    const other = sleeper()
    markStarting(d)
    markStarting(d, other)
    clearStarting(d, other)
    expect(liveStarts(d).map((r: { pid: number }) => r.pid)).toEqual([process.pid])
  })

  it('leaves no record of --detach behind once it has answered, also when it gave up while its launcher still runs', async () => {
    const d = tempDir()
    const launcher = sleeper()
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async () => ({ ok: true, pid: launcher, exited: new Promise(() => {}) }),
      timeoutMs: 0,
      look: async () => ({ hostRunning: false }),
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(1)
    expect(JSON.parse(lines.join('')).detach).toMatchObject({ reason: 'timeout', message: `the host did not answer within 0 s; its output is in ${join(d, 'serve.log')}` })
    expect(readStarting(d)).toEqual([])
  })

  const standIn = (steps: string) => {
    const fake = join(tempDir(), 'host.mjs')
    writeFileSync(join(fake, '..', 'bundle-info.json'), JSON.stringify({ protocolVersion: PROTOCOL_VERSION }))
    writeFileSync(fake, `import { spawn } from 'node:child_process'\nimport { existsSync, writeSync } from 'node:fs'\nconst wait = async (f) => { while (!existsSync(f)) await new Promise((r) => setTimeout(r, 20)) }\nprocess.stdin.once('data', async () => {\n${steps}\n})\n`)
    return fake
  }
  const launch = async (d: string, entry: string) => runServe({ env: { CC_DATA_DIR: d }, home: d, entry, version: '1.0.0', cliPath: null, port: await freePort() })

  it('the launcher names its own start until its host is ready, and leaves no record once it is', async () => {
    const d = tempDir()
    const go = join(d, 'go')
    const end = join(d, 'end')
    const fake = standIn(
      `  await wait(${JSON.stringify(go)})\n  const port = Number(process.argv[process.argv.indexOf('--port') + 1])\n  console.log(JSON.stringify({ ready: true, port, token: 'x' }))\n  await wait(${JSON.stringify(end)})\n  process.exit(0)`,
    )
    const running = launch(d, fake)
    await eventually(() => readStarting(d).some((r: { pid: number }) => r.pid === process.pid), 30_000)
    writeFileSync(go, '')
    await eventually(() => readServeState(d)?.port != null && readStarting(d).length === 0, 30_000)
    writeFileSync(end, '')
    expect(await running).toBe(0)
  }, 60_000 * SLOW)

  const refusal = 'Could not use the store: file is not a database'
  it.each<[string, (d: string) => string, (d: string) => string]>([
    ['the reason its host gave, not the stack before it', () => standIn(`  console.error('Error: x\\n    at main.ts')\n  writeSync(1, ${JSON.stringify(refusal)} + '\\n')\n  process.exit(1)`), () => `: ${refusal}`],
    ['a reason that arrives after its host has ended', () => standIn(`  spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => console.log(${JSON.stringify(refusal)}), 500)`)}], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] })\n  process.exit(1)`), () => `: ${refusal}`],
    ['where to read on, from a host that gave none', () => standIn("  console.error('SyntaxError: x')\n  process.exit(1)"), (d) => ` without saying why; its output is in ${join(d, 'serve.log')}`],
    ['what the host it ships says of a damaged store', (d) => {
      writeFileSync(join(d, 'store.db'), 'this is not a database, and it is longer than a SQLite header'.repeat(4))
      return SOURCE_HOST
    }, (d) => `: Could not use ${join(d, 'store.db')}: file is not a database`],
  ])('--detach hands on %s (#3528)', async (_what, host, why) => {
    const d = tempDir()
    ensureServeState(d)
    const { code, line } = await cli(d, ['--detach', '--port', String(await freePort())], { CENTRALU_HOST_ENTRY: host(d) })
    expect(code).toBe(1)
    const said = HOW === 'wsl' ? 'the host did not answer within 30 s' : `centralu serve exited${HOW === 'setsid' ? ' (1)' : ''} before its host answered`
    expect(line.detach).toMatchObject({ ok: false, reason: HOW === 'wsl' ? 'timeout' : 'exited', message: `${said}; its log ends with: the host exited (1)${why(d)}` })
  }, 60_000 * SLOW)

  it('--detach that cannot see its launcher end, as in WSL, says with its timeout what the log ends with', async () => {
    const d = tempDir()
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'wsl',
      start: async () => {
        writeFileSync(join(d, 'serve.log'), `[centralu serve] started\nError: x\n    at main.ts\n[centralu serve] the host exited (1): ${refusal}\n`)
        return { ok: true, pid: 1, alive: null, stop: null }
      },
      timeoutMs: 0,
      look: async () => ({ hostRunning: false }),
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(1)
    expect(JSON.parse(lines.join('')).detach).toMatchObject({ reason: 'timeout', message: `the host did not answer within 0 s; its log ends with: the host exited (1): ${refusal}` })
  })

  it('the launcher leaves no record when its host exits before it was ready', async () => {
    const d = tempDir()
    expect(await launch(d, standIn('  process.exit(2)'))).not.toBe(0)
    expect(readStarting(d)).toEqual([])
  }, 60_000 * SLOW)

  it('takes no account of a record whose process has ended (a --detach the ssh took down), and it hides no live start', async () => {
    const d = tempDir()
    ensureServeState(d)
    const gone = spawn(process.execPath, ['-e', ''])
    await new Promise((r) => gone.once('exit', r))
    markStarting(d)
    markStarting(d, gone.pid)
    expect(liveStarts(d).map((r: { pid: number }) => r.pid)).toEqual([process.pid])
    clearStarting(d)
    expect(startingNow(d)).toBe(false)
    expect(await stopNow(d)).toMatchObject({ v: 1, stop: { ok: true, wasRunning: false } })
  })
})


describe('a host that works on its store before it answers (#2334)', () => {
  const sleepers: ChildProcess[] = []
  const sleeper = () => {
    const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    sleepers.push(c)
    return c.pid!
  }
  afterEach(() => {
    for (const c of sleepers.splice(0)) c.kill()
  })
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/host-lock-store-work.json', import.meta.url), 'utf8')) as { record: string }
  const said = JSON.parse(fixture.record) as { pid: number; at: number; store: StoreWork }
  const work = said.store
  const holdWith = (d: string, pid: number, store: StoreWork | { doing: string } | null, at = Date.now()) =>
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid, started: processStartTime(pid), at, by: 'serve', ...(store ? { store } : {}) }))
  const writer = (h: unknown) => isAlive((h as { pid: number }).pid)

  it('is read from host.lock while the process it names lives, and not after, nor in a shape it does not know', () => {
    const d = tempDir()
    const pid = sleeper()
    writeFileSync(join(d, 'host.lock'), fixture.record.replace(`"pid":${said.pid},`, `"pid":${pid},`))
    expect(storeWork(d, new Map(), writer)).toEqual(work)
    holdWith(d, pid, { ...work, doing: 'index' })
    expect(storeWork(d, new Map(), writer)).toBeNull()
    holdWith(d, pid, null)
    expect(storeWork(d, new Map(), writer)).toBeNull()
    holdWith(d, pid, work)
    expect(storeWork(d, new Map(), () => false)).toBeNull()
  })

  it('says it in the words every surface uses for it', () => {
    for (const doing of ['copy', 'update'] as const) expect(storeWorkText({ ...work, doing })).toBe(storeWorkWords({ doing }))
  })

  it('takes a record naming a live process it cannot identify for its writer only while the record is young, as every host.lock reader does', () => {
    const d = tempDir()
    const pid = sleeper()
    const unidentified = () => null
    holdWith(d, pid, work, Date.now() - 3 * 60_000)
    expect(storeWork(d, new Map(), unidentified)).toBeNull()
    expect(isLockWriter(lockHolder(d), new Map(), unidentified)).toBe(false)
    holdWith(d, pid, work)
    expect(storeWork(d, new Map(), unidentified)).toEqual(work)
    expect(isLockWriter(lockHolder(d), new Map(), unidentified)).toBe(true)
  })

  it('takes a record a host ended in its work left for no work, once its pid is another process’s', async () => {
    const d = tempDir()
    const stranger = sleeper()
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: stranger, started: process.platform === 'win32' ? null : 'Mon Jan  5 10:00:00 2026', at: Date.now() - 3 * 60_000, by: 'serve', store: work }))
    expect(storeWork(d)).toBeNull()
    expect(lockHolderIsAlive(d)).toBe(false)
    const started: unknown[] = []
    await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async (o: unknown) => (started.push(o), { ok: false, blocked: false, message: 'stand-in' }),
      look: async () => ({ hostRunning: false }),
      write: () => {},
    })
    expect(started).toHaveLength(1)
  }, 60_000 * SLOW)

  it('--detach identifies host.lock’s writer once for its whole wait, its looks at the folder included', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    holdWith(d, sleeper(), work)
    let lookups = 0
    const counted = (h: unknown) => ((lookups += 1), writer(h))
    await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async () => ({ ok: false, blocked: false, message: 'no second start' }),
      timeoutMs: 200,
      workCapMs: 1_500,
      writer: counted,
      write: () => {},
    })
    expect(lookups).toBe(1)
  }, 60_000 * SLOW)

  it('--detach waits for it, starts no second host beside it, and says `starting` with what it does once its cap is reached', async () => {
    const d = tempDir()
    holdWith(d, sleeper(), work)
    const started: unknown[] = []
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async (o: unknown) => (started.push(o), { ok: true, pid: process.pid, exited: new Promise(() => {}) }),
      timeoutMs: 200,
      workCapMs: 1_000,
      look: async () => ({ hostRunning: false }),
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(1)
    expect(started).toEqual([])
    expect(JSON.parse(lines.join(''))).toMatchObject({ v: 1, detach: { ok: false, reason: 'starting', work } })
  })

  it('--detach answers as soon as the host answers once its work is done', async () => {
    const d = tempDir()
    const pid = sleeper()
    holdWith(d, pid, work)
    let asked = 0
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async () => ({ ok: false, blocked: false, message: 'no second start' }),
      timeoutMs: 2_000,
      look: async () => {
        asked += 1
        if (asked === 12) holdWith(d, pid, null)
        return asked >= 14 ? { hostRunning: true, port: 1, protocolVersion: 1, version: '1.0.0', dataDir: d } : { hostRunning: false }
      },
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(0)
    expect(JSON.parse(lines.join(''))).toMatchObject({ hostRunning: true, detach: { ok: true, already: true } })
  })

  it('the connection line says it while no host answers', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const state = readServeState(d)!
    holdWith(d, process.pid, work)
    const line = await describeServe({ env: { CC_DATA_DIR: d }, dataDir: d, state, entry: SOURCE_HOST, version: '1.0.0' })
    expect(line).toMatchObject({ hostRunning: false, starting: work })
    expect(JSON.parse(connectionLine(line))).toMatchObject({ starting: work })
  })

  it('a hub’s stop waits for it past the grace a start that hung gets, and stops it once it listens; a person’s stop ends it and says so', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    markStarting(d)
    const pid = sleeper()
    holdWith(d, pid, work)
    const stop = async (env: Record<string, string>) => {
      const lines: string[] = []
      await runStop({ env: { CC_DATA_DIR: d, ...env }, home: d, entry: SOURCE_HOST, writer, write: (l: string) => void lines.push(l) })
      return JSON.parse(lines.join('')) as { stop: Record<string, unknown> }
    }
    let ended = false
    fakeClock()
    const looks = vi.spyOn(process, 'kill')
    const said = vi.spyOn(process.stderr, 'write')
    const looked = () => looks.mock.calls.filter(([p, s]) => p === pid && s === 0).length
    const hubStop = stop({ CENTRALU_STOP_BY: 'hub', CENTRALU_STOP_FOR: 'update' }).then((r) => ((ended = true), r))
    try {
      await vi.waitFor(() => expect(looked()).toBeGreaterThan(0), { timeout: 10_000 * SLOW })
      pastTheGrace()
      await vi.waitFor(() => expect(said.mock.calls.some(([t]) => String(t).includes('waiting for it to finish before it is stopped'))).toBe(true), { timeout: 10_000 * SLOW })
      vi.setSystemTime(Date.now() + 35_000)
      const before = looked()
      await vi.waitFor(() => expect(looked()).toBeGreaterThan(before + 2), { timeout: 10_000 * SLOW })
      expect(looks.mock.calls.filter(([, s]) => s !== 0)).toEqual([])
    } finally {
      looks.mockRestore()
      said.mockRestore()
    }
    expect(ended).toBe(false)
    expect(isAlive(pid)).toBe(true)
    clearStarting(d)
    holdWith(d, pid, null)
    while (!ended) {
      await new Promise((r) => setTimeout(r, 200))
      vi.setSystemTime(Date.now() + 5_000)
    }
    vi.useRealTimers()
    expect((await hubStop).stop).toMatchObject({ ok: true, wasRunning: true })

    const other = tempDir()
    ensureServeState(other)
    recordServePort(other, await freePort())
    const second = sleeper()
    holdWith(other, second, { ...work, doing: 'update' })
    const lines: string[] = []
    await runStop({ env: { CC_DATA_DIR: other }, home: other, entry: SOURCE_HOST, writer, write: (l: string) => void lines.push(l) })
    expect(JSON.parse(lines.join('')).stop).toMatchObject({ ok: true, message: expect.stringContaining('it was updating its data for the new version, which its next start does again') })
  }, 120_000 * SLOW)
})
