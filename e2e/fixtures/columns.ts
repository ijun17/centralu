import type { Page } from '@playwright/test'

export async function columnsThrough(page: Page, grid: string, change: () => Promise<unknown>): Promise<number[]> {
  await page.evaluate((sel) => {
    const w = window as any
    const el = document.querySelector(sel)!
    const count = () => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length
    w.__columns = [count()]
    w.__columnsWatch = new MutationObserver(() => {
      const n = count()
      if (n !== w.__columns.at(-1)) w.__columns.push(n)
    })
    w.__columnsWatch.observe(el, { attributes: true, attributeFilter: ['style'] })
  }, grid)
  await change()
  return page.evaluate(
    () =>
      new Promise<number[]>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const w = window as any
            w.__columnsWatch.disconnect()
            done(w.__columns)
          }),
        ),
      ),
  )
}
