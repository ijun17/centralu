import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { ChildOwnership } from './child-ownership.js'

/*
 * The ownership state on its own (#428): each change writes its store mirror, and an owner change moves every map in
 * one call. The session manager's tests (handoff-children, busy-requests) cover the
 * same state through the tools.
 */

let store: Store
let own: ChildOwnership

beforeEach(() => {
  store = new Store()
  own = new ChildOwnership(store)
})
afterEach(() => {
  store.close()
  vi.useRealTimers()
})

/** Session `id` in the store, so its rows can be written: whose a turn is is read from them (#1639) */
const seedSession = (id: string) => {
  if (store.sessions.listSessions().some((s) => s.id === id)) return
  if (!store.projects.listProjects().length) store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  store.sessions.upsertSession({
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
    lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'normal', importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })
}
const HUB = { sessionId: '_hub-orchestrator', name: 'Parent' }
/** A message given session `id`'s tool under `inputId`, as the user row the host writes: the person's, a caller's, an app's, a relayed report's or a hub's. Returns its row */
function give(id: string, inputId: string, by: 'person' | 'caller' | 'app' | 'report' | 'hub' | `_${string}` = 'person'): number {
  seedSession(id)
  const seq = store.messages.nextSeq(id)
  const from = by === 'hub' ? HUB : by.startsWith('_') ? { sessionId: by, name: 'Centralu' } : by === 'caller' || by === 'report' ? { sessionId: 'c', name: 'C' } : undefined
  const payload = { text: 't', inputId, ...(from ? { from } : {}), ...(by === 'app' ? { fromApp: { appId: 'a', name: 'A' } } : {}), ...(by === 'report' ? { relayed: true } : {}) }
  store.messages.appendMessages([{ sessionId: id, seq, role: 'user', kind: 'text', payload, ts: 1 }])
  return seq
}
/** The session's turn writes its words */
function says(id: string): void {
  seedSession(id)
  store.messages.appendMessages([{ sessionId: id, seq: store.messages.nextSeq(id), role: 'assistant', kind: 'text', payload: { text: 'words' }, ts: 1 }])
}
/** A turn begins after every row stored now, as `SessionEvents` notes it */
function begins(id: string): void {
  own.noteTurnStart(id, store.messages.nextSeq(id) - 1)
}

describe('forgetting a session', () => {
  it('drops what a handoff gave from it or to it', () => {
    own.recordHandedOver('c1', 'gone', 'heir')
    own.recordHandedOver('c2', 'other', 'gone')
    own.recordHandedOver('gone', 'x', 'y')
    own.recordHandedOver('c3', 'other', 'heir')
    own.forgetHandedOver('gone')
    expect([...own.handedOver.keys()]).toEqual(['c3'])
  })
})

/*
 * Whose a turn is (#1377, docs/plans/turn-starter.md "After #1948 step 3"): read from the store's user rows of the inputs the tool names, and
 * read when it ends. The host-level runs go through the manager.
 */
describe('what a turn that opens ran for', () => {
  /** A hub's message given the tool as `id`: its row says whose it is */
  const hub = (id: string) => ({ seq: give('s', id, 'hub'), from: HUB })

  it('names the sender and row of the note the turn opens for, once', () => {
    const note = hub('note-id')
    expect(own.turnNamed('s', ['other-id', 'note-id'])).toEqual(note)
    expect(own.turnNamed('s', ['note-id'])).toBeUndefined()
  })

  it('names nothing for a turn the tool opens with no input of a sender, or when the tool does not say', () => {
    const note = hub('note-id')
    expect(own.turnNamed('s', null)).toBeUndefined()
    expect(own.turnNamed('s', undefined)).toBeUndefined()
    expect(own.turnNamed('s', ['note-id'])).toEqual(note)
    begins('s')
    expect(own.turnNamed('s', [])).toBeUndefined()
    // The last named is the one it ran for: a person's message is no hub's
    give('s', 'person-id')
    begins('s')
    expect(own.turnNamed('s', ['note-id', 'person-id'])).toBeUndefined()
  })

  it('names the note a turn did not take, for the turn the tool runs it as, though turns have run since it was given', () => {
    begins('s')
    const note = hub('not-taken')
    says('s')
    own.turnEnded('s')
    begins('s')
    says('s')
    own.turnEnded('s')
    begins('s')
    expect(own.turnNamed('s', ['not-taken'])).toEqual(note)
  })

  it('keeps them across a host swap: a host that takes over the session still says whose message the turn it runs is for', () => {
    const note = hub('note-id')
    expect(new ChildOwnership(store).turnNamed('s', ['note-id'])).toEqual(note)
  })

  it("keeps nothing of a session's turns when it is deleted: not where its turns began", () => {
    hub('a')
    own.noteTurnStart('s', 1)
    expect(store.settings.appSetting('turn_span:s')).not.toBeNull()
    own.forgetTurns('s')
    expect(store.settings.appSetting('turn_span:s')).toBeNull()
  })
})

// #1946: a stop notice quotes the stopped turn's words, never the turn before's
describe('where the latest turn began', () => {
  it('is kept for the turns of every session, ended or not, and survives a host swap', () => {
    expect(own.latestTurnRows('s')).toBeUndefined()
    own.noteTurnStart('s', 4)
    own.turnEnded('s')
    own.noteTurnStart('s', 9)
    expect(own.latestTurnRows('s')).toEqual({ after: 9 })
    expect(new ChildOwnership(store).latestTurnRows('s')).toEqual({ after: 9 })
  })

  it("a turn's end says an update cut it, once (#1966)", () => {
    own.noteContinuedCut('s')
    expect(own.turnEnded('s')).toEqual({ cut: true })
    expect(own.turnEnded('s')).toEqual({})
  })
})
