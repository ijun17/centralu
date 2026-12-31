import { test, expect, type Page } from '@playwright/test'
import { newSession, setup as setupProjects } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'

async function setup(page: Page) {
  await setupProjects(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look into the boundaries test')
}

async function emit(page: Page, event: Record<string, unknown>) {
  await page.evaluate((e) => {
    const id = (window as any).__store.getState().focusedSessionId
    const withSession = (x: Record<string, unknown>) => ({ ...x, sessionId: id })
    ;(window as any).__mock.emit(withSession({ ...e, ...(e.step ? { step: withSession(e.step as Record<string, unknown>) } : {}) }))
  }, event)
}

const AGENT = 'toolu_agent_launch'
const step = (s: Record<string, unknown>) => ({ type: 'subagent_event', parentCallId: AGENT, step: s })

test('a subagent\'s steps stay out of the conversation and open under its launch card', async ({ page }) => {
  await setup(page)
  await emit(page, { type: 'tool_call', callId: AGENT, summary: { tool: 'Agent', title: 'Research the boundaries', paths: [] } })
  await emit(page, { type: 'tool_output_delta', callId: AGENT, text: 'Bash: rg boundaries\n' })
  await emit(page, step({ type: 'reasoning_delta', text: 'Start from the test file.' }))
  await emit(page, step({ type: 'tool_call', callId: 'toolu_sub', summary: { tool: 'Bash', title: 'rg boundaries', paths: [] } }))
  await emit(page, step({ type: 'tool_result', callId: 'toolu_sub', ok: true, summary: 'tooling/boundaries.test.ts' }))
  await emit(page, step({ type: 'message_delta', role: 'assistant', text: 'The boundaries test holds.' }))

  await openFolds(page)
  const card = page.getByTestId('tool-card').first()
  await expect(card).toBeVisible()
  await expect(page.getByTestId('tool-card')).toHaveCount(1)
  await expect(page.getByText('The boundaries test holds.')).toHaveCount(0)
  await expect(card.getByTestId('tool-card-live')).toHaveCount(0)
  await card.getByTestId('tool-card-toggle').first().click()
  await expect(card.getByTestId('tool-card-live')).toContainText('Bash: rg boundaries')

  const toggle = card.getByTestId('subagent-steps-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(card.getByTestId('subagent-steps-list')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__mock.subagentReads)).toBe(0)

  await toggle.click()
  const list = card.getByTestId('subagent-steps-list')
  await expect(list.getByTestId('msg-reasoning')).toContainText('Start from the test file.')
  const sub = list.getByTestId('tool-card').first()
  await expect(sub).toBeVisible()
  await expect(sub.getByTestId('tool-card-output')).toHaveCount(0)
  await sub.getByTestId('tool-card-toggle').click()
  await expect(sub.getByTestId('tool-card-output')).toContainText('tooling/boundaries.test.ts')
  await expect(list.getByTestId('msg-assistant')).toContainText('The boundaries test holds.')
  expect(await page.evaluate(() => (window as any).__mock.subagentReads)).toBe(1)

  await emit(page, step({ type: 'message_delta', role: 'assistant', text: 'One more thing checked.' }))
  await expect(list.getByTestId('msg-assistant')).toHaveCount(2)
  await expect(list.getByTestId('msg-assistant').last()).toContainText('One more thing checked.')
  await expect(page.getByTestId('msg-assistant').filter({ hasText: 'One more thing checked.' })).toHaveCount(1)

  await toggle.click()
  await expect(card.getByTestId('subagent-steps-list')).toHaveCount(0)
  await toggle.click()
  await expect(list.getByTestId('msg-assistant')).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).__mock.subagentReads)).toBe(1)

  await emit(page, step({ type: 'tool_call', callId: 'toolu_cut', summary: { tool: 'Bash', title: 'sleep 60', paths: [] } }))
  await expect(card.getByLabel('running')).toHaveCount(2)
  await emit(page, { type: 'tool_result', callId: AGENT, ok: false, summary: '(cut off before it finished)' })
  await expect(card.getByLabel('running')).toHaveCount(0)
})

test("a step's card asks for the input of its own run (#1129)", async ({ page }) => {
  await setup(page)
  await emit(page, { type: 'tool_call', callId: AGENT, summary: { tool: 'Agent', title: 'Research the boundaries', paths: [] } })
  await emit(page, step({ type: 'tool_call', callId: 'toolu_find', summary: { tool: 'mcp__docs__find', title: 'mcp__docs__find', paths: [] }, input: { query: 'boundaries', limit: 5 } }))
  await openFolds(page)
  const card = page.getByTestId('tool-card').first()
  await card.getByTestId('tool-card-toggle').first().click()
  await card.getByTestId('subagent-steps-toggle').click()
  await card.getByTestId('subagent-steps-list').getByTestId('tool-card-toggle').click()
  await expect(card.getByTestId('tool-card-input')).toHaveText(/query\s*boundaries\s*limit\s*5/)
})

test("a step's card opens alone: a card of the conversation with the same number stays closed (#3186)", async ({ page }) => {
  await setup(page)
  await page.evaluate((agent) => {
    const w = window as any
    const sessionId = w.__store.getState().focusedSessionId
    const call = (seq: number, callId: string, tool: string) => ({ sessionId, seq, ts: seq, role: 'system', kind: 'tool_call', payload: { type: 'tool_call', callId, summary: { tool, title: callId, paths: [] } } })
    const answer = (seq: number, callId: string) => ({ sessionId, seq, ts: seq, role: 'system', kind: 'tool_result', payload: { type: 'tool_result', callId, ok: true, summary: `output of ${callId}` } })
    w.__mock.heldMessages.set(sessionId, [call(1, 'plain', 'Bash'), answer(2, 'plain'), call(3, agent, 'Agent'), answer(4, agent)])
    w.__store.setState((s: any) => ({ chat: { ...s.chat, [sessionId]: [] }, history: { ...s.history, [sessionId]: undefined }, held: {} }))
    return w.__store.getState().loadHistory(sessionId)
  }, AGENT)
  await emit(page, step({ type: 'tool_call', callId: 'inner', summary: { tool: 'Bash', title: 'inner', paths: [] } }))
  await emit(page, step({ type: 'tool_result', callId: 'inner', ok: true, summary: 'output of inner' }))
  await openFolds(page)
  await page.getByTestId('subagent-steps-toggle').click()
  const inner = page.getByTestId('subagent-steps-list').getByTestId('tool-card')
  await inner.getByTestId('tool-card-toggle').click()
  await expect(inner.getByTestId('tool-card-output')).toContainText('output of inner')
  await expect(page.getByText('output of plain')).toHaveCount(0)
})

test('only a launch card offers steps, and one with none recorded says so', async ({ page }) => {
  await setup(page)
  await emit(page, { type: 'tool_call', callId: 'toolu_bash', summary: { tool: 'Bash', title: 'git status', paths: [] } })
  await emit(page, { type: 'tool_call', callId: 'toolu_old_agent', summary: { tool: 'Agent', title: 'An agent from before', paths: [] } })
  await emit(page, { type: 'tool_result', callId: 'toolu_old_agent', ok: true, summary: '3 tool uses · 12s\n\nDone.' })

  await openFolds(page)
  await expect(page.getByTestId('tool-card').nth(0).getByTestId('subagent-steps-toggle')).toHaveCount(0)
  const old = page.getByTestId('tool-card').nth(1)
  await old.getByTestId('subagent-steps-toggle').click()
  await expect(old.getByTestId('subagent-steps-empty')).toBeVisible()
})

test("a session's subagent steps go to the session archive and back from Settings, and the card says where they are", async ({ page }) => {
  await setup(page)
  const sessionId = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  await emit(page, { type: 'tool_call', callId: AGENT, summary: { tool: 'Agent', title: 'Research the boundaries', paths: [] } })
  await emit(page, step({ type: 'message_delta', role: 'assistant', text: 'The boundaries test holds.' }))
  await emit(page, step({ type: 'tool_call', callId: 'toolu_sub', summary: { tool: 'Bash', title: 'rg boundaries', paths: [] } }))
  await emit(page, { type: 'turn_complete' })

  await openFolds(page)
  const card = page.getByTestId('tool-card').first()
  await card.getByTestId('subagent-steps-toggle').click()
  const list = card.getByTestId('subagent-steps-list')
  await expect(list.getByTestId('msg-assistant')).toContainText('The boundaries test holds.')

  const openArchive = async () => {
    await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
    await page.getByTestId('settings-tab-archive').click()
    await expect(page.getByTestId('settings-trash')).toBeVisible()
  }
  const closeSettings = () => page.evaluate(() => (window as any).__store.getState().toggleSettings(false))

  await openArchive()
  await expect(page.getByTestId(`subagent-steps-take-${sessionId}`)).toContainText('1 run · 2 steps ·')
  await page.getByTestId(`subagent-steps-move-${sessionId}`).click()
  await expect(page.getByTestId('subagent-steps-confirm')).toHaveCount(0)
  await expect(page.getByTestId('toast')).toContainText('subagent step')
  await expect(page.getByTestId('toast-action')).toHaveText('Undo')
  await expect(page.getByTestId('subagent-steps-held-empty')).toBeVisible()
  const row = page.getByTestId(`trash-steps-row-${sessionId}`)
  await expect(row).toContainText('Subagent steps of')
  await expect(page.getByTestId(`trash-steps-holds-${sessionId}`)).toContainText('1 run · 2 steps ·')
  await expect(page.getByTestId('trash-total')).toContainText('0 sessions · subagent steps of 1 session')

  await closeSettings()
  await expect(page.getByTestId(`session-row-${sessionId}`)).toBeVisible()
  await expect(card.getByTestId('subagent-steps-trashed')).toHaveText('The steps were archived. Settings → Archive restores them.')
  await expect(list.getByTestId('msg-assistant')).toHaveCount(0)

  await openArchive()
  await page.getByTestId(`trash-steps-restore-${sessionId}`).click()
  await expect(row).toHaveCount(0)
  await expect(page.getByTestId(`subagent-steps-take-${sessionId}`)).toContainText('1 run · 2 steps ·')
  await closeSettings()
  await expect(list.getByTestId('msg-assistant')).toContainText('The boundaries test holds.')
  await expect(card.getByTestId('subagent-steps-trashed')).toHaveCount(0)

  await openArchive()
  await page.getByTestId(`subagent-steps-move-${sessionId}`).click()
  await expect(page.getByTestId(`trash-steps-holds-${sessionId}`)).toContainText('1 run · 2 steps ·')
  await emit(page, { ...step({ type: 'message_delta', role: 'assistant', text: 'One more thing.' }), parentCallId: 'toolu_later' })
  await page.evaluate((id: string) => (window as any).__mock.subagents.trash({ sessionId: id }), sessionId)

  await page.getByTestId('trash-empty').click()
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId(`trash-steps-holds-${sessionId}`)).toContainText('1 run · 1 step ·')

  await page.getByTestId(`trash-steps-purge-${sessionId}`).click()
  await expect(page.getByTestId('trash-confirm')).toContainText('the session and its conversation stay')
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-list-empty')).toBeVisible()
  await closeSettings()
  await expect(page.getByTestId(`session-row-${sessionId}`)).toBeVisible()
})
