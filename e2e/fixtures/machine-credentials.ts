import { expect, test } from '@playwright/test'
import { grantClipboard } from './clipboard.js'
import { setup } from './project-screen.js'

export function machineCredentialsTests(): void {
  test('a machine with other full credentials names each, and Revoke withdraws one', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const open = page.getByTestId('machines-add-open')
    if (await open.isVisible()) await open.click()
    await page.getByTestId('machines-add-name').fill('Box')
    await page.getByTestId('machines-add-target').fill('me@box')
    await page.getByTestId('machines-add-confirm').click()
    await expect(page.getByTestId('machine-row-box')).toBeVisible()
    await expect(page.getByTestId('machine-credentials-box')).toHaveCount(0)

    await page.evaluate(() => {
      const mock = (window as any).__mock
      const row = mock.machinesList.find((m: { id: string }) => m.id === 'box')
      row.otherCredentials = [
        { id: 'aaaa1111', label: 'hub:studio', created: Date.UTC(2026, 9, 20) },
        { id: 'bbbb2222', label: 'agent-script', created: Date.UTC(2026, 9, 21) },
      ]
      mock.emit({ type: 'machine_status', machine: { ...row } })
    })
    const list = page.getByTestId('machine-credentials-box')
    await expect(list).toContainText('2 others also have full access to this machine')
    await expect(page.getByTestId('machine-credential-bbbb2222')).toContainText('"agent-script"')
    await page.getByTestId('machine-credential-revoke-bbbb2222').click()
    await expect(page.getByTestId('machine-credential-bbbb2222')).toHaveCount(0)
    await expect(list).toContainText('Something else also has full access to this machine')
    await page.getByTestId('machine-credential-revoke-aaaa1111').click()
    await expect(list).toHaveCount(0)
  })

  test("a re-pairing, one under this computer's own name, its own going and a long list are each said on the row", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const open = page.getByTestId('machines-add-open')
    if (await open.isVisible()) await open.click()
    await page.getByTestId('machines-add-name').fill('Box')
    await page.getByTestId('machines-add-target').fill('me@box')
    await page.getByTestId('machines-add-confirm').click()
    await expect(page.getByTestId('machine-row-box')).toBeVisible()
    await page.evaluate(() => {
      const mock = (window as any).__mock
      const row = mock.machinesList.find((m: { id: string }) => m.id === 'box')
      row.otherCredentials = [
        { id: 'aaaa1111', label: 'window', created: Date.UTC(2026, 9, 20), replaced: true, hubsName: false },
        { id: 'bbbb2222', label: 'hub:hub-mac-0123abcd', created: Date.UTC(2026, 9, 21), replaced: true, hubsName: true },
      ]
      row.otherCredentialsMore = 3
      row.ownCredentialGone = true
      mock.emit({ type: 'machine_status', machine: { ...row } })
    })
    const list = page.getByTestId('machine-credentials-box')
    await expect(list).toContainText('5 others also have full access to this machine')
    await expect(page.getByTestId('machine-credential-aaaa1111')).toContainText('which replaced an earlier one of that name')
    await expect(page.getByTestId('machine-credential-bbbb2222')).toContainText('under this computer’s own name but not made by it')
    await expect(page.getByTestId('machine-credentials-more-box')).toContainText('And 3 more')
    await expect(page.getByTestId('machine-own-credential-gone-box')).toContainText("This computer's own access there was replaced or withdrawn")
  })

  test("a machine whose credential file cannot be read says so, and not that this computer's access was taken", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const open = page.getByTestId('machines-add-open')
    if (await open.isVisible()) await open.click()
    await page.getByTestId('machines-add-name').fill('Box')
    await page.getByTestId('machines-add-target').fill('me@box')
    await page.getByTestId('machines-add-confirm').click()
    await expect(page.getByTestId('machine-row-box')).toBeVisible()
    await page.evaluate(() => {
      const mock = (window as any).__mock
      const row = mock.machinesList.find((m: { id: string }) => m.id === 'box')
      row.otherCredentials = []
      row.credentialFileUnreadable = true
      mock.emit({ type: 'machine_status', machine: { ...row } })
    })
    await expect(page.getByTestId('machine-credential-file-unreadable-box')).toContainText("This machine's credential file cannot be read there")
    await expect(page.getByTestId('machine-own-credential-gone-box')).toHaveCount(0)
  })

  test('one used and then withdrawn is said so, and it is the only line when no other credential is left', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const open = page.getByTestId('machines-add-open')
    if (await open.isVisible()) await open.click()
    await page.getByTestId('machines-add-name').fill('Box')
    await page.getByTestId('machines-add-target').fill('me@box')
    await page.getByTestId('machines-add-confirm').click()
    await expect(page.getByTestId('machine-row-box')).toBeVisible()
    await page.evaluate(() => {
      const mock = (window as any).__mock
      const row = mock.machinesList.find((m: { id: string }) => m.id === 'box')
      row.otherCredentials = [{ id: 'cccc3333', label: 'agent-script', created: Date.UTC(2026, 9, 21), gone: true }]
      mock.emit({ type: 'machine_status', machine: { ...row } })
    })
    await expect(page.getByTestId('machine-credentials-box')).toContainText('Full access was used here, then withdrawn')
    await expect(page.getByTestId('machine-credential-cccc3333')).toContainText('"agent-script"')
    await expect(page.getByTestId('machine-credential-cccc3333')).toContainText(', used, then withdrawn')
    await expect(page.getByTestId('machine-credential-revoke-cccc3333')).toHaveCount(0)
  })

  test('a program gets a key once, says whether it is connected, and Revoke takes it off the list (#3385)', async ({ page, browserName }) => {
    await setup(page, ['/tmp/alpha'])
    await grantClipboard(page)
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    const programs = page.getByTestId('programs')
    await expect(programs).toContainText('No programs yet')
    await page.getByTestId('programs-allow-open').click()
    await expect(programs).toContainText('It can read all your sessions and run commands on this computer and on linked ones.')
    await expect(page.getByTestId('programs-allow')).toBeDisabled()
    await page.evaluate(() => {
      const { programs } = (window as any).__mock
      const { allow } = programs
      const held: (() => void)[] = []
      programs.allow = (asked: object) => new Promise((answer) => held.push(() => answer(allow(asked))))
      ;(window as any).__answer = () => held.forEach((go) => go())
    })
    await page.keyboard.type('Chat bot')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.evaluate(() => (window as any).__answer())
    const key = await page.getByTestId('programs-key-text').textContent()
    await expect(programs.getByRole('button', { name: 'Copy' })).toBeFocused()
    await expect(programs.getByRole('button', { name: 'Revoke' })).toHaveCount(1)
    await programs.getByRole('button', { name: 'Copy' }).click()
    await expect(programs.getByRole('button', { name: 'Copied' })).toBeVisible()
    if (browserName !== 'webkit') expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key)
    await page.getByTestId('programs-key-done').click()
    await expect(programs).not.toContainText(key!)
    const row = page.getByTestId('program-00000001')
    await expect(row).toContainText('Not connected')
    await page.evaluate(() => {
      const mock = (window as any).__mock.programsMock
      mock.keep(mock.allowed.map((p: object) => ({ ...p, connected: true })))
    })
    await expect(row).toContainText('Connected now')
    await page.getByTestId('program-revoke-00000001').click()
    await expect(programs).toContainText('No programs yet')
  })
}
