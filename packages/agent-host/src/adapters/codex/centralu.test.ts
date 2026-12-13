import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { callOrder, codexCodec, loadRecording, of, recordedFolders, replaySpawner, temporaryFolder } from '../frames/replay.test-helpers.js'
import { centraluInputId } from '../input-receipts.js'
import { drive, type Driver, type Scenario } from '../frames/scenarios.test-helpers.js'
import { CENTRALU_SCENARIOS, type CentraluScenario } from './centralu-scenarios.test-helpers.js'
import { CodexAdapter } from './index.js'
import { CODEX_RECORDINGS, CODEX_REPLAY_SESSION, recordedAnswers, recordedFrames, recordedVersion } from './recorded.test-helpers.js'
import { servedTools } from '../../tools/runner.js'
import { NO_GIT } from './no-git.test-helpers.js'

const ended = (e: NormalizedEvent) => e.type === 'turn_complete' || e.type === 'error'
const named = () => ({ id: centraluInputId() })

async function host(d: Driver, spec: CentraluScenario, hostSent: (method: string) => string[]): Promise<void> {
  void d.session().listCommands?.()
  const steers = hostSent('turn/steer')
  const large = (e: NormalizedEvent) => e.type === 'context_update' && e.used > 120_000
  for (const [i, raw] of spec.turns.entries()) {
    const text = raw.replaceAll('{other}', 'frames-record-other')
    d.session().send(text, named())
    if (spec.name === 'centralu-compact-real') {
      await d.waitFor('the context grown large', large)
      const nudge = steers[i]
      const taken = recordedAnswers(spec.name, 'turn/steer')[i]?.error === undefined
      if (nudge) expect(await d.session().nudge?.(nudge)).toBe(taken)
    }
    await d.waitFor(`the end of the turn "${text.slice(0, 30)}"`, ended)
  }
  const compacts = spec.then?.some((t) => t.type === 'compaction')
  if (!compacts && spec.then?.some((t) => t.type === 'turn_complete')) {
    const [wake] = hostSent('turn/start').slice(spec.turns.length)
    d.session().send(wake!, { origin: { kind: 'channel', server: 'centralu' }, ...named() })
    await d.waitFor('the end of the turn the mail starts', ended)
  }
  if (compacts) {
    d.session().send('/compact', { compact: true })
    await d.waitFor('the compaction', (e) => e.type === 'compaction')
    await d.waitFor('the end of the compaction turn', (e) => e.type === 'turn_complete')
  }
  if (spec.after) {
    d.session().send(spec.after, named())
    expect((await d.waitFor('the end of the turn after', ended)).type).toBe('turn_complete')
  }
}

async function replay(name: string) {
  const dir = recordedVersion(name)
  const recording = loadRecording(recordedFolders(CODEX_RECORDINGS).find((f) => f.dir === dir)!.file(name))
  expect(recording.header.scenario).toBe(name)
  const spec = CENTRALU_SCENARIOS.find((s) => s.name === name)!
  const hostSent = (method: string) => recordedFrames(name).flatMap((f) => (f.dir === 'out' && f.msg.method === method ? [String(((f.msg.params as { input?: { text?: string }[] }).input ?? [])[0]?.text ?? '')] : []))
  const scenario: Scenario = {
    name,
    preset: 'auto',
    run: (d) => host(d, spec, hostSent),
  }
  const folder = temporaryFolder('codex-centralu-')
  const cwd = folder.path
  const { spawn, state, peers } = replaySpawner(recording, codexCodec(cwd, { ignoreParams: ['config', 'developerInstructions'] }))
  const events: NormalizedEvent[] = await drive(new CodexAdapter({ git: NO_GIT }), scenario, cwd, `replay-${name}`, 3_000, () => peers.at(-1)?.kill('SIGKILL'), {
    tool: 'codex',
    session: {
      ...CODEX_REPLAY_SESSION,
      spawn,
      centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) },
      centraluBridge: { url: 'ws://127.0.0.1:1', token: 'replay' },
    },
    replay: state,
  }).finally(() => folder.remove())
  return { events, problems: state.problems, left: state.left(), lines: peers.flatMap((p) => p.lines) }
}

describe(`Codex calling Centralu's tools (${recordedVersion()})`, () => {
  for (const { name } of CENTRALU_SCENARIOS) {
    it(`${name}: sends what it sent to the real app-server, and uses every recorded line`, async () => {
      const r = await replay(name)
      expect(r.problems).toEqual([])
      expect(r.left).toBe(0)
      expect(callOrder(r.events)).toEqual([])
    })
  }

  it('the session’s thread is started with Centralu’s bridge: its address and credential, and the tools approved without asking', async () => {
    const { lines } = await replay('centralu-compact')
    const start = lines.find((l) => l.method === 'thread/start')!.params as { config: { mcp_servers: { centralu: { env: Record<string, string>; default_tools_approval_mode: string; tool_timeout_sec: number } } } }
    const bridge = start.config.mcp_servers.centralu
    expect(bridge.env).toMatchObject({ CC_HOST_URL: 'ws://127.0.0.1:1', CC_BRIDGE_TOKEN: 'replay', CC_SESSION_ID: 'replay-centralu-compact' })
    expect(bridge.default_tools_approval_mode).toBe('approve')
    expect(bridge.tool_timeout_sec).toBeGreaterThan(0)
  })

  const calls = (events: NormalizedEvent[]) => of(events, 'tool_call').map((c) => c.summary)

  it('centralu-read: the project’s sessions are listed and one is read, each call drawn as what it did with the host’s words as its result', async () => {
    const { events } = await replay('centralu-read')
    const summaries = calls(events)
    expect(summaries.length).toBeGreaterThanOrEqual(2)
    expect(summaries.every((c) => c.centralu?.tool === c.tool)).toBe(true)
    expect(summaries.some((c) => c.tool === 'read_session' && c.title.startsWith('centralu: read_session'))).toBe(true)
    expect(summaries.map((c) => c.centralu?.label)).toEqual(summaries.map(() => undefined))
    const results = of(events, 'tool_result')
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results.map((r) => r.summary).join('\n')).toContain('marker')
    expect(of(events, 'approval_request')).toEqual([])
  })

  it('centralu-mail: a message to another session is sent and the mailbox looked at, every call succeeding', async () => {
    const { events } = await replay('centralu-mail')
    expect(calls(events).filter((c) => c.tool === 'mail').length).toBeGreaterThanOrEqual(2)
    expect(of(events, 'tool_result').every((r) => r.ok)).toBe(true)
    expect(of(events, 'tool_result').some((r) => /^Sent .* to /.test(r.summary))).toBe(true)
  })

  it('centralu-compact: asked to compact a small conversation, the call succeeds and says it compacts only over 100k tokens; no compaction happens', async () => {
    const { events } = await replay('centralu-compact')
    expect(calls(events)).toMatchObject([{ tool: 'compact_self' }])
    expect(of(events, 'tool_result')).toMatchObject([{ ok: true, summary: expect.stringContaining('100k') }])
    expect(of(events, 'compaction')).toEqual([])
    expect(of(events, 'turn_complete')).toHaveLength(2)
  })

  it('centralu-compact-real: guards the compaction marker and the context reading — Centralu’s own compact is manual, the activity ends, and the context falls from over 120k to a few thousand', async () => {
    const { events } = await replay('centralu-compact-real')
    expect(of(events, 'compaction')).toMatchObject([{ failed: false, trigger: 'manual' }])
    expect(of(events, 'activity').map((a) => a.activity)).toEqual(['compacting', null])
    const used = of(events, 'context_update').map((c) => c.used)
    expect(Math.max(...used)).toBeGreaterThan(120_000)
    const started = events.findIndex((e) => e.type === 'activity' && e.activity === 'compacting')
    const marker = events.findIndex((e) => e.type === 'compaction')
    expect(of(events.slice(started, marker), 'context_update').map((c) => c.used)).toEqual([expect.any(Number)])
    expect(of(events.slice(started, marker), 'context_update')[0]!.used).toBeLessThan(10_000)
    expect(of(events, 'turn_complete')).toHaveLength(4)
  })

  it('centralu-compact-real: guards the context reading after a compaction — it comes from the last request, not the running total, and the compaction turn ends as its own turn before the next one runs', async () => {
    const { events } = await replay('centralu-compact-real')
    const at = events.findIndex((e) => e.type === 'compaction')
    const started = events.findIndex((e) => e.type === 'activity' && e.activity === 'compacting')
    const compactionEnd = events.findIndex((e, i) => i > at && e.type === 'turn_complete')
    expect(compactionEnd).toBeGreaterThan(at)
    expect(events.slice(at, compactionEnd).some((e) => e.type === 'message_delta')).toBe(false)
    const after = events.slice(compactionEnd + 1)
    expect(after.filter((e) => e.type === 'message_delta').map((e) => (e as { text: string }).text).join('')).toContain('after')
    expect(after.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
    const used = of(after, 'context_update').map((c) => c.used)
    expect(used.length).toBeGreaterThan(0)
    expect(Math.max(...used)).toBeLessThan(30_000)
    expect(of(events.slice(0, started), 'context_update').at(-1)!.used).toBeGreaterThan(120_000)
    expect(of(after, 'compaction')).toEqual([])
    expect(of(events, 'error')).toEqual([])
    expect(events.at(-1)).toMatchObject({ type: 'turn_complete' })
  })

  it('centralu-compact-real: guards the tool-call cards — compact_self is drawn as Centralu’s and succeeds, once per call, however many times the model asked', async () => {
    const { events } = await replay('centralu-compact-real')
    const asked = calls(events).filter((c) => c.tool === 'compact_self')
    expect(asked.length).toBeGreaterThanOrEqual(1)
    expect(asked.every((c) => c.centralu?.tool === 'compact_self')).toBe(true)
    expect(of(events, 'tool_result').filter((r) => r.summary.includes('compacts this conversation')).length).toBe(asked.length)
  })

  it('centralu-wake: guards a turn the host starts at rest — it runs as a second turn of the session, reads the mail by thread, and ends', async () => {
    const { events } = await replay('centralu-wake')
    expect(of(events, 'turn_complete')).toHaveLength(2)
    const mail = calls(events).filter((c) => c.tool === 'mail')
    expect(mail).toHaveLength(2)
    const results = of(events, 'tool_result')
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results.at(-1)!.summary).toContain('Earlier in this chain')
    expect(events.findLastIndex((e) => e.type === 'tool_call')).toBeGreaterThan(events.findIndex((e) => e.type === 'turn_complete'))
    expect(of(events, 'error')).toEqual([])
  })

  it('centralu-agent-session: guards the child-session cards — start, send and wait are three calls of Centralu’s, and the wait returns the answer to both messages', async () => {
    const { events } = await replay('centralu-agent-session')
    expect(calls(events).map((c) => c.tool)).toEqual(['start_agent', 'agent_session', 'agent_session'])
    expect(calls(events).map((c) => c.centralu?.label)).toEqual([undefined, undefined, undefined])
    expect(calls(events)[2]!.centralu?.sessionId).toBe(calls(events)[1]!.centralu?.sessionId)
    const results = of(events, 'tool_result')
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results.at(-1)!.summary).toContain('one')
    expect(results.at(-1)!.summary).toContain('two')
  })

  it('centralu-agent-stop: guards how the calls that end a child are drawn — start, stop and delete are three cards of Centralu’s, the last two naming the session the model gave, and each ends ok', async () => {
    const { events } = await replay('centralu-agent-stop')
    expect(calls(events).map((c) => c.centralu?.label)).toEqual([undefined, undefined, undefined])
    const [start, stop, del] = calls(events)
    expect(start!.tool).toBe('start_agent')
    expect([stop!.tool, del!.tool]).toEqual(['agent_session', 'agent_session'])
    expect(stop!.centralu?.sessionId).toBeDefined()
    expect(del!.centralu?.sessionId).toBe(stop!.centralu?.sessionId)
    const results = of(events, 'tool_result')
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results[1]!.summary).toContain('Stopped the codex session')
    expect(results[2]!.summary).toContain('to the session archive')
    expect(results[0]!.summary).toContain('is working on it')
    expect(of(events, 'turn_complete')).toHaveLength(1)
  })

  it('centralu-start-elsewhere: guards what a refusal looks like — a start into another project is a failed result that says to mail the Assistant, and the turn goes on', async () => {
    const { events } = await replay('centralu-start-elsewhere')
    expect(calls(events)).toMatchObject([{ tool: 'sessions' }])
    const [result] = of(events, 'tool_result')
    expect(result!.ok).toBe(false)
    expect(result!.summary).toContain('is not your project, and you start sessions only in your own')
    expect(result!.summary).toContain('to: "assistant"')
    expect(of(events, 'turn_complete')).toHaveLength(1)
  })

  it('centralu-agent: start_agent is one call that returns the new agent’s answer', async () => {
    const { events } = await replay('centralu-agent')
    expect(calls(events)).toMatchObject([{ tool: 'start_agent' }])
    expect(of(events, 'tool_result')).toMatchObject([{ ok: true, summary: expect.stringContaining('pong') }])
  })
})
