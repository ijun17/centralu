import { afterEach, describe, expect, it } from 'vitest'
import type { PermissionPreset, StoredMessage } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../../adapters/contract/tool-contract.js'
import type { AgentProcess, CreateSessionOpts } from '../contract.js'
import { fakeCentraluTools } from '../frames/fakes.test-helpers.js'
import { scenariosFor } from '../frames/scenarios.test-helpers.js'
import { callOrder, of, replaySpawner, type Recording } from '../frames/replay.test-helpers.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'
import { agyRecording, driven, fakeInstall, HOST_TEST_ARCHIVE, HOST_TEST_PLATFORM, fakeSignIn, sentFrames, sessionOpts, tempData, turnEnded } from './agent-files.test-helpers.js'
import { NO_GIT } from '../codex/no-git.test-helpers.js'

/**
 * Antigravity's agent (1.4.3) against the spike's recorded frames (docs/plans/antigravity-adapter.md §10): the adapter is
 * the generic ACP one with Antigravity's profile, started on the recording instead of the binary. The recordings were made
 * by the spike's own client, so what the adapter sends is matched by method and by its answers to the agent's requests
 * (`jsonRpcCodec`), not by every parameter. Each test waits for events, never for time.
 *
 * 1.5.2, the registry's release Centralu installs, was recorded through this adapter on Windows x64 (plan §10.1). The 1.4.3 ones
 * stay: an install the update has not replaced runs it.
 */

const recording = agyRecording
const recording152 = (name: string) => agyRecording(name, '1.5.2')

const data: { done(): void }[] = []
/** Every session a test opened, ended before its data folder goes: one a test left open (it failed, or ended the replay early) may still be writing there (#2794) */
const opened: { dispose(): Promise<void> }[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((h) => h.dispose().catch(() => {})))
  for (const d of data.splice(0)) d.done()
})

function world(rec: Recording, opts: { signedIn?: boolean } = {}) {
  const temp = tempData()
  data.push(temp)
  fakeInstall(temp.home, HOST_TEST_ARCHIVE)
  if (opts.signedIn !== false) fakeSignIn(temp.home)
  const { spawn, state, peers } = replaySpawner(rec)
  const sent: Record<string, unknown>[][] = []
  const notes: number[] = []
  const spawnNoted = (spec: Parameters<typeof spawn>[0]): AgentProcess => {
    const p = spawn(spec)
    sent.push(sentFrames(p))
    Object.assign(p, { noteTree: async () => void notes.push(Date.now()) })
    return p
  }
  const profile = antigravityProfile({ dataDir: temp.dir, platform: HOST_TEST_PLATFORM, arch: 'x64' })
  const adapter = new AntigravityAdapter(profile, spawnNoted)
  const d = driven()
  /**
   * A step the adapter never reaches ends with the replay's mismatch (the recording, its line, the JSON path), not with the
   * test's timeout (#2068, as `drive` does for the other tools)
   */
  const orMismatch = <T>(p: Promise<T>): Promise<T> => Promise.race([p, state.failed])
  return { adapter, profile, state, peers, sent, notes, ...d, event: (pick: Parameters<typeof d.event>[0]) => orMismatch(d.event(pick)), orMismatch }
}

/** One turn: every card answered `decide`, until the turn ends */
async function turn(w: ReturnType<typeof world>, handle: Awaited<ReturnType<AntigravityAdapter['createSession']>>, text: string, decide: 'allow' | 'deny') {
  const from = w.events.length
  handle.send(text)
  const answered = new Set<string>()
  for (;;) {
    const e = await w.event((x) => w.events.indexOf(x) >= from && ((x.type === 'approval_request' && !answered.has(x.requestId)) || turnEnded(x)))
    if (e.type !== 'approval_request') return
    answered.add(e.requestId)
    handle.respondApproval(e.requestId, decide)
  }
}

async function open(w: ReturnType<typeof world>, preset: PermissionPreset = 'ask', resume?: string, more: Partial<CreateSessionOpts> = {}) {
  const handle = await w.orMismatch(w.adapter.createSession(sessionOpts('agy-replay', preset, { ...(resume ? { resumeExternalId: resume } : {}), ...more }), w.emit))
  opened.push(handle)
  return handle
}

describe('Antigravity in the registry', () => {
  it('is registered for everyone: the screens for its install and sign-in exist (#59)', async () => {
    const { createAdapters } = await import('../registry.js')
    expect(createAdapters({ git: NO_GIT }).get('antigravity')).toBeInstanceOf(AntigravityAdapter)
  })
})

describe('a replay the adapter departs from', () => {
  it('ends at the first line it does not have, naming the recording, the line and what differs, instead of waiting out the test (#2068)', async () => {
    // The recording's prompt under another method: the adapter's session/prompt is not the line the recording has next
    const rec = recording('permissions')
    const prompt = rec.frames.find((f) => f.dir === 'out' && f.msg?.method === 'session/prompt')!
    prompt.msg = { ...prompt.msg, method: 'session/other' }
    const w = world(rec)
    const handle = await open(w)
    await expect(turn(w, handle, 'Do these three steps', 'allow')).rejects.toThrow(new RegExp(`permissions\\.jsonl line ${prompt.line}: .*session/other`))
    expect(w.state.problems).toHaveLength(1)
  })
})

describe('Antigravity 1.4.3, replayed', () => {
  it('permissions: a command and an edit asked and allowed; the edit card ends as the edit did, under the id that was asked', async () => {
    const w = world(recording('permissions'))
    const handle = await open(w)
    await turn(w, handle, 'Do these three steps', 'allow')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(callOrder(w.events)).toEqual([])

    const cards = of(w.events, 'approval_request')
    expect(cards.map((c) => c.detail.kind)).toEqual(['command', 'file_edit'])
    // The shell's input is `CommandLine`/`Cwd`, not `command` (spike §5): the card names the agent's folder, not the session's (`/work`)
    expect(cards[0]!.detail).toMatchObject({ kind: 'command', command: 'echo hello-from-shell', cwd: '<cwd>' })
    const results = new Map(of(w.events, 'tool_result').map((r) => [r.callId, r]))
    const shell = of(w.events, 'tool_call').find((c) => c.summary.tool === 'Bash')!
    // `rawOutput.combinedOutput` is the command's output
    expect(results.get(shell.callId)).toMatchObject({ ok: true })
    expect(JSON.stringify(results.get(shell.callId))).toContain('hello-from-shell')
    // The asked edit and its run (a new id, `<session>:3`) are one card that ends ok, not a failed one and a second call
    const edits = of(w.events, 'tool_call').filter((c) => c.summary.tool === 'Edit')
    expect(edits).toHaveLength(1)
    expect(results.get(edits[0]!.callId)).toMatchObject({ ok: true })
    expect(of(w.events, 'tool_call')).toHaveLength(4)
    // A read the harness refused ends `completed`: accepted as the agent said it (its text says it was refused)
    const reads = of(w.events, 'tool_call').filter((c) => c.summary.tool === 'Read')
    expect(reads.map((r) => results.get(r.callId)?.ok)).toEqual([true, true])
    // The tree is noted while the command runs, so a Stop ends the command's own process group (spike §9)
    expect(w.notes.length).toBeGreaterThan(0)
    // The context window and the turn's tokens
    expect(of(w.events, 'context_update').at(-1)).toMatchObject({ window: 1_048_576, exactness: 'exact' })
    expect(of(w.events, 'usage_update').at(-1)?.tokens).toMatchObject({ inputTokens: 71032 })
  })

  it('permissions: the agent stays in its default mode, with no client reads offered and no tool filter sent', async () => {
    const w = world(recording('permissions'))
    const handle = await open(w)
    await turn(w, handle, 'Do these three steps', 'allow')
    await handle.dispose()
    const frames = w.sent[0]!
    const methods = frames.flatMap((f) => (typeof f.method === 'string' ? [f.method] : []))
    expect(methods).not.toContain('session/set_mode')
    expect(methods).not.toContain('session/set_config_option')
    const init = frames.find((f) => f.method === 'initialize') as { params: { clientCapabilities: { fs: unknown; terminal: unknown } } }
    expect(init.params.clientCapabilities).toMatchObject({ fs: { readTextFile: false, writeTextFile: false }, terminal: false })
    // The agent runs as shipped (owner decision on #59, 2026-10-28): no `_meta` on session/new, so no built-in tool is switched off
    const created = frames.find((f) => f.method === 'session/new') as { params: Record<string, unknown> }
    expect(created.params._meta).toBeUndefined()
    // Every answer is Allow once: `allow_always` (which the agent would keep as its own rule) is never sent
    const answers = frames.filter((f) => f.method === undefined).map((f) => JSON.stringify(f.result))
    expect(answers.every((a) => a.includes('"optionId":"allow"'))).toBe(true)
  })

  it('deny: a denied command ends not ok, and the turn goes on to its end', async () => {
    const w = world(recording('deny'))
    const handle = await open(w)
    await turn(w, handle, 'Read the file', 'allow')
    await turn(w, handle, 'Run echo answer-deny', 'deny')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    const denied = of(w.events, 'tool_call').find((c) => c.summary.tool === 'Bash')!
    expect(of(w.events, 'tool_result').find((r) => r.callId === denied.callId)).toMatchObject({ ok: false })
    expect(of(w.events, 'turn_complete')).toHaveLength(2)
  })

  it('deny: the read finishes after the answer that ends the turn, and the turn’s answer is still that text (#2351)', async () => {
    const w = world(recording('deny'))
    const handle = await open(w)
    await turn(w, handle, 'Read the file', 'allow')
    await handle.dispose()
    // The turn's rows as the host stores them: the text as one row per message, each tool step a row of its own
    const rows: StoredMessage[] = []
    for (const e of w.events) {
      const last = rows.at(-1)
      if (e.type === 'message_delta' && last?.kind === 'text') (last.payload as { text: string }).text += e.text
      else if (e.type === 'message_delta') rows.push({ sessionId: 's', seq: rows.length + 1, role: 'assistant', kind: 'text', payload: { text: e.text }, ts: 0 })
      else if (e.type === 'tool_call' || e.type === 'tool_result') rows.push({ sessionId: 's', seq: rows.length + 1, role: 'system', kind: e.type, payload: e, ts: 0 })
    }
    // A text row then the result that closes the turn: the shape turn-answer.test.ts reads as the answer (#2351)
    expect(rows.at(-1)?.kind).toBe('tool_result')
    expect(rows.at(-2)?.kind).toBe('text')
    expect((rows.at(-2)?.payload as { text: string }).text).toContain('decoy_note')
  })

  it('load: a conversation opened again in a new process with session/load; its replay is not shown again', async () => {
    const w = world(recording('load'))
    const handle = await open(w, 'ask', 'ses-1')
    expect(handle.externalId).toBe('ses-1')
    const before = w.events.length
    expect(of(w.events, 'tool_call')).toHaveLength(0)
    await turn(w, handle, 'What exact shell command did you run earlier?', 'allow')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(of(w.events.slice(before), 'message_delta').length).toBeGreaterThan(0)
  })

  it("mcp: each MCP call is a card (another server's tools carry no Centralu rights)", async () => {
    const w = world(recording('mcp'))
    const handle = await open(w)
    await turn(w, handle, 'Call the MCP tools', 'allow')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(of(w.events, 'approval_request')).toHaveLength(2)
    expect(callOrder(w.events)).toEqual([])
  })

  it("mcp: a call to Centralu's own tools (`_meta.mcp.server`) is answered without a card, as OpenCode's are", async () => {
    // The recording with its stdio server named as Centralu's bridge: the frames are the agent's, the name is the bridge's
    const rec = recording('mcp')
    const renamed: Recording = JSON.parse(JSON.stringify(rec).replaceAll('"server":"spikestdio"', `"server":"${CENTRALU_MCP_NAME}"`)) as Recording
    const w = world(renamed)
    const handle = await open(w, 'ask', undefined, { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 'replay' } })
    await turn(w, handle, 'Call the MCP tools', 'allow')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    const cards = of(w.events, 'approval_request')
    expect(cards).toHaveLength(1)
    expect(JSON.stringify(cards[0]!.detail)).toContain('spike_http_echo')
  })

  it('signed out: session/new refused (-32000) is a sign-in in Centralu, not "log in from a terminal", and the line turns signed out', async () => {
    const w = world(recording('signed-out'))
    const seen: string[] = []
    w.profile.agySetup.onChange((s) => seen.push(s.state))
    expect(w.profile.agySetup.current().state).toBe('ready')
    const err = await open(w).catch((e: unknown) => e as Error & { code?: string })
    expect(err).toMatchObject({ code: 'not_logged_in', message: "Antigravity is not signed in. Sign in with Google from Antigravity's line in Centralu." })
    expect((err as Error).message).not.toMatch(/terminal/)
    expect(w.profile.agySetup.current().state).toBe('signed_out')
    expect(seen).toEqual(['signed_out'])
    expect(w.state.problems).toEqual([])
  })
})

describe('Antigravity 1.5.2, the release Centralu installs, replayed (#2048)', () => {
  it('permissions: a command and an edit asked and allowed, the edit one card that ends as the edit did; the context exact; no title', async () => {
    const w = world(recording152('permissions'))
    const handle = await open(w)
    await turn(w, handle, 'Do these three steps', 'allow')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(callOrder(w.events)).toEqual([])
    expect(of(w.events, 'approval_request').map((c) => c.detail.kind)).toEqual(['command', 'file_edit'])
    const results = new Map(of(w.events, 'tool_result').map((r) => [r.callId, r]))
    const edits = of(w.events, 'tool_call').filter((c) => c.summary.tool === 'Edit')
    expect(edits).toHaveLength(1)
    expect(results.get(edits[0]!.callId)).toMatchObject({ ok: true })
    const shell = of(w.events, 'tool_call').find((c) => c.summary.tool === 'Bash')!
    expect(JSON.stringify(results.get(shell.callId))).toContain('hello-from-shell')
    expect(of(w.events, 'context_update').at(-1)).toMatchObject({ window: 1_048_576, exactness: 'exact' })
    expect(of(w.events, 'usage_update').at(-1)?.tokens.inputTokens).toBeGreaterThan(0)
    expect(of(w.events, 'agent_version').map((e) => e.version)).toEqual(['1.5.2'])
    // The agent names no conversation, as its capabilities say
    expect(of(w.events, 'session_title')).toEqual([])
    expect(w.profile.capabilities.autoTitle).toBe(false)
  })

  it('permissions: the agent stays in its default mode, with no client reads offered and no tool filter sent', async () => {
    const w = world(recording152('permissions'))
    const handle = await open(w)
    await turn(w, handle, 'Do these three steps', 'allow')
    await handle.dispose()
    const frames = w.sent[0]!
    const methods = frames.flatMap((f) => (typeof f.method === 'string' ? [f.method] : []))
    expect(methods).not.toContain('session/set_mode')
    expect(methods).not.toContain('session/set_config_option')
    const init = frames.find((f) => f.method === 'initialize') as { params: { clientCapabilities: { fs: unknown; terminal: unknown } } }
    expect(init.params.clientCapabilities).toMatchObject({ fs: { readTextFile: false, writeTextFile: false }, terminal: false })
    // The agent runs as shipped (owner decision on #59, 2026-10-28): no `_meta` on session/new, so no built-in tool is switched off
    const created = frames.find((f) => f.method === 'session/new') as { params: Record<string, unknown> }
    expect(created.params._meta).toBeUndefined()
    // Every answer is Allow once, though 1.5.2 offers `allow_always` (which the agent would keep as its own rule)
    const answers = frames.filter((f) => f.method === undefined).map((f) => JSON.stringify(f.result))
    expect(answers).toHaveLength(2)
    expect(answers.every((a) => a.includes('"optionId":"allow"'))).toBe(true)
  })

  it('deny: a denied command ends not ok, and the turn goes on to its end', async () => {
    const w = world(recording152('deny'))
    const handle = await open(w)
    await turn(w, handle, 'Read the file', 'allow')
    await turn(w, handle, 'Run echo answer-deny', 'deny')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    const denied = of(w.events, 'tool_call').find((c) => c.summary.tool === 'Bash')!
    expect(of(w.events, 'tool_result').find((r) => r.callId === denied.callId)).toMatchObject({ ok: false })
    expect(of(w.events, 'approval_resolved').map((r) => r.decision)).toEqual(['deny'])
    expect(of(w.events, 'turn_complete')).toHaveLength(2)
  })

  it('load: a conversation opened again in a new process with session/load; its replay is not shown again', async () => {
    const w = world(recording152('load'))
    const first = await open(w)
    await turn(w, first, 'Run echo hello-from-shell', 'allow')
    expect(first.externalId).toBe('ses-1')
    await first.dispose()
    const before = w.events.length
    const handle = await open(w, 'ask', first.externalId ?? undefined)
    expect(handle.externalId).toBe('ses-1')
    await turn(w, handle, 'What exact shell command did you run earlier?', 'allow')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(w.state.spawned).toBe(2)
    expect(of(w.events.slice(before), 'tool_call')).toHaveLength(0)
    expect(of(w.events.slice(before), 'message_delta').map((e) => e.text).join('')).toContain('echo hello-from-shell')
    expect(of(w.events, 'turn_complete')).toHaveLength(2)
  })

  it('history: the folder lists the closed conversation, and a new process reads its words back by its load (#2612)', async () => {
    const w = world(recording152('history'))
    const handle = await w.orMismatch(w.adapter.createSession(sessionOpts('agy-replay', 'ask', { cwd: '<cwd>', model: 'gemini-3.8-flash-low' }), w.emit))
    opened.push(handle)
    await turn(w, handle, 'Reply with exactly: noted', 'allow')
    await handle.dispose()
    const listed = await w.orMismatch(w.adapter.listExternalSessions('<cwd>', 20))
    expect(listed.map((s) => s.externalId)).toEqual(['ses-1'])
    const lines = await w.orMismatch(w.adapter.readExternalHistory('ses-1', '<cwd>', 200))
    expect(lines.map((l) => (l.role === 'system' ? l.event.type : `${l.role}: ${l.text}`))).toEqual(['user: Reply with exactly: noted', 'assistant: noted'])
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(w.state.spawned).toBe(3)
    // Each lookup a process of its own, the list asked for the session's folder alone
    expect(w.sent.map((frames) => frames.flatMap((m) => (typeof m.method === 'string' ? [m.method] : [])).filter((m) => m.startsWith('session/')))).toEqual([
      ['session/new', 'session/set_config_option', 'session/prompt'],
      ['session/list'],
      ['session/load'],
    ])
    expect(w.sent[1]?.find((m) => m.method === 'session/list')?.params).toEqual({ cwd: '<cwd>' })
    // The recorder runs the scenario for Antigravity, so the next recording is made the same way
    expect(scenariosFor('antigravity').map((s) => s.name)).toContain('history')
  })

  it("centralu-mail: Centralu's own calls (`_meta.mcp.server`) are answered without a card, and end with their result", async () => {
    const w = world(recording152('centralu-mail'))
    const handle = await open(w, 'ask', undefined, { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 'replay' } })
    await turn(w, handle, 'Use the mail tool', 'deny')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(of(w.events, 'approval_request')).toEqual([])
    const mail = of(w.events, 'tool_call')
    expect(mail.map((c) => (c.input as { action?: string }).action)).toEqual(['inbox', 'send'])
    const results = mail.map((call) => of(w.events, 'tool_result').find((r) => r.callId === call.callId))
    expect(results.map((r) => [r?.ok, r?.output])).toEqual([[true, 'Read inbox via centralu mail'], [true, 'Send message to Docs worker']])
    // The agent's own requests for them were allowed by Centralu, once each
    const answers = w.sent[0]!.filter((f) => f.method === undefined).map((f) => JSON.stringify(f.result))
    expect(answers.filter((a) => a.includes('"optionId":"allow"'))).toHaveLength(2)
  })

  // Recorded with the tools before #2633, which the agent called by these names
  it('centralu-agents: recall, read_session and start_agent, each answered without a card and ended ok', async () => {
    const w = world(recording152('centralu-agents'))
    const handle = await open(w, 'ask', undefined, { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 'replay' } })
    await turn(w, handle, 'Use the recall tool, then read_session, then start_agent', 'deny')
    await handle.dispose()
    expect(w.state.problems).toEqual([])
    expect(w.state.left()).toBe(0)
    expect(callOrder(w.events)).toEqual([])
    expect(of(w.events, 'approval_request')).toEqual([])
    expect(of(w.events, 'tool_result').map((r) => r.ok)).toEqual([true, true, true])
    expect(of(w.events, 'turn_complete')).toHaveLength(1)
  })

  it('signed out: session/new refused (-32000) is a sign-in in Centralu, and the line turns signed out', async () => {
    const w = world(recording152('signed-out'))
    const err = await open(w).catch((e: unknown) => e as Error & { code?: string })
    expect(err).toMatchObject({ code: 'not_logged_in' })
    expect((err as Error).message).toMatch(/Sign in with Google/)
    expect(w.profile.agySetup.current().state).toBe('signed_out')
    expect(w.state.problems).toEqual([])
  })
})
