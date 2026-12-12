import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { AppState } from '../../../store/store.js'

/*
 * A one-click start's row (#2786) drawn from a seeded store. renderToStaticMarkup reads a zustand store's initial state,
 * so `useStore` is replaced by one that reads `state` (as in SessionListRow.test.tsx).
 */
let state: Partial<AppState> = {}
vi.mock('../../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { PendingSessionRow } = await import('./PendingSessionRow.jsx')

beforeEach(() => {
  state = { startingSessions: { p1: { tool: 'claude', had: ['s1'] } } }
})

const session = (id: string, projectId: string) => ({ id, projectId }) as unknown as SessionSummary
const drawn = (sessions: SessionSummary[]) => renderToStaticMarkup(<PendingSessionRow projectId="p1" sessions={sessions} />).includes('pending-session-p1')

describe('the row of a one-click start', () => {
  // #2677: the block lists its places' sessions too, which were never the project's own and are not the session it starts
  it('stands until a new session of the project itself comes, whatever place sessions its block lists', () => {
    expect(drawn([session('s1', 'p1'), session('m1.c1', 'm1.pl')])).toBe(true)
    expect(drawn([session('s1', 'p1'), session('s2', 'p1')])).toBe(false)
  })
})
