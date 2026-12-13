import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appKeyOf } from '@cc/core'
import { gridAppViewKey } from '../../store/store.js'
import { placeSlots, registerSlot, registerSlottedView } from './slots.js'

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('document', { documentElement: {} })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
})

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const off of cleanups.splice(0)) off()
  vi.unstubAllGlobals()
})

function slotted(key: string): CSSStyleDeclaration {
  const box = { left: 10, top: 20, width: 300, height: 200 }
  const slot = { isConnected: true, getBoundingClientRect: () => box } as unknown as HTMLElement
  const block = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    clientLeft: 0,
    clientTop: 0,
  }
  const view = { offsetParent: block, style: {} } as unknown as HTMLElement
  cleanups.push(registerSlot(key, slot), registerSlottedView(key, view))
  return view.style
}

describe('placeSlots', () => {
  it('places a view over its slot, converting from the slot’s rect to the containing block', () => {
    const view = slotted(gridAppViewKey(null, 'notes'))
    expect([view.left, view.top, view.width, view.height]).toEqual(['10px', '20px', '300px', '200px'])
  })

  it('never hides a view or takes the pointer from its frame — the project screen’s and the grid’s alike', () => {
    const pinned = slotted(appKeyOf('p1', 'slider'))
    const onGrid = slotted(gridAppViewKey('p1', 'slider'))
    placeSlots()
    for (const view of [pinned, onGrid]) {
      expect([view.visibility, view.display, view.pointerEvents]).toEqual([undefined, undefined, undefined])
    }
  })
})
