import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import type { ExternalCatalogApp } from '../../store/app-catalog.js'
import type { ProjectMiniapp } from '../../store/appKeys.js'
import { MiniappSecrets } from './MiniappSecrets.jsx'

const platform = {} as unknown as Platform
function miniapp(info: Partial<ProjectMiniapp>): ExternalCatalogApp {
  return {
    kind: 'external',
    key: 'p1/keys',
    appId: 'keys',
    projectId: 'p1',
    title: 'Keys',
    info: { appId: 'keys', projectId: 'p1', secrets: [{ name: 'API_KEY', set: false }], ...info } as ProjectMiniapp,
    status: { kind: 'idle' } as unknown as ExternalCatalogApp['status'],
  }
}
const render = (a: ExternalCatalogApp) =>
  renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <MiniappSecrets app={a} />
    </PlatformProvider>,
  )

describe('the Secrets section when the saved secrets could not be read (#944)', () => {
  it('says nothing more while the file reads', () => {
    expect(render(miniapp({}))).not.toContain('secrets-unreadable')
  })

  it('names the copy the file was moved to, and saving stays open', () => {
    const html = render(miniapp({ secretsUnreadable: { movedTo: 'app-secrets.json.unreadable-1700000000000', at: 1 } }))
    expect(html).toContain('data-testid="secrets-unreadable"')
    expect(html).toContain('were moved to <span class="font-mono">app-secrets.json.unreadable-1700000000000</span>')
    expect(html).not.toMatch(/data-testid="secret-save"[^>]*title=/)
  })

  it('says why the file could not be read, moved aside or still in place, on the line and on the Save button', () => {
    const moved = render(miniapp({ secretsUnreadable: { movedTo: 'app-secrets.json.unreadable-1', at: 1, reason: 'it is not valid JSON' } }))
    expect(moved).toContain('The saved secrets could not be read (it is not valid JSON) and were moved to')
    const stuck = render(miniapp({ secretsUnreadable: { movedTo: null, at: 1, reason: 'Centralu may not read it (EACCES)' } }))
    expect(stuck).toContain('cannot be read: Centralu may not read it (EACCES). Nothing can be saved until it is fixed or removed')
    const save = /<button[^>]*data-testid="secret-save"[^>]*>/.exec(stuck)?.[0] ?? ''
    expect(save).toContain('disabled=""')
    expect(save).toContain('title="The saved secrets file cannot be read: Centralu may not read it (EACCES). Nothing is saved until it is fixed or removed"')
  })

  it('says a file still in place blocks saving, and the Save button says why', () => {
    const html = render(miniapp({ secretsUnreadable: { movedTo: null, at: 1 } }))
    expect(html).toContain('Nothing can be saved until it is fixed or removed')
    expect(html).toMatch(/disabled=""[^>]*title="The saved secrets file cannot be read, so nothing is saved until it is fixed or removed"[^>]*data-testid="secret-save"/)
  })
})

describe('the secret fields', () => {
  it('hide what is typed in a password field, so a screen share never shows the value', () => {
    const html = render(miniapp({}))
    expect(/<input[^>]*data-testid="secret-input"[^>]*>/.exec(html)?.[0]).toContain('type="password"')
  })

  it('offer no field for a secret that is set, and never carry its value: only Replace opens an empty one', () => {
    const html = render(miniapp({ secrets: [{ name: 'API_KEY', set: true }] }))
    expect(html).not.toContain('data-testid="secret-input"')
    expect(html).toContain('data-testid="secret-replace"')
  })
})
