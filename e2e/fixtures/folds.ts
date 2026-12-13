import type { Page } from '@playwright/test'

export async function openFolds(page: Page): Promise<void> {
  const lines = page.locator('[data-testid=fold-line]')
  await lines.first().waitFor()
  const closed = page.locator('[data-testid=fold-line][aria-expanded=false]')
  for (let guard = 0; guard < 50 && (await closed.count()) > 0; guard++) await closed.first().click()
}
