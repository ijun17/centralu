import type { Locator } from '@playwright/test'

export const textRows = (input: Locator) =>
  input.evaluate((el) => {
    const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(el)
    return Math.round((el.scrollHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)) / parseFloat(lineHeight))
  })
