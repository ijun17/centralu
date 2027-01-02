import type { MouseEvent } from 'react'

const STEPS_IN = { 1: '[--steps-in:0]', 2: '[--steps-in:1]', 3: '[--steps-in:2]', 4: '[--steps-in:3]', 5: '[--steps-in:4]' } as const
export type RowLevel = keyof typeof STEPS_IN
export const MAX_LEVEL = 5
export const GUTTER_WIDTH = 'w-7'
export const GROUP_END = 'pb-2.5'
export const ROW_PAD = 'pl-1.5'
export const rowStart = (level: RowLevel): string => `${STEPS_IN[level]} ml-[calc(24px+var(--steps-in)*clamp(4px,(100%-123px)/5,20px))]`
const ROW = 'flex items-center rounded-md text-left text-md transition-colors'
const FOCUS = 'focus-visible:-outline-offset-1'
const ON_SCREEN = 'bg-surface-selected text-ink'
const pressable = (onScreen: boolean): string =>
  `${ROW} ${onScreen ? ON_SCREEN : 'text-ink-muted hover:bg-surface-selected/50 hover:text-ink'}`
export const menuRow = (onScreen: boolean): string => `${pressable(onScreen)} ${FOCUS} h-7.25 w-full gap-2.25 px-2.25 font-medium tracking-tight`
export const groupRow = (level: RowLevel, onScreen: boolean): string => `relative ${pressable(onScreen)} h-6.75 ${rowStart(level)}`
export const panelRow = (onScreen: boolean): string => `relative ${pressable(onScreen)} h-7.25`
const CLIPPED = 'min-w-0 flex-1 overflow-hidden supports-[overflow:clip]:overflow-clip'
export const ROW_CONTENT = `relative flex h-full ${CLIPPED}`
export const rowButton = `flex h-full ${CLIPPED} items-center gap-2 rounded-md text-left ${FOCUS} ${ROW_PAD}`
export const projectRow = (onScreen: boolean): string =>
  `group ${ROW} h-7.25 cursor-pointer gap-2 pl-0.5 pr-1.5 [&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))_[data-fold-trigger]_button]:text-ink ${
    onScreen ? ON_SCREEN : '[&:hover:not(:has(button:hover:not([data-fold-trigger]_button)))]:bg-surface-selected/50'
  }`
export const PROJECT_NAME = '-mx-0.5 flex min-w-0 items-baseline gap-1 overflow-x-clip px-0.5'
export const END_COLUMN = 'flex w-5.5 shrink-0 justify-center'
export const ROW_END = `mr-1.5 ${END_COLUMN} empty:pointer-events-none`
export const COUNTS_AND_ACTIONS = 'ml-auto flex shrink-0 items-center gap-[2.5px]'
export const pressBeside = (press: () => void) => (e: MouseEvent) => {
  if (e.target === e.currentTarget) press()
}
export const rowMenuSpot = (menuOpen: boolean): string =>
  `${ROW_END} transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 ${
    menuOpen ? 'opacity-100' : 'opacity-0'
  }`
export const DISCLOSURE_BUTTON = 'size-6'
export const DISCLOSURE_ICON = 14
