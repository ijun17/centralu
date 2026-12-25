import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../../store/store.js'
import { PlatformProvider } from '../../../app/PlatformProvider.jsx'

let state: Partial<AppState> = {}
vi.mock('../../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { SessionListRow } = await import('./SessionListRow.jsx')

const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥' } } } as unknown as Platform

beforeEach(() => {
  state = {}
})

function session(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1',
    name: 'Fix login',
    tool: 'claude',
    state: 'idle',
    live: true,
    lastSeq: 0,
    pendingQuestions: [],
    backgroundTasks: [],
    ...over,
  } as unknown as SessionSummary
}

function render(s: SessionSummary, inApp: boolean, nested = false, depth = nested ? 1 : 0) {
  return renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <SessionListRow
        row={{ s, nested, depth, parentId: null, below: [], folded: false }}
        projectId="p1"
        inApp={inApp}
        onReorder={() => {}}
        focusedSessionId={null}
        renaming={null}
        setRenaming={() => {}}
        sessionMenu={null}
        setSessionMenu={() => {}}
        setHandingOff={() => {}}
        setConfirming={() => {}}
      />
    </PlatformProvider>,
  )
}

describe('SessionListRow', () => {
  it('tells a merged session in an app list what the badge means, as it does in the project list', () => {
    const merged = session({ merged: true })
    for (const inApp of [false, true]) {
      const html = render(merged, inApp)
      expect(html).toMatch(
        /<span[^>]*data-testid="merged-badge-s1"[^>]*title="Branch merged into the trunk — safe to clean up from the delete dialog"/,
      )
    }
  })

  it('draws no machine tag on the row itself, and no pointer to what a session handed to another machine', () => {
    const child = session({ id: 'm1.c1', machine: 'm1', askedBy: 's1' })
    state = {
      machines: { m1: { id: 'm1', name: 'Windows PC' } },
      projects: { p1: { id: 'p1', machine: 'm1' } },
      sessions: { s1: session(), 'm1.c1': child },
    } as unknown as Partial<AppState>
    expect(render(child, false)).not.toContain('session-machine-')
    expect(render(session(), false)).not.toMatch(/handed-off-| on Windows PC/)
  })

  it("names the machine of a session drawn in another machine's block, and none for a session of the block's own machine", () => {
    state = {
      machines: { m1: { id: 'm1', name: 'Windows PC' } },
      projects: { p1: { id: 'p1' } },
    } as unknown as Partial<AppState>
    const html = render(session({ id: 'm1.c1', machine: 'm1', projectId: 'm1.pl' }), false)
    expect(html).toMatch(/data-testid="session-machine-m1\.c1"[^>]*data-machine="m1"/)
    expect(html).toContain('Windows PC')
    expect(render(session({ projectId: 'p1' }), false)).not.toContain('session-machine-')
  })

  it('shows no preset tag on the row, whichever preset a linked computer started it under', () => {
    for (const permissionPreset of ['auto', 'ask'] as const) {
      expect(render(session({ permissionPreset, startedFromHub: true }), false)).not.toContain('session-preset-')
    }
  })

  it('names a pull request by its number alone, with its state and address in the tooltip', () => {
    const html = render(session({ pr: { number: 1998, state: 'open', url: 'https://example.test/pull/1998' } }), false)
    expect(html).toMatch(/data-testid="pr-badge-s1"[^>]*title="Pull request #1998 — open\nhttps:\/\/example\.test\/pull\/1998"[^>]*>#1998</)
    expect(html).not.toContain('PR #')
    expect(render(session({ pr: { number: 7, state: 'closed', url: 'u' } }), false)).toMatch(/data-testid="pr-badge-s1"[^>]*>#7 ✕</)
  })

  it('draws background work as a dot on the tool mark, not as a chip, and says it in the label of the mark', () => {
    const task = { id: 'b1', kind: 'shell', description: 'sleep 99', stoppable: true, status: 'running' }
    const html = render(session({ backgroundTasks: [task, { ...task, id: 'b2', description: 'tail -f log' }] as SessionSummary['backgroundTasks'] }), false)
    expect(html).not.toMatch(/>\d+ bg</)
    expect(html).toMatch(/data-testid="background-mark-s1"/)
    expect(html).toContain(
      [' · 2 background tasks running (keeps the session awake)', '· sleep 99', '· tail -f log" data-testid="tool-mark-'].join('\n'),
    )
    const quiet = render(session(), false)
    expect(quiet).not.toContain('background-mark-')
    expect(quiet).not.toContain('background task')
  })

  it('names on the mark of a working session a tool that keeps retrying, and no stop from before the turn (#3142)', () => {
    const working = (interruption: SessionSummary['interruption']) => render(session({ state: 'working', interruption }), false)
    expect(working({ reason: 'interrupted', at: 1, undelivered: true })).not.toContain('not delivered')
    expect(working({ reason: 'reconnecting', at: 1 })).toContain('Retrying for 5+ min')
  })

  it('keeps each list its own test id and indentation', () => {
    expect(render(session(), false)).toContain('data-testid="session-row-s1"')
    expect(render(session(), true)).toContain('data-testid="app-session-row-s1"')
    expect(render(session(), false)).toContain('data-level="1"')
    expect(render(session(), true)).toContain('data-level="2"')
    expect(render(session(), true, true)).toContain('data-level="3"')
    expect(render(session(), false, true, 2)).toContain('data-level="3"')
    expect(render(session(), true, true, 9)).toContain('data-level="5"')
  })
})
