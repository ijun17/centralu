import { describe, expect, it } from 'vitest'
import type { ConnectionState } from '@cc/platform/ports'
import { devTabOf, watchHost } from '../apps/web/src/dev-tab.js'

function page(hash: string, kept = new Map<string, string>()) {
  const replaced: string[] = []
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as Storage
  const history = { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void replaced.push(String(url)) }
  return { kept, replaced, tab: devTabOf({ hash, pathname: '/', search: '' }, storage, history) }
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
})
