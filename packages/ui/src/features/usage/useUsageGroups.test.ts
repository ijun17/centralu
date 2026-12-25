import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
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

it('starts no tool for the usage circles before the first screen has its lists (#3188)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  const doc = { hidden: false, addEventListener() {}, removeEventListener() {}, defaultView: { document: { activeElement: null }, HTMLIFrameElement: class {} } }
  vi.stubGlobal('document', doc)
  const root = createRoot({
    nodeType: 1, tagName: 'DIV', nodeName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc,
    addEventListener() {}, removeEventListener() {}, textContent: '',
  } as unknown as Element)
  const platform = new MockPlatform()
  const detect = vi.spyOn(platform.agents, 'detect').mockResolvedValue([])
  useStore.setState({ connection: 'connected', workspaceReady: false })
  await act(async () => root.render(createElement(PlatformProvider, { platform, children: createElement(Probe) })))
  expect(detect).not.toHaveBeenCalled()
  await act(async () => useStore.setState({ workspaceReady: true }))
  expect(detect).toHaveBeenCalledTimes(1)
  await act(async () => root.unmount())
})
