import { act, createElement, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol/client'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { standInPage } from '../../app/stand-in-page.test-helpers.js'
import { sessionFromInfo } from '../../store/sessionList.js'
import { useStore } from '../../store/store.js'
import { resetStore, sessionInfo } from '../../store/store.test-helpers.js'

const rows: string[] = []
vi.mock('./fileIcon.js', () => ({ iconForFile: (name: string) => void rows.push(name) }))
vi.mock('../evidence/tabActions.jsx', () => ({ TabActions: () => null }))
const { FileTree } = await import('./FileTree.jsx')

let root: Root
const initial = useStore.getState()

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  root = createRoot(standInPage().createElement('div'))
  resetStore()
  useStore.setState({ sessions: Object.fromEntries(['s1', 's2'].map((id) => [id, sessionFromInfo(sessionInfo(id))])) })
  const platform = new MockPlatform()
  platform.fsState.entries[''] = ['a.ts', 'b.ts'].map((name) => ({ name, path: name, isDir: false, ignored: false }))
  const tree = createElement(Profiler, { id: 'tree', onRender: () => void rows.push('drawn') }, createElement(FileTree, { projectId: 'p1' }))
  await act(async () => root.render(createElement(PlatformProvider, { platform, children: tree })))
  expect(rows).toEqual(expect.arrayContaining(['a.ts', 'b.ts']))
  rows.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  useStore.setState(initial, true)
})

const dispatch = (e: NormalizedEvent) => act(() => useStore.getState().dispatchEvent(e))

it('draws the files again when an agent edits one, and not for the pieces of its answer', () => {
  dispatch({ type: 'state_change', sessionId: 's1', state: 'working' })
  for (let i = 0; i < 5; i++) dispatch({ type: 'message_delta', sessionId: 's1', seq: 1, role: 'assistant', messageId: 'm1', text: `piece ${i} ` })
  expect(rows).toEqual([])

  act(() => useStore.setState((s) => ({ sessions: { ...s.sessions, s1: { ...s.sessions.s1!, touchedPaths: ['a.ts'] } } })))
  expect(rows).toEqual(expect.arrayContaining(['a.ts', 'b.ts']))
})
