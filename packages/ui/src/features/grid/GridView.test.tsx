import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionFromInfo } from '../../store/sessionList.js'
import type { AppState } from '../../store/store.js'
import { resetStore, sessionInfo } from '../../store/store.test-helpers.js'

type Props = Record<string, unknown>
const seen = vi.hoisted(() => ({ panels: new Map<string, Props>(), closers: new Map<string, Props>(), preview: null as string[] | null }))

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  const jsxDEV = ((type: unknown, props: Props, ...rest: unknown[]) => {
    const id = props['data-testid']
    if (typeof type === 'string' && typeof id === 'string' && id.startsWith('grid-panel-')) seen.panels.set(id.slice('grid-panel-'.length), props)
    return (real.jsxDEV as (...a: unknown[]) => unknown)(type, props, ...rest)
  }) as typeof real.jsxDEV
  return { ...real, jsxDEV }
})
vi.mock('../session/SessionView.jsx', () => ({
  SessionPane: ({ headerExtra }: { headerExtra: ReactNode }) => <header>{headerExtra}</header>,
}))
vi.mock('../../components/IconButton.jsx', () => ({
  IconButton: (props: Props & { testId: string }) => {
    seen.closers.set(props.testId, props)
    return <button />
  },
}))
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector(real.useStore.getState())
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})
vi.mock('./panelCards.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./panelCards.js')>()
  return { ...real, usePanelDrag: () => ({ ...real.usePanelDrag(), ...(seen.preview ? { previewOf: () => seen.preview } : {}) }) }
})
const { useStore } = await import('../../store/store.js')
const { GridView } = await import('./GridView.jsx')

const focusSession = vi.fn()
const setGridPanels = vi.fn(async () => {})

beforeEach(() => {
  seen.panels.clear()
  seen.closers.clear()
  seen.preview = null
  focusSession.mockClear()
  setGridPanels.mockClear()
  resetStore()
  useStore.setState({
    sessions: { s1: sessionFromInfo(sessionInfo('s1')), s2: sessionFromInfo(sessionInfo('s2')) },
    gridPanels: [
      { kind: 'session', sessionId: 's1' },
      { kind: 'session', sessionId: 's2' },
    ],
    focusedSessionId: null,
    focusSession,
    setGridPanels,
  })
  renderToStaticMarkup(<GridView />)
})

describe('a drag preview that gives a panel no cell', () => {
  it('draws the others and leaves that one out', () => {
    seen.panels.clear()
    seen.preview = ['s2']
    renderToStaticMarkup(<GridView />)
    expect([...seen.panels.keys()]).toEqual(['s2'])
  })
})

describe('selecting a grid panel', () => {
  it('selects a panel when focus enters it, in the grid view and without revealing it in the sidebar', () => {
    const onFocusCapture = seen.panels.get('s2')?.onFocusCapture as () => void
    onFocusCapture()
    expect(focusSession).toHaveBeenCalledExactlyOnceWith('s2', { preferGrid: true, reveal: false })
  })

  it('does not select again a panel that is already selected', () => {
    useStore.setState({ focusedSessionId: 's2' })
    renderToStaticMarkup(<GridView />)
    ;(seen.panels.get('s2')?.onFocusCapture as () => void)()
    expect(focusSession).not.toHaveBeenCalled()
  })

  it('selects nothing from a press or click, which WKWebView gives no focus on a button: only focus selects', () => {
    for (const handler of ['onPointerDown', 'onPointerDownCapture', 'onMouseDown', 'onMouseDownCapture', 'onClick', 'onClickCapture'])
      expect(seen.panels.get('s1')?.[handler], handler).toBeUndefined()
  })

  it('removes a panel from its × without selecting it, since a button click in WKWebView moves no focus into the panel', () => {
    const close = seen.closers.get('grid-remove-s1')?.onClick as () => void
    close()
    expect(setGridPanels).toHaveBeenCalledExactlyOnceWith([{ kind: 'session', sessionId: 's2' }])
    expect(focusSession).not.toHaveBeenCalled()
  })
})
