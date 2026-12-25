import type { KeyboardEvent, MouseEvent, SyntheticEvent } from 'react'
import { isPlainEnter } from '../app/keys.js'

export type MenuPoint = { x: number; y: number; byKey?: true }

export const isMenuKey = (e: KeyboardEvent): boolean =>
  isPlainEnter(e.nativeEvent) && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey

let last: 'pointer' | 'key' | 'opening key' = 'pointer'
const keyIsUp = () => {
  last = 'key'
}

export function contextMenu(open: (at: MenuPoint) => void) {
  const isMine = (e: SyntheticEvent) => e.target instanceof Element && e.currentTarget.contains(e.target) && !e.target.closest('input')
  const openByKey = (from: EventTarget) => {
    if (last === 'opening key' || !(from instanceof HTMLElement)) return
    last = 'opening key'
    window.addEventListener('keyup', keyIsUp, { once: true, capture: true })
    const { left, bottom } = from.getBoundingClientRect()
    open({ x: left, y: bottom, byKey: true })
  }
  return {
    onPointerDown: () => {
      last = 'pointer'
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (!isMine(e)) return
      if (!isMenuKey(e)) {
        last = 'key'
        return
      }
      e.preventDefault()
      openByKey(e.target)
    },
    onContextMenu: (e: MouseEvent) => {
      if (!isMine(e)) return
      e.preventDefault()
      if (last === 'pointer') open({ x: e.clientX, y: e.clientY })
      else openByKey(e.target)
    },
  }
}
