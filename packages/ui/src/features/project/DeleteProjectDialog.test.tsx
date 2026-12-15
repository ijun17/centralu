import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MachineInfo, ProjectInfo } from '@cc/protocol/client'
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

  it('offers no Trash box for a project on a linked machine whose build does not say it can move a folder to its trash', () => {
    useStore.setState({ machines: { m1: machine('connected') } })
    const html = draw(project({ machine: 'm1' }))
    expect(html).not.toContain('delete-project-files-toggle')
    expect(box(html)).toBeUndefined()
  })
})

const machine = (status: MachineInfo['status'], trashesFolders?: boolean) => ({ id: 'm1', name: 'Remote box', status, ...(trashesFolders === undefined ? {} : { trashesFolders }) }) as MachineInfo

describe("the Trash box for a linked machine's project (#2874)", () => {
  it("offers to move the folder to that machine's Trash, naming it, when the machine says it can", () => {
    useStore.setState({ machines: { m1: machine('connected', true) } })
    const html = draw(project({ machine: 'm1' }))
    expect(html).toContain('Move the folder to the Trash on Remote box too')
    expect(box(html)).not.toContain('disabled')
  })

  it('shows the box disabled, with why, while that machine is away', () => {
    useStore.setState({ machines: { m1: machine('unreachable', true) } })
    const html = draw(project({ machine: 'm1' }))
    expect(box(html)).toContain('disabled')
    expect(html).toContain('Remote box is not connected, so its folder can only stay.')
  })
})
