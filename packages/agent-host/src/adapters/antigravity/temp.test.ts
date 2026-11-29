import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeAcpPeer, type PeerScript } from '../acp/fake-peer.test-helpers.js'
import type { AgentSpawnSpec } from '../contract.js'
import { agyHome, browserFolder, ownerTag, posixTemp, posixTempRoot, removeStale, sessionTemp } from './agent-files.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'
import { AGY_RELEASE } from './release.js'
import { runSignIn } from './sign-in.js'
import { driven, endHosts, fakeInstall, fakeSignIn, folder, HOST_TEST_ARCHIVE, HOST_TEST_PLATFORM, inFolder, leftovers, linkTo, modeOf, otherHost, pathIn, sessionOpts, tempData, TEST_ARCHIVE, write } from './agent-files.test-helpers.js'

/**
 * The agent's TEMP, a folder of Centralu's because the agent leaves what it writes there when killed. On Windows 1.4.3
 * unpacks itself there on every start (337 MB): a session's own across its processes, any other process's gone with it. On
 * macOS and Linux a 137 KB certificate file: each process's own folder. The agent is a scripted peer that writes a
 * stand-in where its TEMP says, as the real one does
 */

const WINDOWS = AGY_RELEASE.archives['windows-x86_64']

const data: { done(): void }[] = []
afterEach(async () => {
  await endHosts()
  for (const d of data.splice(0)) d.done()
})

function temp() {
  const t = tempData()
  data.push(t)
  return t
}

/** The agent's answers to a session's calls */
const script: PeerScript = async (method) => {
  if (method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }
  if (method === 'session/new') return { result: { sessionId: 'ses-t' } }
  if (method === 'session/load') return { result: {} }
  if (method === 'session/prompt') return { result: { stopReason: 'end_turn' } }
  return { result: null }
}

/** A process that unpacks itself into its TEMP, as 1.4.3's does on start, and answers a session's calls; never outside `root` */
function unpacking(root: string, specs: AgentSpawnSpec[], peers: FakeAcpPeer[]) {
  return (spec: AgentSpawnSpec) => {
    specs.push(spec)
    if (!String(spec.env?.TEMP).startsWith(root)) throw new Error(`TEMP is not under the test's data folder: ${spec.env?.TEMP}`)
    const unpacked = pathIn(String(spec.env?.TEMP), `_MEI${specs.length}`)
    folder(unpacked)
    write(pathIn(unpacked, 'agy_acp_licenses.txt'), 'stand-in')
    const p = new FakeAcpPeer(script)
    peers.push(p)
    return p
  }
}

describe("the agent's TEMP", () => {
  it("is a session's own across its processes: what the agent keeps there outlasts a sleep, what it unpacked does not", async () => {
    const t = temp()
    fakeInstall(t.home, WINDOWS)
    fakeSignIn(t.home)
    const specs: AgentSpawnSpec[] = []
    const peers: FakeAcpPeer[] = []
    const profile = antigravityProfile({ dataDir: t.dir, platform: 'win32', arch: 'x64' })
    const adapter = new AntigravityAdapter(profile, unpacking(t.dir, specs, peers))
    const w = driven()
    const first = await adapter.createSession(sessionOpts('agy-t1'), w.emit)
    const env = specs[0]!.env ?? {}
    expect(env.TEMP).toBe(sessionTemp(t.home, 'agy-t1'))
    expect([env.TMP, env.TMPDIR]).toEqual([env.TEMP, env.TEMP])
    write(pathIn(String(env.TEMP), 'daemon.sock'), 'a command kept this for a later turn')
    // Asleep: the host disposes the handle once its process is gone (here killed, as on Windows), and wakes it in a new one
    peers[0]!.exit(null, 'SIGKILL')
    await w.event((e) => e.type === 'session_live' && !e.live)
    await first.dispose()
    expect(inFolder(String(env.TEMP))).toEqual(['daemon.sock'])
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
    // An unpack the end could not remove (a tree that still held it) goes at the session's next start
    folder(pathIn(String(env.TEMP), '_MEI-held'))
    const next = await adapter.createSession(sessionOpts('agy-t1', 'normal', { resumeExternalId: 'ses-t' }), w.emit)
    expect(specs[1]!.env?.TEMP).toBe(env.TEMP)
    expect(inFolder(String(env.TEMP)).sort()).toEqual(['_MEI2', 'daemon.sock'])
    await next.dispose()
    expect(inFolder(String(env.TEMP))).toEqual(['daemon.sock'])
  })

  it("keeps a later process's unpack from an earlier handle's later end", async () => {
    const t = temp()
    fakeInstall(t.home, WINDOWS)
    fakeSignIn(t.home)
    const specs: AgentSpawnSpec[] = []
    const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: t.dir, platform: 'win32', arch: 'x64' }), unpacking(t.dir, specs, []))
    const earlier = await adapter.createSession(sessionOpts('agy-t4'), driven().emit)
    // The host lets go of a handle and disposes it without waiting (a crash, an app agent's end), and the next message starts another
    const later = await adapter.createSession(sessionOpts('agy-t4', 'normal', { resumeExternalId: 'ses-t' }), driven().emit)
    await earlier.dispose()
    expect(inFolder(sessionTemp(t.home, 'agy-t4'))).toEqual(['_MEI2'])
    await later.dispose()
    expect(inFolder(sessionTemp(t.home, 'agy-t4'))).toEqual([])
  })

  it("goes when the session is deleted for good, and only then (the host's sweep)", async () => {
    const t = temp()
    const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: t.dir, platform: 'win32', arch: 'x64' }))
    for (const id of ['live', 'deleted']) {
      folder(sessionTemp(t.home, id))
      write(pathIn(sessionTemp(t.home, id), 'kept.txt'), id)
    }
    await adapter.sweepSessionFiles?.((id) => id === 'live')
    expect(inFolder(pathIn(t.home.root, 'tmp'))).toEqual(['live'])
  })

  it("is a lookup's own, gone whole with it (#2479): no later process keeps it", async () => {
    const t = temp()
    fakeInstall(t.home, WINDOWS)
    fakeSignIn(t.home)
    const specs: AgentSpawnSpec[] = []
    const lists: PeerScript = async (method) =>
      method === 'initialize'
        ? { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } }
        : { result: { sessions: [] } }
    const unpack = unpacking(t.dir, specs, [])
    const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: t.dir, platform: 'win32', arch: 'x64' }), (spec) => {
      unpack(spec)
      return new FakeAcpPeer(lists)
    })
    await adapter.listExternalSessions(t.dir, 5)
    expect(String(specs[0]?.env?.TEMP)).toContain('lookup-')
    expect(inFolder(pathIn(t.home.root, 'tmp'))).toEqual([])
  })

  it("is the sign-in's own folder's tmp/ too, gone when the sign-in ends", async () => {
    const t = temp()
    const specs: AgentSpawnSpec[] = []
    const failing = unpacking(t.dir, specs, [])
    await runSignIn(t.home, TEST_ARCHIVE, new AbortController().signal, {
      platform: 'win32',
      spawn: (spec) => {
        const p = failing(spec)
        // Not signed in: the sign-in ends with the agent's refusal, its process killed
        setImmediate(() => p.exit(null, 'SIGKILL'))
        return p
      },
    }).catch(() => {})
    expect(specs[0]!.env?.TEMP).toMatch(/[\\/]\.sign-in-[^\\/]+[\\/]tmp$/)
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
  })

  describe('a POSIX process’s own folder (#2467)', () => {
    it('is made in its place, private and named for this host, after the folders of hosts that ended are removed; a live host’s are kept', async () => {
      const t = temp()
      const tmp = pathIn(t.dir, 'system-tmp')
      const ended = otherHost()
      const live = otherHost()
      for (const host of [ended, live]) folder(pathIn(tmp, `cc-agy-${host.tag}-abc123`))
      folder(pathIn(tmp, 'cc-agy-not-a-host'))
      await ended.end()
      const made = await posixTemp(tmp)
      expect(made.startsWith(pathIn(tmp, `cc-agy-${ownerTag()}-`))).toBe(true)
      expect(inFolder(made)).toEqual([])
      // Windows keeps no POSIX mode bits
      if (HOST_TEST_PLATFORM !== 'win32') expect(modeOf(made)).toBe(0o700)
      expect(inFolder(tmp).sort()).toEqual([made.split(/[\\/]/).at(-1), `cc-agy-${live.tag}-abc123`, 'cc-agy-not-a-host'].sort())
    })

    it('is none when it cannot be made, or its place cannot be read, host.log saying which', async () => {
      const t = temp()
      const tmp = pathIn(t.dir, 'not-a-folder')
      write(tmp, 'a file where the folder would go')
      const gone = pathIn(t.dir, 'no-such-folder')
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await posixTemp(tmp)).toBe('')
        expect(await posixTemp(gone)).toBe('')
        const lines = said.mock.calls.flat().join('\n')
        expect(lines).toContain(`${tmp}, where its own would go, could not hold one`)
        expect(lines).toContain(`${gone}, where its own would go, cannot be read`)
      } finally {
        said.mockRestore()
      }
    })

    it("is made only where no other user can put theirs in its place: the person's own folder or a sticky one, never a link", async () => {
      const t = temp()
      const tmp = pathIn(t.dir, 'system-tmp')
      folder(tmp)
      const as = (fact: { link?: boolean; uid: number; mode: number }) => posixTemp(tmp, async () => ({ link: false, ...fact }), 501)
      expect(await as({ uid: 502, mode: 0o40777 })).toBe('')
      expect(await as({ uid: 501, mode: 0o40777, link: true })).toBe('')
      expect(inFolder(tmp)).toEqual([])
      expect(await as({ uid: 502, mode: 0o41777 })).not.toBe('')
      expect(await as({ uid: 501, mode: 0o40700 })).not.toBe('')
      expect(inFolder(tmp)).toHaveLength(2)
    })

    it("judges no folder of this host's own: each judging of a live owner runs `ps`", async () => {
      const t = temp()
      const tmp = pathIn(t.dir, 'system-tmp')
      const mine = `cc-agy-${ownerTag()}-abc123`
      const other = otherHost()
      for (const name of [mine, `cc-agy-${other.tag}-abc123`]) folder(pathIn(tmp, name))
      const judged: string[] = []
      await removeStale(tmp, 'cc-agy-', (rest) => (judged.push(rest), false))
      expect(judged).toEqual([`${other.tag}-abc123`])
      expect(inFolder(tmp).sort()).toEqual([mine, `cc-agy-${other.tag}-abc123`].sort())
    })

    it("goes in the system's temporary folder, or in /tmp when that one leaves a socket too little room (macOS's own)", () => {
      expect(posixTempRoot('/tmp')).toBe('/tmp')
      expect(posixTempRoot('/tmp/cr-AbCdEf/ct-GhIjKl')).toBe('/tmp/cr-AbCdEf/ct-GhIjKl')
      expect(posixTempRoot('/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T')).toBe('/tmp')
    })
  })

  // A POSIX helper cannot be written under a path with a drive's `:`: these run on macOS and Linux only
  describe.skipIf(HOST_TEST_PLATFORM === 'win32')('on macOS and Linux (#2467)', () => {
    /** A session's process, its TEMP in `tmp`: the agent writes its certificate file there at start, as 1.4.3 does */
    function posixSession(t: ReturnType<typeof temp>, tmp: string) {
      fakeInstall(t.home, HOST_TEST_ARCHIVE)
      fakeSignIn(t.home)
      const specs: AgentSpawnSpec[] = []
      const peers: FakeAcpPeer[] = []
      const profile = antigravityProfile({ dataDir: t.dir, platform: HOST_TEST_PLATFORM, arch: 'x64', helperPlaces: { tmp } })
      const adapter = new AntigravityAdapter(profile, (spec) => {
        specs.push(spec)
        const own = String(spec.env?.TMPDIR)
        if (own.startsWith(tmp)) write(pathIn(own, 'cacerts__py_binary_resource_agy_acp_server__1.txt'), 'stand-in')
        const p = new FakeAcpPeer(script)
        peers.push(p)
        return p
      })
      return { adapter, specs, peers }
    }

    it("is a folder of the process's own outside the data folder, gone with the process though the agent was killed mid-turn", async () => {
      const t = temp()
      const tmp = pathIn(t.dir, 'system-tmp')
      folder(tmp)
      const { adapter, specs, peers } = posixSession(t, tmp)
      const w = driven()
      const first = await adapter.createSession(sessionOpts('agy-p1'), w.emit)
      const env = specs[0]!.env ?? {}
      expect(String(env.TMPDIR)).toMatch(/[\\/]cc-agy-\d+-[0-9a-f]{8}-[^\\/]+$/)
      expect(String(env.TMPDIR).startsWith(tmp)).toBe(true)
      expect([env.TMP, env.TEMP]).toEqual([env.TMPDIR, env.TMPDIR])
      expect(inFolder(String(env.TMPDIR))).toEqual(['cacerts__py_binary_resource_agy_acp_server__1.txt'])
      peers[0]!.exit(null, 'SIGKILL')
      await w.event((e) => e.type === 'session_live' && !e.live)
      await first.dispose()
      expect(inFolder(tmp)).toEqual([])
      // The session's next process gets a folder of its own again
      const next = await adapter.createSession(sessionOpts('agy-p1', 'normal', { resumeExternalId: 'ses-t' }), w.emit)
      expect(inFolder(tmp)).toHaveLength(1)
      expect(specs[1]!.env?.TMPDIR).not.toBe(env.TMPDIR)
      await next.dispose()
      expect(inFolder(tmp)).toEqual([])
    })

    it("leaves the system's TEMP to a process when its own cannot be made, and the session still starts", async () => {
      const t = temp()
      const tmp = pathIn(t.dir, 'not-a-folder')
      write(tmp, 'a file where the folder would go')
      const { adapter, specs } = posixSession(t, tmp)
      const handle = await adapter.createSession(sessionOpts('agy-p3'), driven().emit)
      expect([specs[0]!.env?.TMPDIR, specs[0]!.env?.TEMP]).toEqual([process.env.TMPDIR, process.env.TEMP])
      await handle.dispose()
    })

    it("refuses a place another could swap (a link), and the session still starts on the system's TEMP, host.log saying why", async () => {
      const t = temp()
      const real = pathIn(t.dir, 'real-tmp')
      folder(real)
      const tmp = pathIn(t.dir, 'linked-tmp')
      linkTo(real, tmp)
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const { adapter, specs } = posixSession(t, tmp)
        const handle = await adapter.createSession(sessionOpts('agy-p4'), driven().emit)
        expect(specs[0]!.env?.TMPDIR).toBe(process.env.TMPDIR)
        expect(said.mock.calls.flat().join('\n')).toContain(`keeps the system's TEMP: ${tmp}, where its own would go, is a link`)
        expect(inFolder(real)).toEqual([])
        await handle.dispose()
      } finally {
        said.mockRestore()
      }
    })
  })

  it("on Windows is refused past 118 characters with the session's id (1.4.3 unpacks into at most 122), saying so and leaving no folder", async () => {
    const t = temp()
    const id = 'agy-t3'
    // The data folder's length that makes a session's TEMP `length` characters long (one separator, one character). A
    // short id, as a session's 36 would leave no room under the system's temporary folder on macOS
    const tail = `/tools/antigravity/tmp/${id}`.length
    const at = (length: number) => {
      const pad = length - tail - t.dir.length - 1
      expect(pad).toBeGreaterThan(0)
      return agyHome(pathIn(t.dir, 'd'.repeat(pad)), AGY_RELEASE.version)
    }
    const fits = await browserFolder(at(118), 'win32', {}, id)
    expect(fits.temp).toBe(sessionTemp(at(118), id))
    expect(fits.temp).toHaveLength(118)
    expect(fits.browser).not.toBe('')
    await fits.remove()
    const long = at(119)
    const refused = await browserFolder(long, 'win32', {}, id)
    expect(refused.browser).toBe('')
    expect(refused.why).toMatch(/at most 118 characters \(it has 119\)\. Move Centralu's data folder to a shorter path\.$/)
    expect(refused.refusal).toBe('temp_unusable')
    expect(leftovers(long, '.sign-in-')).toEqual([])
  })

  it('on Windows refuses a session whose TEMP cannot be made, for that cause, leaving no folder', async () => {
    const t = temp()
    fakeInstall(t.home, WINDOWS)
    fakeSignIn(t.home)
    // Where the sessions' TEMP folders go, a file
    write(pathIn(t.home.root, 'tmp'), 'not a folder')
    const specs: AgentSpawnSpec[] = []
    const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: t.dir, platform: 'win32', arch: 'x64' }), unpacking(t.dir, specs, []))
    const err: unknown = await adapter.createSession(sessionOpts('agy-t5'), driven().emit).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'refused', retryable: false, data: { reason: 'temp_unusable' } })
    expect(String(err)).toMatch(/could not make that folder \(\w+\)\. Check that Centralu can write to its data folder\.$/)
    expect(specs).toEqual([])
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
  })
})
