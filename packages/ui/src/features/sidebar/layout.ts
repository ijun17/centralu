import type { CSSProperties } from 'react'

export const INDENT = { 1: 'ml-[18px]', 2: 'ml-[34px]', 3: 'ml-[50px]', 4: 'ml-[66px]', 5: 'ml-[82px]' } as const
export const MAX_LEVEL = 5
export const GUIDE = 'before:absolute before:inset-y-0 before:-left-px before:w-px before:bg-line/60 before:content-[""]'
const GUTTER = 28
export const SIDEBAR_VARS = {
  '--sidebar-gutter': `${GUTTER}px`,
  '--color-line': 'var(--color-line-chrome)',
} as CSSProperties
export const GUTTER_WIDTH = 'w-(--sidebar-gutter)'
export const NAME_PAD = 'pl-[calc(var(--sidebar-gutter)+4px)]'
export const ROW_MENU_PAD = 'pr-10'
export const ROW_PAD = 'pl-[calc(var(--sidebar-gutter)+2px)]'
export const rowButton = (open: boolean, pad: string): string =>
  `flex w-full items-center gap-2 py-1.5 ${pad} text-left text-md transition-colors ${
    open
      ? `rounded-md bg-surface-hover/40 ${ROW_PAD} text-ink`
      : `rounded-md ${ROW_PAD} text-ink-muted hover:bg-surface-hover/25 hover:text-ink hover:ring-1 hover:ring-inset hover:ring-line`
  }`
export const rowMenuSpot = (menuOpen: boolean): string =>
  `absolute right-3 top-1/2 flex -translate-y-1/2 items-center transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 ${
    menuOpen ? 'opacity-100' : 'opacity-0'
  }`
export const DISCLOSURE_BUTTON = 'size-6'
export const DISCLOSURE_ICON = 14
