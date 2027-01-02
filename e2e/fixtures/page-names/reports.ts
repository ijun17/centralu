import { expect } from '@playwright/test'
import { projectIdOf, setup } from '../control.js'
import type { Scene } from './scene.js'

export const reportsScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const projectId = await projectIdOf(page, 'alpha')
  await page.evaluate(
    (of) => (window as any).__mock.mockReports.write({ id: 'sales', title: 'Sales', modifiedAt: Date.now(), path: '/tmp/reports/sales', sessionId: null, projectId: of, machine: null, html: '<h1>Sales</h1>' }),
    projectId,
  )
  await page.getByTestId('report-button').click()
  await expect(page.getByTestId('report-card')).toBeVisible()
  await look()
  await page.getByTestId('report-card').getByRole('button', { name: /Sales/ }).first().click()
  await expect(page.getByTestId('report-full')).toBeVisible()
  await look()
}
