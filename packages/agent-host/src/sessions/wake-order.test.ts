import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryMessage } from '../adapters/contract.js'
import { createRpcHandler } from '../rpc.js'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

describe('a send while the session wakes (#839)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(async () => {
    vi.useRealTimers()
    await w.dispose()
  })

  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!
  const asleep = async () => {
    const t = (await w.mgr.starts.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'ask' })).id
    handleOf(t).externalId = 'ext-t'
    handleOf(t).event({ type: 'message_delta', sessionId: t, role: 'assistant', text: 'Ready.' })
    handleOf(t).event({ type: 'error', sessionId: t, error: { code: 'adapter_crashed', message: 'the process exited', retryable: true } })
    expect(w.mgr.table.listSessions().find((s) => s.id === t)?.live).toBe(false)
    const held = { reading: false, release: (_: HistoryMessage[]) => {} }
    Object.assign(w.adapters.get('claude')!, { readExternalHistory: () => ((held.reading = true), new Promise<HistoryMessage[]>((r) => (held.release = r))) })
    return { t, held }
  }

  it('a catch-up past its bound says what it added when it lands', async () => {
    const { t, held } = await asleep()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const waking = w.mgr.processes.resumeSession(t)
    for (let i = 0; i < 50 && !held.reading; i++) await vi.advanceTimersByTimeAsync(0)
    expect(held.reading).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await waking).toMatchObject({ resumed: true })
    vi.useRealTimers()
    expect(w.events.some((e) => e.type === 'history_synced' && e.sessionId === t)).toBe(false)
    held.release([
      { role: 'assistant', text: 'Ready.' },
      { role: 'user', text: 'from the terminal' },
      { role: 'assistant', text: 'Done there.' },
    ])
    await w.until(() => w.events.some((e) => e.type === 'history_synced' && e.sessionId === t))
    expect(w.events.find((e) => e.type === 'history_synced' && e.sessionId === t)).toMatchObject({ added: 2 })
  })

  it('adds nothing read for a conversation a tool switch left meanwhile, and the new tool starts (#2999)', async () => {
    const { t, held } = await asleep()
    const waking = w.mgr.processes.resumeSession(t)
    await w.until(() => held.reading)
    await w.mgr.processes.switchTool(t, 'codex')
    const before = w.store.messages.loadMessages(t, 20)
    held.release([
      { role: 'assistant', text: 'Ready.' },
      { role: 'user', text: 'from the terminal' },
      { role: 'assistant', text: 'Done there.' },
    ])
    await waking
    expect(w.store.messages.loadMessages(t, 20)).toEqual(before)
    expect(w.events.some((e) => e.type === 'history_synced' && e.sessionId === t)).toBe(false)
    await w.mgr.inputs.send(t, 'Start here')
    expect(w.adapters.get('codex')!.handles.get(t)!.sent).toEqual(['Start here'])
  })

  it('goes in after the message that woke it, in the order they were sent', async () => {
    const { t, held } = await asleep()
    const first = w.mgr.inputs.send(t, 'first')
    await w.until(() => held.reading)
    const second = w.mgr.inputs.send(t, 'second')
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    held.release([])
    await Promise.all([first, second])
    expect(handleOf(t).sent).toEqual(['first', 'second'])
    const said = w.store.messages.loadMessages(t, 20).filter((m) => m.role === 'user').map((m) => (m.payload as { text: string }).text)
    expect(said).toEqual(['first', 'second'])
  })

  it.each([
    { what: 'answers with the message once the session is awake', fails: false, texts: ['first'] },
    { what: 'answers without it once the start has failed', fails: true, texts: [] },
  ])('a read that waits for the messages on their way $what; one that does not wait, or for another session, answers at once (#3225)', async ({ fails, texts }) => {
    const other = (await w.mgr.starts.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'ask' })).id
    const { t, held } = await asleep()
    const rpc = createRpcHandler(w.mgr, w.adapters)
    const said = async (settled?: true) => ((await rpc('messages.load', { sessionId: t, role: 'user', ...(settled ? { settled } : {}) })) as { payload: { text: string } }[]).map((m) => m.payload.text)
    if (fails) {
      const noStart = () => ((held.reading = true), new Promise((_, no) => (held.release = () => no(new Error('no start today')))))
      Object.assign(w.adapters.get('claude')!, { createSession: noStart })
    }
    const sent = w.mgr.inputs.send(t, 'first').then(() => 'sent', () => 'failed')
    await w.until(() => held.reading)
    const read = said(true)
    expect(await said()).toEqual([])
    expect(await rpc('messages.load', { sessionId: other, settled: true })).toEqual([])
    held.release([])
    expect(await read).toEqual(texts)
    expect(await sent).toBe(fails ? 'failed' : 'sent')
    expect(await said(true)).toEqual(texts)
  })
})
