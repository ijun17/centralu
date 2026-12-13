import type { Page } from '@playwright/test'

export async function openMock(page: Page): Promise<void> {
  await page.goto('/?mock=1')
  await page.waitForFunction(() => '__mock' in window)
}
