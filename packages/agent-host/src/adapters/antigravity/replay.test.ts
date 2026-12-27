import { afterEach, describe, expect, it } from 'vitest'
import type { PermissionPreset, StoredMessage } from '@cc/protocol'
import { CENTRALU_MCP_NAME } from '../../adapters/contract/tool-contract.js'
import type { AgentProcess, CreateSessionOpts } from '../contract.js'
import { fakeCentraluTools } from '../frames/fakes.test-helpers.js'
import { scenariosFor } from '../frames/scenarios.test-helpers.js'
import { callOrder, of, replaySpawner, type Recording } from '../frames/replay.test-helpers.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'
import { agyRecording, driven, exists, fakeInstall, HOST_TEST_ARCHIVE, HOST_TEST_PLATFORM, fakeSignIn, pathIn, sentFrames, sessionOpts, tempData, turnEnded } from './agent-files.test-helpers.js'
import { NO_GIT } from '../codex/no-git.test-helpers.js'

const recording = agyRecording
const recording152 = (name: string) => agyRecording(name, '1.5.2')

const data: { done(): void }[] = []
const opened: { dispose(): Promise<unknown> }[] = []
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
  const reports = pathIn(temp.dir, 'Centralu', 'reports')
  const profile = antigravityProfile({ dataDir: temp.dir, platform: HOST_TEST_PLATFORM, arch: 'x64', reportsFolder: reports })
  const adapter = new AntigravityAdapter(profile, spawnNoted)
  const d = driven()
  const orMismatch = <T>(p: Promise<T>): Promise<T> => Promise.race([p, state.failed])
  return { adapter, profile, reports, state, peers, sent, notes, ...d, event: (pick: Parameters<typeof d.event>[0]) => orMismatch(d.event(pick)), orMismatch }
}

async function turn(w: ReturnType<typeof world>, handle: Awaited<ReturnType<AntigravityAdapter['createSession']>>, text: string, decide: 'allow' | 'deny') {
  const from = w.events.length
  handle.send(text)
  const answered = new Set<string>()
  for (;;) {
    const e = await w.event((x) => w.events.indexOf(x) >= from && ((x.type === 'approval_request' && !answered.has(x.requestId)) || turnEnded(x)))
    if (e.type !== 'approval_request') return
    answered.add(e.requestId)
    handle.respondApproval(e.requestId, decide)
    expect(handle.respondApproval(e.requestId, decide === 'deny' ? 'allow' : 'deny')).toBe(false)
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
    expect(cards[0]!.detail).toMatchObject({ kind: 'command', command: 'echo hello-from-shell', cwd: '<cwd>' })
    const results = new Map(of(w.events, 'tool_result').map((r) => [r.callId, r]))
    const shell = of(w.events, 'tool_call').find((c) => c.summary.tool === 'Bash')!
    expect(results.get(shell.callId)).toMatchObject({ ok: true })
    expect(JSON.stringify(results.get(shell.callId))).toContain('hello-from-shell')
    const edits = of(w.events, 'tool_call').filter((c) => c.summary.tool === 'Edit')
    expect(edits).toHaveLength(1)
    expect(results.get(edits[0]!.callId)).toMatchObject({ ok: true })
    expect(of(w.events, 'tool_call')).toHaveLength(4)
    const reads = of(w.events, 'tool_call').filter((c) => c.summary.tool === 'Read')
    expect(reads.map((r) => results.get(r.callId)?.ok)).toEqual([true, true])
    expect(w.notes.length).toBeGreaterThan(0)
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
    const created = frames.find((f) => f.method === 'session/new') as { params: Record<string, unknown> }
    expect(created.params._meta).toBeUndefined()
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
    const rows: StoredMessage[] = []
    for (const e of w.events) {
      const last = rows.at(-1)
      if (e.type === 'message_delta' && last?.kind === 'text') (last.payload as { text: string }).text += e.text
      else if (e.type === 'message_delta') rows.push({ sessionId: 's', seq: rows.length + 1, role: 'assistant', kind: 'text', payload: { text: e.text }, ts: 0 })
      else if (e.type === 'tool_call' || e.type === 'tool_result') rows.push({ sessionId: 's', seq: rows.length + 1, role: 'system', kind: e.type, payload: e, ts: 0 })
    }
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
    const created = frames.find((f) => f.method === 'session/new') as { params: Record<string, unknown> }
    expect(created.params._meta).toBeUndefined()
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

  it('load: a new and a reopened session are both given the reports folder, made when it is missing; the release that does not offer folders is given none (#2954)', async () => {
    const w = world(recording152('load'))
    expect(exists(w.reports)).toBe(false)
    const first = await open(w)
    expect(exists(w.reports)).toBe(true)
    await turn(w, first, 'Run echo hello-from-shell', 'allow')
    await first.dispose()
    await (await open(w, 'ask', 'ses-1')).dispose()
    const opening = (sent: Record<string, unknown>[]) => sent.filter((m) => m.method === 'session/new' || m.method === 'session/load')
    expect(w.sent.flatMap(opening)).toMatchObject([
      { method: 'session/new', params: { additionalDirectories: [w.reports] } },
      { method: 'session/load', params: { additionalDirectories: [w.reports] } },
    ])

    const old = world(recording('load'))
    await (await open(old, 'ask', 'ses-1')).dispose()
    expect(old.sent.flatMap(opening).map((m) => Object.keys(m.params as object))).toEqual([['cwd', 'mcpServers', 'sessionId']])
    expect(exists(old.reports)).toBe(false)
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
    expect(w.sent.map((frames) => frames.flatMap((m) => (typeof m.method === 'string' ? [m.method] : [])).filter((m) => m.startsWith('session/')))).toEqual([
      ['session/new', 'session/set_config_option', 'session/prompt'],
      ['session/list'],
      ['session/load'],
    ])
    expect(w.sent[1]?.find((m) => m.method === 'session/list')?.params).toEqual({ cwd: '<cwd>' })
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
    const answers = w.sent[0]!.filter((f) => f.method === undefined).map((f) => JSON.stringify(f.result))
    expect(answers.filter((a) => a.includes('"optionId":"allow"'))).toHaveLength(2)
  })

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
