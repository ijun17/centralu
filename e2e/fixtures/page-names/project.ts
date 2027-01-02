import { expect } from '@playwright/test'
import { setup } from '../control.js'
import type { Scene } from './scene.js'

export const projectScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('project-header-alpha').click()
  await expect(page.getByTestId('project-view-name')).toBeVisible()
  await look()
}
