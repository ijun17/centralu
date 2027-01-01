import { expect } from '@playwright/test'
import { uxTask } from './task.js'

uxTask({
  id: 'new-schedule.mouse',
  task: 'Have a new session look at the issues every morning at nine',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The form opens with a new session in the project on screen, every day at 09:00, so only the words are left to write'],
  start: async (page) => {
    await page.goto('/?demo')
    await expect(page.getByTestId('project-centralu')).toBeVisible()
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('clock'))
    await u.click(page.getByTestId('schedule-new'))
    await u.until('the form', () => expect(page.getByTestId('schedule-text')).toBeFocused())
    await u.fill(page.getByTestId('schedule-text'), 'Look at the new issues')
    await u.click(page.getByTestId('schedule-save'))
  },
  goal: async (page) => {
    await expect(page.getByTestId('schedules-list')).toContainText('Look at the new issues')
    await expect(page.getByTestId('clock-count')).toHaveText('1')
  },
  budget: { operators: 38, M: 3, H: 3, seconds: 16.5 },
})
