import { useEffect, useState } from 'react'
import { ShellBanner } from '@cc/ui'
import type { ConnectionState, Platform, Unsubscribe } from '@cc/platform/ports'

const KEPT = 'cc-dev-tab'
const LAYOUT = 'cc-dev-tab-layout'
const KEY_BYTES = 33

export type DevTab = { readonly VITE_HOST_URL: string; readonly VITE_HOST_TOKEN: string }

export function devTabOf(address: Pick<Location, 'hash' | 'pathname' | 'search'>, kept: Storage, history: Pick<History, 'replaceState'>): DevTab | null {
  const given = new URLSearchParams(address.hash.slice(1))
  const port = /^\d{1,5}$/.exec(given.get('port') ?? '')?.[0]
  const code = given.get('code')
  if (port && code) {
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(KEY_BYTES))))
    kept.setItem(KEPT, `${port} ${code}.${key}`)
    history.replaceState(null, '', address.pathname + address.search)
  }
  const [keptPort, token] = kept.getItem(KEPT)?.split(' ') ?? []
  return keptPort && token ? { VITE_HOST_URL: `ws://127.0.0.1:${keptPort}`, VITE_HOST_TOKEN: token } : null
}

export function besideTheApp(platform: Platform, tab: Storage): Platform {
  const workspace: Platform['workspace'] = {
    load: async () => {
      const own: unknown = JSON.parse(tab.getItem(LAYOUT) ?? 'null')
      return typeof own === 'object' && own !== null ? { ...own } : platform.workspace.load()
    },
    save: async ({ layout }) => tab.setItem(LAYOUT, JSON.stringify(layout)),
  }
  return { ...platform, workspace, host: { devServer: async () => ({ url: null }) }, system: Object.assign(platform.system, { notify: async () => {} }) }
}

export function watchHost(events: Pick<Platform['events'], 'onConnectionChange'>, setGone: (gone: boolean) => void): Unsubscribe {
  let was: ConnectionState = 'connecting'
  return events.onConnectionChange((now) => {
    if (now === 'connected') setGone(false)
    if (now === 'disconnected' && was === 'connecting') setGone(true)
    was = now
  })
}

export function NotConnectedBanner({ events }: { events: Platform['events'] }) {
  const [gone, setGone] = useState(false)
  useEffect(() => watchHost(events, setGone), [events])
  if (!gone) return null
  return (
    <ShellBanner role="status" testId="dev-tab-not-connected">
      This tab is no longer connected. Open it again from Centralu.
    </ShellBanner>
  )
}
