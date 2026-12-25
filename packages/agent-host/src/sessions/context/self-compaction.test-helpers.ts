import { vi } from 'vitest'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { DEFAULT_AUTO_COMPACT } from '@cc/protocol'
import { inTurn, type SessionIdle } from '../../idle.js'
import { COMPACT_TEXTS, compactAnswer } from '../../tools/compact-texts.js'
import { SelfCompaction, type SelfCompactionHost } from './self-compaction.js'
import { settingThenKeep } from './then-keep.js'

export { COMPACT_TEXTS, compactAnswer }

function info(over: Partial<SessionInfo> = {}): SessionInfo {
  return { id: 's1', tool: 'claude', state: 'waiting_input', live: true, context: { used: 150_000, window: 200_000, exactness: 'exact' }, ...over } as SessionInfo
}

const promisesSettled = () => new Promise<void>((resolve) => process.nextTick(resolve))

export async function passFakeTime(ms: number): Promise<void> {
  let passed = ms === 0
  if (!passed) setTimeout(() => (passed = true), ms)
  await promisesSettled()
  while (!passed) {
    vi.advanceTimersToNextTimer()
    await promisesSettled()
  }
  vi.advanceTimersByTime(0)
  await promisesSettled()
}

export function memorySettings() {
  const m = new Map<string, string>()
  return {
    m,
    appSetting: (k: string) => m.get(k) ?? null,
    setAppSetting: (k: string, v: string) => void m.set(k, v),
    deleteAppSetting: (k: string) => void m.delete(k),
    updateAppSetting: (k: string, next: (c: string | null) => string) => void m.set(k, next(m.get(k) ?? null)),
  }
}

export function world(initial: Partial<SessionInfo> = {}, settings = memorySettings()) {
  const sessions = new Map<string, SessionInfo>([['s1', info(initial)]])
  const sent: [string, string][] = []
  const notices: [string, string][] = []
  const noticeLabels: string[] = []
  const lineLabels: string[] = []
  const thens: [string, string][] = []
  const lines: string[] = []
  const nudges: string[] = []
  const warned: [string, number][] = []
  const asksAfter: string[] = []
  const asksWithStep: boolean[] = []
  const state = { now: 1_000_000, idle: { idle: true } as SessionIdle, running: true, ready: true, setting: { ...DEFAULT_AUTO_COMPACT, idleShare: 0.3 }, failSend: false, queued: false as boolean | null, failThen: false, thenGate: null as Promise<void> | null, nudgeTaken: true as boolean, modelWindow: undefined as number | null | undefined, noCompact: false, added: null as string | null }
  const host: SelfCompactionHost = {
    texts: COMPACT_TEXTS,
    sessions: () => [...sessions.values()],
    session: (id) => sessions.get(id),
    idle: () => state.idle,
    running: () => state.running,
    ready: () => state.ready && !inTurn(sessions.get('s1')?.state ?? 'idle'),
    window: (s) => (state.modelWindow === undefined ? (s.context?.window ?? null) : state.modelWindow),
    setting: () => state.setting,
    command: (_id, tool, focus) => (state.noCompact ? null : tool === 'claude' && focus ? `/compact ${focus}` : '/compact'),
    send: (id, text) => {
      if (state.failSend) throw new Error('no process')
      sent.push([id, text])
    },
    queued: () => state.queued,
    dropped: () => {},
    sendThen: async (id, text, line, label, _stands, compacted) => {
      asksWithStep.push(compacted)
      if (state.thenGate) await state.thenGate
      if (state.failThen) throw new Error('no process')
      thens.push([id, text])
      lines.push(line)
      lineLabels.push(label)
    },
    keep: settingThenKeep(settings),
    warnCycles: (id, count) => void warned.push([id, count]),
    nudge: (_id, text) => {
      if (state.nudgeTaken) nudges.push(text)
      return state.nudgeTaken
    },
    addedAfter: (id) => (state.added === null ? null : (asksAfter.push(id), Promise.resolve(state.added))),
    notice: (id, text, label) => (notices.push([id, text]), void noticeLabels.push(label)),
    now: () => state.now,
  }
  const c = new SelfCompaction(host)
  const m = () => sessions.get('s1')!
  const emit = (e: NormalizedEvent, ended = false) => c.observe(e, ended)
  const startTurn = () => {
    m().state = 'working'
    emit({ type: 'state_change', sessionId: 's1', state: 'working' })
  }
  const read = (used: number) => {
    const window = m().context?.window ?? 200_000
    m().context = { used, window, exactness: 'exact' }
    emit({ type: 'context_update', sessionId: 's1', used, window, exactness: 'exact' })
  }
  const endTurn = (e: NormalizedEvent = { type: 'turn_complete', sessionId: 's1' }, reading: 'during' | 'after' | 'none' = 'during') => {
    if (reading === 'during' && m().context) read(m().context!.used)
    m().state = 'waiting_input'
    emit(e, true)
    if (reading === 'after' && m().context) read(m().context!.used)
  }
  const request = (used: number) => emit({ type: 'usage_update', sessionId: 's1', tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }, request: { inputTokens: used, cacheReadTokens: 0 } })
  const shrink = () => request(60_000)
  return { c, state, asksAfter, asksWithStep, sent, thens, lines, lineLabels, nudges, notices, noticeLabels, warned, m, emit, startTurn, endTurn, read, request, shrink, settings }
}
