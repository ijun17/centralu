import type { Locator } from '@playwright/test'

export const entrancesOver = (el: Locator) =>
  el.evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished)))
