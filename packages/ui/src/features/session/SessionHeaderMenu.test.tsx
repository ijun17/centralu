import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionFromInfo } from '../../store/sessionList.js'
import type { AppState } from '../../store/store.js'
import { resetStore, sessionInfo } from '../../store/store.test-helpers.js'
const { useStore } = await import('../../store/store.js')

/*
 * The header's ⋯ menu (#2213) with the Assistant's two items (#2783, #2784). Drawn as it first opens: `useStore` reads the
 * state the test set (a server render reads the initial one), the menu's popover is replaced by its rows, and the modal's
 * portal by its children.
 */
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector(real.useStore.getState())
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})
vi.mock('../sidebar/menus/RowMenu.jsx', () => ({ RowMenu: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('../../components/Modal.jsx', () => ({ Modal: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
const { SessionHeaderMenu } = await import('./SessionHeaderMenu.jsx')
const { AssistantDialogs } = await import('../assistant/AssistantDialogs.jsx')
const { ReplacingMark } = await import('../sidebar/marks/ReplacingMark.jsx')

const summary = (id: string, over: Parameters<typeof sessionInfo>[1] = {}) => sessionFromInfo(sessionInfo(id, over))
const assistant = summary('as1', { projectId: null, kind: 'assistant', name: 'Assistant' })

beforeEach(() => {
  resetStore()
  useStore.setState({ assistantId: 'as1' })
})

describe("the header's menu", () => {
  it('offers the Assistant its handoff and reset, and no other session either', () => {
    const html = renderToStaticMarkup(<SessionHeaderMenu session={assistant} />)
    expect(html).toContain('Hand off the Assistant…')
    expect(html).toContain('Reset the Assistant…')
    const asked = renderToStaticMarkup(<SessionHeaderMenu session={summary('w1', { askedBy: 'as1' })} />)
    expect(asked).toContain('data-testid="asked-by-back"')
    expect(asked).not.toContain('the Assistant…')
  })

  it('draws nothing for a session nobody asked that is not the Assistant', () => {
    expect(renderToStaticMarkup(<SessionHeaderMenu session={summary('w2')} />)).toBe('')
    // An Assistant row that is not the one the window shows (an archived one's leftover) gets nothing either
    useStore.setState({ assistantId: 'as2' })
    expect(renderToStaticMarkup(<SessionHeaderMenu session={assistant} />)).toBe('')
  })
})

describe('the mark while a handoff or reset runs (#2786)', () => {
  it('says which, and nothing when none runs', () => {
    expect(renderToStaticMarkup(<ReplacingMark sessionId="w1" />)).toBe('')
    useStore.setState({ replacing: { w1: 'handoff', as1: 'reset' } })
    expect(renderToStaticMarkup(<ReplacingMark sessionId="w1" />)).toContain('Handing off…')
    expect(renderToStaticMarkup(<ReplacingMark sessionId="as1" />)).toContain('Resetting…')
  })
})

describe("the Assistant's questions", () => {
  it('asks before a reset, saying what goes where', () => {
    const html = renderToStaticMarkup(<AssistantDialogs session={assistant} ask="reset" onDone={() => {}} />)
    expect(html).toContain('Reset the Assistant?')
    expect(html).toContain('Its conversation moves to the archive, where it stays readable.')
    expect(html).toContain('data-testid="confirm-reset-assistant-yes"')
  })

  it('asks before a handoff, with no choice to keep the one before', () => {
    const html = renderToStaticMarkup(<AssistantDialogs session={assistant} ask="handoff" onDone={() => {}} />)
    expect(html).toContain('Hand off the Assistant to a fresh one?')
    expect(html).toContain('this session is archived')
    expect(/<label[^>]*data-testid="handoff-delete-toggle"[^>]*>/.exec(html)![0]).toContain('hidden=""')
  })
})
