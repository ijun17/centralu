import { expect, test, type Page } from '@playwright/test'
import { setup } from './fixtures/project-screen.js'

const NOTES = {
  appId: 'notes',
  projectId: null,
  machine: null,
  dir: '/home/me/.centralu/apps/notes',
  name: 'Notes',
  version: '0.1.0',
  description: null,
  home: 'home',
  trusted: true,
  status: 'stopped',
  error: null,
  warnings: [],
}

const slowAndCounted = (page: Page, target: 'apps' | 'machines') =>
  page.evaluate((t) => {
    const w = window as any
    const area = w.__mock[t]
    const original = area.remove.bind(area)
    w.__removeCalls = 0
    area.remove = async (...args: unknown[]) => {
      w.__removeCalls++
      await new Promise((r) => setTimeout(r, 400))
      return original(...args)
    }
  }, target)

const removeCalls = (page: Page) => page.evaluate(() => (window as any).__removeCalls as number)

test('Settings: removing an app asks first, Cancel comes before Remove, and a second press does not remove it twice', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await page.evaluate((notes) => (window as any).__mock.setExternalApps([notes]), NOTES)
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-apps').click()
  const row = page.getByTestId('external-app-_user/notes')
  await row.getByTestId('external-app-remove').click()

  const confirm = row.getByTestId('external-app-remove-confirm')
  await expect(confirm.getByRole('button')).toHaveText(['Cancel', 'Remove'])

  await slowAndCounted(page, 'apps')
  await row.getByTestId('external-app-remove-yes').dblclick()
  await expect(row).toHaveCount(0)
  expect(await removeCalls(page)).toBe(1)
  await expect(page.getByTestId('toast')).toHaveCount(0)
})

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

  await slowAndCounted(page, 'machines')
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
  const confirm = page.getByTestId(`machine-uninstall-confirm-${id}`)

  await page.getByTestId(`machine-uninstall-${id}`).click()
  await expect(confirm).toContainText('This stops Centralu on Box')
  await expect(confirm).toContainText('and its start at boot')
  await expect(confirm).toContainText('Its conversations and settings stay')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  expect(await uninstalled()).toEqual([])

  await page.getByTestId(`machine-uninstall-${id}`).click()
  await page.getByTestId(`machine-uninstall-yes-${id}`).dblclick()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByTestId(`machine-install-${id}`)).toBeVisible()
  expect(await uninstalled()).toEqual([id])
})
