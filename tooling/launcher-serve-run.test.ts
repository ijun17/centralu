/**
 * `centralu serve` run end to end with a host from source: the connection, a --stop during a start (#2150), and a host
 * that works on its store before it answers (#2334; the harness: launcher-serve.test-helpers.ts).
 */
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
  // @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
} from '../packaging/npm/centralu/bin/serve.mjs'
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { isAlive } from '../packaging/npm/centralu/bin/serve-util.mjs'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import { CLI, POSIX, ROOT, SOURCE_HOST, askHost, cli, cliEnv, connection, fakeClock, hello, keyLink, pastTheGrace, serve, tempDir, useServeHarness } from './launcher-serve.test-helpers.js'

useServeHarness()


describe('centralu serve, end to end (a host from source, a temporary data folder)', () => {
  it(
    'serves on 127.0.0.1 with its token, reports itself in --connection, refuses a second serve, and stops on SIGTERM (--stop on Windows)',
    async () => {
      const d = tempDir()
      const before = await connection(d)
      expect(before).toMatchObject({ v: 1, port: DEFAULT_SERVE_PORT, protocolVersion: PROTOCOL_VERSION, dataDir: d, hostRunning: false })

      // The data folder as an older build left it (#838): the host makes it its owner's only
      chmodSync(d, 0o755)
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      // Mode bits say nothing on Windows, where the host leaves them (`traitsFor().modesGuardFiles`)
      if (POSIX) expect(statSync(d).mode & 0o777).toBe(0o700)

      const info = await connection(d)
      // proof (#838): the running host answered a prove, so the hub will ask it to before sending the token
      expect(info).toMatchObject({ v: 1, port, limited: before.limited, protocolVersion: PROTOCOL_VERSION, dataDir: d, hostRunning: true, proof: true })
      // From the installed build (#838), whether a host runs or not
      expect(before.proof).toBe(true)
      // --connection alone hands out no full credential (#1405): the limited one only
      expect(info.token).toBeUndefined()
      expect(String(info.limited)).toMatch(/^ccl1:/)

      // A hub pairs (#1405): a full credential of its own, printed once, which the running host takes at once
      const paired = (await cli(d, ['--connection', '--pair', 'hub:test'])).line
      expect(paired).toMatchObject({ token: expect.any(String), credential: expect.stringMatching(/^[0-9a-f]{8}$/), others: [] })
      expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).not.toContain(String(paired.token))
      const ok = await hello(port, String(paired.token))
      // Whether it runs with administrator rights is known before it listens (#702): a hub's first hello already says it
      expect(ok).toMatchObject({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, elevated: expect.any(Boolean) })
      // The limited credential is a client too, and the key it comes from is no credential at all
      expect(await hello(port, String(info.limited))).toMatchObject({ kind: 'hello_ok' })
      await expect(hello(port, String(readServeState(d).key))).rejects.toThrow(/closed 4001/)
      await expect(hello(port, 'not-the-token')).rejects.toThrow(/closed 4001/)
      // Withdrawn, the credential's next hello is refused
      const revoked = await cli(d, ['--revoke', String(paired.credential)])
      expect(revoked.code).toBe(0)
      // And says what the host does with a connection open with it (#1405 review: it said such a one stays)
      expect(revoked.stderr).toContain(
        `withdrew ${String(paired.credential)}. A running host refuses its next hello with it and closes a connection already open with it within a second.
`,
      )
      await expect(hello(port, String(paired.token))).rejects.toThrow(/closed 4001/)

      const second = serve(d, [])
      expect(await second.exited).toBe(1)
      expect(second.out.stderr).toContain(`centralu serve is already running for ${d} on 127.0.0.1:${port}`)

      // Windows has no SIGTERM to send: killing the launcher would end it without a word. The way it is
      // asked to stop there is the one the hub uses on a Windows machine, `centralu serve --stop`
      if (POSIX) s.child.kill('SIGTERM')
      else expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: true })
      expect(await s.exited).toBe(0)
      expect(s.out.stderr).toContain('[agent-host] shutting down')
      // The ready line carries the host's key; serve passes it to no one, nor any credential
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

  /*
   * #1405 review: the host's main.ts hands HostServer the hook that records each full hello, and hands
   * `host.credentials` what it recorded. With either left out, a credential paired, used and withdrawn between two of a
   * hub's reads left no trace, and every unit test still passed
   */
  it(
    'lists a credential used and withdrawn before any read as gone, and the ids used under hub labels, from a real host',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      try {
        // Paired, used and withdrawn at once, by something of this user
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        // A hub's own, which reads host.credentials as a hub does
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

  /*
   * #1712: a program of the machine's user pairs, uses full rights, withdraws and stops the host before a hub's next read.
   * The host writes the use down before the socket has rights and tells the hubs linked to it at once; a host that starts
   * again reports it from the file. Both halves are main.ts wiring and the server's, so this runs a real host
   */
  it(
    'tells a linked hub of a full hello at once, and a restarted host reports it after a stop right behind it',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      let s2: ReturnType<typeof serve> | null = null
      try {
        // A hub linked to the host: its open link is what the event goes over
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        const events: Record<string, any>[] = []
        const link = new WebSocket(`ws://127.0.0.1:${port}`)
        link.onopen = () => link.send(JSON.stringify({ kind: 'hello', token: String(hub.token), protocolVersion: PROTOCOL_VERSION }))
        link.onmessage = (ev) => {
          const f = JSON.parse(String(ev.data)) as Record<string, any>
          if (f.kind === 'event') events.push(f.event)
        }
        await vi.waitFor(() => expect(link.readyState).toBe(WebSocket.OPEN))
        // Something of that user: pairs, says hello, withdraws, and stops the host, with no read between
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        // The hub's own link was told of too (its first hello), which the hub drops by the check: this one is x's
        const usedOf = (id: unknown) => events.find((e) => e.type === 'host_credential_used' && e.credential.id === id)?.credential
        await vi.waitFor(() => expect(usedOf(x.credential)).toBeDefined(), { timeout: 20_000 * SLOW })
        const told = usedOf(x.credential)
        expect(told).toMatchObject({ id: x.credential, label: 'x' })
        // The check is of the secret the hub could hold, and the verifier itself is nowhere in the event
        expect(told.check).toBe(credentialCheck(verifierOf(String(x.token)), told.nonce))
        expect(JSON.stringify(events)).not.toContain(verifierOf(String(x.token)))
        // Written down before the stop
        expect(readFileSync(join(d, 'serve-used.jsonl'), 'utf8')).toContain(String(x.credential))
        link.close()
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited

        // A host that starts again reports it at the next read, listed once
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

  /*
   * #1712 review: with more than 256 records in the file (a hub pairs a new credential at each link, the window at each
   * start), every read flipped the host's record between its newest and an older half, and the rewrite then erased a fresh
   * use. A use made with no hub linked has to show at every read and after a restart
   */
  it(
    'reports a use made with no hub linked at every read and after a restart, with far more than 256 records in the file',
    async () => {
      const d = tempDir()
      // A host before this one left 1,022 records: below the 1,024 lines past which a file is rewritten, which the use, the hub's first hello and the note of the withdrawal pass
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
        // No hub linked: something of that user pairs, uses full rights and withdraws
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

  /*
   * #1711 slice 3, against a real host: `--pair-key` reports the key the running host signs with, the hub's key
   * handshake makes the socket full, `host.credentials` lists the key entry with its public key (main.ts hands the key
   * hello to `UsedCredentials` too), and `--rotate-token` closes that socket while the next `--pair-key` reports the key
   * the running host still signs with, so the hub links again at once (§7)
   */
  it(
    'pairs a hub by key with a running host, lists the entry, and links again at once after --rotate-token',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      // The key the host started with, which it signs with and hands out until it restarts
      const startKey = String(readServeState(d).key)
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
        // A same-user reader of the file gets the key, the limited credential and the hub's public key: none is a hub's hello
        for (const v of [startKey, hub, String(first.keyId), limitedOf(startKey)]) {
          const got = await hello(port, v).then((f) => String(f.kind), (e: Error) => e.message)
          if (v === limitedOf(startKey)) expect(got).toBe('hello_ok')
          else expect(got, v).toMatch(/closed 4001/)
        }
        // --rotate-token prints no line on stdout, only what it did on stderr
        expect(await new Promise((r) => spawn(process.execPath, [CLI, 'serve', '--rotate-token'], { cwd: ROOT, env: cliEnv(d), stdio: 'ignore' }).once('close', r))).toBe(0)
        expect(await linked.closed).toBe(4001)
        const again = (await cli(d, ['--connection', '--pair-key', 'hub:test-0123abcd', hub])).line
        expect(again.hostKey).toBe(hostLinkKey(startKey).publicKey.text)
        expect(again.keyId).not.toBe(first.keyId)
        const relinked = await keyLink(port, hubPair.privateKey, hub, String(again.keyId))
        expect(relinked.first).toBe('hello_ok')
        relinked.close()
      } finally {
        // The host still runs on the key it started with, which --stop no longer has after the rotation (§7)
        if (POSIX) s.child.kill('SIGTERM')
        else await askHost(port, limitedOf(startKey), 'host.stop').catch(() => undefined)
        await s.exited
      }
    },
    90_000 * SLOW,
  )

  // Windows cannot send a Ctrl+C to one process from Node (the console delivers it to the whole group), and serve
  // leaves it to the host there, which shares the console
  it.skipIf(!POSIX)(
    'passes Ctrl+C (SIGINT) to the host, which shuts down cleanly',
    async () => {
      const d = tempDir()
      const s = serve(d, ['--port', String(await freePort())])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      // At once, not after a pause: the host is still starting its services right after the ready
      // line, and a signal there used to end it by the kernel's default, skipping the shutdown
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
      // The host is not our child: poll for it to go, with a generous bound for a loaded machine
      const deadline = Date.now() + 30_000
      let alive = true
      while (alive && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100))
        try {
          process.kill(hostPid, 0)
        } catch {
          alive = false
        }
      }
      if (alive) process.kill(hostPid, 'SIGKILL') // started by this test, so ours to end
      expect(alive).toBe(false)
    },
    90_000 * SLOW,
  )

  it(
    'refuses to start on a data folder another host owns, and names its pid',
    async () => {
      const d = tempDir()
      // This test process stands in for the Centralu app that owns the folder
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
      // Two free ports in a row below 20000, the first held by a stand-in for WSL2's relay
      let held = 0
      for (let p = 18000 + Math.floor(Math.random() * 1500); p < 19990 && !held; p += 7) {
        if (!(await listensHere(p)) && !(await listensHere(p + 1))) held = p
      }
      expect(held).toBeGreaterThan(0)
      ensureServeState(d)
      recordServePort(d, held)
      // Drops what connects, so closing it below does not wait on serve's probe of that port
      const blocker = createServer((socket) => socket.destroy())
      await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: held }, r))
      try {
        const s = serve(d, [])
        await s.until(/listening on 127\.0\.0\.1:\d+/)
        expect(s.out.stderr).toContain(`127.0.0.1:${held} is in use by another program; starting on ${held + 1} instead`)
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


/*
 * #2150: each process starting a host names its start (`serve-starting/<pid>.json`), and `--stop` waits for it rather than
 * find nothing running and leave the host to come up after the stop. Only a record its live writer still holds counts, and
 * the whole stop ends within its budget, the start ended or said to be still going.
 */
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
  // What is left of the budget when the wait for a start gives up: the stop's own share, and half a second of waiting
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
    // Not the whole budget's wait for the start, stopping nothing
    expect((await stopping).stop).not.toHaveProperty('starting')
    expect(Date.now() - t0).toBeLessThan(LOCK_GRACE_MS + 10_000)
  }, 40_000 * SLOW)

  // A host started in another Windows logon: the process lives, but Windows will not say when it was created, so `isWriter` answers null
  it('counts a live host whose creation time is unreadable as having taken the folder, so a start that hung is stopped after the grace and not at the end of the budget', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    // Written about 2 s before the process was created: where creation times can be read, the real `isWriter` answers false (this
    // pid is a stranger's, not the writer of that record), so a start that cannot see the writer waits out its whole budget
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
    // Before: one record for the folder, which the second start took over and the first could not find again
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
    // The launcher's own record covers it from here (it writes one before it starts the host)
    expect(readStarting(d)).toEqual([])
  })

  /** A stand-in host for the launcher: `steps` is its code after it read its key line */
  const standIn = (steps: string) => {
    const fake = join(tempDir(), 'host.mjs')
    writeFileSync(join(fake, '..', 'bundle-info.json'), JSON.stringify({ protocolVersion: PROTOCOL_VERSION }))
    writeFileSync(fake, `import { existsSync } from 'node:fs'\nconst wait = async (f) => { while (!existsSync(f)) await new Promise((r) => setTimeout(r, 20)) }\nprocess.stdin.once('data', async () => {\n${steps}\n})\n`)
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
    // Starting: the launcher's record names it (a WSL launcher's is written where a --stop in WSL reads it)
    await eventually(() => readStarting(d).some((r: { pid: number }) => r.pid === process.pid), 30_000)
    writeFileSync(go, '')
    // Ready: its record is gone while the host still runs
    await eventually(() => readServeState(d)?.port != null && readStarting(d).length === 0, 30_000)
    writeFileSync(end, '')
    expect(await running).toBe(0)
  }, 60_000 * SLOW)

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
    // Before: one record for the folder, which the dead writer's took over, so the live start read as none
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
  // The record as a host writes it (tooling/fixtures/host-lock-store-work.json), which the host's and the shell's tests read too
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/host-lock-store-work.json', import.meta.url), 'utf8')) as { record: string }
  const said = JSON.parse(fixture.record) as { pid: number; at: number; store: StoreWork }
  const work = said.store
  /** host.lock as a host started by `serve` writes it, naming `pid`, with `store` while it works on its store */
  const holdWith = (d: string, pid: number, store: StoreWork | { doing: string } | null, at = Date.now()) =>
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid, started: processStartTime(pid), at, by: 'serve', ...(store ? { store } : {}) }))
  /** `isWriter` as it answers for a record this test wrote: the process it names is the writer while it lives */
  const writer = (h: unknown) => isAlive((h as { pid: number }).pid)

  it('is read from host.lock while the process it names lives, and not after, nor in a shape it does not know', () => {
    const d = tempDir()
    const pid = sleeper()
    // The host's own bytes, naming a live process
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

  /*
   * A person's stop leaves `store` in host.lock (the host is ended in its work). Before: a writer Windows could not identify
   * was believed for as long as its pid lived, so a stranger that got the pid kept `--detach` answering `starting` for a host
   * ended minutes before, a hub polling, and the window on "Copying…" for good
   */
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
    // Written three minutes before the process that now has its pid was created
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
    // Started at once: no wait on the stranger
    expect(started).toHaveLength(1)
  }, 60_000 * SLOW)

  // Each look at the folder used to identify host.lock's writer anew: on Windows a PowerShell every 250 ms of the wait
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
    // Before: a 200 ms wait, then a second launcher started on a folder the first host holds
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
      // The host works for about 3 s (looks are 250 ms apart), past the 2 s wait, then is done and answers two looks later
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
    // A port nothing listens on: the default one may be another serve's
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
    // Each look of the wait asks whether the start's process lives; the stop says when it waits for the work
    const looks = vi.spyOn(process, 'kill')
    const said = vi.spyOn(process.stderr, 'write')
    const looked = () => looks.mock.calls.filter(([p, s]) => p === pid && s === 0).length
    const hubStop = stop({ CENTRALU_STOP_BY: 'hub', CENTRALU_STOP_FOR: 'update' }).then((r) => ((ended = true), r))
    try {
      // The grace runs from the stop's first look at the folder held
      await vi.waitFor(() => expect(looked()).toBeGreaterThan(0), { timeout: 10_000 * SLOW })
      pastTheGrace()
      // Past the grace the stop waits for the work, not for the start that hung: it says so, then looks again and again
      await vi.waitFor(() => expect(said.mock.calls.some(([t]) => String(t).includes('waiting for it to finish before it is stopped'))).toBe(true), { timeout: 10_000 * SLOW })
      // Past the 30 s a host has to listen once its work is done (serve-handover.mjs WORK_TO_LISTEN_MS): a stop that left
      // the wait on the work early would end the host now
      vi.setSystemTime(Date.now() + 35_000)
      const before = looked()
      await vi.waitFor(() => expect(looked()).toBeGreaterThan(before + 2), { timeout: 10_000 * SLOW })
      // No signal yet, read off the stop's own calls: the host dies a moment after one, so a stop that sent it may
      // still find the host alive here
      expect(looks.mock.calls.filter(([, s]) => s !== 0)).toEqual([])
    } finally {
      looks.mockRestore()
      said.mockRestore()
    }
    expect(ended).toBe(false)
    expect(isAlive(pid)).toBe(true)
    // Its work done, it is stopped as any host that does not answer is (this stand-in never listens), once the time a host
    // has to listen after its work has passed: the clock only ever moves on, so the records written on it stay in its past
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
