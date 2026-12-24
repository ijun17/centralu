import { expect, type Locator, type Page } from '@playwright/test'

export const value = (page: Page) => page.getByTestId('secret-value')

export const pasteAs = (page: Page, text: string) =>
  value(page).evaluate((el, t) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  }, text)

export async function openRow(page: Page, at: Page | Locator = page): Promise<void> {
  await at.getByTestId('attach-open').click()
  await page.getByTestId('attach-secret').click()
  await expect(page.getByTestId('secret-name')).toBeFocused()
}
