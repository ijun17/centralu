import type { View } from '../../app/onscreen.js'
import type { NavHistory } from '../navHistory.js'

export type NavigationSlice = {
  view: View
  setView(view: Exclude<View, 'app' | 'report'>): void
  nav: NavHistory
  goBack(): void
  goForward(): void
}
