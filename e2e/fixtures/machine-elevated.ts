import { expect, test } from '@playwright/test'
import { setup } from './project-screen.js'

export function machineElevatedTests(): void {
  test('a machine whose host runs elevated says so on its row with the way out, and stops when it no longer does', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const open = page.getByTestId('machines-add-open')
    if (await open.isVisible()) await open.click()
    await page.getByTestId('machines-add-name').fill('Win PC')
    await page.getByTestId('machines-add-target').fill('me@win-pc')
    await page.getByTestId('machines-add-shell-powershell').click()
    await page.getByTestId('machines-add-confirm').click()
    await expect(page.getByTestId('machine-row-win-pc')).toBeVisible()
    await expect(page.getByTestId('machine-elevated-win-pc')).toHaveCount(0)

    const say = (elevated: boolean | null) =>
      page.evaluate((elevated) => {
        const mock = (window as any).__mock
        const row = mock.machinesList.find((m: { id: string }) => m.id === 'win-pc')
        row.elevated = elevated
        mock.emit({ type: 'machine_status', machine: { ...row } })
      }, elevated)

    await say(true)
    const note = page.getByTestId('machine-elevated-win-pc')
    await expect(note).toHaveText('Administrator')
    await expect(note).toHaveAccessibleDescription(/^Agents there run with administrator rights.*link Win PC through a standard account with its own ssh key\.$/)
    await page.setViewportSize({ width: 1280, height: 420 })
    await page.getByTestId('settings-pane').evaluate((pane) => (pane.scrollTop = pane.scrollHeight))
    await expect(note).not.toBeInViewport()
    await note.focus()
    await expect(note).toBeInViewport()
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))))
    await expect(page.getByRole('tooltip')).toContainText('link Win PC through a standard account')
    await note.blur()
    await expect(page.getByRole('tooltip')).toHaveCount(0)

    await say(false)
    await expect(note).toHaveCount(0)
  })

  test('a machine whose host runs in a network logon says Git there cannot use the saved credentials, and stops once it runs in the sign-in', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const open = page.getByTestId('machines-add-open')
    if (await open.isVisible()) await open.click()
    await page.getByTestId('machines-add-name').fill('Win PC')
    await page.getByTestId('machines-add-target').fill('me@win-pc')
    await page.getByTestId('machines-add-shell-powershell').click()
    await page.getByTestId('machines-add-confirm').click()
    await expect(page.getByTestId('machine-row-win-pc')).toBeVisible()
    await expect(page.getByTestId('machine-logon-win-pc')).toHaveCount(0)

    const say = (logon: string | null) =>
      page.evaluate((logon) => {
        const mock = (window as any).__mock
        const row = mock.machinesList.find((m: { id: string }) => m.id === 'win-pc')
        row.logon = logon
        mock.emit({ type: 'machine_status', machine: { ...row } })
      }, logon)

    await say('network')
    const note = page.getByTestId('machine-logon-win-pc')
    await expect(note).toHaveText('No Windows sign-in')
    await note.hover()
    await expect(page.getByRole('tooltip')).toContainText('Git cannot use the credentials saved in Windows')
    await expect(page.getByRole('tooltip')).toContainText('Sign in on Win PC')

    await say('interactive')
    await expect(note).toHaveCount(0)
  })
}
