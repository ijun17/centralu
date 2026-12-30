import { expect, test, type Page } from '@playwright/test'
import { distanceFromBottom, nextFrames, seedLongChat } from './control.js'
import { newSession, setup } from './project-screen.js'

type Mock = {
  emit(e: Record<string, unknown>): void
  saveProposal(spec: Record<string, unknown>): void
  proposalReads: number
}

async function assistantAndElsewhere(page: Page) {
  await setup(page, ['/tmp/alpha'])
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('msg-user').first()).toBeVisible()
  const orc = await page.evaluate(() => (window as any).__store.getState().assistantId as string)
  const other = await newSession(page, 'alpha')
  expect(other).not.toBe(orc)
  return { orc, other }
}

async function proposeAfterToolCall(page: Page, orc: string, spec: Record<string, unknown>, tool: string): Promise<number> {
  const before = await page.evaluate(() => ((window as any).__mock as Mock).proposalReads)
  await page.evaluate(
    ({ sid, t }) => {
      const m = (window as any).__mock as Mock
      m.emit({ type: 'tool_call', sessionId: sid, callId: `call-${t}`, summary: { tool: t, title: t, paths: [] } })
      m.emit({ type: 'session_title', sessionId: sid, title: `after ${t}`, auto: false })
    },
    { sid: orc, t: tool },
  )
  await expect
    .poll(() => page.evaluate(({ sid }) => (window as any).__store.getState().sessions[sid].name, { sid: orc }))
    .toBe(`after ${tool}`)
  const reads = (await page.evaluate(() => ((window as any).__mock as Mock).proposalReads)) - before
  await page.evaluate((s) => ((window as any).__mock as Mock).saveProposal(s), spec)
  return reads
}

const OPENED_FRAMES = 60

export function proposalWaitingTests() {
  test('a proposal saved after its tool_call shows the card without a reload', async ({ page }) => {
    const { orc } = await assistantAndElsewhere(page)
    const reads = await proposeAfterToolCall(
      page, orc, { mcp: { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'], why: 'drive a browser' } },
      'mcp__centralu__propose_mcp_server',
    )
    expect(reads).toBe(0)

    await page.getByTestId('assistant-button').click()
    await expect(page.getByTestId('mcp-proposal-playwright')).toBeVisible()
    await expect(page.getByTestId('mcp-proposal-playwright')).toContainText('drive a browser')
  })

  test('a skill proposal saved after its tool_call shows the card without a reload', async ({ page }) => {
    const { orc } = await assistantAndElsewhere(page)
    await proposeAfterToolCall(
      page, orc, { skill: { name: 'weekly-report', content: 'Every Friday, write the summary.' } },
      'mcp__centralu__propose_skill',
    )

    await page.getByTestId('assistant-button').click()
    await expect(page.getByTestId('skill-proposal-weekly-report')).toBeVisible()
  })

  test('a proposal comes as the last item of the Assistant’s conversation, and the view goes to it (#3477)', async ({ page }) => {
    const { orc } = await assistantAndElsewhere(page)
    await page.getByTestId('assistant-button').click()
    await page.evaluate((sid) => ((window as any).__mock as Mock).emit({ type: 'turn_complete', sessionId: sid }), orc)
    await seedLongChat(page, orc)
    const stream = page.getByTestId('chat-stream')
    await expect.poll(() => distanceFromBottom(stream)).toBeLessThan(2)
    await nextFrames(page, OPENED_FRAMES)
    const content = Array.from({ length: 40 }, (_, i) => `${i + 1}. Read the notes of the day.`).join('\n')
    await page.evaluate((text) => ((window as any).__mock as Mock).saveProposal({ skill: { name: 'weekly-report', content: text } }), content)

    const card = stream.getByTestId('skill-proposal-weekly-report')
    await expect(card.getByTestId('skill-approve-weekly-report')).toBeInViewport({ ratio: 1 })
    await expect.poll(() => distanceFromBottom(stream)).toBeLessThan(2)
    expect(await card.evaluate((el) => el.clientHeight < el.closest('[data-testid="chat-stream"]')!.clientHeight)).toBe(true)
  })

  test('one of two proposals answered by key leaves the keyboard in the conversation (#3477)', async ({ page }) => {
    await assistantAndElsewhere(page)
    await page.getByTestId('assistant-button').click()
    for (const name of ['first', 'second']) await page.evaluate((n) => ((window as any).__mock as Mock).saveProposal({ skill: { name: n, content: 'Read the notes.' } }), name)
    await expect(page.getByTestId('skill-proposal-second')).toBeVisible()
    await page.getByTestId('skill-dismiss-first').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('skill-proposal-first')).toHaveCount(0)
    await expect(page.getByTestId('chat-stream')).toBeFocused()
  })

  test('with no conversation of the Assistant yet, a proposal still shows (#3477)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.evaluate(() => ((window as any).__mock as Mock).saveProposal({ mcp: { name: 'playwright', command: 'npx', args: [] } }))
    await page.getByTestId('assistant-button').click()
    await expect(page.getByTestId('assistant-empty').getByTestId('mcp-proposal-playwright')).toBeVisible()
    await page.getByTestId('mcp-dismiss-playwright').click()
    await expect(page.getByTestId('assistant-suggestions')).toBeVisible()
  })

  test('answered by key there, each proposal leaves the keyboard in the Assistant’s pane', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    for (const name of ['first', 'second']) await page.evaluate((n) => ((window as any).__mock as Mock).saveProposal({ skill: { name: n, content: 'Read the notes.' } }), name)
    await page.getByTestId('assistant-button').click()
    for (const name of ['first', 'second']) {
      await page.getByTestId(`skill-dismiss-${name}`).focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId(`skill-proposal-${name}`)).toHaveCount(0)
      await expect(page.getByTestId('assistant-empty')).toBeFocused()
    }
  })

  test('from another session the wait is seen in the count and in the waiting list, and is answered there, on its card', async ({ page }) => {
    const { orc, other } = await assistantAndElsewhere(page)
    await expect(page.getByTestId('count-waiting')).toContainText('0')

    await proposeAfterToolCall(
      page, orc, { mcp: { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'] } },
      'mcp__centralu__propose_mcp_server',
    )

    expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
    await expect(page.getByTestId('count-waiting')).toContainText('1')

    await page.getByTestId('counter').click()
    const row = page.getByTestId('mail-waiting-proposal:mcp:playwright')
    await expect(row).toBeVisible()
    await expect(row).toContainText('The assistant wants to install the MCP server playwright')
    await expect(page.getByTestId('inbox-to-answer')).toContainText('Needs your answer')
    await row.click()
    await page.getByTestId('inbox-right').getByTestId('mcp-approve-playwright').click()

    await expect(page.getByTestId('inbox-empty')).toBeVisible()
    await expect(page.getByTestId('count-waiting')).toContainText('0')
    expect(await page.evaluate(() => (window as any).__mock.mcpApproved)).toEqual(['playwright'])
    expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
  })

  test('answering the card takes the wait off the count and the list', async ({ page }) => {
    const { orc } = await assistantAndElsewhere(page)
    await proposeAfterToolCall(
      page, orc, { skill: { name: 'weekly-report', content: 'Every Friday, write the summary.' } },
      'mcp__centralu__propose_skill',
    )
    await expect(page.getByTestId('count-waiting')).toContainText('1')

    await page.getByTestId('assistant-button').click()
    await page.getByTestId('skill-dismiss-weekly-report').click()

    await expect(page.getByTestId('skill-proposal-weekly-report')).toHaveCount(0)
    await expect(page.getByTestId('count-waiting')).toContainText('0')
    await page.getByTestId('counter').click()
    await expect(page.getByTestId('inbox-empty')).toBeVisible()
  })
}
