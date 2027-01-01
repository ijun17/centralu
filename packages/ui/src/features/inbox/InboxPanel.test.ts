import { expect, it } from 'vitest'
import { besideOrAcross, roomForPane } from './InboxPanel.jsx'

it('the Inbox stays at its capsule while it fits to the right of it, and slides left by what is missing', () => {
  const window = 1264
  expect(besideOrAcross({ right: 1100, window }, true)).toEqual({ maxWidth: window, left: 0 })
  expect(besideOrAcross({ right: 880, window }, true).left).toBe(0)
  expect(besideOrAcross({ right: 800, window }, true).left).toBe(-80)
  expect(besideOrAcross({ right: 800, window }, false).left).toBe(0)
})

it('the pane stands beside the list in every window wide enough for both, wherever the capsule is, and the panel never leaves the window', () => {
  for (let window = 300; window < 1400; window += 10)
    for (let from = 0; from < 300; from += 10) {
      const room = { right: window - from, window }
      const wide = roomForPane(room)
      const { left, maxWidth } = besideOrAcross(room, wide)
      const width = Math.min(wide ? 880 : 560, maxWidth)
      expect(wide).toBe(window >= 880)
      expect(from + left, `${window} from ${from}`).toBeGreaterThanOrEqual(0)
      expect(from + left + width, `${window} from ${from}`).toBeLessThanOrEqual(window)
    }
})
