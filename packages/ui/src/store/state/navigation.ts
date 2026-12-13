import type { NavHistory } from '../navHistory.js'

export type NavigationSlice = {
  view: 'focus' | 'grid' | 'assistant' | 'app'
  setView(view: 'focus' | 'grid' | 'assistant'): void
  nav: NavHistory
  goBack(): void
  goForward(): void
}
