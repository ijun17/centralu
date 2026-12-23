import { expect, test } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

test('a model and permission preset changed from outside show in the header and the settings menu', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await newSession(page, 'alpha')
  const summary = page.getByTestId('settings-open')
  await expect(summary).toContainText('Auto')
  await expect(summary).not.toContainText('Opus')

  await page.evaluate((sid) => (window as any).__mock.agents.updateSettings({ sessionId: sid, model: 'opus', permissionPreset: 'ask' }), id)

  await expect(summary).toContainText('Opus')
  await expect(summary).toContainText('Ask')
  await expect(summary).not.toContainText('Auto')
  await summary.click()
  await expect(page.getByTestId('settings-model-opus')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('settings-preset-ask')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('settings-preset-auto')).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByTestId('toast')).toHaveCount(0)
})
