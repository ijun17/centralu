import { test, expect } from '@playwright/test'
import { openMock } from './fixtures/mock-page.js'

test('on the serve host the switch is replaced by a line saying agents keep running and how to stop them', async ({ page }) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.evaluate(() => {
    const mock = (window as any).__mock
    mock.background = undefined
    mock.capabilities.servesHost = true
    ;(window as any).__store.getState().toggleSettings(true)
  })
  await page.getByTestId('settings-tab-background').click()
  await expect(page.getByTestId('settings-background-toggle')).toHaveCount(0)
  const line = page.getByTestId('settings-background-serve')
  await expect(line).toContainText('closing the window leaves agents running')
  await expect(line).toContainText('centralu serve')
  await expect(line).toContainText('Quit completely stops it')
})

test('background mode is off by default, says what it keeps running, and saves through the platform', async ({ page }) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()

  const section = page.getByTestId('settings-background')
  const toggle = page.getByTestId('settings-background-toggle')
  await expect(toggle).toBeEnabled()
  await expect(toggle).not.toBeChecked()
  await expect(section).toContainText('Keep agents running after Centralu quits')
  await expect(section).toContainText('Quit completely')
  await expect(section).toContainText('also stops agents, terminals and running commands')
  await expect(section).not.toContainText('Quit and stop agents')
  await expect(section).toContainText('30 minutes')

  await toggle.check()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.backgroundOn)).toBe(true)

  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  await expect(page.getByTestId('settings-background-toggle')).toBeChecked()
})
