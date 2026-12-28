import { expect, test } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

test('a model changed from outside shows in the header and the settings menu', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await newSession(page, 'alpha')
  const summary = page.getByTestId('settings-open')
  await expect(summary).not.toContainText('Opus')

  await page.evaluate((sid) => (window as any).__mock.agents.updateSettings({ sessionId: sid, model: 'opus' }), id)

  await expect(summary).toContainText('Opus')
  await summary.click()
  await expect(page.getByTestId('settings-model-opus')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('toast')).toHaveCount(0)
})
