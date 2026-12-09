import type { Page } from '@playwright/test'

/**
 * The app on its empty mock (`?mock=1`), once the app's module has put the mock on the window: a scenario that reads or
 * changes `window.__mock` right after the page loads can find nothing there yet
 */
export async function openMock(page: Page): Promise<void> {
  await page.goto('/?mock=1')
  await page.waitForFunction(() => '__mock' in window)
}
