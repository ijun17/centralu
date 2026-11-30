/**
 * What `SessionEvents.onEvent` does, as its host sees it: every member of `SessionEventsHost` it calls, with what it passes,
 * and every event it emits, in order, for a corpus of event sequences through a real manager over the fake adapter. The log
 * names nothing private to `SessionEvents`, so it holds across a reshaping of its implementation: a reordered call, a call
 * dropped or added, or an emitted event that differs, changes the file it is compared with.
 */
import { afterAll, describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { SessionEvents, type SessionEventsHost } from './session-events.js'
import { type FakeHandle, managerWorld } from './manager.test-helpers.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

/** The projects' folder; the log shows it as `<tmp>` */
const root = tempRoot('cc-session-events-')
afterAll(() => removeTree(root))

const MAP_WRITES: ReadonlySet<PropertyKey> = new Set(['set', 'delete', 'add', 'clear'])

/** A value as the log shows it: ids by first appearance, times and the temp folder as placeholders, a session by its id and state */
function shower() {
  const ids = new Map<string, string>()
  const idOf = (s: string) => {
    if (!ids.has(s)) ids.set(s, `id${ids.size + 1}`)
    return ids.get(s) ?? s
  }
  const show = (v: unknown, depth = 0): unknown => {
    if (typeof v === 'string') {
      if (/^\d{4}-\d\d-\d\dT/.test(v)) return '<time>'
      return v
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, idOf)
        .split(root)
        .join('<tmp>')
        .replaceAll('\\', '/')
    }
    if (typeof v === 'number') return v > 1e12 ? '<now>' : v
    if (typeof v === 'function') return '<fn>'
    if (v === null || typeof v !== 'object') return v
    if (v instanceof Map || v instanceof Set) return `<${v.constructor.name} ${v.size}>`
    if (Array.isArray(v)) return depth > 3 ? `<${v.length} items>` : v.map((x) => show(x, depth + 1))
    const o: Record<string, unknown> = Object.fromEntries(Object.entries(v))
    if (typeof o.id === 'string' && typeof o.projectId === 'string' && typeof o.state === 'string') {
      return `<session ${String(show(o.id))} ${o.state} ${JSON.stringify(show({ externalId: o.externalId, interruption: o.interruption, context: o.context }, depth + 1))}>`
    }
    if (depth > 3) return '<object>'
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, show(o[k], depth + 1)]))
  }
  return show
}

/** The host, with every call into it written to `log`: a function member, or a method of an object member, by its path */
function recording<T extends object>(target: T, log: string[], show: (v: unknown) => unknown, path = ''): T {
  return new Proxy(target, {
    get(t, prop) {
      const value: unknown = Reflect.get(t, prop, t)
      const name = `${path}${String(prop)}`
      if (typeof value === 'function') {
        if ((t instanceof Map || t instanceof Set) && !MAP_WRITES.has(prop)) return value.bind(t)
        return (...args: unknown[]) => {
          log.push(`${name}(${args.map((a) => JSON.stringify(show(a))).join(', ')})`)
          return Reflect.apply(value, t, args)
        }
      }
      if (value !== null && typeof value === 'object' && path.split('.').length < 3 && !Array.isArray(value)) return recording(value, log, show, `${name}.`)
      return value
    },
  })
}

/** A manager whose `SessionEvents` reaches it through the recording host, a project, and a session started in it */
async function world() {
  const w = managerWorld()
  const log: string[] = []
  const show = shower()
  const parts: SessionEventsHost = Reflect.apply(Reflect.get(w.mgr, 'parts'), w.mgr, [])
  Reflect.set(w.mgr, 'events', new SessionEvents(recording(parts, log, show)))
  const project = await trustedProject(w.rpc, root)
  const start = async (more: { askedBy?: string } = {}) => {
    const s = (await w.mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal', ...more }))
    const h = w.adapter.last
    if (!h) throw new Error('no handle')
    return { id: s.id, h }
  }
  const onEvent = (e: NormalizedEvent, from?: FakeHandle | null) => w.mgr.events.onEvent(e, from ?? null)
  /** What one step did: the log since the last mark, under a heading */
  const marks: string[] = []
  const mark = (title: string) => {
    marks.push(`## ${title}`, ...log.splice(0))
  }
  return { ...w, log, start, onEvent, mark, marks, parts }
}

const working = (sessionId: string): NormalizedEvent => ({ type: 'state_change', sessionId, state: 'working' })
const ended = (sessionId: string): NormalizedEvent => ({ type: 'turn_complete', sessionId })
const task = (id: string) => ({ id, kind: 'shell' as const, description: `task ${id}`, status: 'running' as const })

describe('SessionEvents.onEvent as its host sees it', () => {
  it('keeps what it calls and emits for the corpus', async () => {
    const w = await world()
    const { id, h } = await w.start()
    w.mark('a session started')

    w.onEvent(working(id), h)
    w.onEvent({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'hello' }, h)
    w.onEvent({ type: 'tool_call', sessionId: id, callId: 'c1', summary: { tool: 'Bash', title: 'git commit -m x', paths: [] }, input: { command: 'git commit -m x' } }, h)
    w.onEvent({ type: 'tool_result', sessionId: id, callId: 'c1', ok: true, summary: '[main abc1234] x', output: '[main abc1234] x' }, h)
    w.onEvent({ type: 'files_touched', sessionId: id, paths: [`${root}/a.ts`] }, h)
    w.onEvent({ type: 'context_update', sessionId: id, used: 1000, window: 200000, exactness: 'exact', model: 'm', compactAt: 150000 }, h)
    w.onEvent(ended(id), h)
    w.mark('a turn: text, a commit call, files, the context, its end')

    w.onEvent({ type: 'subagent_event', sessionId: id, parentCallId: 'c9', step: { type: 'message_delta', sessionId: id, role: 'assistant', text: 'sub' } }, h)
    w.onEvent({ type: 'settings_changed', sessionId: id, model: 'm2', effort: null, verbosity: null, by: 'tool' }, h)
    w.onEvent({ type: 'notice', sessionId: id, level: 'info', text: 'once', oncePerSession: true }, h)
    w.onEvent({ type: 'notice', sessionId: id, level: 'info', text: 'once', oncePerSession: true }, h)
    w.mark('a subagent step, the tool’s own settings, a notice once per session twice')

    w.onEvent(working(id), h)
    w.onEvent({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/tmp' } }, h)
    w.onEvent({ type: 'approval_resolved', sessionId: id, requestId: 'r1', decision: 'allow' }, h)
    w.onEvent({ type: 'question_request', sessionId: id, requestId: 'q1', questions: [{ question: 'which?', header: '', options: [{ label: 'a', description: '' }], multiSelect: false }] }, h)
    w.onEvent({ type: 'question_resolved', sessionId: id, requestId: 'q1' }, h)
    w.onEvent({ type: 'background_tasks', sessionId: id, live: [task('t1')] }, h)
    w.onEvent({ type: 'background_tasks', sessionId: id, live: [], ended: [{ ...task('t1'), status: 'completed' as const }] }, h)
    w.onEvent(ended(id), h)
    w.mark('cards and background work in a turn')

    w.onEvent(working(id), h)
    w.onEvent({ type: 'error', sessionId: id, error: { code: 'internal', message: 'boom', retryable: false } }, h)
    w.mark('a turn ending in an error')

    w.onEvent(working(id), h)
    w.onEvent({ type: 'limit_reached', sessionId: id, resumeAt: '2030-01-01T00:00:00Z' }, h)
    w.mark('a turn ending at a usage limit')

    w.onEvent(working(id), h)
    w.onEvent({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: false } }, h)
    w.mark('a turn whose process crashed')

    await expect(w.marks.join('\n') + '\n').toMatchFileSnapshot('./session-events.characterization.golden.txt')
  })

  it('keeps what it does with a handle set aside, a session asleep, and a turn the tool ran on its own', async () => {
    const w = await world()
    const { id, h } = await w.start()
    w.mark('a session started')

    const old = h
    await w.rpc('agents.restartSession', { sessionId: id })
    const now = w.adapter.last
    w.mark('restarted: a new handle')
    w.onEvent({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'late' }, old)
    w.onEvent({ type: 'approval_resolved', sessionId: id, requestId: 'r9', decision: 'allow' }, old)
    w.onEvent({ type: 'background_tasks', sessionId: id, live: [] }, old)
    w.onEvent({ type: 'background_tasks', sessionId: id, live: [], ended: [{ ...task('t2'), status: 'completed' as const }] }, old)
    w.mark('the set-aside handle speaks')

    if (!now) throw new Error('no new handle')
    w.onEvent(working(id), now)
    w.onEvent({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' }, now)
    w.mark('asleep mid-turn: its end was lost')

    const again = await w.start()
    w.mark('a second session')
    Object.assign(again.h, { turnInputs: () => [], queuedInputs: () => 1, turnStartInputs: () => ['in-1'] })
    w.onEvent(working(again.id), again.h)
    w.onEvent(ended(again.id), again.h)
    w.mark('a turn the tool ran on its own while an input waits')
    Object.assign(again.h, { turnInputs: () => ['in-1'], queuedInputs: () => 0 })
    w.onEvent(working(again.id), again.h)
    w.onEvent(ended(again.id), again.h)
    w.mark('the input’s own turn')

    const child = await w.start({ askedBy: id })
    w.mark('a session another started')
    w.onEvent(working(child.id), child.h)
    w.onEvent({ type: 'error', sessionId: child.id, error: { code: 'conversation_locked', message: 'locked', retryable: false } }, child.h)
    w.mark('its turn lost its conversation')
    w.onEvent({ type: 'session_deleted', sessionId: child.id })
    w.onEvent({ type: 'message_delta', sessionId: 'not-a-session', role: 'assistant', text: 'x' })
    w.onEvent({ type: 'message_delta', sessionId: '', role: 'assistant', text: 'x' })
    w.mark('deleted, a session nobody knows, and no session')

    await expect(w.marks.join('\n') + '\n').toMatchFileSnapshot('./session-events.characterization-2.golden.txt')
  })

  /*
   * The state below is set straight on the manager's parts (not through the recording host): what another module of the manager
   * would have set before the event, so the log holds only what `onEvent` does with it
   */
  it('keeps what it does with a call waiting on the turn, a compaction, events of a session not made yet, and the context estimate', async () => {
    const w = await world()
    const caller = await w.start()
    const { id, h } = await w.start({ askedBy: caller.id })
    w.mark('a caller and the session it started')

    const run = { finished: false, onEvent: (e: NormalizedEvent) => w.log.push(`<the waiting call reads ${e.type}>`) }
    const observer = { finished: false, onEvent: (e: NormalizedEvent) => w.log.push(`<an observer reads ${e.type}>`) }
    const delegations = w.parts.children.delegations as Map<string, unknown>
    w.parts.agentRuns.set(id, run as never)
    w.parts.turnObservers.set(id, new Set([observer as never]))
    delegations.set('d1', { callerId: caller.id, sessionId: id, wait: run, waiters: 0 })
    h.externalId = 'ext-2'
    w.parts.restartPolicy.backgroundUnknown.set(id, 0)
    w.onEvent(working(id), h)
    w.onEvent({ type: 'error', sessionId: id, error: { code: 'internal', message: 'boom', retryable: false } }, h)
    w.mark('a stop while a call waits that nobody reads now, the tool’s conversation id moved, background state unknown')
    delegations.set('d1', { callerId: caller.id, sessionId: id, wait: run, waiters: 1 })
    w.onEvent(working(id), h)
    w.onEvent({ type: 'error', sessionId: id, error: { code: 'internal', message: 'again', retryable: false } }, h)
    w.mark('a stop while the call is read')
    delegations.delete('d1')
    w.onEvent(working(id), h)
    w.onEvent(ended(id), h)
    w.mark('a turn a call waits on that is no delegation')
    w.parts.agentRuns.delete(id)
    w.parts.turnObservers.delete(id)
    delegations.delete('d1')

    Reflect.get(w.parts.selfCompaction, 'stepping').add(id)
    w.onEvent(working(id), h)
    Reflect.get(w.parts.selfCompaction, 'compacting').set(id, { started: true, compacted: true, ended: false })
    w.onEvent(ended(id), h)
    Reflect.get(w.parts.selfCompaction, 'compacting').delete(id)
    w.mark('a compaction turn, opening as a step that goes on with the work')

    Reflect.get(w.parts.restartPolicy, 'namedEndings').set(id, new Set(['dev server']))
    w.onEvent({ type: 'notice', sessionId: id, level: 'info', label: 'background task', text: 'dev server stopped' }, h)
    w.parts.record.unborn.set('unborn-1', [])
    w.onEvent({ type: 'message_delta', sessionId: 'unborn-1', role: 'assistant', text: 'early' })
    // Kept for the session it belongs to, in a list the log does not see
    expect(w.parts.record.unborn.get('unborn-1')?.map((e) => e.type)).toEqual(['message_delta'])
    w.mark('a task ending a restart already named, and an event of a session not made yet')

    w.onEvent({ type: 'context_update', sessionId: id, used: 1000, window: 200000, exactness: 'exact' }, h)
    w.onEvent(working(id), h)
    w.onEvent(ended(id), h)
    w.onEvent(working(id), h)
    w.onEvent({ type: 'usage_update', sessionId: id, tokens: { inputTokens: 5000, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 }, request: { inputTokens: 5000, cacheReadTokens: 0 } }, h)
    w.onEvent({ type: 'context_update', sessionId: id, used: 900, window: 200000, exactness: 'exact' }, h)
    w.onEvent(ended(id), h)
    w.mark('a turn with no reading, then a request’s estimate and the turn before’s late reading')

    const lost = await w.start()
    Object.assign(lost.h, { turnInputs: () => [], queuedInputs: () => 1 })
    w.onEvent(working(lost.id), lost.h)
    w.onEvent(ended(lost.id), lost.h)
    w.onEvent({ type: 'error', sessionId: lost.id, error: { code: 'adapter_crashed', message: 'gone', retryable: false } }, lost.h)
    w.mark('an input waiting at rest whose process went before its turn')

    await expect(w.marks.join('\n') + '\n').toMatchFileSnapshot('./session-events.characterization-3.golden.txt')
  })
})
