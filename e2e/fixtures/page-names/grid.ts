import { expect } from '@playwright/test'
import { newSession, setup } from '../control.js'
import { openGrid } from '../grid-apps.js'
import type { Scene } from './scene.js'

export const gridScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const ids = [await newSession(page, 'alpha', 'one'), await newSession(page, 'alpha', 'two')]
  await openGrid(page, ids)
  await page.getByTestId(`grid-panel-${ids[0]}`).getByTestId('prompt-input').focus()
  await look()
  await page.getByTestId('project-header-alpha').click()
  await expect(page.getByTestId('project-grid')).toBeVisible()
  await look()
}
