export type CoveringLayers = {
  openLayers: number
  paletteOpen: boolean
  settingsOpen: boolean
  usageOpen: boolean
  inboxOpen: boolean
  schedulesOpen: boolean
  overlay: unknown
  hostRequests: readonly unknown[]
}

export type LayerLeftOut = 'inbox' | 'overlay' | 'request'

export function isCovered(st: CoveringLayers, leftOut?: LayerLeftOut): boolean {
  return (
    st.openLayers > 0 ||
    st.paletteOpen ||
    st.settingsOpen ||
    st.usageOpen ||
    st.schedulesOpen ||
    (leftOut !== 'inbox' && st.inboxOpen) ||
    (leftOut !== 'overlay' && st.overlay !== null) ||
    (leftOut !== 'request' && st.hostRequests.length > 0)
  )
}

export function dialogOpen(st: Pick<CoveringLayers, 'openLayers' | 'settingsOpen' | 'usageOpen'>): boolean {
  return st.openLayers > 0 || st.settingsOpen || st.usageOpen
}

export type WindowLayers = Pick<CoveringLayers, 'paletteOpen' | 'settingsOpen' | 'usageOpen' | 'inboxOpen'>

export function coveringLayerOpened(prev: WindowLayers, next: WindowLayers): boolean {
  return (
    (next.paletteOpen && !prev.paletteOpen) ||
    (next.settingsOpen && !prev.settingsOpen) ||
    (next.usageOpen && !prev.usageOpen) ||
    (next.inboxOpen && !prev.inboxOpen)
  )
}
