import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../store/store.js'
import { appInfo, resetStore } from '../../store/store.test-helpers.js'

vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector(real.useStore.getState())
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})
const { useStore } = await import('../../store/store.js')
const { AppsPage } = await import('./AppsPage.jsx')

beforeEach(resetStore)

describe('a broken mini app that belongs to no project', () => {
  const broken = { ...appInfo('broken', { status: 'invalid', error: 'name is missing' }), projectId: null }

  it('is listed with its reason, alone or beside the others, without a switch', () => {
    useStore.setState({ unplacedMiniapps: [broken] })
    const html = renderToStaticMarkup(<AppsPage />)
    expect(html).toContain('In no project')
    expect(html).toContain('name is missing')
    expect(html).toContain('Invalid')
    expect(html).not.toContain('settings-apps-empty')
    expect(html).not.toContain('external-app-runs-here')
  })

  it('has no group while there is none', () => {
    expect(renderToStaticMarkup(<AppsPage />)).toContain('settings-apps-empty')
    expect(renderToStaticMarkup(<AppsPage />)).not.toContain('In no project')
  })
})
