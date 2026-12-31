import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import type { HostMail } from '../mail/port.js'
import type { TestHost } from '../test-host.js'
import { eventually } from '../../../../tooling/test-timing.js'

type Frame = Record<string, unknown>
type Run = { model: string | undefined; read: { uuid: string; text: string }[]; closed: boolean; say(...frames: Frame[]): void; ends(): void }
const RECEIPTS = ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1']
const cli = vi.hoisted((): { version: string; runs: Run[]; used: number | undefined; receipts: boolean } => ({ version: '2.1.282', runs: [], used: 150_000, receipts: true }))

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ uuid: string; message: { content: { text: string }[] } }>; options: { model?: string; resume?: string } }) => {
    const inbox: Frame[] = []
    let wake = () => {}
    const run: Run = {
      model: options.model,
      read: [],
      closed: false,
      say: (...frames) => {
        inbox.push(...frames)
        wake()
      },
      ends: () => {
        run.closed = true
        wake()
      },
    }
    cli.runs.push(run)
    run.say({ type: 'system', subtype: 'init', session_id: options.resume ?? `conversation-${cli.runs.length}`, claude_code_version: cli.version, capabilities: cli.receipts ? RECEIPTS : [], slash_commands: [] })
    void (async () => {
      for await (const u of prompt) run.read.push({ uuid: u.uuid, text: u.message.content.map((c) => c.text).join('') })
    })()
    return {
      async *[Symbol.asyncIterator]() {
        while (!run.closed) {
          while (inbox.length > 0) yield inbox.shift()
          await new Promise<void>((r) => (wake = r))
        }
      },
      interrupt: async () => ({ cancelled: [], still_queued: [] }),
      close: () => run.ends(),
      supportedCommands: async () => [],
      getContextUsage: async () => (cli.used === undefined ? undefined : { totalTokens: cli.used, maxTokens: 200_000 }),
    }
  },
}))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { offlineClaude } = await import('../adapters/claude/claude-cli-fake.test-helpers.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { addressOf, wireHostMail } = await import('./host-mail.test-helpers.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')
const { AgentVersionService, memoryUpdateFolder } = await import('../updates/updates.test-helpers.js')

const HELD = /still queued/

describe('a restart Centralu makes by itself while something is queued (#2986)', () => {
  let store: InstanceType<typeof Store>
  let host: TestHost
  let mail: HostMail
  let events: NormalizedEvent[]
  let versions: InstanceType<typeof AgentVersionService>
  let place: ReturnType<typeof temporaryFolder>
  let askersPlace: ReturnType<typeof temporaryFolder>
  let id: string
  let asker: string
  let asked: string
  let folder: ReturnType<typeof memoryUpdateFolder>
  let projectId: string
  let adapter: AgentAdapter
  let messages = 0
  let updatesClis: boolean

  beforeEach(async () => {
    cli.version = '2.1.282'
    updatesClis = true
    cli.runs.length = 0
    cli.used = 150_000
    cli.receipts = true
    store = new Store()
    events = []
    folder = memoryUpdateFolder()
    startHost()
    versions = new AgentVersionService({
      tools: () => [{ tool: 'claude', installedVersion: async () => cli.version }],
      sessions: host.table,
      processes: host.processes,
      notes: host.sessionSettings,
      publish: () => {},
      quietMs: 0,
      readAutoApply: () => updatesClis,
    })
    place = temporaryFolder('cc-queued-')
    askersPlace = temporaryFolder('cc-asker-')
    const start = async (project: string, cwd: string) => (await host.starts.createSession({ projectId: project, cwd, tool: 'claude', model: 'old' })).id
    asker = await start((await trustedProject(host, askersPlace.path)).id, askersPlace.path)
    projectId = (await trustedProject(host, place.path)).id
    id = await start(projectId, place.path)
    asked = mail.mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply: true }).id
    await mail.delivery.process(addressOf(id))
    await eventually(() => run().read.length === 1)
    speaks()
    await eventually(() => session().state === 'working' && session().context?.used === 150_000)
  })
  afterEach(async () => {
    versions.stop()
    mail.delivery.stop()
    await host.tenure.disposeAll()
    store.close()
    place.remove()
    askersPlace.remove()
  })

  const startHost = () => {
    adapter = offlineClaude(new ClaudeAdapter(CLAUDE_CLI))
    host = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { updateResume: folder })
    mail = wireHostMail(host, store)
  }
  const run = () => cli.runs.at(-1)!
  const session = () => host.table.listSessions().find((s) => s.id === id)!
  const speaks = (usage: Frame = { usage: { input_tokens: 150_000, output_tokens: 5 } }) => {
    const input = run().read.at(-1)!
    run().say({ type: 'assistant', parent_tool_use_id: null, user_message_uuid: input.uuid, message: { id: `m${++messages}`, role: 'assistant', content: [{ type: 'text', text: 'on it' }], ...usage } })
  }
  const ends = (input = run().read.at(-1)!) =>
    run().say({ type: 'result', subtype: 'success', is_error: false, result: '', user_message_uuids: [input.uuid], modelUsage: {}, total_cost_usd: 0 })
  const trustGiven = () => {
    store.settings.setAppSetting(`launch_settings:${id}`, 'other settings')
    return host.projects.registry.setProjectTrusted(projectId, true)
  }
  const said = () => events.filter((e) => e.sessionId === id).flatMap((e) => (e.type === 'error' ? [e.error.message] : e.type === 'notice' ? [e.text] : [])).filter((t) => HELD.test(t))
  const owes = () => store.mailbox.replies.owedBy(addressOf(id)).map((r) => r.messageId)

  const turnRuns = () => {
    speaks()
    ends()
  }
  const reads = (words: string) => eventually(() => run().read.at(-1)?.text.includes(words))
  const compacts = () => {
    speaks()
    run().say({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 150_000 } })
    ends()
  }
  const intact = () => {
    expect(said()).toEqual([])
    expect(owes()).toEqual([asked])
    expect(session().state).not.toBe('error')
  }

  it('a held model change waits for the compaction sent at the end of the turn, and is applied before the next step', async () => {
    expect((await host.sessionSettings.updateSettings(id, { model: 'new' })).applied).toBe('after_turn')
    host.context.compact(id, undefined, 'go on with step 3')
    const before = cli.runs.length
    ends()
    await eventually(() => run().read.at(-1)?.text.includes('/compact') || cli.runs.length > before)
    expect(cli.runs).toHaveLength(before)
    intact()
    compacts()
    await eventually(() => cli.runs.length === before + 1)
    expect(run().model).toBe('new')
    await reads('go on with step 3')
    intact()
  })

  const compactionWaitsForASize = async () => {
    ends()
    await eventually(() => session().state === 'waiting_input')
    cli.used = undefined
    await host.inputs.send(id, 'one more thing')
    await reads('one more thing')
    speaks({})
    await eventually(() => session().state === 'working')
    host.context.compact(id)
  }

  it('a held model change waits for a compaction that is asked for and still waits for the size of the conversation', async () => {
    await compactionWaitsForASize()
    await host.sessionSettings.updateSettings(id, { model: 'new' })
    const before = cli.runs.length
    ends()
    await eventually(() => session().state === 'waiting_input')
    await new Promise(setImmediate)
    expect(cli.runs).toHaveLength(before)
    cli.used = 150_000
    host.events.onEvent({ type: 'context_update', sessionId: id, used: 150_000, window: 200_000, exactness: 'exact' })
    await reads('/compact')
    compacts()
    await eventually(() => cli.runs.length === before + 1)
    expect(run().model).toBe('new')
    intact()
  })

  it('a model change made at rest waits for a compaction that is asked for, and is applied when it comes to nothing', async () => {
    await compactionWaitsForASize()
    ends()
    await eventually(() => session().state === 'waiting_input')
    const before = cli.runs.length
    expect((await host.sessionSettings.updateSettings(id, { model: 'new' })).applied).not.toBe('restarted')
    expect(cli.runs).toHaveLength(before)
    host.events.onEvent({ type: 'context_update', sessionId: id, used: 50_000, window: 200_000, exactness: 'exact' })
    await eventually(() => cli.runs.length === before + 1)
    intact()
  })

  it('a held model change waits for a message the CLI still holds', async () => {
    await host.sessionSettings.updateSettings(id, { model: 'new' })
    const first = run().read.at(-1)!
    await host.inputs.send(id, 'and the docs')
    await reads('and the docs')
    const before = cli.runs.length
    ends(first)
    await eventually(() => events.some((e) => e.type === 'turn_complete' && e.sessionId === id))
    turnRuns()
    await eventually(() => cli.runs.length === before + 1)
    expect(run().model).toBe('new')
    expect(events.filter((e) => e.type === 'turn_complete' && e.sessionId === id)).toHaveLength(2)
    expect(said()).toEqual([])
  })

  it('a move to a newer CLI waits for a compaction that is asked for and not sent yet', async () => {
    updatesClis = false
    versions.observe({ type: 'prefs_changed' })
    await compactionWaitsForASize()
    ends()
    await eventually(() => session().state === 'waiting_input')
    cli.version = '2.1.290'
    await versions.check(true)
    const before = cli.runs.length
    expect((await versions.applyNow()).busy).toContain(id)
    expect(cli.runs.slice(before).map((r) => r.model)).toEqual(['old'])
    intact()
  })

  it('a next step the person’s Stop kept back is told to the agent in the new process', async () => {
    await host.sessionSettings.updateSettings(id, { model: 'new' })
    host.context.compact(id, undefined, 'go on with step 3')
    const before = cli.runs.length
    host.inputs.interrupt(id)
    run().say({ type: 'result', subtype: 'error_during_execution', is_error: true, user_message_uuids: [run().read.at(-1)!.uuid], modelUsage: {} })
    await eventually(() => cli.runs.length === before + 1)
    await reads('go on with step 3')
    expect(said()).toEqual([])
  })

  it('trust given to the project does not wait: a compaction Centralu had not handed over yet is no message to resend, the ask stays open and the session has not failed', async () => {
    await trustGiven()
    host.context.compact(id)
    const before = cli.runs.length
    ends()
    await eventually(() => cli.runs.length === before + 1)
    expect(said()).toEqual([])
    expect(owes()).toEqual([asked])
    expect(session().state).not.toBe('error')
    expect(session().interruption ?? null).toBeNull()
  })

  it('trust given to the project hands back a message the CLI had taken and not answered, in the same notice, and not the one its turn answered', async () => {
    await trustGiven()
    const first = run().read.at(-1)!
    await host.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    await reads('and the docs')
    host.context.compact(id)
    const before = cli.runs.length
    ends(first)
    await eventually(() => cli.runs.length === before + 1)
    await eventually(() => said().length === 1)
    expect(events.flatMap((e) => (e.type === 'notice' && e.sessionId === id && e.undelivered ? [e.undelivered] : []))).toEqual([['and the docs']])
    expect(session()).toMatchObject({ interruption: { reason: 'interrupted', undelivered: true } })
    expect(store.sessions.listSessions().find((s) => s.id === id)?.interruption).toMatchObject({ undelivered: true })
  })

  it('a message the CLI took in the middle of a turn still holds a restart when the CLI names no input in its results', async () => {
    cli.receipts = false
    await host.processes.restartSession(id)
    await host.inputs.send(id, 'first')
    await reads('first')
    const unnamed = () => {
      run().say({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${++messages}`, role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
      run().say({ type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: {}, total_cost_usd: 0 })
    }
    await host.inputs.send(id, 'second')
    await reads('second')
    await host.sessionSettings.updateSettings(id, { model: 'new' })
    const before = cli.runs.length
    const ended = () => events.filter((e) => e.type === 'turn_complete' && e.sessionId === id).length
    const turns = ended()
    unnamed()
    await eventually(() => ended() === turns + 1)
    await new Promise(setImmediate)
    expect(cli.runs).toHaveLength(before)
    unnamed()
    await eventually(() => cli.runs.length === before + 1)
    expect(run().model).toBe('new')
    expect(said()).toEqual([])
  })

  describe('the turn it cuts had not begun (#3155)', () => {
    const person = async (words: string) => {
      await host.inputs.send(id, words, undefined, { fromPerson: true })
      return (await eventually(() => run().read.find((x) => x.text.includes(words))))!
    }
    const restsOnCliWithReceipts = async () => {
      run().say({ type: 'system', subtype: 'init', claude_code_version: '2.1.296', capabilities: RECEIPTS, slash_commands: [] })
      ends()
      await eventually(() => session().state === 'waiting_input')
    }
    const nextHost = async (update: boolean) => {
      mail.delivery.stop()
      if (update) host.tenure.stopForUpdate()
      await host.tenure.disposeAll()
      startHost()
    }
    const givenBack = () => events.flatMap((e) => (e.type === 'notice' && e.sessionId === id && e.undelivered ? [e.undelivered] : []))
    const LOST = { interruption: { reason: 'interrupted', undelivered: true } }

    it.each([['an update', true], ['a quit', false]])('%s hands the message back and leaves the session at rest, with no turn to continue', async (_how, update) => {
      await restsOnCliWithReceipts()
      await person('and the docs')
      expect(session().state).toBe('working')
      await nextHost(update)
      expect(folder.turns()).toBeNull()
      expect(host.tenure.updateContinued()).toEqual([])
      expect(session()).toMatchObject({ state: 'waiting_input', ...LOST })
      expect(givenBack()).toEqual([['and the docs']])
    })

    const hears = async (heard: (e: NormalizedEvent) => boolean, say: () => void) => {
      const from = events.length
      say()
      await eventually(() => events.slice(from).some((e) => e.sessionId === id && heard(e)))
    }
    const spoken = (e: NormalizedEvent) => e.type === 'message_delta'
    const begins: Record<string, () => Promise<void>> = {
      'the agent has begun the person’s message': async () => {
        await person('first')
        await hears(spoken, speaks)
      },
      'the CLI runs a turn of its own before the message': async () => {
        await person('first')
        await hears(spoken, () => run().say({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${++messages}`, role: 'assistant', content: [{ type: 'text', text: 'a schedule fired' }] } }))
      },
      'a mail started it': async () => {
        const before = run().read.length
        mail.mailbox.send(addressOf(asker), { to: addressOf(id), text: 'one more ask', needsReply: true })
        await mail.delivery.process(addressOf(id))
        await eventually(() => run().read.length === before + 1)
      },
    }
    it.each(['first shown', 'from before a turn ended'])('hands the message back also when a card of Centralu stood at rest as it came: %s (#3305)', async (which) => {
      const asks = () => void host.cards.hostCards.askHost(id, { kind: 'other', raw: 'One asks Two' }, undefined, { requestId: 'xp-1' })
      if (which !== 'first shown') asks()
      run().say({ type: 'system', subtype: 'init', claude_code_version: '2.1.296', capabilities: RECEIPTS, slash_commands: [] })
      const turnEnd = events.length
      ends()
      await eventually(() => events.slice(turnEnd).some((e) => e.sessionId === id && e.type === 'turn_complete'))
      if (which === 'first shown') asks()
      expect(session()).toMatchObject({ state: 'waiting_input', pendingApproval: { requestId: 'xp-1' } })
      await person('and the docs')
      await nextHost(true)
      expect(folder.turns()).toEqual([])
      expect(givenBack()).toEqual([['and the docs']])
    })

    it('hands the message back also when a /goal the CLI does not offer came before it (#3305)', async () => {
      await restsOnCliWithReceipts()
      await host.inputs.send(id, '/goal ship it', undefined, { fromPerson: true })
      await person('and the docs')
      await nextHost(true)
      expect(folder.turns()).toBeNull()
      expect(givenBack()).toEqual([['and the docs']])
    })

    describe('of a CLI that tells neither what it began nor what it answers', () => {
      beforeEach(async () => {
        ends()
        await eventually(() => session().state === 'waiting_input')
        cli.version = '2.1.263'
        cli.receipts = false
        await host.processes.restartSession(id)
        await host.inputs.send(id, 'first', undefined, { fromPerson: true })
        await eventually(() => run().read.some((x) => x.text.includes('first')))
      })

      it('a crash does not hand back the message it ran (#3305)', async () => {
        await hears(spoken, () => run().say({ type: 'assistant', parent_tool_use_id: null, message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'on it' }] } }))
        await hears((e) => e.type === 'error' && e.error.code === 'adapter_crashed', () => run().ends())
        expect(givenBack()).toEqual([])
      })

      it('a message a sign-in refresh failed goes back at a close (#3305)', async () => {
        await hears((e) => e.type === 'notice' && e.label === 'sign-in refresh', () =>
          run().say({ type: 'result', subtype: 'success', is_error: true, result: 'Another Claude Code process is refreshing the sign-in', modelUsage: {}, total_cost_usd: 0 }))
        await nextHost(true)
        expect(folder.turns()).toBeNull()
        expect(givenBack()).toEqual([['first']])
      })
    })

    it.each(Object.keys(begins))('an update still continues the turn when %s, and a message queued behind it is handed back', async (how) => {
      await restsOnCliWithReceipts()
      await begins[how]!()
      await person('second')
      const runs = cli.runs.length
      await nextHost(true)
      expect(folder.turns()).toMatchObject([{ id }])
      expect(session().interruption).toMatchObject(LOST.interruption)
      await eventually(() => cli.runs.slice(runs).some((r) => r.read.some((x) => x.text.includes('was updated while your turn was running'))))
    })
  })
})
