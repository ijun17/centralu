import { afterAll, describe, expect, it, vi } from 'vitest'
import type { HistoryMessage } from '../adapters/contract.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { wireHostMail } from './host-mail.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-start-order-')
afterAll(() => removeTree(root))

const SPOKEN: HistoryMessage[] = [{ role: 'user', text: 'said before' }, { role: 'assistant', text: 'answered before' }]
const STORED_IN_ANY_ORDER = new Set(['ui_preferences', 'background_tasks'])

async function world() {
  const w = managerWorld()
  wireHostMail(w.mgr, w.store)
  const project = await trustedProject(w.rpc, root)
  const log: string[] = []
  const { sessions, settings, projects, messages } = w.store
  const upsert = sessions.upsertSession.bind(sessions)
  vi.spyOn(sessions, 'upsertSession').mockImplementation((s) => {
    log.push(`write session externalId=${s.externalId}`)
    upsert(s)
  })
  const setCwd = sessions.setSessionCwd.bind(sessions)
  vi.spyOn(sessions, 'setSessionCwd').mockImplementation((...a) => {
    log.push('write folder')
    setCwd(...a)
  })
  const setSetting = settings.setAppSetting.bind(settings)
  vi.spyOn(settings, 'setAppSetting').mockImplementation((key, value) => {
    const name = key.replace(/:.*/, '')
    if (!STORED_IN_ANY_ORDER.has(name)) log.push(`write ${name}`)
    setSetting(key, value)
  })
  const setDefaultTool = projects.setProjectDefaultTool.bind(projects)
  vi.spyOn(projects, 'setProjectDefaultTool').mockImplementation((...a) => {
    log.push('write default tool')
    setDefaultTool(...a)
  })
  const append = messages.appendMessages.bind(messages)
  vi.spyOn(messages, 'appendMessages').mockImplementation((rows) => {
    log.push(`write ${rows.map((r) => `${r.role} ${r.kind}`).join(', ')}`)
    append(rows)
  })
  const push = w.events.push.bind(w.events)
  vi.spyOn(w.events, 'push').mockImplementation((...events) => {
    for (const e of events) log.push(e.type === 'state_change' ? `state_change ${e.state} ${e.reason ?? ''}`.trim() : e.type)
    return push(...events)
  })
  const noted = vi.spyOn(w.mgr.usage.ledger, 'note')
  const start = (more: object = {}) =>
    w.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'ask', ...more })
  const asleep = async (more: object = {}) => {
    const s = await start(more)
    await w.mgr.processes.sleepSession(s.id)
    log.length = 0
    noted.mockClear()
    return s.id
  }
  return { ...w, log, start, asleep, causes: () => noted.mock.calls.map(([, cause]) => cause) }
}

const NEW_SESSION = [
  'write auto_compact_ceiling',
  'write session externalId=null',
  'write folder',
  'write tool_prefix',
  'write launch_settings',
  'session_created',
]

describe('what a session that comes up stores and says, in order', () => {
  it('a new one is stored before a window hears of it, and its first message goes last', async () => {
    const w = await world()
    const s = await w.start({ initialPrompt: 'hello' })
    await vi.waitFor(() => expect(w.log).toContain('notice'))
    expect(w.log).toEqual([
      ...NEW_SESSION,
      'write session externalId=ext-1',
      'write session externalId=ext-1',
      'state_change working',
      'write session externalId=ext-1',
      'message_delta',
      'write assistant text',
      'write system marker',
      'write session externalId=ext-1',
      'notice',
    ])
    expect(w.causes()).toEqual(['cold_start'])
    expect(w.store.settings.appSetting(`background_tasks:${s.id}`)).toBe('[]')
  })

  it('a new one with a tool the person picked makes that tool the default of the project', async () => {
    const w = await world()
    await w.start({ tool: 'codex', personsPick: true })
    expect(w.log).toEqual([...NEW_SESSION, 'write default tool', 'projects_changed', 'write session externalId=ext-1'])
  })

  it('an imported one is stored, then its history, then the conversation it goes on with', async () => {
    const w = await world()
    Object.assign(w.adapter, { readExternalHistory: async () => SPOKEN })
    await w.start({ resumeExternalId: 'ext-past', importHistory: true })
    expect(w.log).toEqual([
      ...NEW_SESSION,
      'write user text, assistant text',
      'write session externalId=null',
      'session_title',
      'write session externalId=ext-past',
    ])
    expect(w.causes()).toEqual(['new_process'])
  })

  it('what its process says while it starts is read once a window knows the session', async () => {
    const w = await world()
    const create = w.adapter.createSession.bind(w.adapter)
    w.adapter.createSession = async (opts, emit) => {
      emit({ type: 'notice', sessionId: opts.sessionId, level: 'info', text: 'early' })
      return create(opts, emit)
    }
    await w.start()
    expect(w.log).toEqual([
      ...NEW_SESSION,
      'write system marker',
      'write session externalId=ext-1',
      'notice',
      'write session externalId=ext-1',
    ])
  })

  it('what its process says as it comes up stays in order behind the news of the session', async () => {
    const w = await world()
    const said = vi.spyOn(w.store.messages, 'appendMessages')
    const create = w.adapter.createSession.bind(w.adapter)
    w.adapter.createSession = async (opts, emit) => {
      const say = (n: number): void => {
        emit({ type: 'notice', sessionId: opts.sessionId, level: 'info', text: `${n}` })
        if (n < 40) queueMicrotask(() => say(n + 1))
      }
      const h = await create(opts, emit)
      say(1)
      return h
    }
    await w.start()
    await new Promise((r) => setImmediate(r))
    expect(w.log.indexOf('session_created')).toBeLessThan(w.log.indexOf('notice'))
    const texts = said.mock.calls.flatMap(([rows]) => rows.map((r) => Number(Reflect.get(Object(r.payload), 'text'))))
    expect(texts).toEqual(Array.from({ length: 40 }, (_, i) => i + 1))
  })

  it('a woken one stores the settings its tool chose, then is live, then says its state', async () => {
    const w = await world()
    const id = await w.asleep({ model: 'asked' })
    const create = w.adapter.createSession.bind(w.adapter)
    w.adapter.createSession = async (opts, emit) =>
      Object.assign(await create(opts, emit), { takeOpenedSettings: () => ({ model: 'opened', effort: null }) })
    expect(await w.mgr.processes.resumeSession(id)).toMatchObject({ resumed: true, session: { model: 'opened' } })
    expect(w.log).toEqual([
      'write auto_compact_ceiling',
      'write session externalId=ext-1',
      'settings_changed',
      'write tool_prefix',
      'write launch_settings',
      'session_live',
      'write session externalId=ext-1',
      'state_change idle resumed',
    ])
    expect(w.causes()).toEqual(['new_process'])
    expect(w.mgr.processes.running.get(id)?.model).toBe('opened')
  })

  it('one woken by a message sends it once its state is said', async () => {
    const w = await world()
    const id = await w.asleep()
    await w.rpc('agents.send', { sessionId: id, text: 'again' })
    expect(w.log).toEqual([
      'write auto_compact_ceiling',
      'write tool_prefix',
      'write launch_settings',
      'session_live',
      'write session externalId=ext-1',
      'state_change idle resumed',
      'session_title',
      'write user text',
      'write session externalId=ext-1',
      'user_message',
      'write session externalId=ext-1',
      'state_change working',
      'write session externalId=ext-1',
      'message_delta',
    ])
  })
})
