import { describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '@cc/platform/ports'
import { resolveConfig } from 'vite'
import { MockPlatform } from '@cc/platform/mock'
import { besideTheApp, devTabOf, watchHost } from '../apps/web/src/dev-tab.js'
import { keepDraftsIn, useStore } from '@cc/ui'

const tabStorage = (kept = new Map<string, string>()) => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }) as Storage

function page(hash: string, kept = new Map<string, string>()) {
  const replaced: string[] = []
  const history = { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void replaced.push(String(url)) }
  return { kept, replaced, tab: devTabOf({ hash, pathname: '/', search: '' }, tabStorage(kept), history) }
}

describe('the dev tab', () => {
  it('adds its own key to the code, clears the address, and has the same pair after a reload', () => {
    const opened = page('#port=4100&code=abc')
    expect(opened.tab?.VITE_HOST_URL).toBe('ws://127.0.0.1:4100')
    expect(opened.tab?.VITE_HOST_TOKEN).toMatch(/^abc\.[A-Za-z0-9+/]{44}$/)
    expect(opened.replaced).toEqual(['/'])
    expect(page('', opened.kept).tab).toEqual(opened.tab)
    expect(page('#port=4100&code=abc').tab).not.toEqual(opened.tab)
  })

  it('is no tab of a window without a code', () => {
    expect(page('')).toMatchObject({ tab: null, replaced: [] })
  })

  it.each<[string, ConnectionState[], boolean]>([
    ['the connection drops', ['connected', 'disconnected', 'connecting'], false],
    ['the host is gone', ['connected', 'disconnected', 'connecting', 'disconnected'], true],
    ['a reload finds no host', ['disconnected'], true],
    ['the host answers again', ['disconnected', 'connecting', 'connected'], false],
  ])('says that Centralu restarted or not when %s', (_when, states, said) => {
    let tell: (s: ConnectionState) => void = () => {}
    let gone = false
    watchHost({ onConnectionChange: (cb) => ((tell = cb), () => {}) }, (g) => (gone = g))
    for (const s of states) tell(s)
    expect(gone).toBe(said)
  })

  it('starts from the app\'s layout, then keeps its own and leaves the app\'s alone', async () => {
    const app = new MockPlatform()
    await app.workspace.save({ layout: { view: 'grid' } })
    const storage = tabStorage()
    const tab = besideTheApp(app, storage)
    expect(await tab.workspace.load()).toEqual({ view: 'grid' })
    await tab.workspace.save({ layout: { view: 'focus' } })
    expect(await app.workspace.load()).toEqual({ view: 'grid' })
    expect(await besideTheApp(app, storage).workspace.load()).toEqual({ view: 'focus' })
  })

  it('raises no notification of its own', async () => {
    const app = new MockPlatform()
    const notify = vi.spyOn(app.system, 'notify')
    await besideTheApp(app, tabStorage()).system.notify('Done', 'A session finished')
    expect(notify).not.toHaveBeenCalled()
  })

  it('has an unsent draft again after a reload, with its files but without their bytes', () => {
    const storage = tabStorage()
    const stop = keepDraftsIn(storage)
    const image = { kind: 'image' as const, path: '/tmp/a.png', name: 'a.png', mime: 'image/png', data: 'AAAA' }
    useStore.getState().setDraft('s1', { text: 'half a thought', attachments: [image] })
    stop()
    useStore.setState({ drafts: {} })

    keepDraftsIn(storage)()
    const { data: _, ...file } = image
    expect(useStore.getState().drafts).toEqual({ s1: { text: 'half a thought', attachments: [file] } })
  })

  it.each([
    ['1', /^default-src 'self'; .*script-src 'self' 'unsafe-inline'/],
    ['', undefined],
  ])('is served under the app\'s content policy only by dev:live (%j)', async (live, policy) => {
    vi.stubEnv('CC_DEV_LIVE', live)
    vi.resetModules()
    const { default: config } = await import('../apps/web/vite.config.js')
    const { server } = await resolveConfig({ configFile: false, ...config }, 'serve')
    const served = server.headers['content-security-policy']
    if (policy) expect(served).toMatch(policy)
    else expect(served).toBeUndefined()
  })
})
