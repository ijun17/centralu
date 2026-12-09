import { test, expect } from '@playwright/test'
import { openMock } from './fixtures/mock-page.js'

/**
 * Background mode (#280), on the mock platform, which stands in for the desktop app with a keeper.
 *
 * The keeper side (what closing the window does with it on or off, the idle exit, "Quit
 * completely") is driven end to end by `scripts/keeper-integration.mjs`; this holds the setting's own
 * screen: it is off by default, it says what it costs, and what it saves is what the platform holds.
 * The quit question's buttons in each mode are e2e/quit-dialog.spec.ts.
 */
// #1466: on the serve host there is no switch (the host outlives the window), so the page says so instead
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
  // What someone needs before turning it on: what keeps running, how to stop it, when it stops itself
  await expect(section).toContainText('Keep agents running after Centralu quits')
  // The same words as the quit question, and what they stop
  await expect(section).toContainText('Quit completely')
  await expect(section).toContainText('also stops agents, terminals and running commands')
  await expect(section).not.toContainText('Quit and stop agents')
  await expect(section).toContainText('30 minutes')

  await toggle.check()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.backgroundOn)).toBe(true)

  // Read back from the platform, not from the checkbox's own memory
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  await expect(page.getByTestId('settings-background-toggle')).toBeChecked()
})
