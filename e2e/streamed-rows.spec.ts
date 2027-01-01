import { expect, test, type Page } from '@playwright/test'
import { emitEvent, newSession, nextFrames, setup } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'
import { countRenders, rendersSince } from './fixtures/renders.js'

const say = (page: Page, text: string, storedTextLength: number) =>
  emitEvent(page, 0, { type: 'message_delta', role: 'assistant', seq: 50, text, storedTextLength })

test('a piece of text, thinking or output draws its own row and time, not the conversation around it', async ({ page }) => {
  await countRenders(page, ['SessionPane', 'ChatStream', 'ChatRow'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date(2026, 9, 18, 15, 42))
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look into it')
  const chat = page.getByTestId('chat-stream')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'reasoning_delta', text: 'Checking' })
  await openFolds(page)

  const drawnInFrames = async () => {
    await nextFrames(page, 4)
    return rendersSince(page)
  }
  const drawnFor = async (piece: () => Promise<void>, shown: string) => {
    await expect.poll(() => drawnInFrames()).toEqual({ SessionPane: 0, ChatStream: 0, ChatRow: 0 })
    await piece()
    await expect(chat).toContainText(shown)
    return drawnInFrames()
  }
  const ownRow = { SessionPane: 0, ChatStream: 0, ChatRow: 1 }
  expect(await drawnFor(() => emitEvent(page, 0, { type: 'reasoning_delta', text: ' the edge case' }), 'Checking the edge case')).toEqual(ownRow)

  await emitEvent(page, 0, { type: 'tool_call', callId: 't1', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
  await page.getByTestId('tool-card').getByRole('button').first().click()
  await emitEvent(page, 0, { type: 'tool_output_delta', callId: 't1', text: 'one ' })
  expect(await drawnFor(() => emitEvent(page, 0, { type: 'tool_output_delta', callId: 't1', text: 'two' }), 'one two')).toEqual(ownRow)

  await say(page, 'All ', 4)
  await page.clock.setFixedTime(new Date(2026, 9, 18, 15, 43))
  expect(await drawnFor(() => say(page, 'good.', 9), 'All good.')).toEqual(ownRow)
  await expect(page.getByTestId('said-at').last()).toHaveText(/^3:43\sPM$/)

  expect((await drawnFor(() => emitEvent(page, 0, { type: 'tool_call', callId: 't2', summary: { tool: 'Bash', title: 'pnpm lint', paths: [] } }), 'All good.')).ChatStream).toBeGreaterThan(0)
})

test('a count of tokens draws nothing, the context draws its gauge, and a new row draws the list but not the pane around it', async ({ page }) => {
  await countRenders(page, ['SessionPane', 'SessionHeader', 'Composer', 'ChatStream', 'ComposerFooter'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look into it')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  const still = { SessionPane: 0, SessionHeader: 0, Composer: 0, ChatStream: 0, ComposerFooter: 0 }
  const drawnFor = async (event: Record<string, unknown>) => {
    await expect.poll(async () => (await nextFrames(page, 4), rendersSince(page))).toEqual(still)
    await emitEvent(page, 0, event)
    await nextFrames(page, 4)
    return rendersSince(page)
  }
  expect(await drawnFor({ type: 'usage_update', tokens: { inputTokens: 9, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 } })).toEqual(still)
  expect(await drawnFor({ type: 'context_update', used: 5_000, window: 100_000, exactness: 'exact' })).toEqual({ ...still, ComposerFooter: 1 })
  const row = await drawnFor({ type: 'tool_call', callId: 't1', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
  expect(row.ChatStream).toBeGreaterThan(0)
  expect({ ...row, ChatStream: 0, ComposerFooter: 0 }).toEqual(still)
})

test('of two rows that share a number, the one being written grows and the other keeps its own words, whichever comes first', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'look into it')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await page.evaluate((id) => {
    const store = (window as any).__store
    const rows = [
      { kind: 'tool', seq: 900, tool: 'Bash', title: 'pnpm test', callId: 'c1' },
      { kind: 'assistant', seq: 900, text: 'Second passage.' },
    ]
    store.setState({ chat: { ...store.getState().chat, [id]: [...store.getState().chat[id], ...rows] } })
  }, sid)
  await openFolds(page)
  const call = page.getByTestId('tool-card')
  await call.getByRole('button').first().click()
  await emitEvent(page, 0, { type: 'tool_output_delta', callId: 'c1', text: 'one ' })
  await emitEvent(page, 0, { type: 'tool_output_delta', callId: 'c1', text: 'two' })
  await expect(call).toContainText('one two')
  await expect(page.getByTestId('msg-assistant')).toHaveText('Second passage.')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: ' It goes on.' })
  await expect(page.getByTestId('msg-assistant')).toHaveText('Second passage. It goes on.')
  await expect(call).toContainText('one two')
})
