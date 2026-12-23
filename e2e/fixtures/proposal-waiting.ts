import { expect, test, type Page } from '@playwright/test'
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
    await expect(page.getByTestId('mcp-approve-playwright')).toHaveCSS('border-top-width', '0px')
  })

  test('a skill proposal saved after its tool_call shows the card without a reload', async ({ page }) => {
    const { orc } = await assistantAndElsewhere(page)
    await proposeAfterToolCall(
      page, orc, { skill: { name: 'weekly-report', content: 'Every Friday, write the summary.' } },
      'mcp__centralu__propose_skill',
    )

    await page.getByTestId('assistant-button').click()
    await expect(page.getByTestId('skill-proposal-weekly-report')).toBeVisible()
    await expect(page.getByTestId('skill-dismiss-weekly-report')).toHaveCSS('border-top-width', '0px')
  })

  test('from another session the wait is seen in the count and in the waiting list, and the list leads to the card', async ({ page }) => {
    const { orc, other } = await assistantAndElsewhere(page)
    await expect(page.getByTestId('assistant-proposal-waiting')).toHaveCount(0)
    await expect(page.getByTestId('count-waiting')).toContainText('0')

    await proposeAfterToolCall(
      page, orc, { mcp: { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'] } },
      'mcp__centralu__propose_mcp_server',
    )

    expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
    await expect(page.getByTestId('assistant-proposal-waiting')).toHaveCount(0)
    await expect(page.getByTestId('count-waiting')).toContainText('1')

    await page.getByTestId('counter').click()
    const row = page.getByTestId('mail-waiting-proposal:mcp:playwright')
    await expect(row).toBeVisible()
    await expect(row).toContainText('The assistant wants to install the MCP server playwright')
    await expect(page.getByTestId('inbox-to-answer')).toContainText('Needs your answer')
    await page.getByTestId('inbox-open-proposal:mcp:playwright').click()

    await expect(page.getByTestId('inbox')).toBeHidden()
    await expect(page.getByTestId('mcp-proposal-playwright')).toBeVisible()
    await expect(page.getByTestId('assistant-button')).toHaveAttribute('aria-pressed', 'true')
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
    await expect(page.getByTestId('assistant-proposal-waiting')).toHaveCount(0)
    await expect(page.getByTestId('count-waiting')).toContainText('0')
    await page.getByTestId('counter').click()
    await expect(page.getByTestId('inbox-empty')).toBeVisible()
  })
}
