import { expect, test, type Page } from '@playwright/test'
import { openFolds } from './folds.js'
import { newSession, setup } from './project-screen.js'

async function emit(page: Page, sessionId: string, event: Record<string, unknown>) {
  await page.evaluate(([sid, e]) => (window as any).__mock.emit({ ...(e as object), sessionId: sid }), [sessionId, event] as const)
}

const projectId = (page: Page, name: string) =>
  page.evaluate((n) => Object.values((window as any).__store.getState().projects as Record<string, { id: string; name: string }>).find((p) => p.name === n)!.id, name)

async function start(page: Page): Promise<{ caller: string; consumer: string }> {
  await setup(page, ['/tmp/consumer'])
  const caller = await newSession(page, 'consumer')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  return { caller, consumer: await projectId(page, 'consumer') }
}

export function reachCardsTests(): void {
  test.describe('starting another agent (#561)', () => {
    const addCard = (page: Page, caller: string, requestId: string) =>
      emit(page, caller, {
        type: 'approval_request',
        requestId,
        detail: { kind: 'project_add', name: 'site', path: '/tmp/site', exists: true, folder: true, git: false, origin: null, text: 'Add the folder /tmp/site as the project site?' },
      })

    test('a start\'s card opens the session it started, and the task shows who started it', async ({ page }) => {
      const { caller, consumer } = await start(page)
      const asked = 'd1e9a0b2-7c4f-4e1a-9b3d-5a6c7e8f9012'
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await emit(page, caller, {
        type: 'tool_call',
        callId: 'ask-1',
        summary: { tool: 'mcp__centralu__sessions', title: 'Export sprites', paths: [], centralu: { tool: 'sessions', label: 'Started a session' } },
      })
      await page.evaluate(
        ([d, p]) =>
          (window as any).__mock.emit({
            type: 'session_created',
            sessionId: d,
            session: { id: d, projectId: p, tool: 'claude', externalId: null, name: 'Sprites', autoNamed: false, state: 'working', createdAt: Date.now() },
          }),
        [asked, consumer] as const,
      )
      await emit(page, asked, { type: 'user_message', seq: 1, text: 'Export sprites', from: { sessionId: caller, name: 'consumer session' } })

      await openFolds(page)
      const card = page.getByTestId('tool-card').first()
      await expect(card.getByTestId('centralu-call-label')).toHaveText('Started a session')
      await expect(card.getByTestId('tool-card-title')).toHaveText('Export sprites')
      await expect(card.getByTestId('centralu-call-running')).toBeVisible()
      await expect(card.getByTestId('centralu-call-open')).toHaveCount(0)

      await emit(page, caller, {
        type: 'tool_result',
        callId: 'ask-1',
        ok: true,
        summary: 'Started "Sprites" (d1e9a0b2) in consumer. Its report comes to you by mail; meanwhile do other work or end your turn.',
      })
      await expect(card.getByTestId('centralu-call-running')).toHaveCount(0)
      await expect(card.getByTestId('tool-card-output')).toHaveCount(0)
      await card.getByTestId('tool-card-toggle').click()
      await expect(card.getByTestId('tool-card-output')).toContainText('Started "Sprites"')
      await card.getByTestId('centralu-call-open').click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(asked)
      await expect(page.getByText('Export sprites', { exact: false })).toBeVisible()
      await expect(page.getByTestId('msg-user-from')).toHaveText('consumer session')
      await expect(page.getByTestId('session-more')).toHaveCount(0)
    })

    const nameOf = (page: Page, id: string) => page.evaluate((sid) => (window as any).__store.getState().sessions[sid].name as string, id)

    test('a card raised in a session off screen is told in the inbox capsule, and the inbox opens it', async ({ page }) => {
      const { caller } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      const other = await newSession(page, 'consumer')
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(other)
      await addCard(page, caller, 'ag-off')
      await expect(page.getByTestId('inbox-peek')).toHaveText(`${await nameOf(page, caller)} asks for approval`)
      await page.getByTestId('counter').click()
      await page.getByTestId(`mail-waiting-${caller}`).click()
      await page.getByTestId('pane-open-session').click()
      await expect(page.getByTestId('inbox')).toBeHidden()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(caller)
      await expect(page.locator('[data-testid="approval-card"][data-kind="project_add"]')).toBeVisible()
    })

    test('a card answered elsewhere takes its row away', async ({ page }) => {
      const { caller } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await newSession(page, 'consumer')
      await addCard(page, caller, 'ag-else')
      await expect(page.getByTestId('count-waiting')).toHaveText('1')
      await emit(page, caller, { type: 'approval_resolved', requestId: 'ag-else', decision: 'allow' })
      await expect(page.getByTestId('count-waiting')).toHaveText('0')
    })

    test('a card raised in the session on screen is told in the capsule too', async ({ page }) => {
      const { caller } = await start(page)
      await emit(page, caller, { type: 'state_change', state: 'working' })
      await addCard(page, caller, 'ag-on')
      await expect(page.locator('[data-testid="approval-card"][data-kind="project_add"]')).toBeVisible()
      await expect(page.getByTestId('inbox-peek')).toHaveText(`${await nameOf(page, caller)} asks for approval`)
    })

    test('the child links back to the session that started it, by name', async ({ page }) => {
      const { caller, consumer } = await start(page)
      await page.evaluate(
        ([d, p, c]) =>
          (window as any).__mock.emit({
            type: 'session_created',
            sessionId: d,
            session: { id: d, projectId: p, tool: 'codex', externalId: null, name: 'write the parser', autoNamed: false, state: 'working', createdAt: Date.now(), askedBy: c },
          }),
        ['child-1', consumer, caller] as const,
      )
      await page.evaluate(() => (window as any).__store.getState().focusSession('child-1'))
      await expect(page.getByTestId('session-more')).toHaveAttribute('aria-label', 'Actions for write the parser')
      await page.getByTestId('session-more').click()
      const back = page.getByTestId('asked-by-back')
      await expect(back).toContainText('Go back to')
      await back.click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(caller)
    })

  })
}
