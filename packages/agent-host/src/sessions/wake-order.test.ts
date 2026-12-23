import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryMessage } from '../adapters/contract.js'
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
})
