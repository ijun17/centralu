import { expect, test, type Page } from '@playwright/test'
import { setup } from './fixtures/project-screen.js'
import { screenshots } from './fixtures/screenshots.js'

const slowAndCountedMachineRemoval = (page: Page) =>
  page.evaluate(() => {
    const w = window as any
    const area = w.__mock.machines
    const original = area.remove.bind(area)
    w.__removeCalls = 0
    area.remove = async (...args: unknown[]) => {
      w.__removeCalls++
      await new Promise((r) => setTimeout(r, 400))
      return original(...args)
    }
  })

const removeCalls = (page: Page) => page.evaluate(() => (window as any).__removeCalls as number)

test('Settings → Machines: removing a machine asks first, Cancel comes before Remove, and a second press does not remove it twice', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await page.evaluate(
    async () => ((await (window as any).__mock.machines.add({ name: 'Box', sshTarget: 'me@box', shell: 'posix' })) as { id: string }).id,
  )
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-machines').click()
  const row = page.getByTestId(`machine-row-${id}`)
  await row.getByTestId(`machine-remove-${id}`).click()
  await expect(row.getByTestId(`machine-remove-confirm-${id}`).getByRole('button')).toHaveText(['Cancel', 'Remove'])

  await slowAndCountedMachineRemoval(page)
  await row.getByTestId(`machine-remove-yes-${id}`).dblclick()
  await expect(row).toHaveCount(0)
  expect(await removeCalls(page)).toBe(1)
})

test('Settings → Machines: uninstalling Centralu asks first and says what stays, Cancel changes nothing, and a second press does not uninstall twice', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await page.evaluate(async () => {
    const mock = (window as any).__mock
    const added = (await mock.machines.add({ name: 'Box', sshTarget: 'me@box', shell: 'posix' })) as { id: string }
    mock.machineRow(added.id, { install: { managed: true, current: { version: '0.2.0' }, previous: null }, autostart: { on: true, how: 'systemd', linger: true } })
    const w = window as any
    const uninstall = mock.machines.uninstall.bind(mock.machines)
    w.__uninstalled = []
    mock.machines.uninstall = async ({ machineId }: { machineId: string }) => {
      w.__uninstalled.push(machineId)
      return uninstall({ machineId })
    }
    return added.id
  })
  const uninstalled = () => page.evaluate(() => (window as any).__uninstalled as string[])
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-machines').click()
  const confirm = page.getByTestId(`machine-stop-confirm-${id}`)

  await page.getByTestId(`machine-uninstall-${id}`).click()
  await expect(confirm).toContainText('1 session on Box is in a turn. Uninstall waits until it is done')
  await expect(confirm).toContainText('and its start at boot')
  await expect(confirm).toContainText('Its conversations and settings stay')
  await screenshots(page, 'uninstall-waits')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  expect(await uninstalled()).toEqual([])

  await page.getByTestId(`machine-uninstall-${id}`).click()
  await page.getByTestId(`machine-stop-yes-${id}`).dblclick()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByTestId(`machine-install-${id}`)).toBeVisible()
  expect(await uninstalled()).toEqual([id])
})
