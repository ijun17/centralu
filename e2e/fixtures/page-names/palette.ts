import { expect } from '@playwright/test'
import { setup } from '../control.js'
import type { Scene } from './scene.js'

export const paletteScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('search-button').click()
  await expect(page.getByTestId('palette-item-project')).toBeVisible()
  await look()
}
