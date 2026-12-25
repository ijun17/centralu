import { beforeEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@cc/core'
import { MockPlatform } from '@cc/platform/mock'
import { ASSISTANT_PANEL_DEFAULT, PANEL_DEFAULT, PANEL_MIN, SIDEBAR_MAX, useStore } from './store.js'
import { assistantOnScreen, assistantPanelShown, assistantSessions } from './assistant-sessions.js'
import { resetStore } from './store.test-helpers.js'

const row = (id: string, over: Partial<SessionSummary> = {}) => ({ id, kind: 'worker', projectId: null, appId: null, askedBy: null, ...over }) as SessionSummary
const sessions = Object.fromEntries(
  [
    row('orc', { kind: 'orchestrator' }),
    row('child', { askedBy: 'orc' }),
    row('in-project', { askedBy: 'orc', projectId: 'p1' }),
    row('app-agent', { askedBy: 'orc', appId: 'notes' }),
    row('elsewhere', { askedBy: 'orc', machine: 'm1' }),
    row('stray'),
    row('someone', { projectId: 'p1' }),
    row('other-child', { askedBy: 'someone' }),
  ].map((s) => [s.id, s]),
)
const { orc: _, ...withoutAssistant } = sessions
const replaced = { ...withoutAssistant, orc2: row('orc2', { kind: 'orchestrator' }) }

describe('the sessions the Assistant started', () => {
  const ids = (known: Parameters<typeof assistantSessions>[0]) => {
    const { current, earlier } = assistantSessions(known)
    return { current: current.map((s) => s.id), earlier: earlier.map((s) => s.id) }
  }

  it('are those with no project and no app the Assistant started on this machine', () => {
    expect(ids({ sessions, assistantId: null })).toEqual({ current: ['child'], earlier: [] })
    expect(ids({ sessions, assistantId: 'orc' })).toEqual({ current: ['child'], earlier: [] })
  })

  it('are found by the id the store holds when the listed row is not there yet', () => {
    expect(ids({ sessions: withoutAssistant, assistantId: 'orc' })).toEqual({ current: ['child'], earlier: [] })
  })

  it('stand among the earlier ones when their assistant is gone', () => {
    expect(ids({ sessions: replaced, assistantId: 'orc2' })).toEqual({ current: [], earlier: ['child'] })
  })
})

describe('when the panel of these sessions stands', () => {
  const at = (view: 'assistant' | 'focus' | 'grid', focusedSessionId: string | null = null) => ({ sessions, assistantId: 'orc', view, focusedSessionId })

  it('on the Assistant and on each of its sessions, an earlier one too, and nowhere else', () => {
    expect(assistantPanelShown(at('assistant'))).toBe(true)
    expect(assistantPanelShown(at('focus', 'child'))).toBe(true)
    expect(assistantPanelShown({ ...at('focus', 'child'), sessions: replaced, assistantId: 'orc2' })).toBe(true)
    for (const elsewhere of [at('focus', 'someone'), at('focus', 'in-project'), at('focus', 'other-child'), at('focus'), at('grid', 'child')]) {
      expect(assistantPanelShown(elsewhere)).toBe(false)
    }
  })

  it('only with at least one session, though the Assistant itself is on screen', () => {
    const alone = { ...at('assistant'), sessions: { orc: sessions.orc!, someone: sessions.someone! } }
    expect(assistantOnScreen(alone)).toBe(true)
    expect(assistantPanelShown(alone)).toBe(false)
  })
})

describe("the panel's fold and width", () => {
  beforeEach(resetStore)

  const folds = () => {
    const { panelOpen, assistantPanelOpen } = useStore.getState()
    return { panelOpen, assistantPanelOpen }
  }
  const onAssistant = () => useStore.setState({ sessions, assistantId: 'orc', view: 'assistant', focusedSessionId: null, panelOpen: true, assistantPanelOpen: true })

  it('fold only the panel on screen', () => {
    onAssistant()
    useStore.getState().togglePanel()
    expect(folds()).toEqual({ panelOpen: true, assistantPanelOpen: false })

    useStore.setState({ view: 'focus', focusedSessionId: 'someone' })
    useStore.getState().togglePanel()
    expect(folds()).toEqual({ panelOpen: false, assistantPanelOpen: false })

    useStore.setState({ focusedSessionId: 'child' })
    useStore.getState().togglePanel(true)
    expect(folds()).toEqual({ panelOpen: false, assistantPanelOpen: true })
  })

  it('are remembered apart from the evidence panel and survive a restart', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    onAssistant()
    useStore.getState().setAssistantPanelWidth(PANEL_MIN + 20)
    useStore.getState().togglePanel(false)
    await expect.poll(() => mock.workspaceSnapshot).toMatchObject({ panelOpen: true, panelWidth: PANEL_DEFAULT, assistantPanelOpen: false, assistantPanelWidth: PANEL_MIN + 20 })

    useStore.setState({ assistantPanelOpen: true, assistantPanelWidth: ASSISTANT_PANEL_DEFAULT })
    await useStore.getState().attach(mock)
    expect(useStore.getState()).toMatchObject({ panelOpen: true, panelWidth: PANEL_DEFAULT, assistantPanelOpen: false, assistantPanelWidth: PANEL_MIN + 20 })
  })

  it('leave the sidebar the room beside the panel on screen, not beside the other', () => {
    onAssistant()
    useStore.setState({ panelOpen: false, assistantPanelWidth: 900 })
    useStore.getState().setSidebarWidth(SIDEBAR_MAX)
    const beside = useStore.getState().sidebarWidth
    useStore.setState({ view: 'focus', focusedSessionId: 'someone' })
    useStore.getState().setSidebarWidth(SIDEBAR_MAX)
    expect(beside).toBeLessThan(useStore.getState().sidebarWidth)
  })
})
