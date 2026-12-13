import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '@cc/protocol/client'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { resetStore } from '../../store/store.test-helpers.js'
import { useStore } from '../../store/store.js'

vi.mock('../../components/Modal.jsx', () => ({ Modal: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
const { DeleteProjectDialog } = await import('./DeleteProjectDialog.jsx')

const project = (over: Partial<ProjectInfo> = {}): ProjectInfo => ({ id: 'p1', name: 'Demo', path: '/work/demo', ...over }) as ProjectInfo
const draw = (p: ProjectInfo) =>
  renderToStaticMarkup(
    <PlatformProvider platform={new MockPlatform()}>
      <DeleteProjectDialog project={p} onClose={() => {}} />
    </PlatformProvider>,
  )
const box = (html: string) => /<input[^>]*type="checkbox"[^>]*>/.exec(html)?.[0]

beforeEach(() => {
  resetStore()
  useStore.setState({ machines: {} })
})

describe('the Delete project dialog\'s Trash box (#2865)', () => {
  it('offers "Move the folder to the Trash too" for a project on this computer, unticked, so deleting never reaches the folder unasked', () => {
    const html = draw(project())
    expect(html).toContain('data-testid="delete-project-files-toggle"')
    expect(html).toContain('Move the folder to the Trash too')
    expect(box(html)).toBeDefined()
    expect(box(html)).not.toContain('checked')
    expect(html).toContain('data-testid="delete-project-note"')
    expect(html).not.toContain('data-testid="delete-project-warning"')
  })

  it('offers no Trash box for a project on a linked machine: the Trash is this computer\'s and the folder is on the other machine', () => {
    const html = draw(project({ machine: 'm1' }))
    expect(html).not.toContain('delete-project-files-toggle')
    expect(html).not.toContain('Move the folder to the Trash too')
    expect(box(html)).toBeUndefined()
  })
})
