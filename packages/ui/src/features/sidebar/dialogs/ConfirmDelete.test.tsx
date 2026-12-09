import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../../store/store.js'
import { PlatformProvider } from '../../../app/PlatformProvider.jsx'

/*
 * The archive dialog as it first opens. renderToStaticMarkup draws the initial state: `useStore` reads a seeded state
 * (as in ConfirmHandoff.test.tsx) and the modal's portal is replaced by its children.
 */
const tools = [
  { name: 'claude', label: 'Claude Code', mark: 'C', install: '', deletesConversation: true },
  { name: 'antigravity', label: 'Antigravity', mark: 'A', install: '', deletesConversation: false },
  { name: 'codex', label: 'Codex', mark: 'X', install: '' },
]
vi.mock('../../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), tools } as unknown as AppState)
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})
vi.mock('../../../components/Modal.jsx', () => ({ Modal: ({ children }: { children: ReactNode }) => <div>{children}</div> }))

const { ConfirmDelete } = await import('./ConfirmDelete.jsx')

const platform = { agents: { worktreeStatus: () => new Promise(() => {}), archiveLosses: () => new Promise(() => {}) } } as unknown as Platform
const render = (tool: string) =>
  renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <ConfirmDelete sessionId="s1" name="Fix login" tool={tool} onConfirm={() => {}} onDone={() => {}} onCancel={() => {}} />
    </PlatformProvider>,
  )

describe('the archive dialog and the tool’s conversation file', () => {
  it('offers to delete the file of a tool this build runs, on by default', () => {
    const html = render('claude')
    expect(html).toContain('data-testid="delete-external-toggle"')
    expect(html).toContain('the conversation file in Claude Code is deleted too')
  })

  it('offers it for a tool an older host lists, which says nothing of it and deletes as before', () => {
    expect(render('codex')).toContain('data-testid="delete-external-toggle"')
  })

  it.each(['antigravity', 'gone'])('neither offers nor promises it for %s, which has no delete for it, or is not run here', (tool) => {
    const html = render(tool)
    expect(html).not.toContain('delete-external-toggle')
    expect(html).not.toContain('delete-external-warning')
    expect(html).not.toContain('conversation file')
    expect(html).toContain('data-testid="delete-trash-note"')
  })
})
