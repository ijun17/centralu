import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalDetail } from '@cc/protocol'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../store/store.js'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'

/*
 * start_agent's card on a linked machine (#1038) drawn as the session shows it. renderToStaticMarkup reads a zustand store's initial state,
 * so `useStore` is replaced by one that reads `state` (as in RowApproval.test.tsx).
 */
let state: Partial<AppState> = {}
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { ApprovalCard } = await import('./ApprovalCard.jsx')

const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥' } } } as unknown as Platform

beforeEach(() => {
  state = { approvalsInFlight: {} }
})

function render(detail: ApprovalDetail): { html: string; text: string } {
  const html = renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <ApprovalCard sessionId="s1" requestId="ag-1" detail={detail} />
    </PlatformProvider>,
  )
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim() }
}

const here: Extract<ApprovalDetail, { kind: 'agent_start' }> = { kind: 'agent_start', project: { id: 'p', name: 'site' }, tool: 'Codex', preset: 'ask', text: 'write the parser' }

describe('the start-agent card', () => {

  // #1038: nothing is remembered for another machine's project (#700)
  it('names the machine of a child started on one, and offers only allow once and deny', () => {
    const { html, text } = render({ ...here, machine: 'Windows PC' })
    expect(text).toContain('Start Codex in "site" on "Windows PC", with ask permissions, to write the parser?')
    expect(text).toContain('It opens on Windows PC')
    expect(html).toContain('data-testid="approve-allow"')
    expect(html).toContain('data-testid="approve-deny"')
    expect(html).not.toContain('data-testid="approve-always"')
    expect(html).not.toContain('data-testid="approve-always-project"')
  })
})

// #2755: a joiner or a soft hyphen between two letters is invisible; every line of a card shows a name as core builds it
describe('names on every line of a card', () => {
  const hidden = /[\u00ad\u200c\u200d]/
  it('shows each with no joiner: the question, what Always remembers, the untrusted note, the readouts and the notes', () => {
    const cards: ApprovalDetail[] = [
      { kind: 'project_access', from: { id: 'a', name: 'ad\u00admin' }, to: { id: 'b', name: 'tool\u200dkit', trusted: false }, text: 'go' },
      { ...here, machine: 'build\u00adbox' },
      { kind: 'project_create', name: 'ap\u00adi', path: '/srv/api', machine: 'build\u00adbox', source: { git: 'https://x/api.git', branch: 'ma\u00adin' } },
      { kind: 'project_add', name: 'ap\u00adi', path: '/srv/api', machine: 'build\u00adbox', exists: true, folder: true, git: false, origin: null, text: 'add it' },
    ]
    for (const detail of cards) {
      const { text } = render(detail)
      expect(text, detail.kind).not.toMatch(hidden)
    }
    expect(render(cards[0]!).text).toContain('Always is remembered for ad min → tool kit')
    expect(render(cards[0]!).text).toContain('You have not trusted tool kit.')
    expect(render(cards[1]!).text).toContain('It opens on build box,')
    expect(render(cards[2]!).text).toContain('(branch ma in)')
    expect(render(cards[2]!).text).toContain('It is cloned with build box&#x27;s own git')
    expect(render(cards[3]!).text).toMatch(/Add the folder ap i on build box as a project\?/)
  })

  it('names a name with nothing left of it', () => {
    expect(render({ kind: 'project_access', from: { id: 'a', name: '\u200d' }, to: { id: 'b', name: 'kit' }, text: 'go' }).text).toContain('Let "(no name)" use apps from "kit"?')
  })
})
