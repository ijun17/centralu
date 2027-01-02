import { expect } from '@playwright/test'
import { newSession, projectIdOf, setup } from '../control.js'
import type { Scene } from './scene.js'

export const screenScene: Scene = async (page, look) => {
  await page.goto('/?away#port=5999&code=none')
  await expect(page.getByTestId('dev-tab-not-connected')).toBeVisible()
  await look()
  await page.goto('/?mock=1')
  await expect(page.getByTestId('intro')).toBeVisible()
  await look()
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await page.getByTestId(`session-row-${id}`).click({ button: 'right' })
  await expect(page.getByTestId(`rename-session-${id}`)).toBeVisible()
  await look()
  await page.keyboard.press('Escape')
  await page.evaluate((project) => (window as any).__store.getState().openNewSession(project), await projectIdOf(page, 'alpha'))
  await expect(page.getByTestId('new-session-dialog')).toBeVisible()
  await look()
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as any).__store.getState().setToast('Saved'))
  await page.getByTestId('open-settings').hover()
  await expect(page.getByRole('tooltip')).toBeVisible()
  await look()
  await page.getByTestId('assistant-button').click()
  await expect(page.getByTestId('assistant-suggestions')).toBeVisible()
  await look()
}
