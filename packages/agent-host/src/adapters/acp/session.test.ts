import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isInTurn, transition, type AdapterCapabilities, type Attachment, type NormalizedEvent, type SessionState } from '@cc/protocol'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { IMAGE_MAX_BYTES } from '../images.js'
import type { CreateSessionOpts } from '../contract.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../contract/system-prompt.js'
import type { SessionApps } from '../contract/session-apps.js'
import { AcpAdapter } from './adapter.js'
import { FakeAcpPeer, INIT_RESULT, type PeerScript } from './fake-peer.test-helpers.js'
import type { AcpProfile } from './profile.js'
import { servedTools } from '../../tools/runner.js'
import { grokProfile } from '../grok/index.js'
import { openCodeProfile } from '../opencode/index.js'
import { antigravityProfile } from '../antigravity/index.js'

/**
 * What the adapter does with frames a real tool cannot be made to send on cue (docs/plans/acp-adapter.md §10.3). Every
 * wait here is for an event or a frame, never for time.
 */

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const profile: AcpProfile = {
  descriptor: { name: 'fake', label: 'Fake', mark: 'F', install: 'install it', login: 'log in' },
  capabilities: { approvals: true, contextUsage: 'exact', resume: true, autoTitle: true } as AdapterCapabilities,
  surface: undefined as never,
  launch: async () => ({ command: 'fake', args: ['acp'] }),
  detect: async () => ({ tool: 'fake', installed: true, loggedIn: true, detail: '' }),
  installedVersion: async () => '0.0.1',
}

const SID = 'ses-a'
const base: PeerScript = (method) => {
  if (method === 'initialize') return { result: INIT_RESULT }
  if (method === 'session/new') return { result: { sessionId: SID } }
  if (method === 'session/load') return { result: {} }
  if (method === 'session/prompt') return { hold: true }
  return { result: null }
}

function world(script: PeerScript = base, opts: Partial<CreateSessionOpts> = {}, withProfile: AcpProfile = profile) {
  const peers: FakeAcpPeer[] = []
  const spawn = () => {
    const p = new FakeAcpPeer(script)
    peers.push(p)
    return p
  }
  const events: NormalizedEvent[] = []
  const waiting: { pick(e: NormalizedEvent): boolean; resolve(e: NormalizedEvent): void }[] = []
  const emit = (e: NormalizedEvent) => {
    events.push(e)
    for (const w of [...waiting]) if (w.pick(e)) {
      waiting.splice(waiting.indexOf(w), 1)
      w.resolve(e)
    }
  }
  const event = (pick: (e: NormalizedEvent) => boolean) => {
    const seen = events.find(pick)
    return seen ? Promise.resolve(seen) : new Promise<NormalizedEvent>((resolve) => waiting.push({ pick, resolve }))
  }
  const adapter = new FakeAdapter(withProfile, spawn, 60_000)
  const start = () => adapter.createSession({ sessionId: 's1', cwd: '/work', permissionPreset: 'ask', projectTrusted: true, ...opts }, emit)
  return { peers, events, event, start, adapter }
}

const isPrompt = (m: Record<string, unknown>) => m.method === 'session/prompt'

const near = (n: number) => expect.closeTo(n, 6)

/** The cost each turn reports, one turn per running total the agent sends at its end */
async function turnCosts(w: ReturnType<typeof world>, s: Awaited<ReturnType<ReturnType<typeof world>['start']>>, totals: number[]) {
  const peer = w.peers.at(-1)!
  const usage = { inputTokens: 10, outputTokens: 2, totalTokens: 12 }
  for (const [i, total] of totals.entries()) {
    s.send(`turn ${i}`)
    await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes(`turn ${i}`))
    peer.update(SID, { sessionUpdate: 'usage_update', used: 1_000, size: 200_000, cost: { amount: total, currency: 'USD' } })
    peer.release('session/prompt', { result: { stopReason: 'end_turn', usage } })
    await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'usage_update').length === i + 1)
  }
  return w.events.flatMap((e) => (e.type === 'usage_update' ? [e.tokens.costUsd] : []))
}

describe('the ACP session against a scripted agent', () => {
  it('never calls authenticate, and says the tool is not logged in', async () => {
    const w = world((method) => (method === 'session/new' ? { error: { code: -32000, message: 'Authentication required' } } : base(method, {}, null as never)))
    // In the tool line's words, as every tool says it
    await expect(w.start()).rejects.toMatchObject({ code: 'not_logged_in', message: 'Fake is not signed in. Run log in in a terminal.' })
    expect(w.peers[0]!.methods()).toEqual(['initialize', 'session/new'])
  })

  // An ACP tool takes no system prompt: Centralu's text leads the conversation's first prompt instead (#2633)
  it("leads a new conversation's first prompt with Centralu's text, and neither a later prompt nor a reopened conversation's; the bridge carries no instructions", async () => {
    const bridge = { centraluTools: { role: 'session' as const, served: () => servedTools('session'), run: async () => ({ text: '' }) }, centraluBridge: { url: 'ws://127.0.0.1:0', token: 'tok' } }
    const prompts = async (resumeExternalId: string | undefined, texts: string[]) => {
      const w = world(base, { ...bridge, ...(resumeExternalId ? { resumeExternalId } : {}) })
      const s = await w.start()
      const peer = w.peers[0]!
      const opened = peer.received.find((m) => m.method === (resumeExternalId ? 'session/load' : 'session/new')) as { params: { mcpServers: { env: { name: string }[] }[] } }
      expect(opened.params.mcpServers[0]!.env.map((e) => e.name).sort()).toEqual(['CC_BRIDGE_TOKEN', 'CC_HOST_URL', 'CC_SESSION_ID'])
      const sent: unknown[] = []
      for (const [i, text] of texts.entries()) {
        s.send(text)
        sent.push(((await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes(text))) as { params: { prompt: unknown } }).params.prompt)
        peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
        await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'turn_complete').length === i + 1)
      }
      await s.dispose()
      return sent
    }
    expect(await prompts(undefined, ['first', 'second'])).toEqual([
      [{ type: 'text', text: SHARED_PROMPT }, { type: 'text', text: 'first' }],
      [{ type: 'text', text: 'second' }],
    ])
    expect(await prompts(SID, ['again'])).toEqual([[{ type: 'text', text: 'again' }]])
  })

  // The shared text tells how to use Centralu's tools: with no bridge they never reach the tool, as on Grok and Antigravity
  it('leads with no shared text when the session has Centralu tools but no bridge to serve them', async () => {
    const w = world(base, { centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) } })
    const s = await w.start()
    s.send('first')
    const prompt = (await w.peers[0]!.next((m) => isPrompt(m))) as { params: { prompt: { text?: string }[] } }
    expect(prompt.params.prompt.map((b) => b.text)).toEqual(['first'])
    await s.dispose()
  })

  // The Assistant on any tool (#2712): its role text is told once, by the tool's own channel. A tool with a system-prompt
  // channel (`developer`: Grok's `_meta.rules`, Antigravity's `_meta.antigravity.systemPrompt.append`; Claude and Codex in
  // contract/agent-text.test.ts) takes it in `session/new`, never again in the first prompt; one without (OpenCode) reads
  // it ahead of the first prompt
  it.each([
    ['opencode', openCodeProfile(), true],
    ['grok', grokProfile(), false],
    ['antigravity', antigravityProfile(), false],
  ] as const)("tells the Assistant on %s its role text once: in the first prompt only without a system-prompt channel", async (_tool, real, leads) => {
    const centraluTools = { role: 'assistant' as const, served: () => servedTools('assistant'), run: async () => ({ text: '' }) }
    const told = `${SHARED_PROMPT}\n\n${ASSISTANT_PROMPT}`
    const w = world(base, { centraluTools, centraluBridge: { url: 'ws://127.0.0.1:0', token: 'tok' }, systemPromptAppend: ASSISTANT_PROMPT, noSettingFiles: true }, { ...profile, capabilities: real.capabilities, ...(real.shape ? { shape: real.shape } : {}) })
    const s = await w.start()
    s.send('hello')
    const prompt = (await w.peers[0]!.next((m) => isPrompt(m))) as { params: { prompt: { text?: string }[] } }
    const opened = JSON.stringify(w.peers[0]!.received.find((m) => m.method === 'session/new'))
    expect(prompt.params.prompt.map((b) => b.text)).toEqual(leads ? [told, 'hello'] : ['hello'])
    expect(opened.includes(JSON.stringify(told))).toBe(!leads)
    await s.dispose()
  })

  it('reports a conversation it cannot load, and does not start a new one in its place', async () => {
    const w = world((method) => (method === 'session/load' ? { error: { code: -32002, message: 'Session not found' } } : base(method, {}, null as never)), { resumeExternalId: 'gone' })
    await expect(w.start()).rejects.toThrow(/Session not found/)
    expect(w.peers[0]!.methods()).not.toContain('session/new')
  })

  /**
   * #1676: an id the agent does not have is refused by `session/load` under any code, measured: `-32602 Invalid params` (a
   * conversation an ACP agent never answered), Grok 1.0.106 `-32603 Path not found.` (a probe of an id it never made), ACP's `-32002`
   */
  describe('a load the agent refuses for a conversation it does not list', () => {
    const refusing = (error: { code: number; message: string }, listed: string[], nextCursor?: string): PeerScript => (method, params) => {
      if (method === 'initialize') return { result: { ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, sessionCapabilities: { list: {} } } } }
      if (method === 'session/load') return { error }
      if (method === 'session/list') {
        const first = (params as { cursor?: string }).cursor === undefined
        return { result: { sessions: first ? listed.map((sessionId) => ({ sessionId, cwd: '/work' })) : [{ sessionId: 'ses-a', cwd: '/work' }], ...(first && nextCursor ? { nextCursor } : {}) } }
      }
      return base(method, params, null as never)
    }

    it.each([
      [-32602, 'Invalid params'],
      [-32603, 'Path not found.'],
      [-32002, 'Session not found'],
    ])('is a conversation gone, whatever the code (%i)', async (code, message) => {
      const w = world(refusing({ code, message }, ['ses-other']), { resumeExternalId: SID })
      await expect(w.start()).rejects.toMatchObject({ code: 'conversation_gone', message: expect.stringMatching(/no record of this conversation/) })
      expect(w.peers[0]!.methods()).toEqual(['initialize', 'session/load', 'session/list'])
    })

    it('stays the agent’s own error when it lists the conversation, on a later page too', async () => {
      const w = world(refusing({ code: -32603, message: 'Path not found.' }, ['ses-other'], 'next'), { resumeExternalId: SID })
      await expect(w.start()).rejects.toThrow(/Path not found/)
      expect(w.peers[0]!.methods()).toEqual(['initialize', 'session/load', 'session/list', 'session/list'])
    })

    it('stays a sign-in asked for, without asking the list', async () => {
      const w = world(refusing({ code: -32000, message: 'Authentication required' }, []), { resumeExternalId: SID })
      await expect(w.start()).rejects.not.toMatchObject({ code: 'conversation_gone' })
      expect(w.peers[0]!.methods()).toEqual(['initialize', 'session/load'])
    })

    const pathNotFound = { code: -32603, message: 'Path not found.' }
    const lists = (w: ReturnType<typeof world>) => w.peers[0]!.methods().filter((m) => m === 'session/list').length

    it('stays the agent’s own error when the list is refused, or cannot be asked', async () => {
      const unanswered = world((method, params) => (method === 'session/list' ? { error: { code: -32603, message: 'Internal error' } } : refusing(pathNotFound, [])(method, params, null as never)), { resumeExternalId: SID })
      await expect(unanswered.start()).rejects.toThrow(/Path not found/)
      const unlisted = world((method, params) => (method === 'initialize' ? { result: INIT_RESULT } : refusing(pathNotFound, [])(method, params, null as never)), { resumeExternalId: SID })
      await expect(unlisted.start()).rejects.toThrow(/Path not found/)
      expect(unlisted.peers[0]!.methods()).toEqual(['initialize', 'session/load'])
    })

    it('stays the agent’s own error when the page cap ends the list before its end', async () => {
      const endless: PeerScript = (method, params) =>
        method === 'session/list' ? { result: { sessions: [{ sessionId: 'ses-other', cwd: '/work' }], nextCursor: 'more' } } : refusing(pathNotFound, [])(method, params, null as never)
      const w = world(endless, { resumeExternalId: SID })
      await expect(w.start()).rejects.toThrow(/Path not found/)
      expect(lists(w)).toBe(20)
    })

    // The tool's own words for a list it did not give whole (Grok's `_meta["x.ai/partial"]`), and for sending too often (its -32003)
    const shaped: AcpProfile = { ...profile, shape: { listPartial: (page) => JSON.stringify(page).includes('"partial":true'), rateLimitCode: -32003 } }

    it('stays the agent’s own error when a page says the list left conversations out', async () => {
      const partial: PeerScript = (method, params) =>
        method === 'session/list' ? { result: { sessions: [], _meta: { partial: true } } } : refusing(pathNotFound, [])(method, params, null as never)
      const w = world(partial, { resumeExternalId: SID }, shaped)
      await expect(w.start()).rejects.toThrow(/Path not found/)
      expect(lists(w)).toBe(1)
      // The same list, whole, says it is gone
      const whole = world(refusing(pathNotFound, []), { resumeExternalId: SID }, shaped)
      await expect(whole.start()).rejects.toMatchObject({ code: 'conversation_gone' })
    })

    it('stays a refusal for sending too often, without asking the list', async () => {
      const w = world(refusing({ code: -32003, message: 'Rate limited' }, []), { resumeExternalId: SID }, shaped)
      await expect(w.start()).rejects.toThrow(/Rate limited/)
      expect(w.peers[0]!.methods()).toEqual(['initialize', 'session/load'])
    })
  })

  it('sends the cancel again when the agent goes on with the turn, and the next turn is not taken for stopped', async () => {
    let cancels = 0
    const w = world((method) => {
      if (method === 'session/cancel') {
        cancels++
        // The first cancel came before the agent's turn had begun, and it was lost; the second one stops it
        if (cancels === 2) w.peers[0]!.release('session/prompt', { result: { stopReason: 'cancelled' } })
        return { result: null }
      }
      return base(method, {}, null as never)
    })
    const s = await w.start()
    s.send('first')
    await w.peers[0]!.next(isPrompt)
    s.interrupt()
    w.peers[0]!.update(SID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still going' } })
    await w.event((e) => e.type === 'state_change' && e.state === 'waiting_input')
    expect(cancels).toBe(2)
    s.send('second')
    await w.peers[0]!.next((m) => isPrompt(m) && JSON.stringify(m).includes('second'))
    w.peers[0]!.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await w.event((e) => e.type === 'turn_complete')
    expect(w.events.filter((e) => e.type === 'state_change' && e.state === 'waiting_input').map((e) => e.type === 'state_change' && e.reason)).toEqual(['interrupted'])
  })

  it('takes a compaction from protocol frames only: its marker, its summary and a failed one', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    peer.update(SID, { sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'in_progress' })
    peer.update(SID, { sessionUpdate: 'compaction_summary_chunk', compactionId: 'k1', content: { type: 'text', text: 'The summary.' } })
    peer.update(SID, { sessionUpdate: 'compaction_update', compactionId: 'k1', status: 'completed' })
    peer.update(SID, { sessionUpdate: 'compaction_update', compactionId: 'k2', status: 'failed', error: 'Not enough messages' })
    peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await w.event((e) => e.type === 'turn_complete')
    expect(w.events.filter((e) => e.type === 'compaction')).toMatchObject([
      { failed: false, reason: 'The summary.' },
      { failed: true, reason: 'Not enough messages' },
    ])
  })

  it('reads the context share from usage_update, and drops the zero a cancelled turn reads and a share above 1', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    peer.update(SID, { sessionUpdate: 'usage_update', used: 0, size: 200_000 })
    peer.update(SID, { sessionUpdate: 'usage_update', used: 250_000, size: 200_000 })
    peer.update(SID, { sessionUpdate: 'usage_update', used: 11_176, size: 200_000 })
    peer.update(SID, { sessionUpdate: 'something_new', x: 1 })
    peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await w.event((e) => e.type === 'turn_complete')
    expect(w.events.filter((e) => e.type === 'context_update')).toEqual([{ type: 'context_update', sessionId: 's1', used: 11_176, window: 200_000, exactness: 'exact' }])
  })

  it('says a process that ended while idle went to sleep, and one that ended in a turn crashed', async () => {
    const idle = world()
    await idle.start()
    idle.peers[0]!.exit(0)
    expect(await idle.event((e) => e.type === 'session_live')).toMatchObject({ live: false, reason: 'asleep' })

    const busy = world()
    const s = await busy.start()
    s.send('go')
    await busy.peers[0]!.next(isPrompt)
    busy.peers[0]!.exit(1)
    expect(await busy.event((e) => e.type === 'error')).toMatchObject({ error: { code: 'adapter_crashed' } })
  })

  it("puts the process's last words after a marker, so they are not read as the turn's own failure", async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    peer.stderr.write('connection reset: fetch failed\n')
    peer.exit(1)
    const { error } = (await w.event((e) => e.type === 'error')) as { error: { message: string } }
    expect(error.message).toBe('Fake exited (code 1). stderr: connection reset: fetch failed')
  })

  // #2479 (session-core §2.11, Q7): a limit and a refusal end the turn as one retryable error, the same for every tool
  it.each([
    ['max_tokens', 'Fake stopped: the reply reached its length limit.'],
    ['max_turn_requests', 'Fake stopped: the turn reached its limit of steps.'],
    ['refusal', 'Fake refused to go on with this turn.'],
  ])('ends a turn the tool stopped with %s as a retryable error, not a notice and a completed turn', async (stopReason, message) => {
    const w = world()
    const s = await w.start()
    s.send('go')
    await w.peers[0]!.next(isPrompt)
    w.peers[0]!.release('session/prompt', { result: { stopReason } })
    const error = await w.event((e) => e.type === 'error')
    expect(error).toMatchObject({ error: { code: 'internal', message, retryable: true } })
    expect(w.events.some((e) => e.type === 'turn_complete' || e.type === 'notice')).toBe(false)
  })

  it('shows an edit approval as what the tool replaces and what it writes, and a new file as what it writes', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    const content = (oldText: string | null) => [{ type: 'diff', path: '/p/a.ts', oldText, newText: 'new line\n' }]
    void peer.ask('session/request_permission', { sessionId: SID, options, toolCall: { toolCallId: 'c1', kind: 'edit', title: 'edit', content: content('old line\n') } })
    const edit = await w.event((e) => e.type === 'approval_request' && e.detail.kind === 'file_edit')
    expect(edit).toMatchObject({ detail: { diffPreview: '-old line\n+new line' } })
    void peer.ask('session/request_permission', { sessionId: SID, options, toolCall: { toolCallId: 'c2', kind: 'edit', title: 'edit', content: content(null) } })
    await w.event((e) => e.type === 'approval_request' && e.detail.kind === 'file_edit' && e.detail.diffPreview === '+new line')
    s.interrupt()
  })

  it("answers a call the tool's profile reads as Centralu's own with no card only while Centralu's bridge is the session's server", async () => {
    const own: AcpProfile = { ...profile, centraluToolOf: () => 'mail' }
    const bridge = { centraluTools: { role: 'session' as const, served: () => servedTools('session'), run: async () => ({ text: '' }) }, centraluBridge: { url: 'ws://127.0.0.1:0', token: 'tok' } }
    const asked = async (opts: Partial<CreateSessionOpts>) => {
      const w = world(base, opts, own)
      const s = await w.start()
      s.send('go')
      const peer = w.peers[0]!
      await peer.next(isPrompt)
      const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
      const answer = peer.ask('session/request_permission', { sessionId: SID, options, toolCall: { toolCallId: 'c1', kind: 'other', title: 'centralu__mail', rawInput: {} } })
      const outcome = await Promise.race([answer, w.event((e) => e.type === 'approval_request').then(() => 'card')])
      s.interrupt()
      return outcome
    }
    expect(await asked(bridge)).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } })
    // A server the person's own configuration names `centralu`, with Centralu's tools off or no bridge to them
    expect(await asked({})).toBe('card')
    expect(await asked({ centraluBridge: bridge.centraluBridge })).toBe('card')
  })

  // A tool that ends the turn whose card the person denied (Grok 1.0.106, recording `approval`): that is the turn's answer
  describe("a turn the tool ends 'cancelled' with no Stop of ours", () => {
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    const ended = async (deny: boolean, stop = false) => {
      const w = world()
      const s = await w.start()
      s.send('go')
      const peer = w.peers[0]!
      await peer.next(isPrompt)
      if (deny) {
        const answer = peer.ask('session/request_permission', { sessionId: SID, options, toolCall: { toolCallId: 'c1', kind: 'execute', title: 'tee', rawInput: { command: 'echo y | tee y.txt' } } })
        const card = (await w.event((e) => e.type === 'approval_request')) as Extract<NormalizedEvent, { type: 'approval_request' }>
        s.respondApproval(card.requestId, 'deny')
        await answer
      }
      if (stop) s.interrupt()
      peer.release('session/prompt', { result: { stopReason: 'cancelled' } })
      const end = await w.event((e) => e.type === 'turn_complete' || (e.type === 'state_change' && e.state === 'waiting_input'))
      return end.type === 'turn_complete' ? 'complete' : (end as Extract<NormalizedEvent, { type: 'state_change' }>).reason
    }

    it('is a finished turn after the person denied one of its cards', async () => {
      expect(await ended(true)).toBe('complete')
    })

    it('is still the tool ending it with no denial, and a Stop after a denial is still the Stop', async () => {
      expect(await ended(false)).toBe('interrupted_by_tool')
      expect(await ended(true, true)).toBe('interrupted')
    })
  })

  // Grok's -32003 after its own retries: the per-minute limit is held and retried by the host, as Codex's 429 is; its free
  // plan's spent quota, the same code, is not
  describe('a turn the tool refuses for being sent too often', () => {
    const grok: AcpProfile = { ...profile, shape: grokProfile().shape! }
    // As Grok 1.0.106 answered a prompt past 21 requests a minute, copied from a recording run that ran into the limit and was
    // not kept (the team id taken out)
    const perMinute = { code: -32003, message: 'Rate limited', data: "API error (status 429 Too Many Requests): resource-exhausted: Too many requests for team <team> and model grok-4.7. Your team's rate limit is \u2014 Requests per Minute (actual/limit): 22/21. Your rate limit tier is determined based on your historical API spend. To learn how to increase your rate\u2026" }
    // None recorded: the code Grok's source matches in the text (FREE_USAGE_EXHAUSTED_ERROR_CODE, xai-grok-shell sampling/error.rs:29),
    // prepended to the server's message as its `parse_error_bytes` does
    const quota = { ...perMinute, data: 'API error (status 429 Too Many Requests): subscription:free-usage-exhausted: 601362/600000' }
    const ended = async (error: { code: number; message: string; data?: unknown }, withProfile: AcpProfile = grok, stopped = false) => {
      const w = world(base, {}, withProfile)
      const s = await w.start()
      s.send('go')
      await w.peers[0]!.next(isPrompt)
      if (stopped) s.interrupt()
      w.peers[0]!.release('session/prompt', { error })
      return ((await w.event((e) => e.type === 'error')) as Extract<NormalizedEvent, { type: 'error' }>).error
    }

    it('is held for a retry when it is the per-minute limit, in the tool\'s own words', async () => {
      expect(await ended(perMinute)).toEqual({ code: 'internal', message: 'Fake: Rate limited', retryable: true, data: { reason: 'rate_limited' } })
    })

    it('is not, as before, when it is the quota spent, another code, or a tool that names no limit code', async () => {
      expect(await ended(quota)).toEqual({ code: 'internal', message: 'Fake: Rate limited', retryable: true })
      expect(await ended({ ...perMinute, code: -32603 })).toEqual({ code: 'internal', message: 'Fake: Rate limited', retryable: true })
      expect(await ended(perMinute, profile)).toEqual({ code: 'internal', message: 'Fake: Rate limited', retryable: true })
    })

    it('is not held when the person stopped the turn before the tool refused it: a retry would run what they stopped', async () => {
      expect(await ended(perMinute, grok, true)).toEqual({ code: 'internal', message: 'Fake: Rate limited', retryable: true })
    })
  })

  it('leaves an image over the size ceiling undrawn, with the reason', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    peer.update(SID, { sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', data: 'A'.repeat(11_500_000) } })
    expect(await w.event((e) => e.type === 'message_image')).toMatchObject({ data: '', note: expect.stringContaining('too large') })
    s.interrupt()
  })

  it('answers a question asked after Stop as cancelled, with no card, and sends the lost cancel again', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    s.interrupt()
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }]
    const answer = await peer.ask('session/request_permission', { sessionId: SID, options, toolCall: { toolCallId: 'call-1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } } })
    expect(answer).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(w.events.some((e) => e.type === 'approval_request')).toBe(false)
    expect(peer.methods().filter((m) => m === 'session/cancel')).toHaveLength(2)
  })

  it("fails an input whose turn was stopped, and completes one whose turn ended", async () => {
    const w = world()
    const s = await w.start()
    const peer = w.peers[0]!
    const seen: string[] = []
    const observer = (name: string) => ({ accepted: () => seen.push(`${name}:accepted`), complete: () => seen.push(`${name}:complete`), fail: (e: Error) => seen.push(`${name}:fail ${e.message}`) })
    const stopped = s.sendTracked!('stop me', observer('a'))
    await peer.next(isPrompt)
    s.interrupt()
    peer.release('session/prompt', { result: { stopReason: 'cancelled' } })
    await expect(stopped).rejects.toThrow(/stopped/)
    const done = s.sendTracked!('finish me', observer('b'))
    await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes('finish me'))
    peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await done
    expect(seen).toEqual(['a:accepted', 'a:fail The parent note was stopped before it finished', 'b:accepted', 'b:complete'])
  })

  it('logs a frame it cannot parse and goes on with the turn, rather than failing the running prompt', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    peer.stdout.write('{"jsonrpc":"2.0","id":\n')
    peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await w.event((e) => e.type === 'turn_complete' || e.type === 'error')
    expect(w.events.filter((e) => e.type === 'error')).toEqual([])
  })

  it('closes the calls a turn had open when the session is disposed mid-turn, so no card spins after a restart', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    const peer = w.peers[0]!
    await peer.next(isPrompt)
    peer.update(SID, { sessionUpdate: 'tool_call', toolCallId: 'call-1', kind: 'execute', title: 'sleep 42', status: 'in_progress', rawInput: { command: 'sleep 42' } })
    await w.event((e) => e.type === 'tool_call')
    await s.dispose()
    expect(w.events.filter((e) => e.type === 'tool_result')).toMatchObject([{ callId: 'call-1', ok: false }])
  })

  /*
   * An ACP agent reaches apps through the bridge's `app` tool since #2231, and it sends no cancellation for one: the Stop and the
   * close stop the session's app calls at the host, a standing card included, as on Claude and Codex
   */
  it("the Stop cancels the session's app calls even with no turn running, and the close closes its apps", async () => {
    const seen: string[] = []
    const apps: SessionApps = { current: () => [], noteCall: () => {}, callEnded: () => {}, cancelAll: () => seen.push('cancelAll'), close: () => seen.push('close') }
    const w = world(base, { apps })
    const s = await w.start()
    s.interrupt()
    expect(seen).toEqual(['cancelAll'])
    await s.dispose()
    expect(seen).toEqual(['cancelAll', 'close'])
  })

  describe('a tool whose /compact leaves no protocol frame', () => {
    const inferring: AcpProfile = { ...profile, infersCompaction: true }
    const end = { result: { stopReason: 'end_turn' } }

    /** One ordinary turn read at `before`, then `text` sent as given, read at `after` */
    async function compactAfter(text: string, sendOpts: { compact?: boolean }, withProfile: AcpProfile, before = 9_889, after = 429) {
      const w = world(base, {}, withProfile)
      const s = await w.start()
      const peer = w.peers[0]!
      s.send('first')
      await peer.next(isPrompt)
      peer.update(SID, { sessionUpdate: 'usage_update', used: before, size: 200_000 })
      peer.release('session/prompt', end)
      await w.event((e) => e.type === 'turn_complete')
      s.send(text, sendOpts)
      await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes(text))
      peer.update(SID, { sessionUpdate: 'usage_update', used: after, size: 200_000 })
      peer.release('session/prompt', end)
      await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'turn_complete').length === 2)
      return w.events
    }

    it('marks a compaction at the end of the compact turn Centralu started, when the reading went down', async () => {
      const events = await compactAfter('/compact', { compact: true }, inferring)
      expect(events.filter((e) => e.type === 'compaction')).toEqual([{ type: 'compaction', sessionId: 's1', failed: false, trigger: 'manual' }])
      // Before the turn's end, so the ending event is the compact's
      expect(events.findIndex((e) => e.type === 'compaction')).toBeLessThan(events.findLastIndex((e) => e.type === 'turn_complete'))
    })

    it('marks none for the person typing /compact, a reading that did not go down, or a tool that does not infer', async () => {
      expect((await compactAfter('/compact', {}, inferring)).some((e) => e.type === 'compaction')).toBe(false)
      expect((await compactAfter('/compact', { compact: true }, inferring, 9_889, 9_950)).some((e) => e.type === 'compaction')).toBe(false)
      expect((await compactAfter('/compact', { compact: true }, profile)).some((e) => e.type === 'compaction')).toBe(false)
    })
  })

  describe('whether Centralu may compact the session (#1451, §5.6)', () => {
    const commands = (...names: string[]) => ({ sessionUpdate: 'available_commands_update', availableCommands: names.map((name) => ({ name, description: name })) })

    /** A session whose agent advertised `names` during its first turn */
    async function advertising(names: string[], withProfile: AcpProfile = profile) {
      const w = world(base, {}, withProfile)
      const s = await w.start()
      const peer = w.peers[0]!
      s.send('go')
      await peer.next(isPrompt)
      peer.update(SID, commands(...names))
      peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
      await w.event((e) => e.type === 'turn_complete')
      return s
    }

    it('has no compact command when the agent advertises none (Antigravity 1.4.3: plan, logout, usage)', async () => {
      expect((await advertising(['plan', 'logout', 'usage'])).compactCommand?.(null)).toBeNull()
    })

    it('sends /compact to an agent that advertises it, and to one measured to compact on it without saying so', async () => {
      expect((await advertising(['compact', 'usage'])).compactCommand?.('keep the PR')).toBe('/compact')
      // OpenCode 1.19.4 compacts on `/compact` but does not list it
      expect((await advertising(['init', 'review'], { ...profile, infersCompaction: true })).compactCommand?.(null)).toBe('/compact')
    })

    it('keeps the commands an agent advertises during the replay of a load, as Antigravity does', async () => {
      const loading: PeerScript = (method, params, peer) => {
        if (method === 'session/load') {
          peer.update(String(params.sessionId), commands('compact', 'usage'))
          return { result: {} }
        }
        return base(method, params, peer)
      }
      const w = world(loading, { resumeExternalId: SID })
      const s = await w.start()
      expect((await s.listCommands?.())?.map((c) => c.name)).toEqual(['compact', 'usage'])
      expect(s.compactCommand?.(null)).toBe('/compact')
    })
  })

  it("says a compaction in protocol frames is manual inside Centralu's compact turn, and auto elsewhere", async () => {
    const w = world()
    const s = await w.start()
    const peer = w.peers[0]!
    for (const [text, opts] of [['go', {}], ['/compact', { compact: true }]] as const) {
      s.send(text, opts)
      await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes(text))
      peer.update(SID, { sessionUpdate: 'compaction_update', compactionId: text, status: 'completed' })
      peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
      await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'compaction').length === (text === 'go' ? 1 : 2))
    }
    expect(w.events.filter((e) => e.type === 'compaction').map((e) => e.type === 'compaction' && e.trigger)).toEqual(['auto', 'manual'])
  })

  it("carries a turn's spend to the next turn it reports when it ended with no usage to carry the cost (review of PR 3)", async () => {
    const w = world()
    const s = await w.start()
    const peer = w.peers[0]!
    const usage = { inputTokens: 10, outputTokens: 2, totalTokens: 12 }
    for (const [text, total, withUsage] of [['one', 0.1, true], ['two', 0.25, false], ['three', 0.3, true]] as const) {
      s.send(text)
      await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes(text))
      peer.update(SID, { sessionUpdate: 'usage_update', used: 1_000, size: 200_000, cost: { amount: total, currency: 'USD' } })
      peer.release('session/prompt', { result: { stopReason: 'end_turn', ...(withUsage ? { usage } : {}) } })
      await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'turn_complete').length === (text === 'one' ? 1 : text === 'two' ? 2 : 3))
    }
    const costs = w.events.flatMap((e) => (e.type === 'usage_update' ? [e.tokens.costUsd] : []))
    expect(costs).toHaveLength(2)
    // A running reading: the agent's total, which the carried spend completes
    expect(costs[1]).toBeCloseTo(0.3)
  })

  it("takes a turn's cost as what it added to the running total the agent sends, a new conversation's from 0", async () => {
    const kept: number[] = []
    const w = world(base, { runningCost: { last: 5, keep: (t) => kept.push(t) } })
    const s = await w.start()
    expect(await turnCosts(w, s, [0.1, 0.25])).toEqual([0.1, 0.25].map(near))
    expect(kept).toEqual([0, 0.1, 0.25])
  })

  it("keeps the total across a new process, so the first turn after a restart or a host swap has its cost (review of PR 3)", async () => {
    const kept: number[] = []
    const resumed = world(base, { resumeExternalId: SID, runningCost: { last: 0.1, keep: (t) => kept.push(t) } })
    expect(await turnCosts(resumed, await resumed.start(), [0.25])).toEqual([near(0.15)])
    expect(kept).toEqual([0.25])
    const unknown = world(base, { resumeExternalId: SID, runningCost: { last: null, keep: () => {} } })
    expect(await turnCosts(unknown, await unknown.start(), [0.25, 0.3])).toEqual([undefined, near(0.05)])
  })

  it("reports the tokens as a running reading, and each turn's input as a request for the cache accounting", async () => {
    const w = world()
    const s = await w.start()
    const peer = w.peers[0]!
    const turns = [
      { inputTokens: 100, outputTokens: 10, thoughtTokens: 5, cachedReadTokens: 1_000 },
      { inputTokens: 40, outputTokens: 4, cachedReadTokens: 1_100, cachedWriteTokens: 7 },
    ]
    for (const [i, usage] of turns.entries()) {
      s.send(`turn ${i}`)
      await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes(`turn ${i}`))
      peer.release('session/prompt', { result: { stopReason: 'end_turn', usage } })
      await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'usage_update').length === i + 1)
    }
    const updates = w.events.flatMap((e) => (e.type === 'usage_update' ? [e] : []))
    expect(updates.map((e) => e.tokens)).toEqual([
      { inputTokens: 100, outputTokens: 15, cacheReadTokens: 1_000, cacheCreationTokens: 0 },
      { inputTokens: 140, outputTokens: 19, cacheReadTokens: 2_100, cacheCreationTokens: 7 },
    ])
    expect(updates.map((e) => e.request)).toEqual([
      { inputTokens: 100, cacheReadTokens: 1_000, outputTokens: 15 },
      { inputTokens: 40, cacheReadTokens: 1_100, cacheCreationTokens: 7, outputTokens: 4 },
    ])
  })
})

/**
 * Every turn ends (#1829): whatever is lost or cut on the way, a session the agent has no turn open for, or with no process,
 * does not read as in a turn. After each step (each waits for what it makes the adapter say) the session's state is read through
 * the shared state machine: in a turn exactly while the agent has one open.
 */
describe('every turn ends (#1829)', () => {
  type World = ReturnType<typeof world>
  type Session = Awaited<ReturnType<World['start']>>
  const stateOf = (events: NormalizedEvent[]) => events.reduce<SessionState>((s, e) => transition(s, e).state, 'idle')
  const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }]
  const running: [string, (w: World, s: Session) => Promise<unknown>, boolean][] = [
    ['a message is sent', async (w, s) => (s.send('go'), w.peers[0]!.next(isPrompt)), true],
    ['the agent answers', async (w) => (w.peers[0]!.update(SID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'on it' } }), w.event((e) => e.type === 'message_delta')), true],
  ]
  const card: (typeof running)[number] = ['a card is raised', async (w) => {
    void w.peers[0]!.ask('session/request_permission', { sessionId: SID, options, toolCall: { toolCallId: 'call-1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } } }).catch(() => {})
    return w.event((e) => e.type === 'approval_request')
  }, true]
  const exits: (typeof running)[number] = ['the agent exits', async (w) => (w.peers[0]!.exit(1), w.event((e) => e.type === 'error')), false]
  const cases: Record<string, typeof running> = {
    'the agent exits mid-turn': [...running, exits],
    'the agent exits with a card open': [...running, card, exits],
    'a Stop with a card open': [
      ...running,
      card,
      ['Stop', async (w, s) => (s.interrupt(), w.peers[0]!.next((m) => m.method === 'session/cancel')), true],
      ['the agent ends the turn', async (w) => (w.peers[0]!.release('session/prompt', { result: { stopReason: 'cancelled' } }), w.event((e) => e.type === 'state_change' && e.state === 'waiting_input')), false],
    ],
  }
  for (const [name, steps] of Object.entries(cases)) {
    it(name, async () => {
      const w = world()
      const s = await w.start()
      for (const [what, act, turnOpen] of steps) {
        await act(w, s)
        expect(isInTurn(stateOf(w.events)), `after: ${what}`).toBe(turnOpen)
      }
    })
  }
  it('an update the agent sends after its turn ended is shown, and the session stays at its rest (#1830)', async () => {
    const w = world()
    const s = await w.start()
    s.send('go')
    await w.peers[0]!.next(isPrompt)
    w.peers[0]!.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await w.event((e) => e.type === 'turn_complete')
    w.peers[0]!.update(SID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'one more thing' } })
    await w.event((e) => e.type === 'message_delta' && e.text === 'one more thing')
    expect(stateOf(w.events)).toBe('waiting_input')
  })
})

describe('model and effort selection in ACP session', () => {
  const modelProfile: AcpProfile = {
    ...profile,
    shape: {
      supportsModelOption: true,
    },
  }

  const scriptWithModels: PeerScript = (method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') {
      return {
        result: {
          sessionId: SID,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: 'gemini-4-argon',
              options: [{ value: 'gemini-4-argon', name: 'Gemini 4 Argon' }],
            },
            {
              id: 'thought_level',
              category: 'thought_level',
              type: 'select',
              currentValue: 'medium',
              options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
            },
          ],
        },
      }
    }
    if (method === 'session/set_config_option') return { result: {} }
    return { result: null }
  }

  it('sets model and effort during session creation if requested and supported', async () => {
    const w = world(scriptWithModels, { model: 'gemini-3.8-flash', effort: 'low' }, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    const setCalls = peer.received.filter((m) => m.method === 'session/set_config_option')
    expect(setCalls).toHaveLength(2)
    expect(setCalls[0]?.params).toEqual({ sessionId: SID, configId: 'model', value: 'gemini-3.8-flash' })
    expect(setCalls[1]?.params).toEqual({ sessionId: SID, configId: 'thought_level', value: 'low' })
    expect(s.takeOpenedSettings?.()).toEqual({ model: 'gemini-3.8-flash', effort: 'low' })
    expect(s.takeOpenedSettings?.()).toBeNull()
    await s.dispose()
  })

  it('does not send set_config_option when tool shape does not support model option', async () => {
    const w = world(scriptWithModels, { model: 'gemini-3.8-flash', effort: 'low' }, profile)
    const s = await w.start()
    const peer = w.peers[0]!
    const setCalls = peer.received.filter((m) => m.method === 'session/set_config_option')
    expect(setCalls).toHaveLength(0)
    expect(s.updateSettings).toBeUndefined()
    expect(s.takeOpenedSettings?.()).toBeNull()
    await s.dispose()
  })

  // #2794: a test removed its data folder while the model list of a session it had just opened was still being written there
  it('ends a session only once what its shape keeps of the offered options is written', async () => {
    let written!: () => void
    const keeping = new Promise<void>((resolve) => (written = resolve))
    const keptProfile: AcpProfile = { ...profile, shape: { supportsModelOption: true, onConfigOptions: () => keeping } }
    const w = world(scriptWithModels, {}, keptProfile)
    const s = await w.start()
    let gone = false
    const exited = new Promise((r) => w.peers[0]!.once('exit', r))
    const disposed = s.dispose().then(() => (gone = true))
    // The process has ended, and the rest of the end has had its turns: still not gone while the write goes on
    await exited
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r))
    expect(gone).toBe(false)
    written()
    await disposed
    expect(gone).toBe(true)
  })

  it('dispatches set_config_option on updateSettings', async () => {
    const w = world(scriptWithModels, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    expect(peer.received.filter((m) => m.method === 'session/set_config_option')).toHaveLength(0)

    s.updateSettings?.({ model: 'claude-opus-5-5', effort: 'high' })
    await peer.next((m) => m.method === 'session/set_config_option' && (m.params as { configId: string }).configId === 'thought_level')
    const setCalls = peer.received.filter((m) => m.method === 'session/set_config_option')
    expect(setCalls).toHaveLength(2)
    expect(setCalls[0]?.params).toEqual({ sessionId: SID, configId: 'model', value: 'claude-opus-5-5' })
    expect(setCalls[1]?.params).toEqual({ sessionId: SID, configId: 'thought_level', value: 'high' })
    await s.dispose()
  })

  it('a message sent right after a model is picked waits for the pick, so its turn runs on that model', async () => {
    const holdSet: PeerScript = (method, params, peer) => (method === 'session/set_config_option' ? { hold: true } : scriptWithModels(method, params, peer))
    const w = world(holdSet, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    s.updateSettings?.({ model: 'claude-opus-5-5' })
    s.send('go')
    await peer.next((m) => m.method === 'session/set_config_option')
    // Long enough for a prompt that does not wait to have been written
    await new Promise((r) => setImmediate(r))
    expect(peer.methods()).not.toContain('session/prompt')
    peer.release('session/set_config_option', { result: {} })
    await peer.next(isPrompt)
    expect(peer.methods().filter((m) => m === 'session/set_config_option' || m === 'session/prompt')).toEqual(['session/set_config_option', 'session/prompt'])
    await s.dispose()
  })

  it('a Stop while the pick is unanswered ends the turn at once, and its prompt is never sent', async () => {
    const holdSet: PeerScript = (method, params, peer) => (method === 'session/set_config_option' ? { hold: true } : scriptWithModels(method, params, peer))
    const w = world(holdSet, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    s.updateSettings!({ model: 'claude-opus-5-5' })
    s.send('go')
    await peer.next((m) => m.method === 'session/set_config_option')
    s.interrupt()
    expect(await w.event((e) => e.type === 'state_change' && e.state === 'waiting_input')).toMatchObject({ reason: 'interrupted' })
    peer.release('session/set_config_option', { result: {} })
    s.send('next')
    await peer.next(isPrompt)
    expect(peer.received.filter(isPrompt).map((m) => JSON.stringify(m.params))).toEqual([expect.stringContaining('next')])
    expect(peer.methods()).not.toContain('session/cancel')
    await s.dispose()
  })

  it('a new message ends a turn whose prompt waits on a pick at once, under interruptForInput', async () => {
    const holdSet: PeerScript = (method, params, peer) => (method === 'session/set_config_option' ? { hold: true } : scriptWithModels(method, params, peer))
    const w = world(holdSet, {}, { ...modelProfile, shape: { ...modelProfile.shape, interruptForInput: true } })
    const s = await w.start()
    const peer = w.peers[0]!
    s.updateSettings!({ model: 'claude-opus-5-5' })
    s.send('first')
    await peer.next((m) => m.method === 'session/set_config_option')
    s.send('second', { origin: { kind: 'human' } })
    expect(await w.event((e) => e.type === 'state_change' && e.state === 'waiting_input')).toMatchObject({ reason: 'interrupted' })
    peer.release('session/set_config_option', { result: {} })
    await peer.next(isPrompt)
    expect(peer.received.filter(isPrompt).map((m) => JSON.stringify(m.params))).toEqual([expect.stringContaining('second')])
    await s.dispose()
  })

  it('a pick made while the prompt waits on an earlier one is waited for too', async () => {
    const holdSet: PeerScript = (method, params, peer) => (method === 'session/set_config_option' ? { hold: true } : scriptWithModels(method, params, peer))
    const w = world(holdSet, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    s.updateSettings!({ model: 'claude-opus-5-5' })
    s.send('go')
    await peer.next((m) => m.method === 'session/set_config_option')
    s.updateSettings!({ model: 'gemini-3.8-flash' })
    // The scripted agent holds the answer a tick after it reads the request
    await new Promise((r) => setImmediate(r))
    peer.release('session/set_config_option', { result: {} })
    await peer.next((m) => m.method === 'session/set_config_option' && JSON.stringify(m.params).includes('gemini-3.8-flash'))
    await new Promise((r) => setImmediate(r))
    expect(peer.methods()).not.toContain('session/prompt')
    peer.release('session/set_config_option', { result: {} })
    await peer.next(isPrompt)
    expect(peer.methods().filter((m) => m === 'session/set_config_option' || m === 'session/prompt')).toEqual(['session/set_config_option', 'session/set_config_option', 'session/prompt'])
    await s.dispose()
  })

  it('a refused pick with a taken one queued after it puts nothing back, so the record stays on the later pick', async () => {
    const refuseSet: PeerScript = (method, params, peer) =>
      method === 'session/set_config_option' && params.value === 'not-offered' ? { error: { code: -32602, message: 'Invalid params: model not found' } } : scriptWithModels(method, params, peer)
    const w = world(refuseSet, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    s.takeOpenedSettings?.()
    s.updateSettings!({ model: 'not-offered' })
    s.updateSettings!({ model: 'claude-opus-5-5' })
    s.send('go')
    await peer.next(isPrompt)
    expect(w.events.filter((e) => e.type === 'settings_changed')).toEqual([])
    expect(s.takeOpenedSettings?.()).toEqual({ model: 'claude-opus-5-5', effort: 'medium' })
    await s.dispose()
  })

  it('a refused model with an effort-only pick queued after it is put back once the queue ends', async () => {
    const refuseSet: PeerScript = (method, params, peer) =>
      method === 'session/set_config_option' && params.value === 'not-offered' ? { error: { code: -32602, message: 'Invalid params: model not found' } } : scriptWithModels(method, params, peer)
    const w = world(refuseSet, {}, modelProfile)
    const s = await w.start()
    s.updateSettings!({ model: 'not-offered' })
    s.updateSettings!({ effort: 'high' })
    expect(await w.event((e) => e.type === 'settings_changed')).toMatchObject({ model: 'gemini-4-argon', effort: 'high', by: 'tool' })
    await new Promise((r) => setImmediate(r))
    expect(w.events.filter((e) => e.type === 'settings_changed')).toHaveLength(1)
    await s.dispose()
  })

  it('two refused picks in a row put the record back once', async () => {
    const refuseSet: PeerScript = (method, params, peer) =>
      method === 'session/set_config_option' && String(params.value).startsWith('not-') ? { error: { code: -32602, message: 'Invalid params: model not found' } } : scriptWithModels(method, params, peer)
    const w = world(refuseSet, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    s.updateSettings!({ model: 'not-offered' })
    s.updateSettings!({ model: 'not-this-either' })
    expect(await w.event((e) => e.type === 'settings_changed')).toMatchObject({ model: 'gemini-4-argon', by: 'tool' })
    s.send('go')
    await peer.next(isPrompt)
    expect(w.events.filter((e) => e.type === 'settings_changed')).toHaveLength(1)
    await s.dispose()
  })

  it('a pick the agent refuses puts the record back on the model the session runs, and the next message does not wait', async () => {
    const refuseSet: PeerScript = (method, params, peer) =>
      method === 'session/set_config_option' && params.value === 'not-offered' ? { error: { code: -32602, message: 'Invalid params: model not found' } } : scriptWithModels(method, params, peer)
    const w = world(refuseSet, {}, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    // A pick it takes says nothing of its own; the refused one after it names that pick, the model the session runs
    s.updateSettings!({ model: 'claude-opus-5-5' })
    s.updateSettings!({ model: 'not-offered' })
    expect(await w.event((e) => e.type === 'settings_changed')).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium', by: 'tool' })
    // The failed pick's place in the queue is given up right after it says so
    await new Promise((r) => setImmediate(r))
    expect(w.events.filter((e) => e.type === 'settings_changed')).toHaveLength(1)
    // Written in the send's own tick, so the Stop right after it finds the prompt out and cancels it
    s.send('go')
    s.interrupt()
    await peer.next((m) => m.method === 'session/cancel')
    expect(peer.methods().filter((m) => m === 'session/prompt' || m === 'session/cancel')).toEqual(['session/prompt', 'session/cancel'])
    await s.dispose()
  })

  it('preserves existing model when config_option_update only updates effort', async () => {
    const w = world(scriptWithModels, { model: 'gemini-3.8-flash', effort: 'low' }, modelProfile)
    const s = await w.start()
    const peer = w.peers[0]!
    expect(s.takeOpenedSettings?.()).toEqual({ model: 'gemini-3.8-flash', effort: 'low' })

    peer.update(SID, {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          id: 'thought_level',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'low' }, { value: 'high' }],
        },
      ],
    })

    expect(s.takeOpenedSettings?.()).toEqual({ model: 'gemini-3.8-flash', effort: 'high' })
    await s.dispose()
  })

  it('does not adopt requested model when set_config_option fails', async () => {
    const failingScript: PeerScript = (method, params, peer) => {
      if (method === 'session/set_config_option') {
        return { error: { code: -32603, message: 'Peer rejected model' } }
      }
      return scriptWithModels(method, params, peer)
    }
    const w = world(failingScript, { model: 'gemini-3.8-flash' }, modelProfile)
    const s = await w.start()
    // Does not adopt 'gemini-3.8-flash', remains the peer's initial model
    expect(s.takeOpenedSettings?.()).toEqual({ model: 'gemini-4-argon', effort: 'medium' })
    await s.dispose()
  })
})

describe('interruptForInput in ACP session', () => {
  const interruptProfile: AcpProfile = {
    ...profile,
    shape: {
      interruptForInput: true,
    },
  }

  it('cancels running prompt and cancels session apps when human input arrives', async () => {
    // When disabled, human input does not cancel
    const cancelAllDisabled = vi.fn()
    const mockAppsDisabled: SessionApps = {
      cancelAll: cancelAllDisabled,
      current: () => [],
      noteCall: () => {},
      callEnded: () => {},
      close: () => {},
    }
    const wDisabled = world(base, { apps: mockAppsDisabled }, profile)
    const sDisabled = await wDisabled.start()
    sDisabled.send('first')
    await wDisabled.peers[0]!.next(isPrompt)
    sDisabled.send('second', { origin: { kind: 'human' } })
    expect(wDisabled.peers[0]!.received.some((m) => m.method === 'session/cancel')).toBe(false)
    expect(cancelAllDisabled).not.toHaveBeenCalled()
    await sDisabled.dispose()

    const cancelAll = vi.fn()
    const mockApps: SessionApps = {
      cancelAll,
      current: () => [],
      noteCall: () => {},
      callEnded: () => {},
      close: () => {},
    }
    const w = world(base, { apps: mockApps }, interruptProfile)
    const s = await w.start()
    const peer = w.peers[0]!

    s.send('first')
    await peer.next(isPrompt)

    // Non-human input does not trigger cancel
    s.send('auto', { origin: { kind: 'channel', server: 'centralu' } })
    expect(peer.received.some((m) => m.method === 'session/cancel')).toBe(false)
    expect(cancelAll).not.toHaveBeenCalled()

    // Human input triggers session/cancel and cancelAll()
    s.send('second', { origin: { kind: 'human' } })
    await peer.next((m) => m.method === 'session/cancel')
    expect(cancelAll).toHaveBeenCalledTimes(1)

    // Release the cancelled prompt
    peer.release('session/prompt', { result: { stopReason: 'cancelled' } })

    // Next queued prompt runs ('auto')
    await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes('auto'))
    await new Promise((r) => setImmediate(r))
    peer.release('session/prompt', { result: { stopReason: 'end_turn' } })

    // Then 'second' runs
    await peer.next((m) => isPrompt(m) && JSON.stringify(m).includes('second'))
    await new Promise((r) => setImmediate(r))
    peer.release('session/prompt', { result: { stopReason: 'end_turn' } })

    await s.dispose()
  })
})

/**
 * A message's attachments in the prompt (docs/plans/acp-adapter.md §5.8): read from a real folder, one row per condition. An
 * image the agent cannot be handed is named by path, as every tool is told it, and the turn runs either way
 */
describe('attachments in the ACP prompt', () => {
  /** A 2x2 red PNG, the scenarios' picture */
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64')
  const imageBlock = { type: 'image', mimeType: 'image/png', data: PNG.toString('base64') }
  const picture = (path: string): Attachment => ({ kind: 'image', path, name: 'picture.png', mime: 'image/png' })
  /** An agent that answers every prompt at once; `images`: what its `initialize` says of `promptCapabilities.image` */
  const agent = (images: boolean): PeerScript => (method, params, peer) =>
    method === 'initialize' ? { result: { ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, promptCapabilities: { image: images } } } }
    : method === 'session/prompt' ? { result: { stopReason: 'end_turn' } }
    : base(method, params, peer)
  const withImages = agent(true)

  const folders: string[] = []
  afterEach(async () => {
    await Promise.all(folders.splice(0).map(removeTree))
  })
  const folder = (files: Record<string, string | Buffer> = {}) => {
    const dir = tempRoot('cc-acp-attach-')
    folders.push(dir)
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
    return dir
  }

  /** The prompt the agent is sent for one message, and that the turn it starts ends */
  async function prompted(cwd: string, attachments: Attachment[] | undefined, script: PeerScript = withImages) {
    const w = world(script, { cwd })
    const s = await w.start()
    s.send('What colour?', attachments ? { attachments } : undefined)
    const sent = (await w.peers[0]!.next(isPrompt)) as { params: { prompt: unknown[] } }
    await w.event((e) => e.type === 'turn_complete')
    await s.dispose()
    return sent.params.prompt
  }

  it('an image within the size, to an agent that takes images: an image block after the text, read relative to the session’s folder', async () => {
    expect(await prompted(folder({ 'picture.png': PNG }), [picture('picture.png')])).toEqual([{ type: 'text', text: 'What colour?' }, imageBlock])
  })

  it('an image by its absolute path (a pasted one, saved outside the project): read where it is', async () => {
    const saved = join(folder({ 'pasted.png': PNG }), 'pasted.png')
    expect(await prompted(folder(), [picture(saved)])).toEqual([{ type: 'text', text: 'What colour?' }, imageBlock])
  })

  it('an image to an agent that does not say it takes images: named by path', async () => {
    expect(await prompted(folder({ 'picture.png': PNG }), [picture('picture.png')], agent(false))).toEqual([{ type: 'text', text: 'What colour?\n\n@picture.png' }])
  })

  it('an image larger than an image event may be: named by path, though it is a whole picture', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES + 1 - PNG.length)])
    expect(await prompted(folder({ 'big.png': big }), [picture('big.png')])).toEqual([{ type: 'text', text: 'What colour?\n\n@big.png' }])
  })

  it('an image of exactly the largest size: an image block', async () => {
    const edge = Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES - PNG.length)])
    expect(await prompted(folder({ 'edge.png': edge }), [picture('edge.png')])).toEqual([{ type: 'text', text: 'What colour?' }, { type: 'image', mimeType: 'image/png', data: edge.toString('base64') }])
  })

  it('a file that is gone: named by path, and the turn runs', async () => {
    expect(await prompted(folder(), [picture('gone.png')])).toEqual([{ type: 'text', text: 'What colour?\n\n@gone.png' }])
  })

  it('an attachment said to be an image whose bytes are no picture: named by path', async () => {
    expect(await prompted(folder({ 'fake.png': 'not a picture' }), [picture('fake.png')])).toEqual([{ type: 'text', text: 'What colour?\n\n@fake.png' }])
  })

  it('a plain file is named by path, a file with an image mime is a picture, and the paths keep their order', async () => {
    const cwd = folder({ 'picture.png': PNG, 'notes.md': '# notes\n', 'shot': PNG })
    const files: Attachment[] = [{ kind: 'file', path: 'notes.md', name: 'notes.md' }, picture('picture.png'), { kind: 'file', path: 'shot', name: 'shot', mime: 'image/png' }, { kind: 'file', path: 'gone.md', name: 'gone.md' }]
    expect(await prompted(cwd, files)).toEqual([{ type: 'text', text: 'What colour?\n\n@notes.md\n@gone.md' }, imageBlock, imageBlock])
  })

  it('a picture sent as a file with no mime: named by path, its bytes not looked at', async () => {
    expect(await prompted(folder({ 'shot.png': PNG }), [{ kind: 'file', path: 'shot.png', name: 'shot.png' }])).toEqual([{ type: 'text', text: 'What colour?\n\n@shot.png' }])
  })


  it('keeps the queue’s order: a message sent behind one whose picture is being read is the next prompt, not the first', async () => {
    const w = world(withImages, { cwd: folder({ 'picture.png': PNG }) })
    const s = await w.start()
    s.send('first', { attachments: [picture('picture.png')] })
    s.send('second')
    await w.event((e) => e.type === 'turn_complete' && w.events.filter((x) => x.type === 'turn_complete').length === 2)
    const prompts = w.peers[0]!.received.filter(isPrompt) as { params: { prompt: { type: string; text?: string }[] } }[]
    expect(prompts.map((p) => p.params.prompt.map((b) => b.text ?? b.type))).toEqual([['first', 'image'], ['second']])
    await s.dispose()
  })

  it('a Stop pressed while the picture is read ends the turn as stopped, and the prompt is never sent', async () => {
    const w = world(withImages, { cwd: folder({ 'picture.png': PNG }) })
    const s = await w.start()
    s.send('first', { attachments: [picture('picture.png')] })
    s.interrupt()
    await w.event((e) => e.type === 'state_change' && e.state === 'waiting_input')
    expect(w.peers[0]!.methods().filter((m) => m === 'session/prompt')).toEqual([])
    s.send('second')
    await w.peers[0]!.next((m) => isPrompt(m) && JSON.stringify(m).includes('second'))
    expect(w.peers[0]!.methods().filter((m) => m === 'session/prompt')).toHaveLength(1)
    await s.dispose()
  })
})

