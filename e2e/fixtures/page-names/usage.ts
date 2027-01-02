import { expect } from '@playwright/test'
import { setup } from '../control.js'
import type { Scene } from './scene.js'

export const usageScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-drop')).toBeVisible()
  await look()
}
