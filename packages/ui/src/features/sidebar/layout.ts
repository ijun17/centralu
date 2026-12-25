import type { CSSProperties } from 'react'

export const INDENT = { 1: '[--row-indent:46px]', 2: '[--row-indent:66px]', 3: '[--row-indent:86px]', 4: '[--row-indent:106px]', 5: '[--row-indent:126px]' } as const
export const MAX_LEVEL = 5
export const SIDEBAR_VARS = { '--color-line': 'var(--color-line-chrome)' } as CSSProperties
export const GUTTER_WIDTH = 'w-7'
export const GROUP_END = 'pb-2.5'
export const ROW_MENU_PAD = 'pr-10'
export const ROW_PAD = 'pl-(--row-indent)'
const ROW = 'flex w-full items-center rounded-md text-left text-md transition-colors focus-visible:-outline-offset-1'
const ON_SCREEN = 'bg-surface-selected text-ink'
const pressable = (onScreen: boolean): string =>
  `${ROW} ${onScreen ? ON_SCREEN : 'text-ink-muted hover:bg-surface-selected/50 hover:text-ink'}`
export const menuRow = (onScreen: boolean): string => `${pressable(onScreen)} h-7.25 gap-2.25 px-2.25 font-medium tracking-tight`
export const rowButton = (onScreen: boolean, pad: string): string => `${pressable(onScreen)} h-6.75 gap-2 ${ROW_PAD} ${pad}`
export const projectRow = (onScreen: boolean): string =>
  `group ${ROW} h-7.25 cursor-pointer gap-2 pl-0.5 pr-1.5 [&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))_[data-fold-trigger]_button]:text-ink ${
    onScreen ? ON_SCREEN : '[&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))]:bg-surface-selected/50'
  }`
export const rowMenuSpot = (menuOpen: boolean): string =>
  `absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 ${
    menuOpen ? 'opacity-100' : 'opacity-0'
  }`
export const DISCLOSURE_BUTTON = 'size-6'
export const DISCLOSURE_ICON = 14
