import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AdapterCapabilities } from '@cc/protocol'
import { antigravityProfile } from '../antigravity/index.js'
import type { AgentSpawnSpec } from '../contract.js'
import { cursorProfile } from '../cursor-agent/index.js'
import { recordingAt } from '../frames/replay.test-helpers.js'
import { openCodeProfile } from '../opencode/index.js'
import { AcpAdapter } from './adapter.js'
import { AUTH_REQUIRED } from './connection.js'
import { FakeAcpPeer, INIT_RESULT, type Answer, type PeerScript } from './fake-peer.test-helpers.js'
import { withAcpLookup } from './lookup.js'
import type { AcpProfile, SignInWanted } from './profile.js'
import { offers, SessionList } from './wire.js'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

/**
 * The past conversations of an ACP tool (#2479) and its fork (#2575), each asked of a process of its own: what is asked,
 * what is kept of the answer, and that the process ends however the lookup ends. The agent is the scriptable fake;
 * what each tool offers is its recorded `initialize` answer.
 */

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const Init = z.looseObject({ agentCapabilities: z.looseObject({ sessionCapabilities: z.record(z.string(), z.unknown()) }) })

/** The `initialize` answer a recording holds */
function recordedInit(url: URL): z.infer<typeof Init> {
  const frames = recordingAt(url).frames
  const asked = frames.find((f) => f.dir === 'out' && f.msg?.method === 'initialize')?.msg?.id
  return Init.parse(frames.find((f) => f.dir === 'in' && f.msg?.id === asked && f.msg?.method === undefined)?.msg?.result)
}
const AGY_INITS = ['1.4.3', '1.5.2'].map((v) => recordedInit(new URL(`../antigravity/recordings/antigravity-${v}/load.jsonl`, import.meta.url)))
const AGY_INIT = AGY_INITS[1]!
const OPENCODE_INIT = recordedInit(new URL('./recordings/opencode-1.19.4/resume.jsonl', import.meta.url))
/** `init` with one session capability taken away */
const without = (init: z.infer<typeof Init>, capability: string) => {
  const caps = init.agentCapabilities
  return { ...init, agentCapabilities: { ...caps, sessionCapabilities: Object.fromEntries(Object.entries(caps.sessionCapabilities).filter(([k]) => k !== capability)) } }
}
const LISTS = { ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, sessionCapabilities: { list: {} } } }

const profile = (over: Partial<AcpProfile> = {}): AcpProfile => ({
  descriptor: { name: 'fake', label: 'Fake', mark: 'F', install: 'install it', login: 'fake login' },
  capabilities: { approvals: true, contextUsage: 'none', resume: true, autoTitle: true } as AdapterCapabilities,
  surface: undefined as never,
  launch: async () => ({ command: 'fake', args: ['acp'] }),
  detect: async () => ({ tool: 'fake', installed: true, loggedIn: true, detail: '' }),
  installedVersion: async () => '0.0.1',
  ...over,
})

/**
 * An adapter whose every process is a fake answering `answer` after `initialize` with `init`. `first`: the first process, once
 * started; `started`: told of each process as it starts
 */
function fake(
  answer: (method: string, params: Record<string, unknown>, peer: FakeAcpPeer) => Answer,
  init: unknown = LISTS,
  over: Partial<AcpProfile> = {},
  started?: (peer: FakeAcpPeer) => void,
) {
  const peers: FakeAcpPeer[] = []
  const specs: AgentSpawnSpec[] = []
  let spawned!: (peer: FakeAcpPeer) => void
  const first = new Promise<FakeAcpPeer>((resolve) => (spawned = resolve))
  const script: PeerScript = (method, params, peer) => (method === 'initialize' ? { result: init } : answer(method, params, peer))
  const spawn = (spec: AgentSpawnSpec) => {
    specs.push(spec)
    const peer = new FakeAcpPeer(script)
    peers.push(peer)
    started?.(peer)
    spawned(peer)
    return peer
  }
  return { adapter: new FakeAdapter(profile(over), spawn), peers, specs, spawn, first }
}

const ended = (p: FakeAcpPeer) => p.exitCode !== null || p.signalCode !== null
const asked = (p: FakeAcpPeer, method: string) => p.received.find((m) => m.method === method)?.params
const at = (iso: string) => Date.parse(iso)

describe('the past conversations of a folder', () => {
  it('lists the conversations of the folder asked for, newest first, read from the list the tool answers', async () => {
    const { adapter, peers } = fake(() => ({
      result: {
        sessions: [
          { sessionId: 'old', cwd: '/work', title: 'Older', updatedAt: '2026-11-01T10:00:00.000Z' },
          { sessionId: 'new', cwd: '/work', title: 'Newer', updatedAt: '2026-11-02T10:00:00.000Z' },
        ],
      },
    }))
    const rows = await adapter.listExternalSessions('/work', 10)
    expect([...rows]).toEqual([
      { externalId: 'new', title: 'Newer', updatedAt: at('2026-11-02T10:00:00.000Z') },
      { externalId: 'old', title: 'Older', updatedAt: at('2026-11-01T10:00:00.000Z') },
    ])
    expect(rows.complete).toBe(true)
    expect(asked(peers[0]!, 'session/list')).toEqual({ cwd: '/work' })
    expect(ended(peers[0]!)).toBe(true)
  })

  it("never returns another folder's conversation, nor one without a folder, whatever the tool lists; another spelling of the folder is the folder", async () => {
    const { adapter } = fake(() => ({
      result: {
        sessions: [
          { sessionId: 'here', cwd: '/work', updatedAt: '2026-11-02T10:00:00.000Z' },
          { sessionId: 'spelled', cwd: '/work/', updatedAt: '2026-11-02T09:00:00.000Z' },
          { sessionId: 'inside', cwd: '/work/sub', updatedAt: '2026-11-02T08:00:00.000Z' },
          { sessionId: 'elsewhere', cwd: '/other', updatedAt: '2026-11-02T07:00:00.000Z' },
          { sessionId: 'nowhere', updatedAt: '2026-11-02T06:00:00.000Z' },
        ],
      },
    }))
    expect((await adapter.listExternalSessions('/work', 10)).map((s) => s.externalId)).toEqual(['here', 'spelled'])
  })

  it('is complete only when every page was read, none was cut by the limit and no row of another folder was left out', async () => {
    const row = (sessionId: string, cwd = '/work') => ({ sessionId, cwd, updatedAt: '2026-11-02T00:00:00.000Z' })
    const complete = async (answer: (params: Record<string, unknown>) => unknown, limit = 10) => (await fake((_m, params) => ({ result: answer(params) })).adapter.listExternalSessions('/work', limit)).complete
    expect(await complete(() => ({ sessions: [row('a')] }))).toBe(true)
    expect(await complete(() => ({ sessions: [row('a'), row('b', '/other')] }))).toBe(false)
    expect(await complete(() => ({ sessions: [row('a'), row('b')] }), 1)).toBe(false)
    // A tool that pages without end: the cap is reached, with fewer rows than the limit
    expect(await complete((params) => ({ sessions: [row(`p${Number(params.cursor ?? 0)}`)], nextCursor: `${Number(params.cursor ?? 0) + 1}` }), 100)).toBe(false)
  })

  it("finds the project's conversation under a link to its folder, by the folder's real path", async () => {
    const os = realOs()
    const root = tempRoot('acp-link-')
    try {
      const real = os.paths.path.join(root, 'real')
      const link = os.paths.path.join(root, 'link')
      await os.files.promises.mkdir(real)
      await os.files.promises.symlink(real, link, 'junction')
      const { adapter } = fake(() => ({ result: { sessions: [{ sessionId: 'a', cwd: real, updatedAt: '2026-11-02T00:00:00.000Z' }] } }))
      expect((await adapter.listExternalSessions(link, 10)).map((s) => s.externalId)).toEqual(['a'])
    } finally {
      await removeTree(root)
    }
  })

  it('shares one process between two lists asked at once', async () => {
    const { adapter, peers } = fake(() => ({ result: { sessions: [] } }))
    await Promise.all([adapter.listExternalSessions('/work', 5), adapter.listExternalSessions('/work', 5)])
    expect(peers).toHaveLength(1)
    await adapter.listExternalSessions('/work', 5)
    expect(peers).toHaveLength(2)
  })

  it('reads every page by its cursor, and keeps the newest up to the limit wherever they were listed', async () => {
    const at = (sessionId: string, day: number) => ({ sessionId, cwd: '/work', updatedAt: `2026-11-0${day}T00:00:00.000Z` })
    const { adapter, peers } = fake((_m, params) =>
      params.cursor === 'p2' ? { result: { sessions: [at('newest', 3)] } } : { result: { sessions: [at('old', 1), at('mid', 2)], nextCursor: 'p2' } },
    )
    expect((await adapter.listExternalSessions('/work', 2)).map((s) => s.externalId)).toEqual(['newest', 'mid'])
    expect(peers[0]!.received.filter((m) => m.method === 'session/list').map((m) => m.params)).toEqual([{ cwd: '/work' }, { cwd: '/work', cursor: 'p2' }])
  })

  it('names an untitled conversation so, and takes a time it cannot read as now, so a catch-up reads it again', async () => {
    const { adapter } = fake(() => ({ result: { sessions: [{ sessionId: 'a', cwd: '/work', title: null, updatedAt: 'yesterday' }] } }))
    const before = Date.now()
    const [row] = await adapter.listExternalSessions('/work', 10)
    expect(row?.title).toBe('Untitled session')
    expect(row?.updatedAt).toBeGreaterThanOrEqual(before)
  })

  it("is asked only of a tool whose initialize offers the list: Antigravity's does, and without it the list is refused, unasked", async () => {
    const rows = { result: { sessions: [{ sessionId: 'a', cwd: '/work', updatedAt: '2026-11-02T00:00:00.000Z' }] } }
    for (const init of AGY_INITS) {
      expect(await fake(() => rows, init).adapter.listExternalSessions('/work', 5)).toHaveLength(1)
      const refused = fake(() => rows, without(init, 'list'))
      await expect(refused.adapter.listExternalSessions('/work', 5)).rejects.toThrow('Fake does not list its past conversations')
      expect(refused.peers[0]!.methods()).toEqual(['initialize'])
      expect(ended(refused.peers[0]!)).toBe(true)
    }
  })
})

describe('a past conversation read back', () => {
  const replay = (_m: string, params: Record<string, unknown>, peer: FakeAcpPeer): Answer => {
    peer.update(String(params.sessionId), { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hello' } })
    peer.update('another', { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Not this one' } })
    peer.update(String(params.sessionId), { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi.' } })
    return { result: null }
  }

  it("loads it with no server of Centralu's and keeps its replay, only its own conversation's", async () => {
    const { adapter, peers } = fake(replay)
    expect(await adapter.readExternalHistory('ses-1', '/work', 200)).toEqual([
      { role: 'user', text: 'Hello' },
      { role: 'assistant', text: 'Hi.' },
    ])
    expect(asked(peers[0]!, 'session/load')).toEqual({ cwd: '/work', mcpServers: [], sessionId: 'ses-1' })
    expect(ended(peers[0]!)).toBe(true)
  })

  it("is the replay a live session's own load just took, with no process of its own, once; then a lookup's", async () => {
    const { adapter, peers } = fake((method, params, peer) => {
      if (method === 'session/load') return replay(method, params, peer)
      return { result: null }
    })
    const live = await adapter.createSession({ sessionId: 's1', cwd: '/work', permissionPreset: 'normal', projectTrusted: true, resumeExternalId: 'ses-1' }, () => {})
    expect(peers).toHaveLength(1)
    expect(await adapter.readExternalHistory('ses-1', '/work', 200)).toEqual([
      { role: 'user', text: 'Hello' },
      { role: 'assistant', text: 'Hi.' },
    ])
    expect(peers).toHaveLength(1)
    await adapter.readExternalHistory('ses-1', '/work', 200)
    expect(peers).toHaveLength(2)
    await live.dispose()
  })

  it("leaves no replay behind when the live session ends unread", async () => {
    const { adapter, peers } = fake((method, params, peer) => (method === 'session/load' ? replay(method, params, peer) : { result: null }))
    const live = await adapter.createSession({ sessionId: 's1', cwd: '/work', permissionPreset: 'normal', projectTrusted: true, resumeExternalId: 'ses-1' }, () => {})
    await live.dispose()
    await adapter.readExternalHistory('ses-1', '/work', 200)
    expect(peers).toHaveLength(2)
  })

  it("keeps a later process's replay when an earlier one of the conversation ends after it", async () => {
    const { adapter, peers } = fake((method, params, peer) => (method === 'session/load' ? replay(method, params, peer) : { result: null }))
    const opts = { cwd: '/work', permissionPreset: 'normal' as const, projectTrusted: true, resumeExternalId: 'ses-1' }
    const earlier = await adapter.createSession({ ...opts, sessionId: 's1' }, () => {})
    const later = await adapter.createSession({ ...opts, sessionId: 's1' }, () => {})
    await earlier.dispose()
    expect(await adapter.readExternalHistory('ses-1', '/work', 200)).toHaveLength(2)
    expect(peers).toHaveLength(2)
    await later.dispose()
  })

  it("is read only from a tool whose initialize offers the load: Antigravity's does, and without it the read is refused, unasked", async () => {
    expect(await fake(replay, AGY_INIT).adapter.readExternalHistory('ses-1', '/work', 200)).toHaveLength(2)
    const noLoad = { ...AGY_INIT, agentCapabilities: { ...AGY_INIT.agentCapabilities, loadSession: false } }
    const refused = fake(replay, noLoad)
    await expect(refused.adapter.readExternalHistory('ses-1', '/work', 200)).rejects.toThrow('Fake cannot read back a past conversation')
    expect(refused.peers[0]!.methods()).toEqual(['initialize'])
  })
})

describe('a fork of a conversation (#2575)', () => {
  const forks = { forks: true }

  it('is a copy the tool makes by session/fork, with no server of Centralu’s: the copy’s id', async () => {
    const { adapter, peers } = fake(() => ({ result: { sessionId: 'ses-copy' } }), OPENCODE_INIT, forks)
    expect(await adapter.forkConversation!('ses-1', '/work')).toBe('ses-copy')
    expect(asked(peers[0]!, 'session/fork')).toEqual({ sessionId: 'ses-1', cwd: '/work', mcpServers: [] })
    expect(ended(peers[0]!)).toBe(true)
  })

  it("is refused, unasked, by a tool whose initialize does not offer it (an omitted capability or a null one), and a copy without an id is no copy", async () => {
    for (const init of [without(OPENCODE_INIT, 'fork'), { ...LISTS, agentCapabilities: { sessionCapabilities: { fork: null } } }]) {
      const { adapter, peers } = fake(() => ({ result: { sessionId: 'ses-copy' } }), init, forks)
      await expect(adapter.forkConversation!('ses-1', '/work')).rejects.toThrow('Fake cannot fork a conversation')
      expect(peers[0]!.methods()).toEqual(['initialize'])
    }
    await expect(fake(() => ({ result: {} }), OPENCODE_INIT, forks).adapter.forkConversation!('ses-1', '/work')).rejects.toThrow(/answered session\/fork in a shape/)
  })

  it('is offered by OpenCode alone: Cursor and Antigravity keep the handoff', () => {
    expect(new FakeAdapter(openCodeProfile()).forkConversation).toBeTypeOf('function')
    expect(new FakeAdapter(cursorProfile()).forkConversation).toBeUndefined()
    expect(new FakeAdapter(antigravityProfile()).forkConversation).toBeUndefined()
    expect(new FakeAdapter(profile()).forkConversation).toBeUndefined()
  })
})

describe('a session capability offered', () => {
  it('is one the answer names with a value; an omitted or null one is not offered', () => {
    expect(offers({})).toBe(true)
    expect(offers(undefined)).toBe(false)
    expect(offers(null)).toBe(false)
  })
})

describe("a lookup's process", () => {
  const list = (over: Partial<AcpProfile> = {}, answer: (m: string) => Answer = () => ({ result: { sessions: [] } }), started?: (peer: FakeAcpPeer) => void) =>
    fake(answer, LISTS, over, started)
  /** The first process, once the adapter has asked it for the list */
  const listing = async (first: Promise<FakeAcpPeer>) => {
    const peer = await first
    await peer.next((m) => m.method === 'session/list')
    return peer
  }

  it('ends after the answer, and nothing it started is left', async () => {
    const removed: string[] = []
    const signIn: SignInWanted = { watch: () => {}, remove: async () => void removed.push('folder') }
    const { adapter, peers, specs } = list({ launch: async () => ({ command: 'fake', args: ['acp'], env: { X: '1' }, signInWanted: signIn }) })
    await adapter.listExternalSessions('/work', 5)
    expect(peers).toHaveLength(1)
    expect(ended(peers[0]!)).toBe(true)
    expect(removed).toEqual(['folder'])
    // Started as a session's process is: in the project, named by PWD too, with the launch's environment, ending with this host
    expect(specs[0]).toMatchObject({ command: 'fake', args: ['acp'], cwd: '/work', endsWithHost: true, env: expect.objectContaining({ X: '1', PWD: '/work' }) })
  })

  it("names its folder by PWD as a session's process does, whatever folder the host runs in", async () => {
    const { adapter, specs } = fake(() => ({ result: { sessionId: 'ses-a' } }))
    const live = await adapter.createSession({ sessionId: 's1', cwd: '/work', permissionPreset: 'normal', projectTrusted: true }, () => {})
    await live.dispose()
    expect(specs[0]?.env.PWD).toBe('/work')
  })

  it("keeps what its launch made from a sweep while it runs, and leaves it to the sweep after", async () => {
    let lookupId = ''
    const swept: boolean[] = []
    const { adapter, first } = list(
      {
        launch: async (opts) => ((lookupId = opts.sessionId), { command: 'fake', args: [] }),
        sweepSessionFiles: async (kept) => void swept.push(kept(lookupId)),
      },
      () => ({ hold: true }),
    )
    const lookup = adapter.listExternalSessions('/work', 5)
    const peer = await listing(first)
    await adapter.sweepSessionFiles!(() => false)
    peer.release('session/list', { result: { sessions: [] } })
    await lookup
    await adapter.sweepSessionFiles!(() => false)
    expect(swept).toEqual([true, false])
  })

  it('is launched under a lookup id of its own, never a session’s, and asks for the most careful preset', async () => {
    const opened: unknown[] = []
    const { adapter } = list({ launch: async (opts) => (opened.push(opts), { command: 'fake', args: [] }) })
    await adapter.listExternalSessions('/work', 5)
    expect(opened).toEqual([{ sessionId: expect.stringMatching(/^lookup-/), cwd: '/work', permissionPreset: 'safe', projectTrusted: false }])
  })

  it('ends when the agent refuses, the refusal in its words; "authenticate first" is not signed in', async () => {
    const refused = list({}, () => ({ error: { code: -32603, message: 'store locked' } }))
    await expect(refused.adapter.listExternalSessions('/work', 5)).rejects.toThrow('Fake: store locked')
    expect(ended(refused.peers[0]!)).toBe(true)
    const auth = list({}, () => ({ error: { code: AUTH_REQUIRED, message: 'Authentication required' } }))
    await expect(auth.adapter.listExternalSessions('/work', 5)).rejects.toMatchObject({ code: 'not_logged_in' })
    expect(ended(auth.peers[0]!)).toBe(true)
  })

  it('ends when the answer is of a shape it does not read', async () => {
    const { adapter, peers } = list({}, () => ({ result: { sessions: 'none' } }))
    await expect(adapter.listExternalSessions('/work', 5)).rejects.toThrow('Fake answered session/list in a shape Centralu does not read')
    expect(ended(peers[0]!)).toBe(true)
  })

  it('ends when the agent does not answer in time, and says so', async () => {
    const { spawn, peers } = list({}, () => ({ hold: true }))
    const lookup = withAcpLookup({ profile: profile(), spawn, cwd: '/work', timeoutMs: 30 }, (l) => l.request('session/list', {}, SessionList))
    await expect(lookup).rejects.toThrow('Fake did not answer within 0.03 s')
    expect(ended(peers[0]!)).toBe(true)
  })

  it('is killed when it does not leave at the end of its input', async () => {
    // As Cursor's load process in the history recording: still running a second after stdin's end
    const { adapter, peers } = list({}, undefined, (peer) => peer.stdin.removeAllListeners('finish'))
    await adapter.listExternalSessions('/work', 5)
    expect(peers[0]!.killed).toBe(true)
  })

  it('ends when it fails to start, and none is left when it cannot be started at all', async () => {
    const failing = list({}, () => ({ hold: true }))
    const lookup = failing.adapter.listExternalSessions('/work', 5)
    ;(await listing(failing.first)).emit('error', new Error('spawn fake ENOENT'))
    await expect(lookup).rejects.toThrow('Fake failed to start: spawn fake ENOENT')
    expect(ended(failing.peers[0]!)).toBe(true)
    const removed: string[] = []
    const throwing = new FakeAdapter(profile({ launch: async () => ({ command: 'fake', args: [], signInWanted: { watch: () => {}, remove: async () => void removed.push('folder') } }) }), () => {
      throw new Error('spawn EPERM')
    })
    await expect(throwing.listExternalSessions('/work', 5)).rejects.toThrow('spawn EPERM')
    expect(removed).toEqual(['folder'])
  })

  it('starts nothing when the launch refuses or the tool is not installed', async () => {
    const refusing = list({ launch: async () => Promise.reject(new Error('Fake cannot start: no helper')) })
    await expect(refusing.adapter.listExternalSessions('/work', 5)).rejects.toThrow('Fake cannot start: no helper')
    expect(refusing.peers).toHaveLength(0)
    const missing = list({ launch: async () => null })
    await expect(missing.adapter.readExternalHistory('ses-1', '/work', 5)).rejects.toMatchObject({ code: 'tool_not_installed' })
    expect(missing.peers).toHaveLength(0)
  })

  it('fails as not signed in at once when the agent starts a sign-in of its own, and ends', async () => {
    let wanted: (() => void) | null = null
    const { adapter, peers, first } = list({ launch: async () => ({ command: 'fake', args: [], signInWanted: { watch: (w) => void (wanted = w), remove: async () => {} } }) }, () => ({ hold: true }))
    const lookup = adapter.listExternalSessions('/work', 5)
    await listing(first)
    wanted!()
    await expect(lookup).rejects.toMatchObject({ code: 'not_logged_in' })
    expect(ended(peers[0]!)).toBe(true)
  })
})
