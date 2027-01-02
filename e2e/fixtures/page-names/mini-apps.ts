import { expect } from '@playwright/test'
import { setup } from '../project-screen.js'
import { seed } from '../sidebar-groups.js'
import type { Scene } from './scene.js'

export const miniAppsScene: Scene = async (page, look) => {
  await setup(page, ['/tmp/alpha'])
  const { appKey } = await seed(page)
  await page.getByTestId(`app-row-${appKey}`).click()
  await expect(page.getByTestId(`pinned-app-${appKey}`)).toBeVisible()
  await look()
}
