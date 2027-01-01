import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { NormalizedEvent } from '@cc/protocol'
import { openCodeProfile } from '../opencode/index.js'
import { grokProfile } from '../grok/index.js'
import { AcpAdapter } from './adapter.js'
import type { AcpProfile } from './profile.js'
import { callLine, callOrder, loadRecording, of, replaySpawner, temporaryFolder } from '../frames/replay.test-helpers.js'
import { drive, scenariosFor } from '../frames/scenarios.test-helpers.js'
import { SHARED_PROMPT } from '../contract/system-prompt.js'

const RECORDINGS = fileURLToPath(new URL('./recordings/', import.meta.url))

class ReplayAdapter extends AcpAdapter {
  readonly tool = 'replay'
}

const PROFILES: Record<string, (version: () => Promise<string>) => AcpProfile> = { opencode: (version) => openCodeProfile({ version }), grok: (version) => grokProfile({ version }) }

type Recorded = {
  streamedLines?: [number, number]
  textInRules?: true
  centraluMailCalls?: string[]
}
const RECORDED: Record<string, Recorded> = {
  opencode: {},
  grok: {
    streamedLines: [5001, 6000],
    textInRules: true,
    centraluMailCalls: ['search_tool', 'mail', 'sessions', 'mail'],
  },
}

const streamedOf = (events: NormalizedEvent[], callId: string) =>
  of(events, 'tool_output_delta')
    .filter((d) => d.callId === callId)
    .map((d) => d.text)
    .join('')

const profile = (dir: string, version: string): AcpProfile => {
  const tool = Object.keys(PROFILES).find((t) => dir.startsWith(`${t}-`))
  if (!tool) throw new Error(`no profile for the recordings in ${dir}`)
  const installedVersion = async () => version
  return { ...PROFILES[tool]!(installedVersion), launch: async () => ({ command: 'agent', args: ['acp'] }), installedVersion }
}

const NOT_ENDED_BY_GROK = ['interrupt-tool', 'message-stopped', 'subagent-stopped']
const LISTS_FOLDERS = new Set(['history'])

async function replay(dir: string, name: string, cwd?: string): Promise<{ events: NormalizedEvent[]; problems: string[]; left: number; sent: Record<string, unknown>[]; adapter: AcpAdapter }> {
  const recording = loadRecording(join(RECORDINGS, dir, `${name}.jsonl`))
  const tool = dir.replace(/-[^-]*$/, '')
  const scenario = scenariosFor(tool).find((s) => s.name === name)!
  const { spawn: replayed, state, peers } = replaySpawner(recording)
  const sent: Record<string, unknown>[] = []
  const spawn = (spec: Parameters<typeof replayed>[0]) => {
    const peer = replayed(spec)
    let buffer = ''
    peer.stdin.on('data', (d: Buffer) => {
      buffer += String(d)
      for (let n = buffer.indexOf('\n'); n >= 0; n = buffer.indexOf('\n')) {
        if (buffer.slice(0, n).trim()) sent.push(JSON.parse(buffer.slice(0, n)) as Record<string, unknown>)
        buffer = buffer.slice(n + 1)
      }
    })
    return peer
  }
  const adapter = new ReplayAdapter(profile(dir, String(recording.header.version)), spawn, 60_000)
  const seed = (files: Record<string, string | Buffer>) => {
    for (const [file, content] of Object.entries(files)) if (cwd) writeFileSync(join(cwd, file), content)
  }
  const folder = cwd ?? (LISTS_FOLDERS.has(name) ? '<cwd>' : '/work')
  const events = await drive(adapter, scenario, folder, `replay-${name}`, 0, () => peers.at(-1)?.kill('SIGKILL'), { tool, session: { centraluBridge: { url: 'ws://127.0.0.1:0', token: 'replay' } }, replay: state, seed })
  return { events, problems: state.problems, left: state.left(), sent, adapter }
}

for (const dir of readdirSync(RECORDINGS)) {
  const tool = dir.replace(/-[^-]*$/, '')
  const recorded = RECORDED[tool] ?? {}
  const names = readdirSync(join(RECORDINGS, dir))
    .map((f) => f.replace(/\.jsonl$/, ''))
    .filter((n) => scenariosFor(tool).some((s) => s.name === n))
  describe(`replaying ${dir}`, () => {
    for (const name of names) {
      it(`${name}: sends what it sent to the real agent, and uses every recorded frame`, async () => {
        const r = await replay(dir, name)
        expect(r.problems).toEqual([])
        expect(r.left).toBe(0)
        expect(callOrder(r.events)).toEqual(tool === 'grok' && NOT_ENDED_BY_GROK.includes(name) ? ['call-1: 0 results'] : [])
      })
    }

    if (names.includes('basic') && dir.startsWith('opencode-')) {
      it('basic: the model menu lists the models the session offered, in its order and words', async () => {
        const recording = loadRecording(join(RECORDINGS, dir, 'basic.jsonl'))
        const opened = recording.frames.find((f) => f.dir === 'in' && (f.msg?.result as { configOptions?: unknown } | undefined)?.configOptions)
        const select = (opened?.msg?.result as { configOptions: { id: string; options: { value: string; name: string }[] }[] }).configOptions.find((c) => c.id === 'model')!
        const { adapter } = await replay(dir, 'basic')
        const models = await adapter.listModels!()
        expect(models.map((m) => [m.id, m.label])).toEqual(select.options.map((o) => [o.value, o.name]))
      })
    }

    if (names.includes('default-again')) {
      it('default-again: the agent reopens the conversation on the pick, and is put back on what its new session opened with', async () => {
        const recording = loadRecording(join(RECORDINGS, dir, 'default-again.jsonl'))
        const offered = recording.frames.flatMap((f) => {
          const options = (f.dir === 'in' ? (f.msg?.result as { configOptions?: { id: string; currentValue: string }[] } | undefined)?.configOptions : undefined) ?? []
          return options.length > 0 ? [options.filter((o) => o.id !== 'mode').map((o) => o.currentValue)] : []
        })
        const [standard, , pick, reopened, again] = offered
        expect(reopened).toEqual(pick)
        expect(again).toEqual(standard)
        const { sent } = await replay(dir, 'default-again')
        const last = sent.filter((m) => m.method === 'session/set_config_option').at(-1)
        expect((last?.params as { value: string }).value).toBe(standard![0])
      })
    }

    if (names.includes('effort-again')) {
      it('effort-again: the effort of the running model goes back to what the agent gave that model first', async () => {
        const efforts = loadRecording(join(RECORDINGS, dir, 'effort-again.jsonl')).frames.flatMap((f) => {
          const options = (f.dir === 'in' ? (f.msg?.result as { configOptions?: { id: string; currentValue: string }[] } | undefined)?.configOptions : undefined) ?? []
          return options.some((o) => o.id === 'model' && o.currentValue === 'scripted/other') ? options.flatMap((o) => (o.id === 'effort' ? [o.currentValue] : [])) : []
        })
        expect(efforts).toEqual(['default', 'high', 'high', 'default'])
        const { sent, problems, left } = await replay(dir, 'effort-again')
        expect({ problems, left }).toEqual({ problems: [], left: 0 })
        const models = sent.flatMap((m) => (m.method === 'session/set_config_option' && (m.params as { configId: string }).configId === 'model' ? [(m.params as { value: string }).value] : []))
        expect(models).toEqual([models[0], models[0], expect.not.stringMatching(models[0]!), models[0]])
      })
    }

    if (names.includes('repo-rules-trusted') && names.includes('repo-rules-untrusted')) {
      it("repo-rules: the project's AGENTS.md is followed in a trusted project and not in another", async () => {
        const said = async (name: string) => of((await replay(dir, name)).events, 'message_delta').map((e) => e.text).join('')
        expect(await said('repo-rules-trusted')).toMatch(/^PELICAN-7/)
        expect(await said('repo-rules-untrusted')).not.toContain('PELICAN-7')
      })
    }

    if (names.includes('system-rules')) {
      it("system-rules: the session's own text goes in the system prompt, and the model follows it", async () => {
        const { events, sent } = await replay(dir, 'system-rules')
        const created = sent.find((f) => f.method === 'session/new') as { params: { _meta?: { rules?: string } } }
        expect(created.params._meta?.rules).toContain('HERON-4')
        expect(of(events, 'message_delta').map((e) => e.text).join('')).toMatch(/^HERON-4/)
      })
    }

    const shown = async (name: string) => of((await replay(dir, name)).events, 'tool_call').map((c) => [`${c.summary.tool}: ${c.summary.title}`, c.summary.paths])
    if (names.includes('basic') && names.includes('tool-error')) {
      it('basic, tool-error: the row of a file call names its file (#3499)', async () => {
        const at = (file: string) => (tool === 'grok' && file === 'missing-file.txt' ? file : `<cwd>/${file}`)
        expect(await shown('basic')).toEqual([[`Edit: ${at('probe.txt')}`, [at('probe.txt')]]])
        expect((await shown('tool-error')).at(-1)).toEqual([`Read: ${at('missing-file.txt')}`, [at('missing-file.txt')]])
      })
    }

    if (names.includes('search')) {
      it('search: a search is named by its pattern, a read of a folder by the folder', async () => {
        expect(await shown('search')).toEqual([['Grep: plover', []], ['Grep: *.txt', []], ['Read: <cwd>', ['<cwd>']]])
      })
    }

    if (names.includes('files')) {
      it('files: a file is marked after the edit that wrote it ended ok, never before (#843)', async () => {
        const { events } = await replay(dir, 'files')
        const touched = events.map((e, i) => ({ e, i })).filter((x) => x.e.type === 'files_touched')
        expect(touched.length).toBeGreaterThan(0)
        for (const { i } of touched) {
          const before = events[i - 1]
          expect(before?.type === 'tool_result' && before.ok).toBe(true)
        }
      })
    }

    if (names.includes('die')) {
      it('die: a process that dies mid-turn is a crash the sessions module hears', async () => {
        const { events } = await replay(dir, 'die')
        expect(of(events, 'error').map((e) => e.error.code)).toEqual(['adapter_crashed'])
      })
    }

    if (names.includes('resume')) {
      it('resume: a new process loads the conversation, and the replayed history is not taken for the new turn', async () => {
        const { events } = await replay(dir, 'resume')
        const reopened = events.findIndex((e, i) => i > 0 && e.type === 'agent_version')
        const before = events.slice(reopened).findIndex((e) => e.type === 'state_change' && e.state === 'working')
        expect(of(events.slice(reopened, reopened + before), 'message_delta')).toEqual([])
        expect(of(events, 'turn_complete')).toHaveLength(2)
      })
    }

    if (names.includes('history')) {
      it('history: the list and the read are each a process of their own after the session ended, the list asked for its folder alone', async () => {
        const { sent } = await replay(dir, 'history')
        const methods = sent.flatMap((m) => (typeof m.method === 'string' ? [m.method] : []))
        const lookups = methods.slice(methods.indexOf('session/close') + 1)
        expect(lookups).toEqual(['initialize', ...Array<string>(tool === 'opencode' ? 2 : 1).fill('session/list'), 'initialize', 'session/load'])
        expect(sent.find((m) => m.method === 'session/list')?.params).toEqual({ cwd: '<cwd>' })
        expect(sent.filter((m) => m.method === 'session/load').map((m) => m.params)).toEqual([{ cwd: '<cwd>', mcpServers: [], sessionId: 'ses-1' }])
      })
    }

    if (names.includes('resume') && dir.startsWith('opencode-')) {
      it('resume, priced: the turn after the restart reports what it added to the total kept beside the session', async () => {
        const recording = loadRecording(join(RECORDINGS, dir, 'resume.jsonl'))
        const totals = [0.0123, 0.0311]
        let priced = 0
        for (const f of recording.frames) {
          const update = (f.msg as { params?: { update?: { sessionUpdate?: string; cost?: { amount: number } } } } | undefined)?.params?.update
          if (update?.sessionUpdate === 'usage_update' && update.cost) update.cost.amount = totals[priced++]!
        }
        expect(priced).toBe(2)
        let kept: number | null = null
        class Kept extends ReplayAdapter {
          override createSession(opts: Parameters<AcpAdapter['createSession']>[0], emit: Parameters<AcpAdapter['createSession']>[1]) {
            return super.createSession({ ...opts, runningCost: { last: opts.resumeExternalId ? kept : null, keep: (t) => (kept = t) } }, emit)
          }
        }
        const { spawn, state, peers } = replaySpawner(recording)
        const adapter = new Kept(profile(dir, String(recording.header.version)), spawn, 60_000)
        const scenario = scenariosFor(dir.replace(/-[^-]*$/, '')).find((s) => s.name === 'resume')!
        const events = await drive(adapter, scenario, '/work', 'replay-resume', 0, () => peers.at(-1)?.kill('SIGKILL'), { replay: state })
        expect(state.problems).toEqual([])
        expect(state.spawned).toBe(2)
        expect(of(events, 'usage_update').map((e) => e.tokens.costUsd)).toEqual([expect.closeTo(0.0123, 6), expect.closeTo(0.0188, 6)])
        expect(kept).toBeCloseTo(0.0311, 6)
      })
    }

    if (names.includes('compact')) {
      it("compact: Centralu's /compact leaves one manual compaction marker", async () => {
        const { events } = await replay(dir, 'compact')
        expect(of(events, 'compaction')).toMatchObject([{ type: 'compaction', sessionId: 'replay-compact', failed: false, trigger: 'manual' }])
        expect(of(events, 'turn_complete')).toHaveLength(3)
      })
    }

    if (names.includes('message-joins')) {
      it('message-joins: a message sent while a command runs is answered in that turn, whose tokens count once', async () => {
        const { events, sent } = await replay(dir, 'message-joins')
        expect(sent.filter((m) => m.method === 'session/prompt' || m.method === '_session/steering')).toHaveLength(3)
        expect(events.flatMap((e) => (e.type === 'message_delta' ? [e.text] : e.type === 'turn_complete' ? ['end'] : e.type === 'error' ? ['error'] : []))).toEqual(['joined', 'end', 'ok', 'end'])
        expect(of(events, 'usage_update').at(-1)?.tokens.inputTokens).toBe(3_000)
      })

      it('message-stopped: a Stop right after such a message ends the turn once, and the next message is a turn of its own', async () => {
        const { events } = await replay(dir, 'message-stopped')
        expect(events.flatMap((e) => (e.type === 'message_delta' ? [e.text] : e.type === 'turn_complete' ? ['end'] : e.type === 'error' ? ['error'] : e.type === 'state_change' ? [e.reason ?? e.state] : []))).toEqual(['working', 'interrupted', 'working', 'ok', 'end'])
      })
    }

    if (names.includes('subagents')) {
      const stepsOf = (events: readonly NormalizedEvent[]) => {
        const calls = of(events, 'tool_call').map((e) => e.callId)
        return of(events, 'subagent_event').map((e) => [calls.indexOf(e.parentCallId), e.step.type === 'tool_call' ? `$ ${e.step.summary.title}` : e.step.type === 'tool_result' ? e.step.ok : e.step.text])
      }

      it('subagents: each of two at once has its command and its answer under its own call', async () => {
        const { events } = await replay(dir, 'subagents')
        const steps = stepsOf(events)
        expect(of(events, 'tool_call').map((e) => `${e.summary.tool} ${e.summary.title}`)).toEqual(['Agent command 1', 'Agent command 2'])
        for (const [n, ms] of [1200, 600].entries()) expect(steps.filter(([call]) => call === n)).toEqual([[n, `$ node -e "setTimeout(() => console.log(${n + 1}), ${ms})"`], [n, true], [n, 'done']])
      })

      it("subagent-stopped: a Stop ends the turn, and the next message is a turn of its own", async () => {
        const { events } = await replay(dir, 'subagent-stopped')
        expect(stepsOf(events)).toEqual([[0, '$ node -e "setTimeout(() => console.log(1), 20000)"']])
        expect(events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : []))).toEqual(['working', 'interrupted', 'working', 'end'])
      })
    }

    if (names.includes('background-work')) {
      it('background-work: each stays listed until it ends, a command stopped from its row and the card of a sub-agent open until its report', async () => {
        const { events } = await replay(dir, 'background-work')
        const lists = of(events, 'background_tasks')
        expect(lists.map((e) => e.live.map((t) => t.kind)).filter((l) => l.length === 4)).toHaveLength(1)
        expect(lists.flatMap((e) => e.ended ?? []).map((t) => `${t.kind} ${t.description}: ${t.status}`).sort()).toEqual(['agent a sub-agent: completed', 'mcp a monitor: completed', 'other Scheduled prompt, every 1 hour: completed', 'shell a long command: stopped'])
        const agent = of(events, 'tool_call').find((e) => e.summary.tool === 'Agent')?.callId
        expect(events.slice(0, events.findIndex((e) => e.type === 'tool_result' && e.callId === agent)).filter((e) => e.type === 'turn_complete').length).toBeGreaterThan(0)
        expect(of(events, 'tool_result').find((e) => e.callId === agent)).toMatchObject({ ok: true, summary: 'done' })
      })
    }

    if (names.includes('goal')) {
      const goalsOf = async (name: string) => {
        const { events, sent } = await replay(dir, name)
        const seen = events.flatMap((e) => (e.type === 'goal' ? [e.goal ? `${e.goal.status} ${e.goal.iterations ?? 0}` : 'gone'] : e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : e.type === 'background_tasks' ? ['listed'] : []))
        return { seen: seen.filter((x, i) => x !== seen[i - 1]), prompts: sent.filter((m) => m.method === 'session/prompt').length }
      }

      it('goal: its rounds count up within one turn, which takes a message, until it is done', async () => {
        expect(await goalsOf('goal')).toEqual({ seen: ['working', 'active 0', 'active 1', 'active 2', 'gone', 'end'], prompts: 2 })
      })

      it('goal-stopped: a Stop pauses it, it goes on when resumed, and is gone once cleared', async () => {
        const round = ['working', 'active 0', 'paused 0', 'interrupted']
        expect((await goalsOf('goal-stopped')).seen).toEqual([...round, ...round, 'working', 'gone', 'end'])
      })

      it('goal-reopened: the conversation opened again shows it paused', async () => {
        const { events } = await replay(dir, 'goal-reopened')
        const before = events.findLastIndex((e) => e.type === 'state_change' && e.state === 'working')
        expect(of(events.slice(0, before), 'goal').slice(-2)).toMatchObject([{ goal: { status: 'paused', tokensUsed: 0 } }, { goal: { status: 'paused', tokensUsed: 672 } }])
      })

      it('goal-circles: a turn Grok ends as going in circles leaves it active', async () => {
        expect((await goalsOf('goal-circles')).seen.slice(0, 3)).toEqual(['working', 'active 0', 'end'])
      })
    }

    if (names.includes('pictures')) {
      it("pictures: a file's and a server's pictures are shown under their call, and one printed as text stays text", async () => {
        const folder = temporaryFolder('acp-pictures-')
        try {
          const { events } = await replay(dir, 'pictures', folder.path)
          const shown = events.flatMap((e) => (e.type === 'tool_result' ? [e.output?.split('\n')[0] ?? ''] : e.type === 'message_image' ? [`${e.mime} ${Buffer.from(e.data, 'base64').length}${e.note ?? ''}`] : []))
          expect(shown).toEqual([tool === 'grok' ? '' : 'Image read successfully: picture.png [image/png]', 'image/png 896', 'two pictures', 'image/png 899', 'image/png 902', 'the file says'])
        } finally {
          folder.remove()
        }
      })
    }

    if (names.includes('context')) {
      it('context: each answer gives the size in the window of the model that gave it, and each compaction has its line, the conversation opened again repeating neither', async () => {
        const { events } = await replay(dir, 'context')
        const seen = events.flatMap((e) => (e.type === 'context_update' ? [`${e.used} of ${e.window}`] : e.type === 'compaction' ? [`${e.trigger}, ${e.failed ? 'failed' : 'done'}`] : []))
        expect(seen).toEqual(['1020 of 100000', '1020 of 200000', '30020 of 100000', 'auto, done', '3020 of 100000', 'manual, done', '3020 of 100000'])
      })
    }

    for (const name of names.filter((n) => tool === 'grok' && ['files', 'pictures', 'own-turn-agent', 'own-turn-command'].includes(n))) {
      it(`${name}: the tokens of its answers add up to what the agent says of the turns`, async () => {
        const said = z.object({ params: z.object({ sessionId: z.literal('ses-1'), update: z.object({ sessionUpdate: z.literal('turn_completed'), usage: z.object({ totalTokens: z.number() }) }) }) })
        const turns = loadRecording(join(RECORDINGS, dir, `${name}.jsonl`)).frames.flatMap((f) => said.safeParse(f.msg).data?.params.update.usage.totalTokens ?? [])
        const answers = of((await replay(dir, name)).events, 'usage_update').flatMap((e) => (e.request && e.request.agent === undefined ? [e.request] : []))
        expect(turns.length).toBeGreaterThan(0)
        const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0)
        expect(sum(answers.map((r) => r.inputTokens + r.cacheReadTokens + (r.cacheCreationTokens ?? 0) + (r.outputTokens ?? 0)))).toBe(sum(turns))
      })
    }

    for (const name of names.filter((n) => n === 'own-turn-agent' || n === 'own-turn-command')) {
      it(`${name}: what the agent begins itself is a turn of its own, with its own message, and every command it asks for runs`, async () => {
        const { events, sent } = await replay(dir, name)
        const turns = events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.state] : []))
        expect(turns).toEqual(['working', 'end', 'working', 'end'])
        const said = of(events, 'message_delta')
        expect(said.map((e) => e.text)).toEqual(['started', 'done'])
        expect(new Set(said.map((e) => e.messageId)).size).toBe(2)
        const answers = sent.flatMap((m) => (m.method === undefined ? [m.result] : []))
        expect(answers).toEqual(Array(tool === 'opencode' ? 0 : name === 'own-turn-agent' ? 3 : 2).fill({ outcome: { outcome: 'selected', optionId: 'allow-once' } }))
      })
    }

    if (names.includes('own-turn-stopped')) {
      it('own-turn-stopped: a Stop ends the turn the agent began itself and its command, not the sub-agent beside it, and the next message is a turn of its own', async () => {
        const { events, sent } = await replay(dir, 'own-turn-stopped')
        const seen = events.flatMap((e) =>
          e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : e.type === 'message_delta' ? [e.text] : e.type === 'background_tasks' ? (e.ended ?? []).map((t) => `${t.description}: ${t.status}`) : [],
        )
        expect(seen).toEqual(['working', 'started', 'end', 'working', 'the first: completed', 'interrupted', 'working', 'the second: completed', 'done', 'end', 'working', 'ok', 'end'])
        expect(sent.filter((m) => JSON.stringify(m).includes('/centralu-stop'))).toHaveLength(1)
        const stopped = of(events, 'tool_call').find((c) => c.summary.tool === 'Bash')!
        expect(of(events, 'tool_result').find((r) => r.callId === stopped.callId)?.ok).toBe(false)
      })
    }

    if (names.includes('tool-error')) {
      it('tool-error: a read of a missing file ends not ok with the tool’s words, a command’s stderr is its output, and the turn goes on to its end', async () => {
        const { events } = await replay(dir, 'tool-error')
        const reads = of(events, 'tool_call').filter((c) => c.summary.tool === 'Read')
        expect(reads).toHaveLength(1)
        expect(of(events, 'tool_result').find((r) => r.callId === reads[0]!.callId)).toMatchObject({ ok: false, summary: expect.stringContaining('missing-file.txt') })
        expect(streamedOf(events, reads[0]!.callId)).toBe('')
        const commands = of(events, 'tool_call').filter((c) => c.summary.tool === 'Bash')
        const okOf = (i: number) => of(events, 'tool_result').find((r) => r.callId === commands[i]!.callId)?.ok
        expect(commands.map((_c, i) => okOf(i))).toEqual([false])
        expect(commands.map((c) => (tool === 'opencode' ? of(events, 'tool_result').find((r) => r.callId === c.callId)?.output?.split('\n')[0] : streamedOf(events, c.callId).trimEnd()))).toEqual(['boom'])
        expect(of(events, 'turn_complete')).toHaveLength(1)
        expect(of(events, 'error')).toEqual([])
      })
    }

    if (names.includes('long-output')) {
      it('long-output: a command whose output the tool cuts is one card, streamed in pieces, that keeps the tool’s own note of the cut', async () => {
        const { events } = await replay(dir, 'long-output')
        const calls = of(events, 'tool_call')
        expect(calls).toHaveLength(1)
        const [first, last] = recorded.streamedLines ?? [1, 0]
        const lines = Array.from({ length: last - first + 1 }, (_l, i) => `line ${first + i}\n`).join('')
        expect(streamedOf(events, calls[0]!.callId)).toBe(lines)
        const result = of(events, 'tool_result')[0]!
        expect(result).toMatchObject({ callId: calls[0]!.callId, ok: true })
        expect(result.output).toMatch(/output truncated|lines 1001-5000 of 6000 cut/)
        expect(result.output).toContain('line 6000')
        expect(of(events, 'turn_complete')).toHaveLength(1)
      })
    }

    if (names.includes('markdown')) {
      it('markdown: a long Markdown answer arrives whole, as the pieces the tool streamed it in, with no tool call', async () => {
        const { events } = await replay(dir, 'markdown')
        const text = of(events, 'message_delta').map((e) => e.text).join('')
        expect(text).toMatch(/^#+ \S/m)
        expect(text).toMatch(/^- \S/m)
        expect(text).toContain('```')
        expect(text).toMatch(/^\| Name \| Value \|/m)
        expect(of(events, 'tool_call')).toEqual([])
        expect(of(events, 'turn_complete')).toHaveLength(1)
      })
    }

    if (names.includes('interrupt-tool')) {
      it('interrupt-tool: a Stop while a command runs ends the turn as stopped, the command’s card where the agent says so, and the next turn runs as a new one', async () => {
        const recording = loadRecording(join(RECORDINGS, dir, 'interrupt-tool.jsonl'))
        expect(recording.frames.filter((f) => f.dir === 'out' && f.msg?.method === 'session/cancel')).toHaveLength(2)
        const { events } = await replay(dir, 'interrupt-tool')
        const call = of(events, 'tool_call')[0]!
        expect(of(events, 'tool_result').filter((r) => r.callId === call.callId)).toMatchObject(tool === 'grok' ? [] : [{ ok: false }])
        expect(of(events, 'tool_output_delta')).toEqual([])
        expect(of(events, 'state_change').filter((e) => e.state === 'waiting_input').map((e) => e.reason)).toEqual(['interrupted'])
        expect(of(events, 'turn_complete')).toHaveLength(1)
        expect(of(events, 'error')).toEqual([])
      })
    }

    if (names.includes('question-form')) {
      it('question-form: two questions on one card, each under its short name, with the choices the agent offered', async () => {
        const { events } = await replay(dir, 'question-form')
        const options = (...labels: string[]) => labels.map((label) => ({ label, description: '' }))
        expect(of(events, 'question_request').map((q) => q.questions)).toEqual([
          [
            { question: 'Which fruit?', header: 'Fruit', multiSelect: false, options: options('Apple', 'Pear') },
            { question: 'Which toppings?', header: 'Toppings', multiSelect: true, options: options('Nuts', 'Honey', 'Cream') },
          ],
        ])
        expect(of(events, 'notice')).toEqual([])
      })

      it('question-stopped: a Stop with the card open takes it away and ends the turn as stopped', async () => {
        const { events } = await replay(dir, 'question-stopped')
        expect(of(events, 'question_resolved').map((e) => e.requestId)).toEqual(of(events, 'question_request').map((e) => e.requestId))
        expect(of(events, 'tool_result').map((r) => r.ok)).toEqual([false])
        expect(of(events, 'state_change').filter((e) => e.state === 'waiting_input').map((e) => e.reason)).toEqual(['interrupted'])
      })
    }

    if (names.includes('centralu-miniapp')) {
      it("centralu-miniapp: each of Centralu's own calls has its row, the mini app's named by the mini app, and the failed one says so", async () => {
        const { events } = await replay(dir, 'centralu-miniapp')
        const ok = new Map(of(events, 'tool_result').map((r) => [r.callId, r.ok]))
        expect(of(events, 'tool_call').map((c) => [callLine(c.summary), ok.get(c.callId)])).toEqual([
          ['Mail', true],
          ['Looked for sessions: Docs', true],
          ['weather: forecast: {"city":"Paris"}', true],
          ['weather: tides: {"city":"Paris"}', false],
        ])
      })
    }

    for (const name of ['centralu-mail', 'centralu-agents'].filter((n) => names.includes(n))) {
      it(`${name}: the adapter hands the agent Centralu’s bridge as an MCP server, and each call the agent makes through it is a card of its own`, async () => {
        const { events, sent } = await replay(dir, name)
        const created = sent.find((f) => f.method === 'session/new') as { params: { mcpServers: { name: string; env: { name: string; value: string }[] }[]; _meta?: { rules?: string } } }
        expect(created.params.mcpServers.map((m) => m.name)).toEqual(['centralu'])
        const { CC_INSTRUCTIONS: onServer, ...env } = Object.fromEntries(created.params.mcpServers[0]!.env.map((e) => [e.name, e.value]))
        expect(Object.keys(env).sort()).toEqual(['CC_BRIDGE_TOKEN', 'CC_HOST_URL', 'CC_SESSION_ID'])
        const [prompt] = sent.filter((f) => f.method === 'session/prompt') as { params: { prompt: { text?: string }[] } }[]
        expect([created.params._meta?.rules, onServer]).toEqual(recorded.textInRules ? [SHARED_PROMPT, undefined] : [undefined, SHARED_PROMPT])
        expect(prompt!.params.prompt.map((p) => p.text)).not.toContain(SHARED_PROMPT)
        expect(of(events, 'approval_request')).toEqual([])
        const calls = of(events, 'tool_call')
        expect(calls.map((c) => c.summary.tool.replace(/^centralu[_-]/, ''))).toEqual(
          recorded.centraluMailCalls ?? (name === 'centralu-mail' ? ['mail', 'mail'] : ['recall', 'read_session', 'start_agent']),
        )
        const results = of(events, 'tool_result')
        expect(results.map((r) => r.ok)).toEqual(calls.map(() => true))
        const firstOwn = recorded.centraluMailCalls?.indexOf('mail') ?? 0
        expect(results[firstOwn]!.output).toContain(name === 'centralu-mail' ? 'Docs worker' : 'naming question')
        expect(of(events, 'tool_output_delta')).toEqual([])
        expect(of(events, 'turn_complete')).toHaveLength(1)
      })
    }

    if (names.includes('attachment')) {
      it('attachment: the attached picture goes in the prompt as an image block after the text, read from the session’s folder, and the turn ends', async () => {
        const folder = temporaryFolder('acp-attachment-')
        try {
          const { events, sent } = await replay(dir, 'attachment', folder.path)
          const prompt = sent.find((f) => f.method === 'session/prompt') as { params: { prompt: { type: string; text?: string; mimeType?: string; data?: string }[] } }
          expect(prompt.params.prompt).toEqual([{ type: 'text', text: 'What colour is the attached image? One word.' }, { type: 'image', mimeType: 'image/png', data: expect.stringMatching(/^iVBOR/) }])
          expect(of(events, 'turn_complete')).toHaveLength(1)
        } finally {
          folder.remove()
        }
      })
    }
  })
}
