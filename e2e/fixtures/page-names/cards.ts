import { expect } from '@playwright/test'
import { emitEvent, newSession, QUESTIONS, setup } from '../control.js'
import type { Scene } from './scene.js'

export const cardsScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await page.evaluate((sid) => (window as any).__mock.requestApproval(sid, { kind: 'command', command: 'make', cwd: '/tmp/alpha' }, 'r1'), id)
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })
  await page.evaluate(() => (window as any).__mock.raiseHostRequest('Delete it?', { client: 'a script', session: null }))
  await expect(page.getByTestId('approval-card')).toBeVisible()
  await expect(page.getByTestId('question-card')).toBeVisible()
  await expect(page.getByTestId('host-request-card')).toBeVisible()
  await look()
}
