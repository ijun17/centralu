import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { inFlightKey } from '../../store/sessions/answers.js'
import type { AppState } from '../../store/store.js'

const state: Pick<AppState, 'skillProposals' | 'mcpProposals' | 'approvalsInFlight'> = {
  approvalsInFlight: {},
  skillProposals: [{ name: 'weekly-report', content: 'Every Friday, write the summary.' }],
  mcpProposals: [{ name: 'browser', command: 'npx', args: ['-y', 'browser-mcp'], why: 'read a page' }],
}
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { ProposalCard } = await import('./ProposalCard.jsx')
const { RowsSettled } = await import('./RowApproval.jsx')

const card = (kind: 'skill' | 'mcp', name: string, settled = true): string =>
  renderToStaticMarkup(
    <RowsSettled.Provider value={settled}>
      <ProposalCard proposal={{ kind, name }} />
    </RowsSettled.Provider>,
  )

it('says it restarts the Assistant for a skill alone: a server is installed without one (#3477)', () => {
  expect(card('skill', 'weekly-report')).toContain('Save &amp; restart')
  const server = card('mcp', 'browser')
  expect(server).toContain('>Install<')
  expect(server).toContain('npx -y browser-mcp')
  expect(server).not.toContain('restart')
})

it('takes no answer while the Inbox’s rows have just moved (#3477)', () => {
  expect(card('skill', 'weekly-report', false).match(/ disabled=""/g)).toHaveLength(2)
  expect(card('skill', 'weekly-report')).not.toContain(' disabled=""')
})

it('keeps the keyboard on its buttons while an answer is on its way, and draws them as taking no press', () => {
  state.approvalsInFlight = { [inFlightKey('mcp', 'browser')]: true }
  expect(card('mcp', 'browser').match(/ aria-disabled="true"/g)).toHaveLength(2)
  expect(card('mcp', 'browser')).not.toContain(' disabled=""')
  expect(card('skill', 'weekly-report')).not.toContain('aria-disabled="true"')
})
