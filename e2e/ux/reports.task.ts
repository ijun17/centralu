import { expect } from '@playwright/test'
import { uxTask } from './task.js'

uxTask({
  id: 'open-report.mouse',
  task: 'Open the newest HTML report an agent made',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The Report entry sits under Grid in the sidebar; a card opens its report full size'],
  start: async (page) => {
    await page.goto('/?demo')
    await expect(page.getByTestId('project-centralu')).toBeVisible()
    await page.evaluate(() => {
      ;(window as any).__mock.mockReports.write({
        id: '2026-12-15-gpu-memory',
        title: 'GPU memory by panel',
        modifiedAt: Date.now() - 60_000,
        path: '/Users/you/Centralu/reports/2026-12-15-gpu-memory',
        sessionId: null,
        projectId: null,
        html: '<title>GPU memory by panel</title><h1>GPU memory by panel</h1>',
      })
    })
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('report-button'), { label: 'report-entry' })
    await u.click(page.getByTestId('report-card').getByRole('button', { name: /GPU memory by panel/ }), { label: 'report-card' })
  },
  goal: async (page) => {
    await expect(page.getByTestId('report-title')).toHaveText('GPU memory by panel')
  },
  budget: { operators: 9, M: 2, seconds: 5.7 },
})
