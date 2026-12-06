import type { Locator } from '@playwright/test'

/**
 * Waits for every entrance and exit on the element and inside it to end (the ones that run for ever are left), so its
 * place, size and opacity are the ones it keeps: a popover comes in from 8px off and from transparent (design-system.md §9)
 */
export const entrancesOver = (el: Locator) =>
  el.evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished)))
