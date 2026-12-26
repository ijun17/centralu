import type { Locator } from '@playwright/test'

export const entrancesOver = (el: Locator) =>
  el.evaluate(async (node) => {
    const running = () =>
      node.getAnimations({ subtree: true }).filter((a) => a.playState !== 'finished' && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)))
    for (let left = running(); left.length > 0; left = running()) await Promise.allSettled(left.map((a) => a.finished))
  })
