import { expect } from '@playwright/test'
import { addOn, link, setMachine } from '../sidebar-machines.js'
import { PARENT, seed } from '../sidebar-groups.js'
import { setup } from '../project-screen.js'
import type { Scene } from './scene.js'

export const sidebarScene: Scene = async (page, look) => {
  await setup(page, ['/tmp/alpha', '/tmp/beta'])
  const { appKey } = await seed(page)
  await page.evaluate((id) => (window as any).__store.getState().setStarred(id, true), PARENT)
  await expect(page.getByTestId(`star-mark-${PARENT}`)).toBeVisible()
  await page.evaluate((sessionId) => (window as any).__mock.emit({ type: 'state_change', sessionId, state: 'working' }), PARENT)
  await expect(page.getByTestId('fold-summary-alpha')).toBeVisible()
  await look()
  await page.getByTestId(`session-row-${PARENT}`).click({ button: 'right' })
  await expect(page.getByTestId(`rename-session-${PARENT}`)).toBeVisible()
  await look()
  await page.keyboard.press('Escape')
  await page.getByTestId(`children-fold-${PARENT}`).click()
  await page.getByTestId(`app-row-${appKey}`).click()
  await page.getByTestId(`app-fold-${appKey}`).click()
  await expect(page.getByTestId(`app-fold-${appKey}`)).toHaveAttribute('aria-expanded', 'false')
  await look()
  await link(page, 'Box')
  await addOn(page, 'box', '/home/me/api')
  await expect(page.getByTestId('project-api')).toBeVisible()
  await setMachine(page, 'box', { status: 'offline' })
  await expect(page.getByTestId('project-api')).toHaveAttribute('away')
  await page.getByTestId('project-fold-alpha').click()
  await expect(page.getByTestId('project-alpha')).toHaveAttribute('folded')
  await look()
  for (const button of ['assistant-button', 'grid-button', 'report-button']) {
    await page.getByTestId(button).click()
    await expect(page.getByTestId(button)).toHaveAttribute('aria-pressed', 'true')
    await look()
  }
}
