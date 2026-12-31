import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ProjectInfo } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { resetStore } from '../../store/store.test-helpers.js'
import type { AppState } from '../../store/state.js'

vi.mock('../../components/Modal.jsx', () => ({ Modal: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector(real.useStore.getState())
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})
const { useStore } = await import('../../store/store.js')
const { NewSessionDialog } = await import('./NewSessionDialog.jsx')

const draw = (over: object) => {
  const project = ProjectInfo.parse({ id: 'p1', name: 'Demo', path: '/work/demo', trusted: true, defaultTool: 'claude', ...over })
  useStore.setState({ projects: { p1: project }, newSessionWorktree: true })
  return renderToStaticMarkup(
    <PlatformProvider platform={new MockPlatform()}>
      <NewSessionDialog projectId="p1" onClose={() => {}} />
    </PlatformProvider>,
  )
}
const start = (html: string) => /<button[^>]*data-testid="create-session-confirm"[^>]*>/.exec(html)?.[0]

describe('a new session in a worktree while the git state is not read yet (#3188)', () => {
  it('waits for the branch it would start from', () => {
    resetStore()
    const unread = draw({ gitUnread: true })
    expect(unread).toContain('data-testid="new-session-git-loading"')
    expect(start(unread)).toContain('disabled=""')
    const read = draw({ git: { branch: 'main', changedFiles: 0, isRepo: true } })
    expect(read).not.toContain('data-testid="new-session-git-loading"')
    expect(start(read)).not.toContain('disabled=""')
  })
})

describe('a new session in a project where nobody picked an agent (#3388)', () => {
  it('marks none, lists no past conversations and holds Start until one is picked', () => {
    resetStore()
    useStore.setState({ tools: [{ name: 'claude', label: 'Claude Code', mark: 'C', install: '', login: '', deletesConversation: true }, { name: 'codex', label: 'Codex', mark: 'X', install: '', login: '', deletesConversation: true }] })
    const git = { branch: 'main', changedFiles: 0, isRepo: true }
    const none = draw({ git, defaultTool: null })
    expect(none).toContain('data-testid="tool-option-codex"')
    expect(none).not.toContain('aria-checked="true"')
    expect(none).not.toContain('data-testid="past-sessions"')
    expect(start(none)).toContain('disabled=""')
    const picked = draw({ git, defaultTool: 'codex' })
    expect(picked).toMatch(/aria-checked="true"[^>]*data-testid="tool-option-codex"/)
    expect(picked).toContain('data-testid="past-sessions"')
    expect(start(picked)).not.toContain('disabled=""')
  })
})
