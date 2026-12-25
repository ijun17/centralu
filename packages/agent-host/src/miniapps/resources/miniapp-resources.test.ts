import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { Store } from '../../dev-services/store.js'
import { wire as wireUsedIn } from '../used-in/index.js'
import type { MiniappIdent, UsedIn } from '../used-in/port.js'
import { MiniappResources, CHANGE_WINDOW_MS } from './miniapp-resources.js'
import { ResourceReader } from './reader.js'

const board: MiniappIdent = { projectId: 'here', appId: 'board', root: true }
const SESSIONS = 'centralu://sessions'
const projectOf: Record<string, string> = { mine: 'here', theirs: 'far' }

let store: Store
let usedIn: UsedIn
let resources: MiniappResources
let names: Record<string, string>
let asking: Set<string>
let askingReads: number
let told: string[]
let stop: () => void

const heard = (...events: NormalizedEvent[]) => events.forEach((e) => resources.heard(e))
const afterWindow = () => {
  vi.advanceTimersByTime(CHANGE_WINDOW_MS)
  return told.splice(0).sort()
}
const word = (sessionId: string): NormalizedEvent => ({ type: 'message_delta', sessionId, role: 'assistant', text: 'x' })
const title = (sessionId: string): NormalizedEvent => ({ type: 'session_title', sessionId, title: 'x', auto: false })
const disk = (projectId: string): NormalizedEvent => ({ type: 'fs_changed', projectId, dirs: [] })
const transcript = (sessionId: string) => `${SESSIONS}/${sessionId}/transcript`

beforeEach(() => {
  vi.useFakeTimers()
  store = new Store(':memory:')
  usedIn = wireUsedIn(store.settings)
  names = { here: 'here', far: 'far' }
  asking = new Set()
  askingReads = 0
  told = []
  const reader = new ResourceReader({
    sessions: () => [],
    projects: () => Object.entries(names).map(([id, name]) => ({ id, name })),
    projectOf: (id) => projectOf[id] ?? null,
    messages: () => [],
    asksPerson: () => (askingReads++, asking),
    git: async () => ({}),
  })
  resources = new MiniappResources({ reader, usedIn })
  stop = resources.open(board).listen((uri) => told.push(uri))
})
afterEach(() => {
  vi.useRealTimers()
  store.close()
})

describe('the notices of a mini app', () => {
  it('come once per resource, a second after the first change', () => {
    heard(word('mine'), title('mine'))
    vi.advanceTimersByTime(CHANGE_WINDOW_MS - 1)
    expect(told).toEqual([])
    heard(word('mine'), title('mine'))
    vi.advanceTimersByTime(1)
    expect(told.sort()).toEqual([SESSIONS, transcript('mine')])
    told = []
    expect(afterWindow()).toEqual([])
  })

  it('leave out what waited for a project that left its list', () => {
    usedIn.write(board, ['here', 'far'])
    afterWindow()
    heard(word('theirs'), disk('far'), word('mine'))
    usedIn.write(board, ['here'])
    expect(afterWindow()).toEqual([SESSIONS, transcript('mine')])
  })

  it('say nothing of a project the mini app is not used in, also when it changed first', () => {
    heard(word('theirs'), title('theirs'), disk('far'))
    expect(afterWindow()).toEqual([])
    heard(title('theirs'), title('mine'))
    expect(afterWindow()).toEqual([SESSIONS])
  })

  it('of mail and project changes come only when a row of its own projects changed', () => {
    const mail: NormalizedEvent = { type: 'mail_changed', toPerson: true }
    const projects: NormalizedEvent = { type: 'projects_changed' }
    asking = new Set(['theirs'])
    names.far = 'renamed'
    heard(mail, projects)
    expect(afterWindow()).toEqual([])
    asking = new Set(['theirs', 'mine'])
    heard(mail)
    expect(afterWindow()).toEqual([SESSIONS])
    names.here = 'renamed'
    heard(projects)
    expect(afterWindow()).toEqual([SESSIONS])
    heard(mail, projects)
    expect(afterWindow()).toEqual([])
  })

  it('read who waits for the person once for all running mini apps', () => {
    for (let i = 0; i < 5; i++) resources.open(board).listen(() => {})
    askingReads = 0
    heard({ type: 'mail_changed', toPerson: true })
    expect(askingReads).toBe(1)
  })

  it('end when it stops, those that waited too', () => {
    stop()
    heard(word('mine'))
    expect(vi.getTimerCount()).toBe(0)
    stop = resources.open(board).listen((uri) => told.push(uri))
    heard(word('mine'))
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each<[string, NormalizedEvent, string[]]>([
    ['the end of a streamed answer', { type: 'state_change', sessionId: 'mine', state: 'idle' }, [SESSIONS, transcript('mine')]],
    ['a deleted session', { type: 'session_deleted', sessionId: 'mine' }, [SESSIONS]],
    ['a file a session wrote', { type: 'files_touched', sessionId: 'mine', paths: ['a'] }, ['centralu://git/here']],
    ['a file changed on disk', disk('here'), ['centralu://git/here']],
  ])('name what %s changed', (_what, event, uris) => {
    heard(event)
    expect(afterWindow()).toEqual(uris)
  })
})
