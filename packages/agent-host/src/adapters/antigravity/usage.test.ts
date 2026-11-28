import { afterEach, describe, expect, it } from 'vitest'
import { replaySpawner } from '../frames/replay.test-helpers.js'
import { FakeAcpPeer, type PeerScript } from '../acp/fake-peer.test-helpers.js'
import type { AgentSpawnSpec } from '../contract.js'
import { agyRecording, exists, fakeInstall, fakeSignIn, folder, HOST_TEST_ARCHIVE, HOST_TEST_PLATFORM, inFolder, leftovers, pathIn, runBrowser, tempData, write } from './agent-files.test-helpers.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'
import { AGY_RELEASE } from './release.js'
import { agyUsageSnapshot, readAgyQuota, readAgyUsage, type AgyQuota } from './usage.js'

const data: { done(): void }[] = []
afterEach(() => {
  for (const d of data.splice(0)) d.done()
})

/** A temporary data folder with the agent installed and signed in */
function temp() {
  const t = tempData()
  data.push(t)
  fakeInstall(t.home, HOST_TEST_ARCHIVE)
  fakeSignIn(t.home)
  return t
}

/** The agent's own login request as it hands it to `BROWSER` (the state and PKCE challenge stand in) */
const AGENT_LOGIN = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=${AGY_RELEASE.oauthClient}&redirect_uri=http%3A%2F%2F127.0.0.1%3A60382%2F&state=s&code_challenge=c`

const SAMPLE_MARKDOWN = `### Session Usage
- **Session total:** data not available yet

### Quota Limits
- **Gemini Models**
  *(Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen, Gemini 3.8 Flash)*
  - **Weekly Limit Remaining:** 100% remaining (resets Nov 29, 2026, 09:18 UTC)
  - **Five Hour Limit Remaining:** 80% remaining (resets Nov 22, 2026, 14:18 UTC)
- **Claude and GPT models**
  *(Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B)*
  - **Weekly Limit Remaining:** 75.5% remaining (resets Nov 29, 2026, 09:18 UTC)
  - **Five Hour Limit Remaining:** 50% remaining (resets Nov 22, 2026, 14:18 UTC)
- **Gemini 4 Argon**
  *(For paid Pro plans, Argon quota is separate.)*
  - **Gemini 4 Argon Weekly Limit:** 90% remaining (resets Nov 29, 2026, 09:18 UTC)`

describe('Antigravity quota parser (readAgyQuota)', () => {
  it('reads the Quota Limits section and ignores other sections and notes', () => {
    const quota = readAgyQuota(SAMPLE_MARKDOWN)
    expect(quota).toHaveLength(3)
    expect(quota[0]?.name).toBe('Gemini Models')
    expect(quota[0]?.buckets).toEqual([
      { label: 'Weekly Limit Remaining', remaining: 100, resetsAt: '2026-11-29T09:18:00.000Z' },
      { label: 'Five Hour Limit Remaining', remaining: 80, resetsAt: '2026-11-22T14:18:00.000Z' },
    ])
    expect(quota[1]?.name).toBe('Claude and GPT models')
    expect(quota[1]?.buckets).toEqual([
      { label: 'Weekly Limit Remaining', remaining: 75.5, resetsAt: '2026-11-29T09:18:00.000Z' },
      { label: 'Five Hour Limit Remaining', remaining: 50, resetsAt: '2026-11-22T14:18:00.000Z' },
    ])
    expect(quota[2]?.name).toBe('Gemini 4 Argon')
    expect(quota[2]?.buckets).toEqual([
      { label: 'Gemini 4 Argon Weekly Limit', remaining: 90, resetsAt: '2026-11-29T09:18:00.000Z' },
    ])
  })

  it('reads untouched buckets that omit the reset time (100% remaining)', () => {
    const raw = `### Quota Limits
- **Gemini Models**
  *(Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 3.8 Flash)*
  - **Weekly Limit Remaining:** 72% remaining (resets Dec 03, 2026, 07:04 UTC)
  - **Five Hour Limit Remaining:** 97% remaining (resets Nov 27, 2026, 07:57 UTC)
- **Claude and GPT models**
  *(Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B)*
  - **Weekly Limit Remaining:** 100% remaining
  - **Five Hour Limit Remaining:** 100% remaining`
    const quota = readAgyQuota(raw)
    expect(quota).toHaveLength(2)
    expect(quota[0]?.name).toBe('Gemini Models')
    expect(quota[0]?.buckets).toHaveLength(2)
    expect(quota[0]?.buckets[0]?.resetsAt).toBe('2026-12-03T07:04:00.000Z')
    expect(quota[1]?.name).toBe('Claude and GPT models')
    expect(quota[1]?.buckets).toEqual([
      { label: 'Weekly Limit Remaining', remaining: 100, resetsAt: null },
      { label: 'Five Hour Limit Remaining', remaining: 100, resetsAt: null },
    ])
    const snapshot = agyUsageSnapshot(quota, null)
    expect(snapshot.windows).toEqual([
      { id: 'gemini-models:weekly', label: 'Weekly', percent: 28, resetsAt: '2026-12-03T07:04:00.000Z', scope: 'Gemini Models', primary: true },
      { id: 'gemini-models:five-hour', label: 'Five Hour', percent: 3, resetsAt: '2026-11-27T07:57:00.000Z', scope: 'Gemini Models' },
      { id: 'claude-and-gpt-models:weekly', label: 'Weekly', percent: 0, resetsAt: null, scope: 'Claude and GPT models' },
      { id: 'claude-and-gpt-models:five-hour', label: 'Five Hour', percent: 0, resetsAt: null, scope: 'Claude and GPT models' },
    ])
  })

  it('accepts plain parenthetical notes but refuses unclosed note lines and empty groups', () => {
    const plainNote = `### Quota Limits\n- **Gemini Models**\n  (Plain note)\n  - **Weekly Limit Remaining:** 100% remaining`
    expect(readAgyQuota(plainNote)).toHaveLength(1)

    const unclosedNote = `### Quota Limits\n- **Gemini Models**\n  (Unclosed note\n  - **Weekly Limit Remaining:** 100% remaining`
    expect(() => readAgyQuota(unclosedNote)).toThrow('a line of a kind it does not know')

    const emptyGroup = `### Quota Limits\n- **Gemini Models**\n- **Claude and GPT models**\n  - **Weekly Limit Remaining:** 100% remaining`
    expect(() => readAgyQuota(emptyGroup)).toThrow('a group with no limits')
  })

  it('refuses when a line kind is unknown in the quota section', () => {
    const bad = `### Quota Limits\n- **Gemini Models**\nsome unexpected text\n  - **Weekly Limit Remaining:** 100% remaining (resets Nov 29, 2026, 09:18 UTC)`
    expect(() => readAgyQuota(bad)).toThrow('Antigravity\'s usage answer has a form Centralu does not read (a line of a kind it does not know)')
  })

  it('refuses when a limit line appears before any group', () => {
    const bad = `### Quota Limits\n- **Weekly Limit Remaining:** 100% remaining (resets Nov 29, 2026, 09:18 UTC)`
    expect(() => readAgyQuota(bad)).toThrow('Antigravity\'s usage answer has a form Centralu does not read (a limit before any group)')
  })

  it('refuses when reset date is not in standard UTC format', () => {
    const bad = `### Quota Limits\n- **Gemini Models**\n  - **Weekly Limit Remaining:** 100% remaining (resets Tomorrow)`
    expect(() => readAgyQuota(bad)).toThrow('Antigravity\'s usage answer has a form Centralu does not read (a reset time)')
  })

  it('refuses when no Quota Limits section or groups are found', () => {
    expect(() => readAgyQuota('### Session Usage\n- **Session total:** none')).toThrow('no limits')
  })
})

describe('Antigravity usage snapshot (agyUsageSnapshot)', () => {
  it('turns quota buckets into usage windows scoped by model group, ordered Gemini first with primary weekly marked', () => {
    const quota: AgyQuota = [
      {
        name: 'Claude and GPT models',
        buckets: [{ label: 'Weekly Limit Remaining', remaining: 50, resetsAt: '2026-11-29T09:18:00.000Z' }],
      },
      {
        name: 'Gemini Models',
        buckets: [{ label: 'Weekly Limit Remaining', remaining: 85, resetsAt: '2026-11-29T09:18:00.000Z' }],
      },
    ]
    const snapshot = agyUsageSnapshot(quota, 'Pro')
    expect(snapshot.plan).toBe('Pro')
    expect(snapshot.windows).toEqual([
      { id: 'gemini-models:weekly', label: 'Weekly', percent: 15, resetsAt: '2026-11-29T09:18:00.000Z', scope: 'Gemini Models', primary: true },
      { id: 'claude-and-gpt-models:weekly', label: 'Weekly', percent: 50, resetsAt: '2026-11-29T09:18:00.000Z', scope: 'Claude and GPT models' },
    ])
    expect(snapshot.daily).toEqual([])
  })
})

describe('readAgyUsage with recorded and scripted peers', () => {
  it('replays usage.jsonl and extracts the measured quota', async () => {
    const temp = tempData()
    data.push(temp)
    fakeInstall(temp.home, HOST_TEST_ARCHIVE)
    fakeSignIn(temp.home)
    const rec = agyRecording('usage')
    const { spawn } = replaySpawner(rec)
    const quota = await readAgyUsage(temp.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM })
    expect(quota).toHaveLength(3)
    expect(quota[0]?.name).toBe('Gemini Models')
    expect(quota[0]?.buckets[0]?.remaining).toBe(100)
  })

  it('adapter.listUsage exposes limits and shares concurrent reads', async () => {
    const temp = tempData()
    data.push(temp)
    fakeInstall(temp.home, HOST_TEST_ARCHIVE)
    fakeSignIn(temp.home)
    const rec = agyRecording('usage')
    let spawns = 0
    const { spawn } = replaySpawner(rec)
    const countingSpawn = (spec: AgentSpawnSpec) => {
      spawns++
      return spawn(spec)
    }
    const profile = antigravityProfile({ dataDir: temp.dir, platform: HOST_TEST_PLATFORM, arch: 'x64', usage: { spawn: countingSpawn } })
    const adapter = new AntigravityAdapter(profile, countingSpawn)

    const [first, second] = await Promise.all([adapter.listUsage!(), adapter.listUsage!()])
    expect(first).toEqual(second)
    expect(first).not.toBe('no-limits')
    if (first !== 'no-limits') {
      expect(first.windows.length).toBeGreaterThan(0)
    }
    expect(spawns).toBe(1)
  })

  it('fails if availableCommands does not advertise usage', async () => {
    const temp = tempData()
    data.push(temp)
    fakeInstall(temp.home, HOST_TEST_ARCHIVE)
    fakeSignIn(temp.home)
    const script: PeerScript = (method, _params, peer) => {
      if (method === 'initialize') return { result: { protocolVersion: 1 } }
      if (method === 'session/new') {
        peer.update('ses-1', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'plan' }] })
        return { result: { sessionId: 'ses-1' } }
      }
      return { result: null }
    }
    const spawn = () => new FakeAcpPeer(script)
    await expect(readAgyUsage(temp.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM }))
      .rejects.toThrow('Antigravity does not support "/usage" in this version')
  })

  it('rejects if the agent answers "/usage" with a tool call', async () => {
    const temp = tempData()
    data.push(temp)
    fakeInstall(temp.home, HOST_TEST_ARCHIVE)
    fakeSignIn(temp.home)
    const script: PeerScript = (method, _params, peer) => {
      if (method === 'initialize') return { result: { protocolVersion: 1 } }
      if (method === 'session/new') {
        peer.update('ses-1', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'usage' }] })
        return { result: { sessionId: 'ses-1' } }
      }
      if (method === 'session/prompt') {
        peer.update('ses-1', { sessionUpdate: 'tool_call', toolCallId: 'c-1', tool: 'some_tool' })
        return { result: { stopReason: 'end_turn' } }
      }
      return { result: null }
    }
    const spawn = () => new FakeAcpPeer(script)
    await expect(readAgyUsage(temp.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM }))
      .rejects.toThrow('Antigravity answered "/usage" with a tool call, not its usage')
  })

  it('falls back to session/new when session/resume fails and writes the new id', async () => {
    const temp = tempData()
    data.push(temp)
    fakeInstall(temp.home, HOST_TEST_ARCHIVE)
    fakeSignIn(temp.home)
    // Pre-seed usage-session.json with a stale id
    write(pathIn(temp.home.root, 'usage-session.json'), JSON.stringify({ sessionId: 'stale-ses' }))

    const methodsCalled: string[] = []
    const script: PeerScript = (method, _params, peer) => {
      methodsCalled.push(method)
      if (method === 'initialize') return { result: { protocolVersion: 1 } }
      if (method === 'session/resume') return { error: { code: -32001, message: 'session not found' } }
      if (method === 'session/new') {
        setTimeout(() => {
          peer.update('new-ses', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'usage' }] })
        }, 10)
        return { result: { sessionId: 'new-ses' } }
      }
      if (method === 'session/prompt') {
        peer.update('new-ses', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: SAMPLE_MARKDOWN } })
        return { result: { stopReason: 'end_turn' } }
      }
      return { result: null }
    }
    const spawn = () => new FakeAcpPeer(script)
    const quota = await readAgyUsage(temp.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM })
    expect(quota).toHaveLength(3)
    expect(methodsCalled).toContain('session/resume')
    expect(methodsCalled).toContain('session/new')
  })

  /** The agent asks for its own browser login at "/usage" (its stored sign-in stopped working), or a command opens `address` */
  function asking(address: string) {
    const t = temp()
    const specs: AgentSpawnSpec[] = []
    const script: PeerScript = async (method, _params, peer) => {
      if (method === 'initialize') return { result: { protocolVersion: 1 } }
      if (method === 'session/new') {
        peer.update('ses-1', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'usage' }] })
        return { result: { sessionId: 'ses-1' } }
      }
      if (method === 'session/prompt') {
        await runBrowser(String(specs.at(-1)!.env?.BROWSER), address)
        if (address === AGENT_LOGIN) return { hold: true }
        peer.update('ses-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: SAMPLE_MARKDOWN } })
        return { result: { stopReason: 'end_turn' } }
      }
      return { result: null }
    }
    const spawn = (spec: AgentSpawnSpec) => (specs.push(spec), new FakeAcpPeer(script))
    const profile = antigravityProfile({ dataDir: t.dir, platform: HOST_TEST_PLATFORM, arch: 'x64', usage: { spawn, timeoutMs: 10_000 } })
    return { adapter: new AntigravityAdapter(profile, spawn), specs }
  }

  it('a sign-in the agent asks for during the read turns the line signed out', async () => {
    const { adapter } = asking(AGENT_LOGIN)
    expect(adapter.setup.current().state).toBe('ready')
    await expect(adapter.listUsage!()).rejects.toMatchObject({ code: 'not_logged_in' })
    expect(adapter.setup.current().state).toBe('signed_out')
  })

  it('an address that is not the agent’s sign-in leaves the line signed in, and the read goes on', async () => {
    const { adapter } = asking('https://docs.google.com/document/d/abc/edit')
    const usage = await adapter.listUsage!()
    expect(usage).not.toBe('no-limits')
    expect(adapter.setup.current().state).toBe('ready')
  })

  it("leaves no TEMP of the read's process behind", async () => {
    const t = temp()
    const tmp = pathIn(t.dir, 'system-tmp')
    folder(tmp)
    const temps: string[] = []
    const script: PeerScript = (method, _params, peer) => {
      if (method === 'initialize') return { result: { protocolVersion: 1 } }
      if (method === 'session/new') return { result: { sessionId: 'ses-1' } }
      if (method === 'session/prompt') {
        peer.update('ses-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: SAMPLE_MARKDOWN } })
        return { result: { stopReason: 'end_turn' } }
      }
      return { result: null }
    }
    const spawn = (spec: AgentSpawnSpec) => {
      // What the agent writes into its TEMP at start: the unpack on Windows, a certificate file on macOS and Linux
      const own = String(spec.env?.TEMP)
      temps.push(own)
      write(pathIn(own, 'written-at-start'), 'stand-in')
      return new FakeAcpPeer(script)
    }
    await readAgyUsage(t.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM, helperPlaces: { tmp } })
    expect(temps).toHaveLength(1)
    expect(temps[0]).not.toBe(process.env.TEMP)
    expect(exists(temps[0]!)).toBe(false)
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
  })

  it('leaves no folder of its own when the agent cannot be started', async () => {
    const t = temp()
    const tmp = pathIn(t.dir, 'system-tmp')
    folder(tmp)
    const spawn = (): never => {
      throw new Error('spawn failed')
    }
    await expect(readAgyUsage(t.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM, helperPlaces: { tmp } })).rejects.toThrow('spawn failed')
    expect(leftovers(t.home, '.sign-in-')).toEqual([])
    expect(inFolder(tmp)).toEqual([])
  })

  it('rejects when read times out', async () => {
    const temp = tempData()
    data.push(temp)
    fakeInstall(temp.home, HOST_TEST_ARCHIVE)
    fakeSignIn(temp.home)
    const script: PeerScript = (method) => {
      if (method === 'initialize') return { hold: true }
      return { result: null }
    }
    const spawn = () => new FakeAcpPeer(script)
    await expect(readAgyUsage(temp.home, HOST_TEST_ARCHIVE, () => new Error('signed out'), { spawn, platform: HOST_TEST_PLATFORM, timeoutMs: 100 }))
      .rejects.toThrow('Antigravity did not say its usage within')
  })
})
