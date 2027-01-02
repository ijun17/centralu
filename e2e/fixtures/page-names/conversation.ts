import { expect } from '@playwright/test'
import { emitEvent, newSession, seedLongChat, setup } from '../control.js'
import type { Scene } from './scene.js'

export const conversationScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await emitEvent(page, 0, { type: 'user_message', seq: 1, text: 'Look into it', from: { sessionId: 'other', name: 'another session' } })
  await emitEvent(page, 0, { type: 'reasoning_delta', text: 'Checking the edge case' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Reading the file.' })
  await emitEvent(page, 0, { type: 'tool_call', callId: 't1', summary: { tool: 'Read', title: 'Read: a.ts', paths: [] } })
  await emitEvent(page, 0, { type: 'plan_update', steps: [{ text: 'Read the file', status: 'inProgress' }] })
  await expect(page.getByTestId('turn-plan')).toBeVisible()
  await expect(page.getByTestId('turn-state')).toBeVisible()
  await look()
  await page.getByTestId('fold-line').last().click()
  await expect(page.getByTestId('tool-card')).toBeVisible()
  await page.getByTestId('fold-line').first().click()
  await expect(page.getByTestId('msg-reasoning')).toBeVisible()
  await look()
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Done.' })
  await emitEvent(page, 0, { type: 'error', seq: 2, error: { code: 'internal', message: 'The agent ended', retryable: false } })
  await expect(page.locator('event-line[kind="failed"]')).toBeVisible()
  await emitEvent(page, 0, { type: 'turn_complete' })
  await look()
  await seedLongChat(page, id)
  await page.getByTestId('chat-stream').hover()
  await page.mouse.wheel(0, -600)
  await expect(page.getByTestId('sticky-user')).toBeVisible()
  await look()
}
