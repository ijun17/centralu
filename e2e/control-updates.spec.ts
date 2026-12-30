import { test, expect, type Locator, type Page } from '@playwright/test'
import { APP_VERSION } from '@cc/protocol'
import { nextFrames, setup } from './fixtures/control.js'

const tipOf = async (page: Page, el: Locator) => {
  await el.hover()
  return page.getByRole('tooltip')
}

test('A pending npm release is shown as a wait and disables duplicate update actions (#581)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.offerUpdate('9.9.9')
    const store = (window as any).__store
    store.setState({ update: { ...store.getState().update, phase: 'waiting_for_npm', error: 'Waiting for npm to serve 9.9.9' } })
  })
  await expect(page.getByTestId('update-line')).toHaveText('Update')
  await expect(await tipOf(page, page.getByTestId('update-line'))).toHaveText('Waiting for npm to serve 9.9.9')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  await expect(page.getByTestId('update-state')).toHaveText('Waiting for npm to serve 9.9.9')
  await expect(page.getByTestId('update-check-now')).toBeDisabled()
  await expect(page.getByTestId('update-apply')).toBeDisabled()
})

test('A quiet line appears when a new version exists, and installing requires a click (#43)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })

  await expect(page.getByTestId('update-line')).toBeHidden()

  await page.evaluate(() => (window as any).__mock.offerUpdate('9.9.9'))
  const line = page.getByTestId('update-line')
  await expect(line).toHaveText('Update')
  await expect(await tipOf(page, line)).toContainText('9.9.9 is out')

  await line.click()
  await expect(line).toHaveText('Restart to update')
  await expect(await tipOf(page, line)).toContainText('Restart Centralu to finish updating to 9.9.9')
})

test('Once installed, the update line offers "Apply now" where the window can relaunch into it (#352)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.relaunchCheck = { ready: true }
    ;(window as any).__mock.offerUpdate('9.9.9')
  })
  const line = page.getByTestId('update-line')
  await line.click()
  await expect(page.getByTestId('update-apply-now')).toBeVisible()
  await expect(await tipOf(page, line)).toContainText('9.9.9 is installed')
  const asked = await page.evaluate(() => {
    const port = (window as any).__mock.relaunch
    const check = port.check
    let calls = 0
    port.check = () => (calls++, check())
    window.dispatchEvent(new Event('focus'))
    return calls
  })
  expect(asked).toBe(1)
  expect(await page.evaluate(() => (window as any).__mock.relaunches)).toBe(0)
  await page.getByTestId('update-apply-now').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.relaunches)).toBe(1)
})

test('A pressed line that stays keeps its tooltip closed until the pointer comes back (#3053)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.offerUpdate('9.9.9')
    const store = (window as any).__store
    store.setState({ update: { ...store.getState().update, phase: 'waiting_for_npm', error: 'Waiting for npm to serve 9.9.9' } })
  })
  const line = page.getByTestId('update-line')
  await expect(await tipOf(page, line)).toHaveText('Waiting for npm to serve 9.9.9')
  await line.locator('svg').click()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await line.getByText('Update').hover()
  await nextFrames(page)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.getByTestId('open-settings').hover()
  await expect(page.getByRole('tooltip')).toHaveText('Settings')
  await expect(await tipOf(page, line)).toHaveText('Waiting for npm to serve 9.9.9')
})

test('A relaunch the keeper cannot hold is refused out loud (#352)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.relaunchCheck = { ready: true }
    m.relaunchFails = 'the background keeper is from an older build'
    m.offerUpdate('9.9.9')
  })
  await page.getByTestId('update-line').click()
  await page.getByTestId('update-apply-now').click()
  await expect(page.getByTestId('toast')).toContainText('Could not apply the update: the background keeper is from an older build')
})

test('Applying automatically waits until nothing is running (#352)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.relaunchCheck = { ready: true }
    m.setHostBusy(true)
    m.registryVersion = '9.9.9'
  })
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  const box = page.getByTestId('update-auto')
  await expect(box).not.toBeChecked()
  await page.getByTestId('update-check-now').click()
  await expect(page.getByTestId('update-state')).toContainText('9.9.9 is available')

  await box.check()
  await expect(page.getByTestId('update-state')).toContainText('Installed 9.9.9')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(false))
  await tipOf(page, page.getByTestId('update-line'))
  await expect(page.getByTestId('update-waiting')).toBeVisible()
  await nextFrames(page)
  expect(await page.evaluate(() => (window as any).__mock.relaunches)).toBe(0)

  await page.evaluate(() => (window as any).__mock.setHostBusy(false))
  await expect.poll(() => page.evaluate(() => (window as any).__mock.relaunches)).toBe(1)
  await page.evaluate(() => (window as any).__mock.setHostBusy(true))
  await nextFrames(page)
  await page.evaluate(() => (window as any).__mock.setHostBusy(false))
  await nextFrames(page)
  expect(await page.evaluate(() => (window as any).__mock.relaunches)).toBe(1)
})

test('Settings > Updates: check now and automatic checking (#43)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()

  await expect(page.getByTestId('update-current')).toContainText(/Running \d+\.\d+\.\d+/)
  await expect(page.getByTestId('update-auto')).not.toBeChecked()
  expect(await page.evaluate(() => (window as any).__store.getState().update.auto)).toBe(true)
  await page.getByTestId('update-auto').check()
  await expect(page.getByTestId('update-auto')).toBeChecked()

  await page.evaluate(() => {
    ;(window as any).__mock.registryVersion = '9.9.9'
  })
  await page.getByTestId('update-check-now').click()
  await expect(page.getByTestId('update-state')).toContainText('9.9.9')

  await page.getByTestId('update-auto').uncheck()
  const asked = await page.evaluate(async () => {
    const m = (window as any).__mock
    m.registryVersion = null
    await (window as any).__store.getState().checkUpdate(false)
    return (window as any).__store.getState().update.latest
  })
  expect(asked).toBe('9.9.9')
})

test('A locally replaced bundle offers Apply now without an npm install event (#610)', async ({ page }) => {
  const local = `${APP_VERSION}.local.1`
  await setup(page, { projects: ['/tmp/alpha'] })
  await expect(page.getByTestId('update-line')).toBeHidden()
  await page.evaluate((version) => {
    const w = window as any
    w.__mock.relaunchCheck = { ready: true, version }
    window.dispatchEvent(new Event('focus'))
  }, local)
  await expect(page.getByTestId('update-apply-now')).toBeVisible()
  await expect(await tipOf(page, page.getByTestId('update-line'))).toContainText(`${local} is installed`)
  expect(await page.evaluate(() => (window as any).__mock.relaunches)).toBe(0)
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  await expect(page.getByTestId('update-state')).toContainText(`Installed ${local}`)
  await expect(page.getByTestId('update-apply')).toBeHidden()
  await page.getByTestId('update-apply-now-settings').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.relaunches)).toBe(1)
})

test('Settings > Updates says what applying stops, and applies by itself only where idle is reported (#1895)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const settings = page.getByTestId('settings-panel')
  for (const [check, says, not] of [
    [{ ready: true, restartsHost: true, idleReported: true }, 'applies a newer version once nothing is busy', 'you apply it with the Update button'],
    [{ ready: true, restartsHost: true }, 'you apply it with the Update button', 'applies a newer version once nothing is busy'],
    [{ ready: false, reason: 'not attached to the background keeper' }, 'restarting Centralu applies it', 'applies a newer version once nothing is busy'],
  ] as const) {
    await page.evaluate((c) => {
      ;(window as any).__mock.relaunchCheck = c
      ;(window as any).__store.getState().toggleSettings(true)
    }, check)
    await page.getByTestId('settings-tab-background').click()
    await expect(settings).toContainText(says)
    await expect(settings).not.toContainText(not)
    await expect(settings).not.toContainText('keep going')
    await page.evaluate(() => (window as any).__store.getState().toggleSettings(false))
    await expect(settings).toBeHidden()
  }
})
