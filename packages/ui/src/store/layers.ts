export type CoveringLayers = {
  openLayers: number
  paletteOpen: boolean
  settingsOpen: boolean
  usageOpen: boolean
  inboxOpen: boolean
  overlay: unknown
}

export type OwnLayer = 'inbox' | 'overlay'

export function isCovered(st: CoveringLayers, own?: OwnLayer): boolean {
  return (
    st.openLayers > 0 ||
    st.paletteOpen ||
    st.settingsOpen ||
    st.usageOpen ||
    (own !== 'inbox' && st.inboxOpen) ||
    (own !== 'overlay' && st.overlay !== null)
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
