import { act, createElement, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { standInPage } from '../../app/stand-in-page.test-helpers.js'
import { sessionFromInfo } from '../../store/sessionList.js'
import { useStore } from '../../store/store.js'
import { resetStore, sessionInfo } from '../../store/store.test-helpers.js'
import { CommandPalette } from './CommandPalette.jsx'

type Props = { onChange: (e: { target: { value: string } }) => void; children?: unknown; 'data-testid'?: string }

let root: Root
let made: Element[]
let keyListeners: Set<(e: object) => void>
const initial = useStore.getState()

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  made = []
  keyListeners = new Set()
  const page = standInPage(made)
  vi.stubGlobal('window', {
    addEventListener: (type: string, heard: (e: object) => void) => type === 'keydown' && keyListeners.add(heard),
    removeEventListener: (type: string, heard: (e: object) => void) => type === 'keydown' && keyListeners.delete(heard),
  })
  vi.stubGlobal('document', page)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('HTMLElement', class {})
  root = createRoot(page.createElement('div'))
  resetStore()
  useStore.setState({ paletteOpen: false, sessions: { s1: sessionFromInfo(sessionInfo('s1')) } })
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useStore.setState(initial, true)
})

const draw = (platform: MockPlatform, onRender: () => void) =>
  act(() => root.render(createElement(PlatformProvider, { platform, children: createElement(Profiler, { id: 'palette', onRender }, createElement(CommandPalette)) })))

const press = (key: string) => {
  for (const heard of [...keyListeners]) heard({ key, preventDefault() {} })
}

const propsOf = (el: Element) => Object.entries(el).find(([name]) => name.startsWith('__reactProps$'))?.[1] as Props | undefined

const type = (value: string) => {
  const input = made.find((el) => el.tagName === 'INPUT')!
  act(() => propsOf(input)?.onChange({ target: { value } }))
}

describe('a closed palette', () => {
  it('is not drawn again for a session’s events', () => {
    let commits = 0
    draw(new MockPlatform(), () => commits++)
    const before = commits
    act(() => useStore.getState().dispatchEvent({ type: 'state_change', sessionId: 's1', state: 'working' }))
    for (let i = 0; i < 5; i++)
      act(() =>
        useStore.getState().dispatchEvent({ type: 'message_delta', sessionId: 's1', seq: 1, role: 'assistant', messageId: 'm1', text: `piece ${i} ` }),
      )
    expect(commits).toBe(before)
  })
})

describe('an open palette', () => {
  it('opens the message found when Enter comes in the moment it is drawn (#3177)', async () => {
    vi.useFakeTimers()
    const platform = new MockPlatform()
    platform.searchResults = [{ sessionId: 's1', seq: 40, snippet: 'a needle said early' }]
    const openSearchHit = vi.fn()
    useStore.setState({ paletteOpen: true, openSearchHit })
    let enterAtOnce = false
    draw(platform, () => enterAtOnce && press('Enter'))
    type('needle')
    enterAtOnce = true
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(openSearchHit).toHaveBeenCalledWith('s1', 40)
  })

  it('names the linked computers the answer of a message search says it lacks, and none where an older host gives the rows alone (#3514)', async () => {
    vi.useFakeTimers()
    const platform = new MockPlatform()
    const search = vi.spyOn(platform.messages, 'search').mockResolvedValueOnce([]).mockResolvedValue({ list: [], unreached: [{ machineId: 'm1', name: 'Box' }, { machineId: 'm3', name: 'Laptop' }] })
    useStore.setState({ paletteOpen: true })
    draw(platform, () => {})
    const said = () => made.map(propsOf).flatMap((p) => (p?.['data-testid'] === 'palette-not-searched' ? [[p.children].flat().join('')] : []))
    type('n')
    expect(said()).toEqual([])
    type('needle')
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(search).toHaveBeenCalledWith({ query: 'needle', limit: 20, unreached: true })
    expect(said()).toEqual([])
    type('needles')
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(said()).toEqual(['Not listed: messages on Box, Laptop, which could not be reached just now.'])
  })
})
