import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { staleSessionHint } from './stale-session-id.js'
import { SESSION_TEXTS } from './session-texts.test-helpers.js'

const live = (id: string, name: string, projectId: string) => ({ id, name, projectId, kind: 'session' }) as unknown as SessionInfo
const hostWith = (trashedProject: string, sessions: SessionInfo[]) => ({
  meta: new Map(sessions.map((s) => [s.id, s])),
  sessionTexts: SESSION_TEXTS,
  store: {
    trash: { trashedSession: (id: string) => (id === 'old' ? { session: { name: 'Fix login' }, record: { projectId: trashedProject } } : null) },
    handoffs: { liveHeir: () => null },
  } as unknown as Store,
})

describe('staleSessionHint', () => {
  const sessions = [live('new', 'Fix login', 'p1'), live('other', 'Fix login', 'p2')]
  const all = () => true
  it('names the deleted session and the live one of the same name and project, not another project\'s', () => {
    const hint = staleSessionHint(hostWith('p1', sessions), 'old', all, all)
    expect(hint).toContain('"Fix login" (id new)')
    expect(hint).not.toContain('other')
  })
  it('says nothing of an archived session its seat does not read (#2594), though a live one of its name is in view', () => {
    expect(staleSessionHint(hostWith('p1', sessions), 'old', all, (id) => id !== 'old')).toBe('')
    expect(staleSessionHint(hostWith('p3', sessions), 'old', all, all)).toContain('deleted')
  })
  it('names the live heir of a handed-off id only to a seat that reads that id', () => {
    const host = hostWith('p1', sessions)
    const handedOff = { ...host, store: { ...host.store, trash: { trashedSession: () => null }, handoffs: { liveHeir: (id: string, isLive: (h: string) => boolean) => (id === 'before' && isLive('new') ? 'new' : null) } } as unknown as Store }
    expect(staleSessionHint(handedOff, 'before', all, all)).toContain('The live session that took over from it: "Fix login" (id new).')
    expect(staleSessionHint(handedOff, 'before', all, (id) => id !== 'before')).toBe('')
  })
  it('closes a non-send, non-read call with a retry of the same call', () => {
    expect(staleSessionHint(hostWith('p1', sessions), 'old', all, all)).toContain('retry the same call with the id of the live session you meant.')
  })
  it('says nothing for a live session out of view, or an id nobody had', () => {
    expect(staleSessionHint(hostWith('p1', sessions), 'new', () => false, all)).toBe('')
    expect(staleSessionHint(hostWith('p1', sessions), 'nobody', all, all)).toBe('')
  })
})
