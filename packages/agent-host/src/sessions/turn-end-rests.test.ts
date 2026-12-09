import { describe, expect, it } from 'vitest'
import { session, store, host, useRestHosts } from './state-rests.test-helpers.js'

/**
 * The host's copy of a session's state after a turn ended (#428): what arrives then must leave the session at rest, where
 * the keeper, an update and sleep read it as idle and the next start does not take it for a turn a quit stopped. The
 * rest around a card is sessions/cards/state-rests.test.ts's.
 */
useRestHosts()

describe('a session at rest stays at rest (#428)', () => {
  it('a tool result after the turn ended does not start one: idle to the keeper, an update and sleep', async () => {
    const { mgr, s, h, info, busy } = await session()
    h.turn()
    h.ev({ type: 'tool_result', callId: 'late', ok: false, summary: 'released' })
    expect(info().state).toBe('waiting_input')
    expect(busy()).toBe(false)
    expect(mgr.processes.sessionIdle(s.id)).toEqual({ idle: true })
  })

  it('closing a process between turns with a background agent open leaves no "stopped by quit" for the next start', async () => {
    const a = await session()
    a.h.turn()
    a.h.backgroundCall = 'toolu_bg'
    await a.mgr.tenure.disposeAll()
    expect(store.sessions.listSessions().find((x) => x.id === a.s.id)?.state).toBe('waiting_input')

    const b = host()
    const after = b.mgr.table.listSessions().find((x) => x.id === a.s.id)!
    expect(after.state).toBe('waiting_input')
    expect(after.interruption ?? null).toBeNull()
  })
})
