import { expect, test, type Page } from '@playwright/test'
import { setup } from './fixtures/project-screen.js'

const open = async (page: Page, tab: string) => {
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId(`settings-tab-${tab}`).click()
}

test('choosing Other… under an agent model puts the keyboard in the name field', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await open(page, 'agents')
  await page.getByTestId('settings-agent-model-claude-light').selectOption({ label: 'Other…' })
  await expect(page.getByTestId('settings-agent-model-claude-light-other')).toBeFocused()
})
