import { afterEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { FakeAcpPeer, type PeerScript } from '../acp/fake-peer.test-helpers.js'
import type { AgentSpawnSpec } from '../contract.js'
import { agyHome, browserFolder, notOwnFolder, spareFolder, windowsBrowserCommand, type FolderFact } from './agent-files.js'
import { SetupFailure } from '../core/setup-failure.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'
import { AGY_RELEASE } from './release.js'
import { agentSignInUrl, googleAuthorizeUrl, runSignIn } from './sign-in.js'
import { chmodPath, driven, fakeInstall, fakeSignIn, folder, HOST_TEST_ARCHIVE, HOST_TEST_PLATFORM, inFolder, isAbsolutePath, leftovers, linkTo, pathIn, relativeTo, runBrowser, sessionOpts, tempData, TEST_ARCHIVE, write } from './agent-files.test-helpers.js'

const ADDRESS = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=${AGY_RELEASE.oauthClient}&redirect_uri=http%3A%2F%2F127.0.0.1%3A60382%2F&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email&state=s&code_challenge=c&code_challenge_method=S256&access_type=offline&prompt=consent`

const GCLOUD = 'https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=32555940559.apps.googleusercontent.com&redirect_uri=http%3A%2F%2Flocalhost%3A8085%2F&scope=openid'
const DOC = 'https://docs.google.com/document/d/abc/edit'

const data: { done(): void }[] = []
const saved = process.env.BROWSER
afterEach(() => {
  for (const d of data.splice(0)) d.done()
  if (saved === undefined) delete process.env.BROWSER
  else process.env.BROWSER = saved
})

function temp() {
  const t = tempData()
  data.push(t)
  return t
}

function handedOver(folder: { watch(found: (text: string) => void): void }): Promise<string> {
  return new Promise((resolve) => folder.watch(resolve))
}

describe("the BROWSER helper's folder", () => {
  it("on Windows is node and a script, which takes an address with & in it whole and exits 0 (so the launcher opens nothing itself)", async () => {
    const t = temp()
    const folder = await browserFolder(t.home, 'win32')
    expect(folder.browser).toMatch(/^'.+' '.+[\\/]\.sign-in-[^\\/]+[\\/]open-url\.mjs' %s$/)
    const got = handedOver(folder)
    expect(await runBrowser(folder.browser, ADDRESS)).toBe(0)
    expect(await got).toBe(ADDRESS)
    await folder.remove()
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('on macOS and Linux is a sh script, BROWSER its path', async () => {
    const t = temp()
    const folder = await browserFolder(t.home, HOST_TEST_PLATFORM)
    expect(folder.browser).toMatch(/[\\/]\.sign-in-[^\\/]+[\\/]open-url$/)
    const got = handedOver(folder)
    expect(await runBrowser(folder.browser, ADDRESS)).toBe(0)
    expect(await got).toBe(ADDRESS)
    await folder.remove()
  })

  it('hands each address over once: a later watch on the same folder is not told of it', async () => {
    const t = temp()
    const folder = await browserFolder(t.home, 'win32')
    const first = handedOver(folder)
    await runBrowser(folder.browser, ADDRESS)
    await first
    const later: string[] = []
    folder.watch((text) => later.push(text))
    await new Promise((r) => setTimeout(r, 200))
    expect(later).toEqual([])
    await folder.remove()
  })

  it("takes only the agent's own login request: its client, Google's v2 authorize page, a loopback redirect", () => {
    expect(agentSignInUrl(ADDRESS)).toBe(ADDRESS)
    expect(agentSignInUrl(ADDRESS.replace('127.0.0.1', 'localhost'))).toBe(ADDRESS.replace('127.0.0.1', 'localhost'))
    expect(agentSignInUrl(GCLOUD)).toBeNull()
    expect(agentSignInUrl(GCLOUD.replace('/o/oauth2/auth', '/o/oauth2/v2/auth'))).toBeNull()
    expect(agentSignInUrl(DOC)).toBeNull()
    expect(agentSignInUrl(`${ADDRESS}&client_id=32555940559.apps.googleusercontent.com`)).toBeNull()
    expect(agentSignInUrl(ADDRESS.replace('http%3A%2F%2F127.0.0.1%3A60382', 'https%3A%2F%2Fevil.example'))).toBeNull()
    for (const back of ['http://evil.example/cb', 'http://localhost.evil.test/cb', 'http://127.0.0.1.nip.io/cb', 'http://evil.localhost.example:60382/']) {
      expect(agentSignInUrl(ADDRESS.replace('http%3A%2F%2F127.0.0.1%3A60382%2F', encodeURIComponent(back))), back).toBeNull()
    }
    for (const back of ['http://localhost:60382/', 'http://[::1]:60382/']) {
      expect(agentSignInUrl(ADDRESS.replace('http%3A%2F%2F127.0.0.1%3A60382%2F', encodeURIComponent(back))), back).not.toBeNull()
    }
    expect(agentSignInUrl(ADDRESS.replace('http%3A%2F%2F127.0.0.1', 'http%3A%2F%2Fuser%40127.0.0.1'))).toBeNull()
    expect(agentSignInUrl(ADDRESS.replace('accounts.google.com', 'myaccount.google.com'))).toBeNull()
    expect(agentSignInUrl(ADDRESS.replace('/o/oauth2/v2/auth', '/o/oauth2/v2/authx'))).toBeNull()
    expect(agentSignInUrl(ADDRESS.replace('response_type=code', 'response_type=token'))).toBeNull()
    expect(agentSignInUrl(ADDRESS.replace('https:', 'http:'))).toBeNull()
    expect(googleAuthorizeUrl(ADDRESS.replace(AGY_RELEASE.oauthClient, 'other.apps.googleusercontent.com'))).not.toBeNull()
    expect(googleAuthorizeUrl(GCLOUD)).toBeNull()
    expect(googleAuthorizeUrl(DOC)).toBeNull()
  })

  it('is no command where a path holds the separator the launcher splits BROWSER at, or %s', () => {
    expect(windowsBrowserCommand('C:\\node\\node.exe', "C:\\Users\\o'neil\\x\\open-url.mjs")).toBe(`'C:\\node\\node.exe' 'C:\\Users\\o'\\''neil\\x\\open-url.mjs' %s`)
    expect(windowsBrowserCommand('C:\\a;b\\node.exe', 'C:\\x\\open-url.mjs')).toBe('')
    expect(windowsBrowserCommand('C:\\node\\node.exe', 'C:\\%s\\open-url.mjs')).toBe('')
  })
})

describe("the sign-in's browser", () => {
  it("on Windows: the agent gets Centralu's helper, never the person's BROWSER, and the host opens what it hands over", async () => {
    const t = temp()
    fakeInstall(t.home)
    process.env.BROWSER = 'person-browser'
    const specs: AgentSpawnSpec[] = []
    const opened: string[] = []
    let browserOpened = () => {}
    const signedIn = new Promise<void>((resolve) => (browserOpened = resolve))
    const script: PeerScript = async (method) => {
      if (method === 'initialize') return { result: { protocolVersion: 1 } }
      if (method === 'authenticate') {
        expect(await runBrowser(String(specs[0]!.env?.BROWSER), GCLOUD)).toBe(0)
        expect(await runBrowser(String(specs[0]!.env?.BROWSER), ADDRESS)).toBe(0)
        await signedIn
        return { result: {} }
      }
      return { result: null }
    }
    await runSignIn(t.home, TEST_ARCHIVE, new AbortController().signal, {
      platform: 'win32',
      openUrl: (u) => {
        opened.push(u)
        browserOpened()
      },
      spawn: (spec) => {
        specs.push(spec)
        return new FakeAcpPeer(script)
      },
    })
    expect(specs[0]!.env?.BROWSER).not.toBe('person-browser')
    expect(specs[0]!.env?.BROWSER).toMatch(/open-url\.mjs' %s$/)
    expect(opened).toEqual([ADDRESS])
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
  })
})

const SID = 'ses-b'
const INIT = { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'antigravity-acp', version: '1.4.3' } }

function world(wants: 'session/new' | 'session/load' | 'session/prompt' | readonly string[], address: string = ADDRESS) {
  const asks: readonly string[] = typeof wants === 'string' ? [wants] : wants
  const t = temp()
  fakeInstall(t.home, HOST_TEST_ARCHIVE)
  fakeSignIn(t.home)
  process.env.BROWSER = 'person-browser'
  const peers: FakeAcpPeer[] = []
  const specs: AgentSpawnSpec[] = []
  const opened: string[] = []
  const script: PeerScript = async (method) => {
    if (asks.includes(method)) {
      await runBrowser(String(specs.at(-1)!.env?.BROWSER), address)
      return method === 'session/prompt' && address !== ADDRESS ? { result: { stopReason: 'end_turn' } } : { hold: true }
    }
    if (method === 'initialize') return { result: INIT }
    if (method === 'session/new') return { result: { sessionId: SID } }
    if (method === 'session/load') return { result: {} }
    return { result: null }
  }
  const profile = antigravityProfile({ dataDir: t.dir, platform: HOST_TEST_PLATFORM, arch: 'x64', signIn: { openUrl: (u) => opened.push(u) } })
  const adapter = new AntigravityAdapter(profile, (spec) => {
    specs.push(spec)
    const p = new FakeAcpPeer(script)
    peers.push(p)
    return p
  })
  return { adapter, peers, specs, opened, home: t.home, ...driven() }
}

const notLoggedIn = (e: NormalizedEvent) => e.type === 'error' && e.error.code === 'not_logged_in'

describe('a stored sign-in that stopped working, in a session', () => {
  it('session/new: the agent starting its own browser login fails the start as not signed in at once, and the line offers Sign in', async () => {
    const w = world('session/new')
    expect(w.adapter.setup.current().state).toBe('ready')
    const started = Date.now()
    const err = await w.adapter.createSession(sessionOpts('agy-b1'), w.emit).then(
      () => null,
      (e: unknown) => e,
    )
    expect(Reflect.get(Object(err), 'code')).toBe('not_logged_in')
    expect(Date.now() - started).toBeLessThan(20_000)
    expect(w.adapter.setup.current().state).toBe('signed_out')
    expect(w.peers[0]!.killed || w.peers[0]!.exitCode !== null).toBe(true)
    expect(w.opened).toEqual([])
    expect(w.specs[0]!.env?.BROWSER).not.toBe('person-browser')
    expect(leftovers(w.home, '.sign-in-')).toEqual([])
  })

  it('session/load (a resume): the same', async () => {
    const w = world('session/load')
    const err = await w.adapter.createSession(sessionOpts('agy-b2', 'ask', { resumeExternalId: 'conv-1' }), w.emit).then(
      () => null,
      (e: unknown) => e,
    )
    expect(Reflect.get(Object(err), 'code')).toBe('not_logged_in')
    expect(w.adapter.setup.current().state).toBe('signed_out')
    expect(w.opened).toEqual([])
  })

  it('a prompt whose token runs out mid-session: the turn fails as not signed in, and the process waiting on the browser is ended', async () => {
    const w = world('session/prompt')
    const handle = await w.adapter.createSession(sessionOpts('agy-b3'), w.emit)
    handle.send('go')
    const failed = await w.event(notLoggedIn)
    expect(failed).toMatchObject({ error: { code: 'not_logged_in', retryable: false } })
    expect(w.adapter.setup.current().state).toBe('signed_out')
    await w.event((e) => e.type === 'session_live' && e.live === false)
    expect(w.peers[0]!.killed || w.peers[0]!.exitCode !== null).toBe(true)
    expect(w.events.some((e) => e.type === 'error' && e.error.code === 'adapter_crashed')).toBe(false)
    expect(w.opened).toEqual([])
    await handle.dispose()
    expect(leftovers(w.home, '.sign-in-')).toEqual([])
  })

  it.each([
    ['gcloud auth login', GCLOUD],
    ['a Google Doc', DOC],
    ['a page elsewhere', 'https://example.com/docs?a=1&b=2'],
  ])('an address a command opens (%s) is no sign-in: the turn goes on, and nothing is opened', async (_what, address) => {
    const w = world('session/prompt', address)
    const handle = await w.adapter.createSession(sessionOpts('agy-b5'), w.emit)
    handle.send('go')
    await w.event((e) => e.type === 'turn_complete' || e.type === 'error')
    await new Promise((r) => setTimeout(r, 300))
    expect(w.events.some((e) => e.type === 'turn_complete')).toBe(true)
    expect(w.events.some(notLoggedIn)).toBe(false)
    expect(w.adapter.setup.current().state).toBe('ready')
    expect(w.opened).toEqual([])
    await handle.dispose()
  })
})

describe('a path BROWSER cannot carry', () => {
  function badData(name: string, archive = AGY_RELEASE.archives['windows-x86_64']) {
    const t = temp()
    const dataDir = pathIn(t.dir, name)
    const spare = pathIn(t.dir, 'spare')
    const home = agyHome(dataDir, AGY_RELEASE.version)
    fakeInstall(home, archive)
    fakeSignIn(home)
    const spawned: AgentSpawnSpec[] = []
    const script: PeerScript = async (method) => (method === 'initialize' ? { result: INIT } : method === 'session/new' ? { result: { sessionId: SID } } : { result: null })
    const spawn = (spec: AgentSpawnSpec) => {
      spawned.push(spec)
      return new FakeAcpPeer(script)
    }
    return { dataDir, spare, home, archive, spawned, spawn }
  }

  it("a data folder holding ; on Windows has the helper in the person's own folder, which works and is removed after", async () => {
    const n = badData('data;x')
    const folder = await browserFolder(n.home, 'win32', { spare: n.spare })
    expect(folder.why).toBe('')
    expect(folder.browser).not.toContain(';')
    expect(folder.browser).toContain(pathIn(n.spare, '.sign-in-'))
    const got = handedOver(folder)
    expect(await runBrowser(folder.browser, ADDRESS)).toBe(0)
    expect(await got).toBe(ADDRESS)
    await folder.remove()
    expect(inFolder(n.spare)).toEqual([])
    expect(leftovers(n.home, '.sign-in-')).toEqual([])
  })

  it("a data folder holding %s has the helper in the person's own folder, on this OS too", async () => {
    const n = badData('data%sx', HOST_TEST_ARCHIVE)
    const folder = await browserFolder(n.home, HOST_TEST_PLATFORM, { spare: n.spare })
    expect(folder.browser).not.toContain('data%sx')
    expect(folder.browser).toContain(pathIn(n.spare, '.sign-in-'))
    expect(leftovers(n.home, '.sign-in-')).toEqual([])
    await folder.remove()
    expect(inFolder(n.spare)).toEqual([])
  })

  it('a folder to fall back on that cannot be written leaves no helper, and says so in plain words', async () => {
    const n = badData('data;x')
    folder(n.spare)
    write(pathIn(n.spare, 'a-file'), '')
    const spare = pathIn(n.spare, 'a-file', 'below')
    const none = await browserFolder(n.home, 'win32', { spare })
    expect(none.browser).toBe('')
    expect(none.why).toContain(n.home.root)
    expect(none.why).toContain(spare)
    expect(none.why).toMatch(/could not be written to/)
    expect(leftovers(n.home, '.sign-in-')).toEqual([])
  })

  it('a relative data folder still gives an absolute helper path (the agent runs in the session folder)', async () => {
    const t = temp()
    const home = agyHome(relativeTo(t.dir), AGY_RELEASE.version)
    const folder = await browserFolder(home, 'win32')
    expect(isAbsolutePath(folder.browser.split("' '")[1] ?? '')).toBe(true)
    await folder.remove()
  })

  it('the folder to fall back on is refused where another user could change it or a folder above it, a link, or not a folder', () => {
    const me = 501
    const own = (path: string, mode = 0o40700): FolderFact => ({ path, link: false, dir: true, uid: me, mode })
    const above = [own('/home/o/.cache', 0o40755), own('/home/o', 0o40750), { ...own('/home', 0o40755), uid: 0 }, { ...own('/', 0o40755), uid: 0 }]
    const spare = own('/home/o/.cache/centralu-antigravity')
    expect(notOwnFolder({ folder: spare, above }, me)).toBe('')
    expect(notOwnFolder({ folder: { ...spare, mode: 0o40770 }, above }, me)).toBe('can be changed by other users')
    expect(notOwnFolder({ folder: { ...spare, mode: 0o40707 }, above }, me)).toBe('can be changed by other users')
    expect(notOwnFolder({ folder: { ...spare, link: true, dir: false }, above }, me)).toBe('is a link')
    expect(notOwnFolder({ folder: { ...spare, dir: false }, above }, me)).toBe('is not a folder')
    expect(notOwnFolder({ folder: { ...spare, uid: 502 }, above }, me)).toBe('belongs to another user')
    const viaTmp = [own('/tmp/c'), { ...own('/tmp', 0o41777), uid: 0 }, { ...own('/', 0o40755), uid: 0 }]
    expect(notOwnFolder({ folder: spare, above: viaTmp }, me)).toBe('')
    expect(notOwnFolder({ folder: spare, above: [{ ...own('/tmp/c'), uid: 502 }, ...viaTmp.slice(1)] }, me)).toBe('is inside /tmp/c, which other users can change')
    expect(notOwnFolder({ folder: spare, above: [own('/home/o/.cache', 0o40775), ...above.slice(1)] }, me)).toBe('is inside /home/o/.cache, which other users can change')
  })

  it.skipIf(process.platform === 'win32')('on macOS and Linux, a fallback folder other users can change, or one that is a link, is refused for real', async () => {
    const n = badData('data%sx', HOST_TEST_ARCHIVE)
    folder(n.spare)
    chmodPath(n.spare, 0o775)
    const shared = await browserFolder(n.home, HOST_TEST_PLATFORM, { spare: n.spare })
    expect(shared.browser).toBe('')
    expect(shared.why).toContain(`${n.spare}, the folder Centralu tries instead, can be changed by other users`)
    const real = pathIn(n.spare, 'real')
    folder(real)
    chmodPath(real, 0o700)
    const link = pathIn(n.spare, 'link')
    linkTo(real, link)
    const linked = await browserFolder(n.home, HOST_TEST_PLATFORM, { spare: link })
    expect(linked.browser).toBe('')
    expect(linked.why).toContain('is a link')
    expect(inFolder(real)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('on macOS and Linux, a fallback folder below a link (a ~/.cache elsewhere) is used where it leads to the person\'s own', async () => {
    const n = badData('data%sx', HOST_TEST_ARCHIVE)
    const cache = pathIn(n.spare, 'cache-elsewhere')
    folder(cache)
    chmodPath(cache, 0o700)
    const dotCache = pathIn(n.spare, 'dot-cache')
    linkTo(cache, dotCache)
    const folderIn = await browserFolder(n.home, HOST_TEST_PLATFORM, { spare: pathIn(dotCache, 'centralu-antigravity') })
    expect(folderIn.why).toBe('')
    expect(folderIn.browser).toContain(pathIn(dotCache, 'centralu-antigravity', '.sign-in-'))
    await folderIn.remove()
  })

  it("the folder to fall back on is the person's own on each OS, from the home folder alone, never a temporary one", () => {
    expect(spareFolder('win32', String.raw`C:\Users\o`)).toBe(String.raw`C:\Users\o\AppData\Local\centralu-antigravity`)
    expect(spareFolder('darwin', '/Users/o')).toBe('/Users/o/Library/Caches/centralu-antigravity')
    expect(spareFolder('linux', '/home/o')).toBe('/home/o/.cache/centralu-antigravity')
  })

  it("a session in a data folder holding ; starts, with the helper in the person's own folder", async () => {
    const n = badData('data;x')
    const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: n.dataDir, platform: 'win32', arch: 'x64', helperPlaces: { spare: n.spare } }), n.spawn)
    const handle = await adapter.createSession(sessionOpts('agy-spare'), driven().emit)
    expect(n.spawned).toHaveLength(1)
    expect(n.spawned[0]?.env?.BROWSER).toContain(pathIn(n.spare, '.sign-in-'))
    await handle.dispose()
  })

  it('a session is refused, not worth retrying, before the agent starts, naming the path and the character', async () => {
    const n = badData('data')
    const node = String.raw`C:\tools;old\node.exe`
    const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: n.dataDir, platform: 'win32', arch: 'x64', helperPlaces: { node, spare: n.spare } }), n.spawn)
    const err = await adapter.createSession(sessionOpts('agy-nh'), driven().emit).then(
      () => null,
      (e: unknown) => e as Error & { code?: string; retryable?: boolean },
    )
    expect(err?.code).toBe('refused')
    expect(err?.retryable).toBe(false)
    expect(err?.message).toContain(node)
    expect(err?.message).toContain('";"')
    expect(n.spawned).toEqual([])
    expect(leftovers(n.home, '.sign-in-')).toEqual([])
    expect(inFolder(n.spare)).toEqual([])
  })

  it('a sign-in is refused before the agent starts, names both folders when neither can carry it, and opens nothing', async () => {
    const n = badData('data;x')
    const spare = pathIn(n.spare, 'tmp%sx')
    const opened: string[] = []
    const err = await runSignIn(n.home, n.archive, new AbortController().signal, { platform: 'win32', helperPlaces: { spare }, openUrl: (u) => opened.push(u), spawn: n.spawn }).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(SetupFailure)
    const message = (err as SetupFailure).message
    expect(message).toContain(n.home.root)
    expect(message).toContain(spare)
    expect(message).toContain('";"')
    expect(message).toContain('"%s"')
    expect(n.spawned).toEqual([])
    expect(opened).toEqual([])
    expect(leftovers(n.home, '.sign-in-')).toEqual([])
  })
})
