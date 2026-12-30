import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol/client'
import { standInPage } from '../../app/stand-in-page.test-helpers.js'
import { sessionFromInfo } from '../../store/sessionList.js'
import { useStore } from '../../store/store.js'
import { resetStore, sessionInfo } from '../../store/store.test-helpers.js'

const panes: string[] = []
vi.mock('../session/SessionView.jsx', () => ({ SessionPane: ({ sessionId }: { sessionId: string }) => void panes.push(sessionId) }))
vi.mock('./real-size.js', () => ({ useRealSize: () => ({ width: 1200, height: 800 }) }))
vi.mock('../pinned-miniapp/slots.js', () => ({ placeSlots() {} }))
const { GridView } = await import('./GridView.jsx')

let root: Root
const initial = useStore.getState()

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  const page = standInPage()
  vi.stubGlobal('document', page)
  root = createRoot(page.createElement('div'))
  resetStore()
  useStore.setState({
    sessions: Object.fromEntries(['s1', 's2'].map((id) => [id, sessionFromInfo(sessionInfo(id))])),
    gridPanels: ['s1', 's2', 's3'].map((sessionId) => ({ kind: 'session', sessionId })),
  })
  act(() => root.render(createElement(GridView)))
  expect(new Set(panes)).toEqual(new Set(['s1', 's2']))
  panes.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  useStore.setState(initial, true)
})

const dispatch = (e: NormalizedEvent) => act(() => useStore.getState().dispatchEvent(e))

it('draws its panes again when a session changes its look or comes, and not for the pieces of an answer', () => {
  dispatch({ type: 'state_change', sessionId: 's1', state: 'working' })
  expect(new Set(panes)).toEqual(new Set(['s1', 's2']))

  panes.length = 0
  for (let i = 0; i < 5; i++) dispatch({ type: 'message_delta', sessionId: 's1', seq: 1, role: 'assistant', messageId: 'm1', text: `piece ${i} ` })
  expect(panes).toEqual([])

  act(() => useStore.setState((s) => ({ sessions: { ...s.sessions, s3: sessionFromInfo(sessionInfo('s3')) } })))
  expect(new Set(panes)).toEqual(new Set(['s1', 's2', 's3']))
})
