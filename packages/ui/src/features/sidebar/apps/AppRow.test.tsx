import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { ExternalAppInfo } from '@cc/protocol'
import type { AppState } from '../../../store/store.js'
import { buildCatalog } from '../../../store/app-catalog.js'

let state: Partial<AppState> = {}
vi.mock('../../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { AppRow } = await import('./AppRow.jsx')

beforeEach(() => {
  state = {}
})

function app(over: Partial<ExternalAppInfo> = {}) {
  const info = { appId: 'x', projectId: null, name: 'X', status: 'stopped', ...over } as ExternalAppInfo
  return buildCatalog([info]).external[0]!
}

const waiting = (over: Partial<SessionSummary> = {}) =>
  ({ id: 's1', name: 'builder', tool: 'claude', state: 'waiting_approval', live: true, pendingQuestions: [], appId: 'x', projectId: null, ...over }) as unknown as SessionSummary

const render = (a: ReturnType<typeof app>, sessions: SessionSummary[]) =>
  renderToStaticMarkup(<AppRow app={a} sessions={sessions} folded={false} onFold={() => {}} />)

describe('an app row says "asks you" for its own sessions only (#1143 U6)', () => {
  it("does not take a linked machine's session of the same app id for this computer's app", () => {
    state = { sessions: { s1: waiting({ machine: 'm1' } as Partial<SessionSummary>) } }
    expect(render(app(), [])).not.toContain('asks you')
  })

  it("lights the machine's row for the session of that machine", () => {
    const m1 = app({ machine: 'm1' })
    state = { sessions: { s1: waiting({ machine: 'm1' } as Partial<SessionSummary>) } }
    const html = render(m1, [waiting({ machine: 'm1' } as Partial<SessionSummary>)])
    expect(html).toContain('asks you')
  })

  it('lights a project app for its waiting session, and not for a finished one', () => {
    const p = app({ projectId: 'p1' })
    expect(render(p, [waiting({ projectId: 'p1' })])).toContain('asks you')
    expect(render(p, [waiting({ projectId: 'p1', state: 'idle' })])).not.toContain('asks you')
  })
})

describe("an add-on's own icon (#2868)", () => {
  const icon = { mime: 'image/png', data: 'iVBORw0KGgo=' }

  it('stands on its row as an image, and the generic icon stands there without one', () => {
    expect(render(app({ icon }), [])).toContain('<img src="data:image/png;base64,iVBORw0KGgo=" alt=""')
    expect(render(app(), [])).not.toContain('<img')
  })
})

describe('an app holding busy (#1928)', () => {
  const busy = () => app({ status: 'running', busy: 'merge queue, 1 item' })

  it('writes nothing on the row; the reason is the name of its square Stop icon', () => {
    const html = render(busy(), [])
    expect(html).not.toContain('app-row-hint')
    expect(html).not.toContain('>Running')
    expect(html).toMatch(/<button[^>]*aria-label="Stop X: running merge queue, 1 item\. It starts again the next time something needs it"[^>]*data-testid="app-stop-[^"]*"[^>]*><svg[^>]*><rect/)
    expect(html).not.toContain('>Stop<')
    expect(html).toContain('pr-9')
    expect(html).not.toContain('pr-14')
  })

  it('still says "asks you" when it waits on the person, beside the Stop icon', () => {
    const html = render(busy(), [waiting()])
    expect(html).toContain('asks you')
    expect(html).toContain('data-testid="app-stop-')
    expect(html).toContain('pr-9')
  })
})
