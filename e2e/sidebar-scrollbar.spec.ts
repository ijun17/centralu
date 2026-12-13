import { expect, test } from '@playwright/test'
import { setup } from './fixtures/project-screen.js'

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })
test.skip(({ browserName }) => browserName === 'webkit', 'WebKit forces overlay scrollbars')

test('moves no row: its left edge and width are the same with and without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await setup(page, ['/tmp/alpha'])
  const list = page.getByTestId('sidebar-projects')
  const row = page.getByTestId('project-header-alpha')
  await expect(row).toBeVisible()
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(false)
  const before = (await row.boundingBox())!
  await page.evaluate(() => {
    const store = (window as any).__store
    const projects: Record<string, unknown> = {}
    for (let i = 0; i < 14; i++) projects['p' + i] = { ...Object.values(store.getState().projects)[0] as object, id: 'p' + i, name: 'extra-' + i, root: '/tmp/extra-' + i }
    store.setState((s: any) => ({ projects: { ...s.projects, ...projects } }))
  })
  await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  expect(await list.evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth)).toBe(0)
  const after = (await row.boundingBox())!
  expect(after.x).toBe(before.x)
  expect(after.width).toBe(before.width)
  await expect(page.getByTestId('sidebar-scrollbar')).toBeVisible()
})
