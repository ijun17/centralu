import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { useStore } from '../../store/store.js'
import { useUsageGroups } from './useUsageGroups.js'

const initial = useStore.getState()

afterEach(() => {
  vi.unstubAllGlobals()
  useStore.setState(initial, true)
})

function Probe() {
  useUsageGroups()
  return null
}

async function mounted(state: Partial<ReturnType<typeof useStore.getState>>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const heard = new Map<string, () => void>()
  vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => void heard.set(type, fn), removeEventListener() {} })
  const doc = { hidden: false, addEventListener() {}, removeEventListener() {}, defaultView: { document: { activeElement: null }, HTMLIFrameElement: class {} } }
  vi.stubGlobal('document', doc)
  const root = createRoot({
    nodeType: 1, tagName: 'DIV', nodeName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc,
    addEventListener() {}, removeEventListener() {}, textContent: '',
  } as unknown as Element)
  const platform = new MockPlatform()
  const detect = vi.spyOn(platform.agents, 'detect').mockResolvedValue([])
  useStore.setState(state)
  await act(async () => root.render(createElement(PlatformProvider, { platform, children: createElement(Probe) })))
  return { platform, detect, focus: () => act(async () => heard.get('focus')?.()), leave: () => act(async () => root.unmount()) }
}

it('starts no tool for the usage circles before the first screen has its lists (#3188)', async () => {
  const { detect, leave } = await mounted({ connection: 'connected', workspaceReady: false })
  expect(detect).not.toHaveBeenCalled()
  await act(async () => useStore.setState({ workspaceReady: true }))
  expect(detect).toHaveBeenCalledTimes(1)
  await leave()
})

it('looks for the tools and reads afresh when the person arrives or comes back; the timer only polls the figures of the tools it knows (#2907)', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const { platform, detect, focus, leave } = await mounted({ connection: 'connected', workspaceReady: false })
  detect.mockResolvedValue([{ name: 'claude', label: 'Claude Code', mark: 'C', install: '', login: '', installed: true, loggedIn: true, detail: '' }])
  const asked = () => [detect.mock.calls.length, platform.usageCalls.map((c) => c.poll)]
  await act(async () => useStore.setState({ workspaceReady: true }))
  expect(asked()).toEqual([1, [false]])
  await act(async () => vi.advanceTimersByTimeAsync(4 * 60_000))
  await focus()
  expect(asked()).toEqual([1, [false]])
  await act(async () => vi.advanceTimersByTimeAsync(6 * 60_000))
  expect(asked()).toEqual([1, [false, true, true]])
  await focus()
  expect(asked()).toEqual([2, [false, true, true, false]])
  await leave()
})
