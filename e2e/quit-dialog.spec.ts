import { expect, test, type Page } from '@playwright/test'

const calls = (page: Page) => page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls)

async function open(page: Page, background: 'on' | 'off' | 'serve') {
  await page.goto(`/shell-banner.html?dialog=quit&background=${background}`)
  await expect(page.getByTestId('confirm-quit')).toBeVisible()
}

test('background mode off: one way out, "Quit completely", and it says what stops', async ({ page }) => {
  await open(page, 'off')
  const dialog = page.getByTestId('confirm-quit')
  const primary = page.getByTestId('confirm-quit-yes')
  await expect(primary).toHaveText(/^Quit completely/)
  await expect(page.getByTestId('confirm-quit-stop')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /^Quit(\s*⏎)?$/ })).toHaveCount(0)
  await expect(page.getByTestId('confirm-quit-stops')).toContainText('Also stops agents, terminals and running commands.')
  await expect(dialog).not.toContainText('Quit and stop agents')

  await primary.click()
  await expect.poll(() => calls(page)).toEqual(['quit_app'])
})

test('background mode on: "Quit" keeps everything running, "Quit completely" stops it all', async ({ page }) => {
  await open(page, 'on')
  const dialog = page.getByTestId('confirm-quit')
  await expect(page.getByTestId('confirm-quit-yes')).toHaveText(/^Quit\s*⏎$/)
  await expect(page.getByTestId('confirm-quit-background')).toContainText('agents keep running in the background')
  const completely = page.getByTestId('confirm-quit-stop')
  await expect(completely).toHaveText('Quit completely')
  await expect(completely).toHaveAttribute('title', 'Also stops agents, terminals and running commands.')
  await expect(dialog).not.toContainText('Quit and stop agents')

  await completely.click()
  await expect.poll(() => calls(page)).toEqual(['quit_and_stop_agents'])
})

test('on the serve host: "Quit" keeps agents running, and "Quit completely" says it stops the host and its hub link', async ({ page }) => {
  await open(page, 'serve')
  await expect(page.getByTestId('confirm-quit-yes')).toHaveText(/^Quit\s*⏎$/)
  await expect(page.getByTestId('confirm-quit-background')).toContainText('agents keep running in the background')
  await expect(page.getByTestId('confirm-quit-stops')).toHaveCount(0)
  const completely = page.getByTestId('confirm-quit-stop')
  await expect(completely).toHaveText('Quit completely')
  await expect(page.getByTestId('confirm-quit-background')).toContainText('ends the link a hub has to this computer')
  await expect(completely).toHaveAttribute('title', /ends the link a hub has to this computer/)

  await completely.click()
  await expect.poll(() => calls(page)).toEqual(['quit_and_stop_agents'])
})

test('on the serve host: the primary "Quit" is the plain quit, which leaves the host running', async ({ page }) => {
  await open(page, 'serve')
  await expect(page.getByTestId('confirm-quit-yes')).toHaveText(/^Quit\s*⏎$/)
  await page.getByTestId('confirm-quit-yes').click()
  await expect.poll(() => calls(page)).toEqual(['quit_app'])
})

test('background mode on: the primary "Quit" is the plain quit', async ({ page }) => {
  await open(page, 'on')
  await page.getByTestId('confirm-quit-yes').click()
  await expect.poll(() => calls(page)).toEqual(['quit_app'])
})

test('says why it could not check for leftover processes', async ({ page }) => {
  await page.goto('/shell-banner.html?dialog=quit&background=off&strays=unknown')
  await expect(page.getByTestId('quit-strays-unknown')).toContainText('Could not check for processes left running in your project folders: The keeper could not say')
  await expect(page.getByTestId('quit-strays')).toHaveCount(0)
})

test('says nothing of it when the list was read', async ({ page }) => {
  await open(page, 'off')
  await expect(page.getByTestId('quit-strays-unknown')).toHaveCount(0)
})

test('background mode off and a turn running: "Quit and keep running" turns the mode on, then quits', async ({ page }) => {
  await page.goto('/shell-banner.html?dialog=quit&background=off&running=2')
  await expect(page.getByTestId('confirm-quit-running')).toContainText('2 sessions are busy now')
  await expect(page.getByTestId('confirm-quit-running')).toContainText('Keep agents running after Centralu quits')
  await expect(page.getByTestId('confirm-quit-yes')).toHaveText(/^Quit completely/)
  await page.getByTestId('confirm-quit-keep').click()
  await expect.poll(() => calls(page)).toEqual(['set_background_mode', 'quit_app'])
})

test('nothing running, or background mode on: no "Quit and keep running"', async ({ page }) => {
  await page.goto('/shell-banner.html?dialog=quit&background=off&running=0')
  await expect(page.getByTestId('confirm-quit')).toBeVisible()
  await expect(page.getByTestId('confirm-quit-keep')).toHaveCount(0)
  await page.goto('/shell-banner.html?dialog=quit&background=on&running=2')
  await expect(page.getByTestId('confirm-quit')).toBeVisible()
  await expect(page.getByTestId('confirm-quit-keep')).toHaveCount(0)
})
