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
      <ApprovalCard sessionId="s1" requestId="ag-1" detail={detail} facts={{}} />
    </PlatformProvider>,
  )
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim() }
}

describe('the answers of a card', () => {
  it('have no frame, and are one yes and Deny whatever the card asks for, an older computer’s command or stored start included', () => {
    const cards: ApprovalDetail[] = [
      { kind: 'command', command: 'git push', cwd: '/srv/api' },
      { kind: 'project_access', from: { id: 'a', name: 'admin' }, to: { id: 'b', name: 'kit' }, text: 'go' },
      { kind: 'agent_start', project: { id: 'p', name: 'site' }, tool: 'Codex', preset: 'ask', text: 'write the parser' },
      { kind: 'other', raw: 'Delete 2 sessions in the session archive for good?', about: 'assistant_change' },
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
    expect(new Set(labels)).toEqual(new Set(['Allow', 'Deny', 'Create', 'Add']))
  })
})

describe('names on every line of a card', () => {
  const hidden = /[\u00ad\u200c\u200d]/
  it('shows each with no joiner: the question, the readouts and the notes', () => {
    const cards: ApprovalDetail[] = [
      { kind: 'project_access', from: { id: 'a', name: 'ad\u00admin' }, to: { id: 'b', name: 'tool\u200dkit', trusted: false }, text: 'go' },
      { kind: 'project_create', name: 'ap\u00adi', path: '/srv/api', machine: 'build\u00adbox', source: { git: 'https://x/api.git', branch: 'ma\u00adin' } },
      { kind: 'project_add', name: 'ap\u00adi', path: '/srv/api', machine: 'build\u00adbox', exists: true, folder: true, git: false, origin: null, text: 'add it' },
    ]
    for (const detail of cards) {
      const { text } = render(detail)
      expect(text, detail.kind).not.toMatch(hidden)
    }
    expect(render(cards[1]!).text).toContain('(branch ma in)')
    expect(render(cards[1]!).text).toContain('It is cloned with build box&#x27;s own git')
    expect(render(cards[2]!).text).toMatch(/Add the folder ap i on build box as a project\?/)
  })

  it('names a name with nothing left of it', () => {
    expect(render({ kind: 'project_access', from: { id: 'a', name: '\u200d' }, to: { id: 'b', name: 'kit' }, text: 'go' }).text).toContain('Let "(no name)" use mini apps from "kit"?')
  })
})
