import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalDetail } from '@cc/protocol'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../store/store.js'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'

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

describe('the answers of a card', () => {
  it('have no frame, whatever the card asks for: Allow, Allow once, Create, Add, Deny and Always', () => {
    const cards: ApprovalDetail[] = [
      { kind: 'command', command: 'git push', cwd: '/srv/api' },
      { kind: 'project_access', from: { id: 'a', name: 'admin' }, to: { id: 'b', name: 'kit' }, text: 'go' },
      here,
      { kind: 'project_create', name: 'api', path: '/srv/api' },
      { kind: 'project_add', name: 'api', path: '/srv/api', exists: true, folder: true, git: false, origin: null, text: 'add it' },
    ]
    const labels = cards.flatMap((detail) =>
      [...render(detail).html.matchAll(/<button[^>]*class="([^"]*)"[^>]*data-testid="approve-[^>]*>.*?<\/kbd>([^<]*)<\/button>/g)].map(([, look, label]) => {
        expect(look, label).toContain('rounded-md')
        expect(look, label).not.toMatch(/border|rounded-full/)
        return label
      }),
    )
    expect(new Set(labels)).toEqual(new Set(['Allow', 'Deny', 'Always allow', 'Allow once', 'Always for this pair', 'Create', 'Add']))
  })
})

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
    expect(render({ kind: 'project_access', from: { id: 'a', name: '\u200d' }, to: { id: 'b', name: 'kit' }, text: 'go' }).text).toContain('Let "(no name)" use mini apps from "kit"?')
  })
})
