import { expect } from '@playwright/test'
import { newSession, projectIdOf, setup } from '../control.js'
import type { Scene } from './scene.js'

export const schedulesScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sessionId = await newSession(page, 'alpha')
  const projectId = await projectIdOf(page, 'alpha')
  await page.evaluate((to) => {
    const { mockSchedules } = (window as any).__mock
    mockSchedules.seed({ text: 'Look at the new issues', to: { kind: 'session', name: null, ...to } })
    mockSchedules.seed({ text: 'Count the words', paused: true })
  }, { sessionId, projectId })
  await page.getByTestId('clock').click()
  await expect(page.getByTestId('schedules-list')).toBeVisible()
  await look()
  await page.getByTestId('schedule-new').click()
  await expect(page.getByTestId('schedule-form')).toBeVisible()
  await look()
}
