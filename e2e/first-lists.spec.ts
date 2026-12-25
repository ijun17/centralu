import { expect, test, type Page } from '@playwright/test'
import { LAYOUTS } from '@cc/protocol/sidebar-layout'

const SECOND_WAIT_MS = 5_000
const SHOWN = 'Could not read the projects and sessions: disk I/O error'

async function opensWithABrokenList(page: Page, layout: string | null = null) {
  await page.addInitScript((cached) => {
    if (cached) localStorage.setItem('cc-sidebar-layout', JSON.stringify(cached))
    const w = window as unknown as { __mock: any; __mended: boolean; __asked?: number }
    let held: any
    Object.defineProperty(w, '__mock', {
      get: () => held,
      set(mock) {
        held = mock
        const list = mock.projects.list
        mock.projects.list = async (...asked: unknown[]) => {
          w.__asked = (w.__asked ?? 0) + 1
          if (!w.__mended) throw new Error('disk I/O error')
          return list(...asked)
        }
      },
    })
  }, layout)
  await page.clock.install()
  await page.goto('/?mock=1')
}

const inSidebar = (page: Page) => page.getByTestId('sidebar').getByTestId('first-read-failed')
const inTheMiddle = (page: Page) => page.getByTestId('screen-waiting').getByTestId('first-read-failed')
const mend = (page: Page) => page.evaluate(() => void ((window as unknown as { __mended: boolean }).__mended = true))

test('a project list that answers with an error is said in the sidebar, or in the middle while the sidebar is hidden, until Retry reads it (#3266)', async ({ page }) => {
  await opensWithABrokenList(page)
  await expect(inSidebar(page)).toContainText(SHOWN)
  await expect(page.getByTestId('sidebar-skeleton')).toHaveCount(0)
  await expect(inTheMiddle(page)).toHaveCount(0)

  await page.getByTestId('sidebar-toggle').click()
  await expect(inTheMiddle(page)).toContainText(SHOWN)
  await page.getByTestId('sidebar-toggle').click()
  await expect(inTheMiddle(page)).toHaveCount(0)

  await page.clock.fastForward(SECOND_WAIT_MS)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(3)
  await mend(page)
  await page.getByTestId('first-read-failed-retry').click()
  await expect(page.getByTestId('screen-waiting')).toHaveCount(0)
  await expect(page.getByTestId('first-read-failed')).toHaveCount(0)
})

test('a sidebar drawn by a layout, and a narrow window, say it too (#3266)', async ({ page }) => {
  await opensWithABrokenList(page, LAYOUTS['by-state'].text)
  await expect(page.getByTestId('drawn-sidebar')).toBeAttached()
  await expect(inSidebar(page)).toContainText(SHOWN)
  await expect(inSidebar(page)).toBeInViewport()

  await page.setViewportSize({ width: 600, height: 700 })
  await expect(inTheMiddle(page)).toBeInViewport()
})
